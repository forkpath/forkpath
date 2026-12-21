import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backup } from 'node:sqlite'
import exifr from 'exifr'
import sharp from 'sharp'
import { afterEach, expect, it, vi } from 'vitest'
import { migrate } from '../scripts/seed'
import { analytics } from '../src/server/analytics'
import { readBounded } from '../src/server/body'
import { cached, invalidate } from '../src/server/cache'
import { discuss } from '../src/server/community'
import { adminList, detail, list, save } from '../src/server/content'
import { connect } from '../src/server/db'
import { editMedia, localFile, previewMedia, upload } from '../src/server/media'
import { translate } from '../src/server/translate'
import { empty, mediaSchema } from '../src/shared/models'

const dirs: string[] = []
function dir() {
	const path = mkdtempSync(join(tmpdir(), 'forkpath-unit-'))
	dirs.push(path)
	vi.stubEnv('DATA_DIR', path)
	vi.stubEnv('STORAGE', 'local')
	return path
}
afterEach(() => {
	for (const directory of dirs.splice(0)) rmSync(directory, { recursive: true, force: true })
	vi.unstubAllGlobals()
	vi.unstubAllEnvs()
	vi.useRealTimers()
	invalidate()
})
it('imports historical content once and recovers a consistent backup', async () => {
	const db = connect(join(dir(), 'site.sqlite'))
	try {
		expect(migrate(db).length).toBeGreaterThan(0)
		expect(migrate(db)).toEqual([])
		expect(list(db, 'posts', 'zh', {}).total).toBe(1)
		expect(list(db, 'posts', 'en', {}).total).toBe(0)
		const file = join(dir(), 'snapshot.sqlite')
		await backup(db, file)
		const copy = connect(file)
		expect(adminList(copy)).toHaveLength(13)
		expect(detail(copy, 'posts', 'zh', 'using-claude-code-in-cursor-via-custom-model')?.html).toContain('Charles')
		copy.close()
	} finally {
		db.close()
	}
})
it('rejects spoofed quotes, moderates comments and switches unique votes', () => {
	const db = connect(':memory:')
	const { id } = save(db, { ...empty('posts'), slug: 'quote', title: 'Quote', body: 'select **this**' }, 'publish')
	const request = new Request('https://example.org/')
	const action = (name: string, input: object) => discuss(db, request, 'reader', name, { id, ...input })
	expect(action('vote', { vote: 1 }).likes).toBe(1)
	expect(action('vote', { vote: -1 })).toMatchObject({ likes: 0, dislikes: 1 })
	expect(action('vote', { vote: 0 }).dislikes).toBe(0)
	const fields = { name: 'Reader', body: 'Thanks!' }
	expect(() => action('comment', { ...fields, quote: 'invented' })).toThrow()
	expect(action('comment', { ...fields, quote: 'select this' }).comments).toHaveLength(0)
	db.exec("UPDATE comments SET status='approved'")
	expect(action('discussion', {}).comments[0].body).toBe('Thanks!')
	expect(analytics(db, 30).actions).toHaveLength(4)
	db.close()
})
it('rejects invalid and oversized files, preserves originals and writes EXIF on derivatives', async () => {
	const root = dir()
	const db = connect(':memory:')
	await expect(readBounded(new Request('http://localhost', { method: 'POST', body: 'abc' }), 2)).rejects.toThrow()
	await expect(upload(db, Buffer.from('<svg/>'))).rejects.toThrow()
	const bytes = readFileSync('public/art/ridge.webp')
	const image = await upload(db, bytes)
	expect(readFileSync(join(root, 'originals', image.original)).equals(bytes)).toBe(true)
	const result = await editMedia(db, {
		...image,
		exif: { ...image.exif, camera: 'Test Model', iso: '400', exposure: '1/200', aperture: '2.8' },
		edit: { ...image.edit, crop: '1:1', rotation: 90, filter: 'mono' }
	})
	expect(result.src).not.toBe(image.src)
	const dest = join(root, result.src)
	const meta = await sharp(dest).metadata()
	expect(meta.width).toEqual(meta.height)
	expect(result).toMatchObject({ width: meta.width, height: meta.height })
	expect(await exifr.parse(dest)).toMatchObject({ Model: 'Test Model', ISO: 400, FNumber: 2.8 })
	expect(
		(
			await localFile(
				new Request('https://example.org', { headers: { range: 'bytes=0-9' } }),
				result.src.split('/').pop()!
			)
		).status
	).toBe(206)
	await expect(editMedia(db, { ...image, original: '../anything' })).rejects.toThrow()
	db.close()
})
it('previews the oriented source privately, retaining camera time and re-editing from the original', async () => {
	const root = dir()
	const db = connect(':memory:')
	const right = await sharp({ create: { width: 768, height: 512, channels: 3, background: 'blue' } })
		.png()
		.toBuffer()
	const bytes = await sharp({ create: { width: 1536, height: 512, channels: 3, background: 'red' } })
		.composite([{ input: right, left: 768, top: 0 }])
		.withMetadata({
			orientation: 6,
			exif: {
				IFD0: { Artist: 'Studio' },
				IFD2: { DateTimeOriginal: '2021:07:08 11:12:13', BodySerialNumber: 'private-serial' },
				IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '10/1 10/1 10/1' }
			}
		})
		.jpeg()
		.toBuffer()
	expect((await exifr.parse(bytes)).GPSLatitude).toBeDefined()
	const original = await upload(db, bytes)
	expect(original).toMatchObject({ width: 512, height: 1536, exif: { taken: '2021-07-08T11:12:13', credit: 'Studio' } })
	const left = { ...original, edit: { ...original.edit, rotation: 90 as const, crop: '1:1' as const, x: 0 } }
	const preview = await previewMedia(db, left)
	const meta = await sharp(preview).metadata()
	expect(meta).toMatchObject({ format: 'jpeg', width: 341, height: 341 })
	expect(meta.exif).toBeUndefined()
	const blue = async (image: Buffer | string) => (await sharp(image).stats()).channels[2].mean
	expect(await blue(preview)).toBeGreaterThan(240)
	const result = await editMedia(db, left)
	expect(result).toMatchObject({ width: 512, height: 512 })
	const repeated = await editMedia(db, result)
	expect(readFileSync(join(root, result.src))).toEqual(readFileSync(join(root, repeated.src)))
	expect(await blue(join(root, result.src))).toBeGreaterThan(240)
	const tags = await exifr.parse(join(root, result.src), { reviveValues: false })
	expect(tags.DateTimeOriginal).toBe('2021:07:08 11:12:13')
	expect(tags.BodySerialNumber).toBeUndefined()
	expect(tags.GPSLatitude).toBeUndefined()
	const opposite = { ...result, edit: { ...result.edit, x: 100 } }
	expect(await blue(await previewMedia(db, opposite))).toBeLessThan(10)
	expect(await blue(join(root, (await editMedia(db, opposite)).src))).toBeLessThan(10)
	expect(readFileSync(join(root, 'originals', original.original))).toEqual(bytes)
	await expect(previewMedia(db, { ...left, type: 'video' })).rejects.toMatchObject({ status: 404 })
	await expect(previewMedia(db, { ...left, original: '../file' })).rejects.toMatchObject({ status: 404 })
	db.close()
})
it('rejects EXIF values which cannot be represented in the published file', async () => {
	dir()
	const db = connect(':memory:')
	const image = await upload(db, readFileSync('public/art/ridge.webp'))
	expect(mediaSchema.safeParse({ ...image, exif: { ...image.exif, exposure: String(1 / 60) } }).success).toBe(true)
	for (const fields of [
		{ iso: '65536' },
		{ iso: '0' },
		{ exposure: '1/0' },
		{ aperture: 'f/2' },
		{ taken: '2025-02-30T15:00' },
		{ exposure: '1/250/2' }
	]) {
		expect(mediaSchema.safeParse({ ...image, exif: { ...image.exif, ...fields } }).success).toBe(false)
	}
	db.close()
})
it('transcodes and edits a short video, supports range requests', async () => {
	const root = dir()
	const db = connect(':memory:')
	const path = join(root, 'test.mp4')
	const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg'
	execFileSync(ffmpeg, [
		'-v',
		'error',
		'-f',
		'lavfi',
		'-i',
		'color=blue:size=240x160:duration=0.2,drawbox=x=0:y=0:w=120:h=160:color=red:t=fill',
		'-c:v',
		'libx264',
		path
	])
	const input = await upload(db, readFileSync(path))
	const edit = { ...input.edit, rotation: 90 as const, filter: 'warm' as const, crop: '1:1' as const, y: 0 }
	const preview = await previewMedia(db, { ...input, edit })
	expect(await sharp(preview).metadata()).toMatchObject({ format: 'jpeg', width: 160, height: 160 })
	const output = await editMedia(db, { ...input, edit })
	const still = execFileSync(ffmpeg, [
		'-v',
		'error',
		'-i',
		join(root, output.src),
		'-frames:v',
		'1',
		'-c:v',
		'png',
		'-f',
		'image2pipe',
		'-'
	])
	expect(await sharp(still).metadata()).toMatchObject({ width: 160, height: 160 })
	for (const frame of [preview, still]) {
		const stats = await sharp(frame).stats()
		expect(stats.channels[0].mean).toBeGreaterThan(stats.channels[2].mean + 60)
	}
	const other = await sharp(await previewMedia(db, { ...input, edit: { ...edit, y: 100 } })).stats()
	expect(other.channels[2].mean).toBeGreaterThan(other.channels[0].mean + 60)
	expect(input).toMatchObject({ width: 240, height: 160 })
	expect(output).toMatchObject({ width: 160, height: 160 })
	db.close()
}, 20000)
it('uses the display rotation of a phone video before manual rotation', async () => {
	dir()
	const db = connect(':memory:')
	const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg'
	const mp4 = ['-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1']
	const source = execFileSync(ffmpeg, [
		'-v',
		'error',
		'-f',
		'lavfi',
		'-i',
		'color=red:size=240x160:duration=0.1',
		'-c:v',
		'libx264',
		...mp4
	])
	const phone = execFileSync(ffmpeg, ['-v', 'error', '-display_rotation', '90', '-i', 'pipe:0', '-c', 'copy', ...mp4], {
		input: source
	})
	const input = await upload(db, phone)
	expect(input).toMatchObject({ width: 160, height: 240 })
	const landscape = { ...input, edit: { ...input.edit, rotation: 90 as const } }
	expect(await sharp(await previewMedia(db, landscape)).metadata()).toMatchObject({ width: 240, height: 160 })
	expect(await editMedia(db, landscape)).toMatchObject({ width: 240, height: 160 })
	db.close()
}, 20000)
it('normalizes non-square pixels before video rotation and cropping in both outputs', async () => {
	const root = dir()
	const db = connect(':memory:')
	const path = join(root, 'wide.mp4')
	execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', [
		'-v',
		'error',
		'-f',
		'lavfi',
		'-i',
		'color=green:size=240x160:duration=0.2',
		'-vf',
		'setsar=2/1',
		'-c:v',
		'libx264',
		path
	])
	const input = await upload(db, readFileSync(path))
	expect(input.width! / input.height!).toBe(3)
	const edited = { ...input, edit: { ...input.edit, rotation: 90 as const, crop: '1:1' as const } }
	const preview = await sharp(await previewMedia(db, edited)).metadata()
	const output = await editMedia(db, edited)
	expect(preview.width).toBe(preview.height)
	expect(output.width).toBe(output.height)
	db.close()
}, 20000)
it('refreshes stale public snapshots and rejects late writes after withdrawal', async () => {
	vi.useFakeTimers()
	const html = (s: string) => new Response(s, { headers: { 'content-type': 'text/html' } })
	const populate = async () => html('A')
	await cached('/', populate)
	expect((await cached('/', populate)).headers.get('X-Page-Cache')).toBe('HIT')
	vi.advanceTimersByTime(61000)
	let release!: (response: Response) => void
	const pending = new Promise<Response>((resolve) => {
		release = resolve
	})
	expect((await cached('/', () => pending)).headers.get('X-Page-Cache')).toBe('STALE')
	invalidate()
	release(html('old'))
	await vi.runAllTimersAsync()
	expect(await (await cached('/', async () => html('new'))).text()).toBe('new')
})
it('checks AI responses using the same MDX policy', async () => {
	vi.stubEnv('AI_BASE_URL', 'https://translation.example/v1')
	vi.stubEnv('AI_MODEL', 'test')
	vi.stubEnv('AI_API_KEY', 'unit-test-only')
	const item = { ...empty('posts'), title: '你好', slug: 'hello', body: '## 你好' }
	for (const body of ['## Hello', '{run()}']) {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				Response.json({ choices: [{ message: { content: JSON.stringify({ ...item, title: 'Hello', body }) } }] })
			)
		)
		if (body.startsWith('#')) expect(await translate(item)).toMatchObject({ title: 'Hello', body })
		else await expect(translate(item)).rejects.toThrow()
	}
})
it('rolls back the content if writing its import marker fails', () => {
	const db = connect(':memory:')
	db.exec("CREATE TRIGGER interrupted BEFORE INSERT ON imports BEGIN SELECT RAISE(ABORT,'interrupted'); END;")
	expect(() => migrate(db)).toThrow('interrupted')
	expect(adminList(db)).toHaveLength(0)
	db.exec('DROP TRIGGER interrupted')
	migrate(db)
	expect(adminList(db)).toHaveLength(13)
	db.close()
})
