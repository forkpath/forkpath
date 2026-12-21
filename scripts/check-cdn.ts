import { readdir, readFile } from 'node:fs/promises'
import { validateAsset, validateVideo } from './probe-assets.ts'
import { objectKey } from './static-assets.ts'

const { SITE_URL: site, CDN_URL: cdn, CDN_VIDEO_PATH: video } = process.env
if (
	!site ||
	!cdn ||
	![site, cdn].every((url) => /^https:\/\/[a-z0-9.-]+$/i.test(url) && URL.canParse(url) && new URL(url).origin === url)
)
	throw Error('Set HTTPS origins for SITE_URL and CDN_URL')
if (video && !/^\/media\/[a-f0-9-]{36}\.mp4$/.test(video)) throw Error('Use the public /media/<id>.mp4 path only')
const files = (await readdir('dist/client/assets')).sort()
const checks = [
	{ label: 'Noto Sans SC', file: files.find((f) => /^noto-sans-sc-\d+-.*\.woff2$/.test(f)), mime: 'font/woff2' },
	{
		label: 'IBM Plex Mono',
		file: files.find((f) => /^ibm-plex-mono-latin-400-.*\.woff2$/.test(f)),
		mime: 'font/woff2'
	},
	{
		label: 'IBM Plex Mono fallback',
		file: files.find((f) => /^ibm-plex-mono-latin-400-.*\.woff$/.test(f)),
		mime: 'font/woff'
	},
	{ label: 'Cover', file: 'art/coast.webp', mime: 'image/webp' },
	{ label: 'Noto license', file: 'licenses/noto-sans-sc.txt', mime: 'text/plain' },
	{ label: 'IBM license', file: 'licenses/ibm-plex-mono.txt', mime: 'text/plain' }
]
// Check public objects only. No OSS authorization headers, redirects, uploads or private object probes.
for (const { label, file, mime } of checks) {
	if (!file) throw Error(`Build asset missing for ${label}`)
	const path = mime.startsWith('font/') ? `assets/${file}` : file
	const current = await readFile(`dist/client/${path}`)
	const response = await fetch(`${cdn}/${objectKey(path, current)}`, {
		headers: { Origin: site },
		redirect: 'error',
		signal: AbortSignal.timeout(15000)
	})
	try {
		await validateAsset(response, site, current, mime)
	} catch (error) {
		throw Error(`${label}: CDN validation failed (HTTP ${response.status})`, { cause: error })
	}
	console.log('OK', label)
}
if (video) {
	await validateVideo(
		await fetch(cdn + video, {
			headers: { Origin: site, Range: 'bytes=0-15' },
			redirect: 'error',
			signal: AbortSignal.timeout(15000)
		})
	)
	console.log('OK MP4 range')
} else console.log('Video skipped. Set CDN_VIDEO_PATH to a published MP4 path to check range requests.')
