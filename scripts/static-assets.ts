import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { extname, join, sep } from 'node:path'

const mediaTypes: Record<string, string> = {
	'.webp': 'image/webp',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.png': 'image/png',
	'.woff2': 'font/woff2',
	'.woff': 'font/woff',
	'.mp4': 'video/mp4',
	'.svg': 'image/svg+xml',
	'.ico': 'image/x-icon'
}

const homepageFont =
	/^assets\/(?:noto-sans-sc-(?:\d+|cyrillic|latin-ext|latin|vietnamese)-wght-normal-[\w-]+\.woff2|ibm-plex-mono-latin-(?:400|500|700)-normal-[\w-]+\.woff2?)$/
export function staticMime(file: string, scope: 'release' | 'homepage') {
	const path = file.split(sep).join('/')
	// A text extension alone is never sufficient for publishing a file.
	if (path === 'licenses/noto-sans-sc.txt' || path === 'licenses/ibm-plex-mono.txt') return 'text/plain'
	if (scope === 'homepage' && path !== 'art/coast.webp' && !homepageFont.test(path)) return
	return mediaTypes[extname(path)]
}

// Vite already fingerprints its generated files. Public files keep their names on disk,
// so the CDN needs immutable keys of its own to serve both sides of a rollback.
export function objectKey(file: string, bytes: Buffer) {
	const path = file.split(sep).join('/')
	if (path.startsWith('assets/')) return `static/${path}`
	const id = createHash('sha256').update(bytes).digest('hex').slice(0, 32)
	return `static/${id}/${path}`
}

export function publicManifest(directory = 'public') {
	const files: Record<string, string> = {}
	for (const file of readdirSync(directory, { recursive: true, encoding: 'utf8' }).sort()) {
		if (!staticMime(file, 'release')) continue
		files[`/${file.split(sep).join('/')}`] = objectKey(file, readFileSync(join(directory, file)))
	}
	return files
}
