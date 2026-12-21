import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from '@playwright/test'
import { detailRoutes, options, summarize, validRelease, validSitemap } from './perf-data.ts'

const plan = options(process.env)
const { base, region, profiles, routes, samples, maxLcp, timeout } = plan
const deadline = Date.now() + plan.budget * 1000
const report = {
	...plan,
	date: new Date().toISOString(),
	browser: '',
	platform: process.platform,
	tracking: 'skip first party views, keep configured third-party scripts',
	errors: [],
	runs: []
}
const output = `artifacts/perf-${region}.json`
async function save() {
	report.summary = summarize(report)
	await writeFile(output, JSON.stringify(report, null, 2))
}

// Never write request paths, query strings, signed URLs or exception messages to probe artifacts.
function collectNetwork(cdp, run) {
	const ongoing = new Map()
	const seen = new Set()
	const fail = (id, code) => {
		const source = ongoing.get(id)
		if (!source || seen.has(id)) return
		seen.add(id)
		source.failures++
		run.errors.push(`${code} ${source.origin}`)
	}
	cdp.on('Network.requestWillBeSent', (e) => {
		if (!/^https?:/.test(e.request.url)) return
		const url = new URL(e.request.url)
		if (url.origin === base && url.pathname === '/api/track') run.errors.push('Unexpected analytics view')
		const origin = url.origin
		const kind = origin === base ? 'site' : /^\/(static|media)\//.test(url.pathname) ? 'asset' : 'other'
		let source = run.sources.find((s) => s.origin === origin)
		if (!source) {
			source = { origin, kind, requests: 0, bytes: 0, failures: 0 }
			run.sources.push(source)
		}
		source.requests++
		ongoing.set(e.requestId, source)
	})
	cdp.on('Network.loadingFinished', (e) => {
		const source = ongoing.get(e.requestId)
		if (source) source.bytes += e.encodedDataLength
		run.bytes += e.encodedDataLength
	})
	cdp.on('Network.responseReceived', (e) => {
		if (e.response.status >= 400) fail(e.requestId, `HTTP ${e.response.status}`)
	})
	cdp.on('Network.loadingFailed', (e) => fail(e.requestId, 'Request failed'))
}

function observe() {
	Object.defineProperty(window, '__forkpathProbe', { value: true })
	window.vitals = { cls: 0, lcp: 0 }
	new PerformanceObserver((list) => {
		for (const e of list.getEntries()) window.vitals.lcp = e.startTime
	}).observe({ type: 'largest-contentful-paint', buffered: true })
	new PerformanceObserver((list) => {
		for (const e of list.getEntries()) if (!e.hadRecentInput) window.vitals.cls += e.value
	}).observe({ type: 'layout-shift', buffered: true })
}

function measure({ expectedURL, expectedLang }) {
	const nav = performance.getEntriesByType('navigation')[0]
	const assets = performance.getEntriesByType('resource')
	const links = document.head.querySelectorAll('link[rel~="canonical"]')
	return {
		canonical: links.length === 1 && links[0].getAttribute('href') === expectedURL,
		language: document.documentElement.lang === expectedLang,
		ttfb: Math.round(nav.responseStart),
		fcp: Math.round(performance.getEntriesByName('first-contentful-paint')[0]?.startTime || 0),
		lcp: Math.round(window.vitals.lcp),
		cls: Number(window.vitals.cls.toFixed(4)),
		requests: assets.length,
		fonts: assets.filter((a) => /\.woff2?(?:[?#]|$)/.test(a.name)).length,
		editor: assets.some((a) => a.name.includes('/Writer-'))
	}
}

async function navigate(context, profile, route, cache, index) {
	const run = { route, profile: profile.name, cache, index, bytes: 0, sources: [], errors: [], violations: [] }
	let page
	try {
		// Use a new CDP session for every visit. The pair shares only its browser context and cache.
		page = await context.newPage()
		const cdp = await context.newCDPSession(page)
		await cdp.send('Network.enable')
		if (profile.mbps)
			await cdp.send('Network.emulateNetworkConditions', {
				offline: false,
				latency: profile.latency,
				downloadThroughput: profile.mbps * 125000,
				uploadThroughput: 200000
			})
		collectNetwork(cdp, run)
		page.on('pageerror', () => run.errors.push('Page error'))
		await page.addInitScript(observe)
		const response = await page.goto(base + route, {
			waitUntil: 'load',
			timeout: Math.max(1, Math.min(timeout, deadline - Date.now()))
		})
		run.status = response?.status()
		run.ssr = response?.headers()['x-page-cache']
		const version = response?.headers()['x-forkpath-release']
		if (validRelease(version)) run.release = version
		if (plan.verifySite && run.release !== report.startRelease) run.errors.push('Release mismatch')
		// The load event can precede the browser's first composited frame, particularly on busy CI workers.
		await page.waitForFunction(() => document.fonts.status === 'loaded' && window.vitals.lcp > 0, null, {
			timeout: Math.min(8000, timeout)
		})
		await page.waitForTimeout(600)
		Object.assign(
			run,
			await page.evaluate(measure, {
				expectedURL: base + route,
				expectedLang: /^\/en(\/|$)/.test(route) ? 'en' : 'zh-CN'
			})
		)
		if (run.status !== 200 || page.url() !== base + route || response?.url() !== base + route)
			run.errors.push('Unexpected page or status')
		if (plan.verifySite && !run.canonical) run.errors.push('Canonical mismatch')
		if (plan.verifySite && !run.language) run.errors.push('Language mismatch')
		if (!run.lcp || !run.fcp) run.errors.push('Missing paint')
		if (run.editor) run.violations.push('Editor in public bundle')
		if (run.cls > 0.1) run.violations.push('CLS')
		if (run.lcp > maxLcp) run.violations.push('LCP')
	} catch (error) {
		run.errors.push(error.name === 'TimeoutError' ? 'Timeout' : 'Navigation failed')
	} finally {
		if (page) await page.close().catch(() => run.errors.push('Page cleanup'))
		report.runs.push(run)
		console.log(JSON.stringify(run))
	}
	return run.errors.length === 0
}

async function sample(browser) {
	for (const profile of profiles)
		for (const route of routes) {
			for (let index = 0; index < samples; index++) {
				if (Date.now() >= deadline) {
					report.errors.push('Time budget exhausted')
					return
				}
				let context
				try {
					context = await browser.newContext({ viewport: { width: profile.width, height: profile.height } })
					const cold = await navigate(context, profile, route, 'cold', index)
					// A failed cold visit cannot establish a comparable warm cache.
					if (cold && Date.now() < deadline) await navigate(context, profile, route, 'warm', index)
				} catch {
					report.errors.push(`Context failed ${profile.name} ${route} ${index}`)
					if (!browser.isConnected()) return
				} finally {
					if (context) await context.close().catch(() => report.errors.push('Context cleanup'))
				}
			}
			await save()
		}
}

// Health checks bypass document caches. A rollout between the first and last
// navigation must invalidate even matching cached HTML from the two regions.
async function liveRelease() {
	try {
		const response = await fetch(`${base}/healthz`, {
			redirect: 'error',
			cache: 'no-store',
			signal: AbortSignal.timeout(Math.min(timeout, 15000))
		})
		const release = response.headers.get('x-forkpath-release')
		if (response.status === 200 && validRelease(release) && (await response.json())?.ok === true) return release
	} catch {
		// Keep exception text and potentially sensitive network details out of artifacts.
	}
	report.errors.push('Missing or invalid health response or release')
}

async function collect() {
	if (plan.verifySite) {
		report.startRelease = await liveRelease()
		if (!report.startRelease) return
	}
	if (plan.discover) {
		try {
			const result = await fetch(`${base}/sitemap.xml`, {
				redirect: 'error',
				signal: AbortSignal.timeout(Math.min(timeout, 15000))
			})
			const xml = await result.text()
			if (result.status !== 200 || !validSitemap(xml, base)) throw Error('Invalid sitemap')
			if (plan.verifySite && result.headers.get('x-forkpath-release') !== report.startRelease)
				report.errors.push('Sitemap release mismatch')
			for (const path of detailRoutes(xml, base)) if (!routes.includes(path)) routes.push(path)
		} catch {
			report.errors.push('Sitemap unavailable or invalid')
		}
	}
	const browser = await chromium.launch({ channel: process.env.PW_CHANNEL })
	try {
		report.browser = browser.version()
		await sample(browser)
	} finally {
		await browser.close().catch(() => report.errors.push('Browser cleanup'))
	}
}

await mkdir('artifacts', { recursive: true })
try {
	await collect()
} catch {
	report.errors.push(report.browser ? 'Sampling interrupted' : 'Browser launch failed')
} finally {
	if (report.startRelease) {
		report.endRelease = await liveRelease()
		if (report.endRelease !== report.startRelease) report.errors.push('Release changed during probe')
	}
	report.finished = new Date().toISOString()
	await save()
	if (report.errors.length || report.summary.some((r) => !r.complete || r.passed !== samples)) {
		console.error('Probe failed', report.errors, 'See', output)
		process.exitCode = 1
	}
}
