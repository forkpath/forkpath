import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import OSS from 'ali-oss'
import exifr from 'exifr'
import sharp from 'sharp'
import { rational, validExif } from '../shared/exif'
import { blankExif, initialEdits, type Media, Problem } from '../shared/models'
import { cdn } from './content'
import { type Db, dataDir } from './db'

const exec = promisify(execFile)
export const uploadLimit = 100 * 1024 * 1024
export const local = () =>
	process.env.STORAGE === 'local' || (!process.env.STORAGE && process.env.NODE_ENV !== 'production')
export function bucket() {
	const {
		OSS_REGION: region,
		OSS_BUCKET: bucket,
		OSS_ACCESS_KEY_ID: accessKeyId,
		OSS_ACCESS_KEY_SECRET: accessKeySecret
	} = process.env
	if (!region || !bucket || !accessKeyId || !accessKeySecret || !cdn().startsWith('https://'))
		throw new Problem('OSS / CDN configuration missing', 503)
	return new OSS({ region, bucket, accessKeyId, accessKeySecret, secure: true, authorizationV4: true, timeout: 120000 })
}
async function store(key: string, bytes: Buffer, mime: string) {
	if (local()) {
		await mkdir(resolve(dataDir(), key.split('/')[0]), { recursive: true })
		await writeFile(resolve(dataDir(), key), bytes, { flag: 'wx', mode: 0o600 })
	} else
		await bucket().put(key, bytes, {
			mime,
			headers: {
				'Cache-Control': key.startsWith('originals/') ? 'private,no-store' : 'public,max-age=31536000,immutable'
			}
		})
}
export async function localFile(request: Request, filename: string) {
	if (!local() || !/^[-a-f0-9]{36}\.(jpg|mp4)$/.test(filename)) return new Response(null, { status: 404 })
	const bytes = await readFile(resolve(dataDir(), 'media', filename)).catch(() => null)
	if (!bytes) return new Response(null, { status: 404 })
	const headers = new Headers({
		'Content-Type': filename.endsWith('.mp4') ? 'video/mp4' : 'image/jpeg',
		'Cache-Control': 'public,max-age=31536000,immutable',
		'Accept-Ranges': 'bytes'
	})
	const range = request.headers.get('range')?.match(/^bytes=(\d+)-(\d*)$/)
	if (range) {
		const start = Number(range[1]),
			end = Math.min(Number(range[2] || bytes.length - 1), bytes.length - 1)
		if (start > end) return new Response(null, { status: 416 })
		headers.set('Content-Range', `bytes ${start}-${end}/${bytes.length}`)
		return new Response(bytes.subarray(start, end + 1), { status: 206, headers })
	}
	return new Response(bytes, { headers })
}
function cameraNumber(value: unknown) {
	if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return ''
	const denominator = Math.round(1 / value)
	if (value < 1 && Math.abs(value * denominator - 1) < 1e-7 && denominator <= 0xffffffff) return `1/${denominator}`
	const decimal = String(Number(value.toFixed(8)))
	return rational(decimal) ? decimal : ''
}
export async function upload(db: Db, bytes: Buffer): Promise<Media> {
	const brand = bytes.toString('ascii', 8, 12)
	const video =
		(bytes.toString('ascii', 4, 8) === 'ftyp' && !['avif', 'avis', 'heic', 'heix', 'mif1'].includes(brand)) ||
		bytes.toString('hex', 0, 4) === '1a45dfa3'
	const original = randomUUID()
	const exif = { ...blankExif }
	if (!video) {
		const meta = await sharp(bytes, { limitInputPixels: 60000000 })
			.metadata()
			.catch(() => null)
		if (!meta || !['jpeg', 'png', 'webp', 'avif', 'heif'].includes(meta.format)) throw new Problem('Unsupported image')
		const data = await exifr
			.parse(bytes, {
				pick: ['Make', 'Model', 'LensModel', 'ExposureTime', 'FNumber', 'ISO', 'DateTimeOriginal', 'Artist'],
				// A camera wall clock without an offset must not be converted to the server time zone.
				reviveValues: false
			})
			.catch(() => null)
		if (data) {
			exif.camera = [data.Make, data.Model].filter(Boolean).join(' ').slice(0, 120)
			exif.lens = String(data.LensModel ?? '').slice(0, 120)
			exif.aperture = cameraNumber(data.FNumber)
			exif.exposure = cameraNumber(data.ExposureTime)
			if (data.ISO && validExif('iso', String(data.ISO))) exif.iso = String(data.ISO)
			const taken = String(data.DateTimeOriginal ?? '').replace(/^(\d{4}):(\d\d):(\d\d) /, '$1-$2-$3T')
			if (validExif('taken', taken)) exif.taken = taken
			exif.credit = String(data.Artist ?? '').slice(0, 120)
		}
	}
	const media: Media = {
		type: video ? 'video' : 'image',
		original,
		src: '',
		alt: '',
		caption: '',
		edit: initialEdits,
		exif
	}
	const result = await derive(bytes, media)
	await store(`originals/${original}`, bytes, 'application/octet-stream')
	db.prepare('INSERT INTO uploads VALUES(?,?)').run(original, media.type)
	return result
}
type Preview = Pick<Media, 'original' | 'edit' | 'type'>
function sourceKey(db: Db, media: Preview) {
	if (
		!/^[a-f0-9-]{36}$/.test(media.original) ||
		!db.prepare('SELECT 1 FROM uploads WHERE original=? AND type=?').get(media.original, media.type)
	)
		throw new Problem('Original unavailable', 404)
	return `originals/${media.original}`
}
async function readSource(key: string, timeout = 120000): Promise<Buffer> {
	return local() ? readFile(resolve(dataDir(), key)) : (await bucket().get(key, undefined, { timeout })).content
}
export async function editMedia(db: Db, media: Media) {
	return derive(await readSource(sourceKey(db, media)), media)
}

// Cache only small, metadata-free frames. Sharing an in-flight read avoids fetching a large
// original again when the user moves a crop slider before the first preview is ready.
const thumbnails = new WeakMap<Db, Map<string, Promise<Buffer>>>()
function thumbnail(db: Db, key: string) {
	let cache = thumbnails.get(db)
	if (!cache) {
		cache = new Map()
		thumbnails.set(db, cache)
	}
	const hit = cache.get(key)
	if (hit) return hit
	const frame = readSource(key, 20000).then((bytes) =>
		sharp(bytes, { limitInputPixels: 60000000 })
			.autoOrient()
			.resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true })
			.timeout({ seconds: 10 })
			.png()
			.toBuffer()
	)
	if (cache.size >= 4) cache.delete(cache.keys().next().value!)
	cache.set(key, frame)
	const evict = () => {
		if (cache.get(key) === frame) cache.delete(key)
	}
	frame.then(() => setTimeout(evict, 60000).unref(), evict)
	return frame
}
let activePreviews = 0
export async function previewMedia(db: Db, media: Preview, signal?: AbortSignal) {
	const key = sourceKey(db, media)
	if (activePreviews >= 2) throw new Problem('Preview busy', 429)
	activePreviews++
	try {
		signal?.throwIfAborted()
		const bytes = await (media.type === 'video' ? readSource(key, 20000) : thumbnail(db, key))
		signal?.throwIfAborted()
		if (media.type === 'video')
			return (await video(bytes, { edit: media.edit, exif: blankExif, caption: '' }, true, signal)).data
		return (await image(bytes, media.edit)).data
	} finally {
		activePreviews--
	}
}
function ratio(edit: Media['edit']) {
	const [a, b] = edit.crop.split(':').map(Number)
	return a / b
}
async function image(bytes: Buffer, edit: Media['edit'], exif?: Media['exif']) {
	const { data, info } = await sharp(bytes, { limitInputPixels: 60000000 })
		.autoOrient()
		.rotate(edit.rotation)
		.resize({ width: 4096, height: 4096, fit: 'inside', withoutEnlargement: true })
		.png()
		.toBuffer({ resolveWithObject: true })
	const out = sharp(data).removeAlpha()
	if (edit.crop !== 'original') {
		const width = Math.max(1, Math.min(info.width, Math.round(info.height * ratio(edit))))
		const height = Math.max(1, Math.min(info.height, Math.round(info.width / ratio(edit))))
		out.extract({
			left: Math.round(((info.width - width) * edit.x) / 100),
			top: Math.round(((info.height - height) * edit.y) / 100),
			width,
			height
		})
	}
	if (edit.filter === 'mono') out.grayscale()
	if (edit.filter === 'warm') out.modulate({ saturation: 1.08 }).linear([1.08, 1, 0.9], [3, 0, 0])
	if (edit.filter === 'vivid') out.modulate({ saturation: 1.55, brightness: 1.06 })
	if (!exif) return out.jpeg({ quality: 82 }).toBuffer({ resolveWithObject: true })
	// Rebuild EXIF explicitly. GPS, serials and original thumbnails never reach the derivative.
	const ifd2: Record<string, string> = {}
	if (exif.lens) ifd2.LensModel = exif.lens
	if (exif.taken) ifd2.DateTimeOriginal = exif.taken.padEnd(19, ':00').replace('T', ' ').replaceAll('-', ':')
	if (rational(exif.aperture)) ifd2.FNumber = rational(exif.aperture)!
	if (rational(exif.exposure)) ifd2.ExposureTime = rational(exif.exposure)!
	if (/^\d{1,5}$/.test(exif.iso)) ifd2.ISOSpeedRatings = exif.iso
	return out
		.withExif({
			IFD0: { ...(exif.camera ? { Model: exif.camera } : {}), ...(exif.credit ? { Artist: exif.credit } : {}) },
			IFD2: ifd2
		})
		.jpeg({ quality: 88, mozjpeg: true })
		.toBuffer({ resolveWithObject: true })
}
async function video(
	bytes: Buffer,
	{ edit, exif, caption }: Pick<Media, 'edit' | 'exif' | 'caption'>,
	preview = false,
	signal?: AbortSignal
) {
	const dir = await mkdtemp(join(tmpdir(), 'forkpath-'))
	try {
		const input = join(dir, 'source'),
			output = join(dir, 'result.mp4')
		await writeFile(input, bytes)
		// Crop coordinates refer to the displayed frame, including anamorphic sources.
		const filters = ["scale='max(2,2*round(min(iw,ih*dar)/2))':'max(2,2*round(min(ih,iw/dar)/2))',setsar=1"]
		if (edit.rotation === 90) filters.push('transpose=1')
		if (edit.rotation === 180) filters.push('hflip', 'vflip')
		if (edit.rotation === 270) filters.push('transpose=2')
		if (edit.crop !== 'original') {
			const r = ratio(edit)
			filters.push(`crop='min(iw,ih*${r})':'min(ih,iw/${r})':(iw-ow)*${edit.x / 100}:(ih-oh)*${edit.y / 100}`)
		}
		if (edit.filter === 'mono') filters.push('hue=s=0')
		if (edit.filter === 'vivid') filters.push('eq=saturation=1.55')
		if (edit.filter === 'warm') filters.push('colorbalance=rs=.1:bs=-.1')
		const limit = preview ? 1024 : 1920
		filters.push(
			`scale='min(${limit},iw)':'min(${limit},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1`
		)
		const common = [
			'-nostdin',
			'-v',
			'error',
			'-protocol_whitelist',
			'file',
			'-format_whitelist',
			'mov,matroska,webm',
			'-threads',
			'2',
			'-i',
			input,
			'-map',
			'0:v:0',
			'-map_metadata',
			'-1',
			'-map_chapters',
			'-1',
			'-vf',
			filters.join(','),
			'-threads',
			'2'
		]
		if (preview) {
			const { stdout } = await exec(
				process.env.FFMPEG_PATH || 'ffmpeg',
				[...common, '-frames:v', '1', '-an', '-c:v', 'mjpeg', '-q:v', '4', '-f', 'image2pipe', 'pipe:1'],
				{ timeout: 20000, signal, encoding: 'buffer', maxBuffer: 4 * 1024 * 1024 }
			)
			return { data: stdout, info: await sharp(stdout).metadata() }
		}
		await exec(
			process.env.FFMPEG_PATH || 'ffmpeg',
			[
				...common,
				'-map',
				'0:a:0?',
				'-metadata',
				`title=${caption}`,
				'-metadata',
				`artist=${exif.credit}`,
				'-c:v',
				'libx264',
				'-preset',
				'fast',
				'-pix_fmt',
				'yuv420p',
				'-c:a',
				'aac',
				'-movflags',
				'+faststart',
				output
			],
			{ timeout: 180000 }
		)
		// Inspect only the first frame of the finished MP4. Convert non-square pixels to display dimensions.
		const frame = await exec(
			process.env.FFMPEG_PATH || 'ffmpeg',
			[
				'-nostdin',
				'-v',
				'error',
				'-i',
				output,
				'-frames:v',
				'1',
				'-vf',
				"scale='if(gt(dar,1),iw,max(1,round(ih*dar)))':'if(gt(dar,1),max(1,round(iw/dar)),ih)',setsar=1",
				'-threads',
				'1',
				'-c:v',
				'png',
				'-f',
				'image2pipe',
				'pipe:1'
			],
			{ timeout: 15000, encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 }
		)
		const info = await sharp(frame.stdout).metadata()
		return { data: await readFile(output), info }
	} catch (error) {
		if (
			preview &&
			signal?.aborted &&
			error instanceof Error &&
			error.name === 'AbortError' &&
			error.cause === signal.reason
		)
			throw signal.reason
		throw new Problem(
			(error as NodeJS.ErrnoException).code === 'ENOENT' ? 'FFmpeg missing' : 'Video processing failed',
			422
		)
	} finally {
		await rm(dir, { recursive: true, force: true })
	}
}
async function derive(bytes: Buffer, media: Media) {
	const isVideo = media.type === 'video'
	const { data, info } = await (isVideo ? video(bytes, media) : image(bytes, media.edit, media.exif))
	const key = `media/${randomUUID()}${isVideo ? '.mp4' : '.jpg'}`
	await store(key, data, isVideo ? 'video/mp4' : 'image/jpeg')
	return { ...media, width: info.width, height: info.height, src: `${local() ? '' : cdn()}/${key}` }
}
