import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer, type RequestListener } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Report } from '../../scripts/perf-data'

test('only the synthetic visit is excluded from first-party views', async ({ page }) => {
	const views: string[] = []
	page.on('request', (request) => {
		if (new URL(request.url()).pathname === '/api/track') views.push(request.url())
	})
	await page.goto('/')
	await expect.poll(() => views.length).toBe(1)
	await page.addInitScript(() => {
		Object.defineProperty(window, '__forkpathProbe', { value: true })
	})
	await page.goto('/en')
	await page.getByRole('button', { name: 'Search', exact: true }).click()
	await expect(page.getByRole('dialog')).toBeVisible()
	expect(views).toHaveLength(1)
})

async function runProbe(handler: RequestListener, routes: string, verify = false) {
	const dir = await mkdtemp(join(tmpdir(), 'forkpath-probe-'))
	const server = createServer(handler)
	try {
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
		const address = server.address()
		if (!address || typeof address === 'string') throw Error('Missing test server port')
		const run = spawn(process.execPath, [resolve('scripts/perf.mjs')], {
			cwd: dir,
			stdio: 'ignore',
			env: {
				...process.env,
				PERF_URL: `http://127.0.0.1:${address.port}`,
				PERF_ROUTES: routes,
				PERF_VERIFY_SITE: verify ? '1' : '0',
				PERF_DISCOVER: '0',
				PROBE_REGION: 'local',
				SAMPLES: '1',
				PERF_TIMEOUT_MS: '3000',
				PERF_BUDGET_SECONDS: '65'
			}
		})
		const code = await new Promise<number | null>((resolve, reject) => {
			run.on('close', resolve)
			run.on('error', reject)
		})
		const result: Report = JSON.parse(await readFile(join(dir, 'artifacts/perf-local.json'), 'utf8'))
		return { code, result }
	} finally {
		server.closeAllConnections()
		server.close()
		await rm(dir, { recursive: true, force: true })
	}
}

test('an isolated timeout records missing warm samples and continues to the next page', async () => {
	test.setTimeout(90000)
	const { code, result } = await runProbe((req, res) => {
		if (req.url === '/posts') return
		res.writeHead(200, { 'Content-Type': 'text/html' })
		res.end('<!doctype html><h1>Timed navigation recovery</h1>')
	}, '/posts,/en')
	expect(code).toBe(1)
	expect(result.runs.filter((r) => r.errors.includes('Timeout'))).toHaveLength(2)
	expect(result.runs.filter((r) => r.route === '/en' && !r.errors.length)).toHaveLength(4)
	expect(result.runs.filter((r) => r.route === '/posts' && r.cache === 'warm')).toHaveLength(0)
})

test('a missing initial deployment fingerprint prevents browser traffic', async () => {
	const requests: string[] = []
	const { code, result } = await runProbe(
		(req, res) => {
			requests.push(req.url || '/')
			res.writeHead(200, { 'content-type': 'application/json' })
			res.end('{"ok":true}')
		},
		'/',
		true
	)
	expect(code).toBe(1)
	expect(requests).toEqual(['/healthz'])
	expect(result.runs).toEqual([])
	expect(result.errors).toContain('Missing or invalid health response or release')
})

test('rejects wrong page identity and a changing deployment while retaining valid probes', async () => {
	test.setTimeout(90000)
	let checks = 0
	const release = 'c'.repeat(64)
	const changed = 'd'.repeat(64)
	const { code, result } = await runProbe(
		(req, res) => {
			const path = req.url || '/'
			if (path === '/healthz') {
				res.writeHead(200, {
					'content-type': 'application/json',
					'x-forkpath-release': ++checks === 1 ? release : changed
				})
				return res.end('{"ok":true}')
			}
			if (path !== '/things') res.setHeader('x-forkpath-release', path === '/posts' ? changed : release)
			const canonical = `http://${req.headers.host}${path === '/about' ? '/' : path}`
			res.setHeader('content-type', 'text/html')
			res.end(
				`<!doctype html><html lang="${path === '/en' ? 'en' : 'zh-CN'}"><head><link rel="canonical" href="${canonical}"></head><body><h1>Check page</h1></body></html>`
			)
		},
		'/things,/posts,/about,/en/visions,/en',
		true
	)
	expect(code).toBe(1)
	expect(result.startRelease).toBe(release)
	expect(result.endRelease).toBe(changed)
	expect(result.errors).toContain('Release changed during probe')
	for (const [route, error] of [
		['/things', 'Release mismatch'],
		['/posts', 'Release mismatch'],
		['/about', 'Canonical mismatch'],
		['/en/visions', 'Language mismatch']
	]) {
		const affected = result.runs.filter((r) => r.route === route)
		expect(affected).toHaveLength(2)
		expect(affected.every((r) => r.cache === 'cold' && r.errors.includes(error))).toBe(true)
	}
	expect(result.runs.filter((r) => r.route === '/en' && !r.errors.length)).toHaveLength(4)
})
