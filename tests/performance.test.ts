import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { compare, detailRoutes, isReport, options, type Report, summarize, validSitemap } from '../scripts/perf-data.ts'

const site = 'https://blog.example'
describe('regional performance probes', () => {
	it('samples one public detail per section and language independent of sitemap order', () => {
		const urls = [
			'/posts/z',
			'/posts/a',
			'/en/posts/a',
			'/visions/winter',
			'/things/work',
			'/console',
			'/posts',
			'/posts/escape?q=1',
			'/posts/test#bad',
			'/zh/things/a',
			'/en/visions/one/two'
		].map((path) => site + path)
		urls.push(
			'https://other.example/en/things/b',
			'https://blog.example@bad.example/posts/1',
			'https://a@blog.example/en/things/auth',
			'not a url'
		)
		const xml = () => urls.map((url) => `<url><loc>${url}</loc></url>`).join('')
		const expected = ['/en/posts/a', '/posts/a', '/things/work', '/visions/winter']
		expect(detailRoutes(xml(), site)).toEqual(expected)
		urls.reverse()
		expect(detailRoutes(xml(), site)).toEqual(expected)
	})
	it('keeps regional targets explicit and limits sampling to public paths', () => {
		const remote = { PROBE_REGION: 'cn-mainland', PROBE_LOCATION: 'Shanghai', PERF_URL: site, PROBE_BATCH: 'run-42' }
		const plan = options(remote)
		expect(plan.profiles.map((p) => p.latency)).toEqual([0, 0])
		expect(plan.profiles.map((p) => p.width)).toEqual([390, 1440])
		expect(plan.discover).toBe(true)
		expect(plan.verifySite).toBe(true)
		expect(plan.routes).toEqual([
			'/',
			'/en',
			'/posts',
			'/en/posts',
			'/visions',
			'/en/visions',
			'/things',
			'/en/things',
			'/about',
			'/en/about'
		])
		expect(options({ PERF_DISCOVER: '1' }).routes).toEqual(plan.routes)
		const map = `<urlset>${plan.routes.map((path) => `<url><loc>${site}${path}</loc></url>`).join('')}</urlset>`
		expect(validSitemap(map, site)).toBe(true)
		expect(validSitemap(map.replace('/en/about', '/bad'), site)).toBe(false)
		for (const change of [
			{ PROBE_BATCH: '' },
			{ PROBE_BATCH: 'not/a/batch' },
			{ PERF_ROUTES: '/en' },
			{ PERF_URL: 'http://blog.example' },
			{ PERF_URL: `${site}?token=abc` },
			{ PROBE_LOCATION: '' },
			{ PROBE_REGION: '../outside' },
			{ PERF_ROUTES: '//example.org/' },
			{ PERF_ROUTES: '/api/track' },
			{ SAMPLES: '0' },
			{ SAMPLES: 'NaN' }
		])
			expect(() => options({ ...remote, ...change })).toThrow()
	})
	const sample = (region: string): Report => ({
		region,
		location: region === 'cn-mainland' ? 'Shanghai' : 'Seattle',
		browser: '123',
		base: site,
		maxLcp: 5000,
		batch: 'run-42',
		date: '2026-12-20T00:00:00.000Z',
		finished: '2026-12-20T00:02:00.000Z',
		startRelease: 'a'.repeat(64),
		endRelease: 'a'.repeat(64),
		profiles: [{ name: 'desktop', width: 1440, height: 900, latency: 0, mbps: 0 }],
		routes: ['/en/posts'],
		samples: 3,
		errors: [],
		runs: ['cold', 'warm'].flatMap((cache) =>
			[300, 100, 200].map((lcp, index) => ({
				route: '/en/posts',
				profile: 'desktop',
				release: 'a'.repeat(64),
				cache,
				index,
				status: 200,
				canonical: true,
				language: true,
				lcp,
				ttfb: 50,
				fcp: 90,
				cls: 0,
				editor: false,
				errors: [],
				violations: []
			}))
		)
	})
	const complete = (region: string): Report => {
		const base = sample(region)
		const { routes, profiles } = options({
			PROBE_REGION: region,
			PROBE_LOCATION: base.location,
			PROBE_BATCH: base.batch,
			PERF_URL: site
		})
		return {
			...base,
			routes,
			profiles,
			runs: profiles.flatMap((p) =>
				routes.flatMap((route) => base.runs.map((run) => ({ ...run, route, profile: p.name })))
			)
		}
	}
	it('requires complete regional plans and the selected batch, even with two identical partial reports', () => {
		const cn = complete('cn-mainland')
		const en = complete('en-overseas')
		expect(compare([sample(cn.region), sample(en.region)]).ok).toBe(false)
		expect(compare([cn, en], 'run-43').ok).toBe(false)
		expect(compare([cn, { ...en, location: cn.location }]).ok).toBe(false)
		expect(compare([cn, { ...en, batch: 'older' }]).ok).toBe(false)
		for (const diff of [
			{ browser: '' },
			{ location: '  ' },
			{ finished: undefined },
			{ finished: '2026-01-01T00:00:00.000Z' },
			{ base: 'http://example.org' },
			{ profiles: cn.profiles.slice(0, 1) },
			{ routes: cn.routes.slice(0, -1) },
			{ routes: [...cn.routes, cn.routes[0]] },
			{ profiles: cn.profiles.map((p) => ({ ...p, height: 1 })) },
			{ startRelease: 'b'.repeat(64) },
			{ endRelease: undefined }
		])
			expect(
				compare([
					{ ...cn, ...diff },
					{ ...en, ...diff }
				]).ok
			).toBe(false)
		expect(compare([cn, en], 'run-42').ok).toBe(true)
	})
	it('rejects impossible page identities, invalid timing and undeclared budget violations', () => {
		const cn = complete('cn-mainland')
		for (const change of [
			{ status: 404 },
			{ canonical: false },
			{ language: false },
			{ ttfb: -1 },
			{ fcp: 0 },
			{ cls: -1 },
			{ lcp: 5001 },
			{ cls: 0.2 },
			{ editor: true }
		]) {
			const en = complete('en-overseas')
			Object.assign(en.runs[0], change)
			expect(compare([cn, en]).ok).toBe(false)
		}
	})
	it('rejects a previous pair of otherwise complete artifacts at the command line', () => {
		const cwd = mkdtempSync(join(tmpdir(), 'forkpath-regional-'))
		try {
			const output = join(cwd, 'artifacts')
			mkdirSync(output)
			for (const region of ['cn-mainland', 'en-overseas'])
				writeFileSync(join(output, `perf-${region}.json`), JSON.stringify(complete(region)))
			const run = (batch: string) =>
				spawnSync(process.execPath, [resolve('scripts/perf-report.ts')], {
					cwd,
					env: { ...process.env, PROBE_BATCH: batch },
					timeout: 8000
				})
			const markdown = () => readFileSync(join(output, 'regional.md'), 'utf8')
			expect(run('run-42').status).toBe(0)
			expect(markdown()).toContain('海外减大陆')
			expect(run('run-43').status).toBe(1)
			expect(markdown()).toContain('不属于当前运行')
			expect(markdown()).not.toContain('海外减大陆')
		} finally {
			rmSync(cwd, { recursive: true, force: true })
		}
	}, 20000)
	it('excludes duplicate and out-of-range indexes from medians and failure rates', () => {
		const cn = sample('cn-mainland')
		cn.runs.push({ ...cn.runs[0], lcp: 10000 }, { ...cn.runs[0], index: 8, lcp: 10000 })
		expect(summarize(cn)[0]).toMatchObject({ complete: false, missing: 1, passed: 2, median: 150, max: 200 })
		expect(compare([cn]).markdown).not.toMatch(/-\d+\.\d%/)
	})
	it('preserves missing samples and failures, including slow successful measurements', () => {
		const report = sample('cn-mainland')
		report.runs[0].violations.push('LCP')
		report.runs[2].errors.push('TimeoutError')
		report.runs.splice(5, 1)
		expect(summarize(report)).toMatchObject([
			{ locale: 'en', cache: 'cold', planned: 3, measured: 2, passed: 1, missing: 0, median: 200, max: 300 },
			{ locale: 'en', cache: 'warm', planned: 3, measured: 2, passed: 2, missing: 1, median: 200, max: 300 }
		])
		report.runs = []
		expect(summarize(report)[0].median).toBeNull()
		expect(compare([report])).toMatchObject({ ok: false })
	})
	it('does not compare mismatched regions, routes or browser versions or silently pass a partial run', () => {
		const cn = complete('cn-mainland')
		const en = complete('en-overseas')
		for (const reports of [
			[cn],
			[cn, cn],
			[cn, { ...en, routes: ['/'] }],
			[cn, { ...en, browser: '124' }],
			[cn, { ...en, runs: [] }],
			[cn, { ...en, errors: ['sitemap'] }]
		]) {
			expect(compare(reports).ok).toBe(false)
		}
		en.runs[2].lcp = 500
		const output = compare([cn, en])
		expect(output.ok).toBe(true)
		expect(output.markdown).toContain('/en/posts')
		expect(output.markdown).toContain('+100')
	})

	it('ignores malformed artifacts and keeps the other region visible', () => {
		const cn = sample('cn-mainland')
		const foreign = sample('en-overseas')
		for (const malformed of [
			null,
			{ region: 'en-overseas' },
			{ ...foreign, profiles: null },
			{ ...foreign, runs: [null] },
			{ ...foreign, runs: [{ ...foreign.runs[0], errors: null }] },
			{ ...foreign, samples: 0 },
			{ ...foreign, routes: ['/console'] }
		]) {
			const parsed = [cn, malformed].filter(isReport)
			expect(parsed).toEqual([cn])
			const result = compare(parsed)
			expect(result.ok).toBe(false)
			expect(result.markdown).toContain('cn-mainland')
		}
	})
	it('rejects an absent deployment identifier or an in-progress rollout', () => {
		const cn = complete('cn-mainland')
		const en = complete('en-overseas')
		for (const release of [undefined, 'b'.repeat(64)]) {
			en.runs[1].release = release
			const report = compare([cn, en])
			expect(report.ok).toBe(false)
			expect(report.markdown).toContain('发布版本')
			expect(report.markdown).not.toContain('海外减大陆')
		}
	})
})
