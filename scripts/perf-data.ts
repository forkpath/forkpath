const detail = /^\/(?:en\/)?(?:posts|visions|things)\/[a-z0-9]+(?:-[a-z0-9]+)*$/
const overview = [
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
]
export const regions = ['cn-mainland', 'en-overseas']
const batchId = /^[a-zA-Z0-9_-]{1,100}$/
export function validRelease(value: unknown): value is string {
	return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
}
function validOrigin(base: string, remote: boolean) {
	return URL.canParse(base) && new URL(base).origin === base && (remote ? /^https:\/\// : /^https?:\/\//).test(base)
}
function viewports(remote: boolean) {
	return [
		{ name: 'mobile-viewport', width: 390, height: 844, latency: remote ? 0 : 110, mbps: remote ? 0 : 6 },
		{ name: 'desktop', width: 1440, height: 900, latency: remote ? 0 : 35, mbps: remote ? 0 : 25 }
	]
}

export function validSitemap(xml: string, base: string) {
	return xml.includes('<urlset') && overview.every((path) => xml.includes(`<loc>${base}${path}</loc>`))
}

// The site emits absolute, unescaped ASCII permalinks. Never follow arbitrary sitemap destinations.
export function detailRoutes(xml: string, base: string) {
	const found = new Map<string, string>()
	for (const [, raw] of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
		if (!URL.canParse(raw)) continue
		const { pathname } = new URL(raw)
		if (raw !== base + pathname || !detail.test(pathname)) continue
		const group = pathname.slice(0, pathname.lastIndexOf('/'))
		if (!found.has(group) || pathname < (found.get(group) ?? '')) found.set(group, pathname)
	}
	return [...found.values()].sort()
}

export function options(env: Record<string, string | undefined>) {
	const region = env.PROBE_REGION || 'local'
	const remote = region !== 'local'
	const location = remote ? env.PROBE_LOCATION?.trim() : 'local simulation'
	if (remote && (!regions.includes(region) || !location)) throw Error('Set a valid region and node location')
	const batch = remote ? env.PROBE_BATCH : undefined
	if (remote && !batchId.test(batch ?? ''))
		throw Error('Set PROBE_BATCH to the same run identifier on both regional nodes')
	const base = (env.PERF_URL || (remote ? '' : env.SITE_URL || 'http://localhost:3000')).replace(/\/$/, '')
	if (!validOrigin(base, remote))
		throw Error('Set a site origin without path or credentials. Regional probes require HTTPS.')
	const discover = remote || env.PERF_DISCOVER === '1'
	const routes = [...new Set(env.PERF_ROUTES?.split(',') || (discover ? overview : ['/', '/en']))]
	if (remote && !overview.every((path) => routes.includes(path)))
		throw Error('Regional probes require all ten overview routes')
	if (routes.some((path) => !overview.includes(path) && !detail.test(path))) throw Error('Expected public routes only')
	function integer(key: string, fallback: number, limit: number) {
		const value = Number(env[key] ?? fallback)
		if (!Number.isSafeInteger(value) || value < 1 || value > limit) throw Error(`Invalid ${key}`)
		return value
	}
	return {
		region,
		batch,
		location,
		base,
		routes,
		profiles: viewports(remote),
		samples: integer('SAMPLES', remote ? 5 : 3, 30),
		maxLcp: integer('MAX_LCP', 5000, 60000),
		discover,
		verifySite: remote || env.PERF_VERIFY_SITE === '1',
		timeout: integer('PERF_TIMEOUT_MS', 30000, 60000),
		budget: integer('PERF_BUDGET_SECONDS', 1500, 3600)
	}
}

type Run = {
	route: string
	profile: string
	cache: string
	index: number
	status?: number
	canonical?: boolean
	language?: boolean
	lcp?: number
	fcp?: number
	cls?: number
	editor?: boolean
	ttfb?: number
	release?: string
	errors: string[]
	violations: string[]
}
export type Report = {
	region: string
	location: string
	browser: string
	batch?: string
	date?: string
	finished?: string
	startRelease?: string
	endRelease?: string
	base: string
	profiles: ReturnType<typeof options>['profiles']
	routes: string[]
	samples: number
	errors: string[]
	runs: Run[]
	maxLcp: number
}
// Reports can come from separate runners. Reject a malformed file before comparing the usable region.
export function isReport(input: unknown): input is Report {
	if (!input || typeof input !== 'object') return false
	const r = input as Report
	const strings = (xs: unknown): xs is string[] => Array.isArray(xs) && xs.every((x) => typeof x === 'string')
	return (
		regions.includes(r.region) &&
		typeof r.location === 'string' &&
		typeof r.browser === 'string' &&
		typeof r.base === 'string' &&
		Number.isSafeInteger(r.maxLcp) &&
		r.maxLcp > 0 &&
		r.maxLcp <= 60000 &&
		Number.isInteger(r.samples) &&
		r.samples > 0 &&
		r.samples <= 30 &&
		strings(r.errors) &&
		strings(r.routes) &&
		r.routes.length > 0 &&
		r.routes.every((path) => overview.includes(path) || detail.test(path)) &&
		Array.isArray(r.profiles) &&
		r.profiles.length > 0 &&
		r.profiles.every(
			(p) =>
				p &&
				['desktop', 'mobile-viewport'].includes(p.name) &&
				Number.isFinite(p.width) &&
				Number.isFinite(p.height) &&
				p.latency === 0 &&
				p.mbps === 0
		) &&
		Array.isArray(r.runs) &&
		r.runs.every(
			(v) =>
				v &&
				r.routes.includes(v.route) &&
				r.profiles.some((p) => p.name === v.profile) &&
				['cold', 'warm'].includes(v.cache) &&
				Number.isInteger(v.index) &&
				strings(v.errors) &&
				strings(v.violations)
		)
	)
}

function median(values: number[]) {
	if (!values.length) return null
	const ordered = values.slice().sort((a, b) => a - b)
	const i = Math.floor(ordered.length / 2)
	return (ordered[i] + ordered[Math.floor((ordered.length - 1) / 2)]) / 2
}

function observed(r: Run, report: Report) {
	if (
		r.errors.length ||
		r.status !== 200 ||
		!Number.isFinite(r.ttfb) ||
		Number(r.ttfb) < 0 ||
		!Number.isFinite(r.lcp) ||
		Number(r.lcp) <= 0 ||
		!Number.isFinite(r.fcp) ||
		Number(r.fcp) <= 0 ||
		!Number.isFinite(r.cls) ||
		Number(r.cls) < 0 ||
		typeof r.editor !== 'boolean'
	)
		return false
	if (report.region === 'local' && !report.startRelease) return true
	return r.canonical === true && r.language === true && validRelease(r.release) && r.release === report.startRelease
}

export function summarize(report: Report) {
	const result = []
	for (const { name: profile } of report.profiles)
		for (const route of report.routes)
			for (const cache of ['cold', 'warm']) {
				const rows = report.runs.filter((r) => r.profile === profile && r.route === route && r.cache === cache)
				// Duplicate slots are ambiguous. Neither copy belongs in a median or a success count.
				const slots = new Map<number, Run | null>()
				for (const r of rows) {
					if (!Number.isInteger(r.index) || r.index < 0 || r.index >= report.samples) continue
					slots.set(r.index, slots.has(r.index) ? null : r)
				}
				const unique = [...slots.values()].filter((r): r is Run => r !== null)
				const valid = unique.filter((r) => observed(r, report))
				const lcps = valid.map((r) => Number(r.lcp))
				const passed = valid.filter(
					(r) => !r.violations.length && !r.editor && Number(r.cls) <= 0.1 && Number(r.lcp) <= report.maxLcp
				).length
				const locale = /^\/en(\/|$)/.test(route) ? 'en' : 'zh'
				const missing = report.samples - unique.length
				result.push({
					profile,
					route,
					locale,
					cache,
					planned: report.samples,
					missing,
					measured: valid.length,
					passed,
					complete: missing === 0 && rows.length === report.samples && valid.length === report.samples,
					median: median(lcps),
					max: lcps.length ? Math.max(...lcps) : null,
					ttfb: median(valid.map((r) => Number(r.ttfb)))
				})
			}
	return result
}

function completePlan(r: Report) {
	const expected = viewports(true)
	return (
		validOrigin(r.base, true) &&
		!!r.location.trim() &&
		!!r.browser.trim() &&
		r.routes.length === new Set(r.routes).size &&
		overview.every((route) => r.routes.includes(route)) &&
		r.profiles.length === expected.length &&
		expected.every((view) =>
			r.profiles.some(
				(p) => p.name === view.name && p.width === view.width && p.height === view.height && !p.latency && !p.mbps
			)
		)
	)
}

export function compare(reports: Report[], expectedBatch?: string) {
	const cn = reports.find((r) => r.region === regions[0])
	const en = reports.find((r) => r.region === regions[1])
	const lines = ['# 大陆与海外浏览器采样', '']
	const warnings: string[] = []
	if (!cn || !en || reports.length !== 2) warnings.push('缺少地区报告或地区重复')
	else {
		for (const key of ['base', 'profiles', 'browser', 'routes', 'samples', 'maxLcp', 'batch'] as const)
			if (JSON.stringify(cn[key]) !== JSON.stringify(en[key])) warnings.push(`两地配置不同 · ${key}`)
		if (cn.location.trim() === en.location.trim()) warnings.push('两地使用了相同的采样节点名称')
		const releases = new Set(
			reports.flatMap((r) => [r.startRelease, r.endRelease, ...r.runs.map((row) => row.release)])
		)
		const release = cn.startRelease
		if (releases.size !== 1 || !validRelease(release)) warnings.push('站点发布版本缺失或不一致')
		else lines.push(`站点发布版本 · ${release.slice(0, 16)}`, '')
		if (cn.batch === en.batch && typeof cn.batch === 'string' && batchId.test(cn.batch))
			lines.push(`采样批次 · ${cn.batch}`, '')
	}
	const rows = reports.flatMap((report) => {
		if (!completePlan(report)) warnings.push(`${report.region} 缺少完整的站点、节点、视口或双语入口信息`)
		if (
			typeof report.batch !== 'string' ||
			!batchId.test(report.batch) ||
			(expectedBatch !== undefined && report.batch !== expectedBatch)
		)
			warnings.push(`${report.region} 采样批次缺失或不属于当前运行`)
		if (
			typeof report.date !== 'string' ||
			typeof report.finished !== 'string' ||
			!(Date.parse(report.finished) >= Date.parse(report.date))
		)
			warnings.push(`${report.region} 采样时间不完整或无效`)
		const summary = summarize(report)
		if (!summary.length || report.errors.length) warnings.push(`${report.region} 采集异常`)
		if (summary.some((r) => !r.complete)) warnings.push(`${report.region} 存在缺测或加载失败`)
		if (summary.some((r) => r.passed < r.measured)) warnings.push(`${report.region} 存在超预算样本`)
		return summary.map((s) => ({ ...s, region: report.region }))
	})
	if (warnings.length) lines.push('**验收未通过**', '', ...warnings.map((s) => `- ${s}`), '')
	lines.push(
		'耗时单位为毫秒。中位和最大值包含超预算的有效测量。失败率按未通过预算或加载失败的次数除以可识别的执行次数。编号重复的样本按缺测处理，越界记录排除。',
		'',
		'|地区|视口|语言|路径|缓存|通过/计划|缺测|失败率|TTFB 中位|LCP 中位|LCP 最大|',
		'|---|---|---|---|---|---:|---:|---:|---:|---:|---:|'
	)
	for (const r of rows) {
		const n = r.planned - r.missing
		lines.push(
			'|' +
				[
					r.region,
					r.profile,
					r.locale,
					r.route,
					r.cache,
					`${r.passed}/${r.planned}`,
					r.missing,
					n ? `${((1 - r.passed / n) * 100).toFixed(1)}%` : '—',
					r.ttfb ?? '—',
					r.median ?? '—',
					r.max ?? '—'
				].join('|') +
				'|'
		)
	}
	if (!warnings.length) {
		lines.push(
			'',
			'## 海外相对大陆的 LCP 中位差值',
			'',
			'正值表示海外耗时更长，单位为毫秒。',
			'',
			'|视口|路径|缓存|海外减大陆|',
			'|---|---|---|---:|'
		)
		const overseas = rows.filter((r) => r.region === regions[1])
		rows
			.filter((r) => r.region === regions[0])
			.forEach((r, i) => {
				const delta = Number(overseas[i].median) - Number(r.median)
				lines.push(`|${[r.profile, r.route, r.cache, (delta > 0 ? '+' : '') + delta].join('|')}|`)
			})
	}
	return { ok: !warnings.length, markdown: `${lines.join('\n')}\n` }
}
