import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { basename } from 'node:path'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { compress } from 'hono/compress'
import start from '../dist/server/server.js'

const app = new Hono()
app.use('*', compress({ encoding: 'gzip' }))
app.use(
	'*',
	serveStatic({
		root: './dist/client',
		onFound: (path, c) => {
			c.header('Cache-Control', path.includes('/assets/') ? 'public,max-age=31536000,immutable' : 'public,max-age=3600')
		}
	})
)
// A runner must observe the actual serving release, even during a symlink switch or rollback.
const directory = basename(realpathSync('.'))
const release = /^[a-f0-9]{40}-[0-9]+-[0-9]+$/.test(directory) ? directory : process.env.FORKPATH_RELEASE
const fingerprint = release ? createHash('sha256').update(release).digest('hex') : ''
app.all('*', async (c) => {
	const response = await start.fetch(c.req.raw)
	if (fingerprint) response.headers.set('X-Forkpath-Release', fingerprint)
	return response
})
const server = serve({
	fetch: app.fetch,
	hostname: process.env.HOST || '127.0.0.1',
	port: Number(process.env.PORT || 3000)
})
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => server.close(() => process.exit(0)))
