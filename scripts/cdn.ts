import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { bucket } from '../src/server/media'
import { objectKey, staticMime } from './static-assets.ts'

const args = process.argv.slice(2)
if (args.some((arg) => !['--homepage', '--dry-run'].includes(arg)))
	throw Error('Usage: pnpm cdn:sync [--homepage] [--dry-run]')
const scope = args.includes('--homepage') ? 'homepage' : 'release'
const client = args.includes('--dry-run') ? undefined : bucket()
let count = 0
let bytes = 0
for (const file of (await readdir('dist/client', { recursive: true })).sort()) {
	const mime = staticMime(file, scope)
	if (!mime) continue
	const body = await readFile(join('dist/client', file))
	await client?.put(objectKey(file, body), body, {
		mime,
		headers: {
			'Cache-Control': 'public,max-age=31536000,immutable'
		}
	})
	count++
	bytes += body.byteLength
	console.log(client ? 'Synced' : 'Would sync', file)
}
console.log(scope, count, 'files,', bytes, 'bytes')
