import { expect, type Page, test } from '@playwright/test'
import { type Entry, empty } from '../../src/shared/models'

// Inspect what a non-hydrating client receives from the production SSR server.
test.use({ javaScriptEnabled: false })

async function graph(page: Page, path: string) {
	const response = await page.goto(path, { waitUntil: 'domcontentloaded' })
	expect(response?.status()).toBe(200)
	return JSON.parse((await page.locator('head script[type="application/ld+json"]').textContent())!)
}
async function siteMap(page: Page) {
	const response = await page.request.get('/sitemap.xml')
	expect(response.headers()['cache-control']).toContain('must-revalidate')
	return page.evaluate(
		(body) => {
			const doc = new DOMParser().parseFromString(body, 'application/xml')
			if (doc.querySelector('parsererror')) throw new Error('Malformed sitemap')
			return Array.from(doc.getElementsByTagName('url'), (node) => ({
				url: node.getElementsByTagName('loc')[0].textContent,
				lastmod: node.getElementsByTagName('lastmod')[0]?.textContent,
				links: Array.from(node.getElementsByTagNameNS('http://www.w3.org/1999/xhtml', 'link'), (link) => {
					const lang = link.getAttribute('hreflang')
					const target = link.getAttribute('href')
					if (!lang || !target || link.getAttribute('rel') !== 'alternate') throw new Error('Malformed alternate link')
					return [lang, target]
				})
			}))
		},
		await response.text()
	)
}

test('serves canonical paginated results as HTML with real card URLs and an isolated ISR key', async ({
	page,
	baseURL
}) => {
	const index = await graph(page, '/posts')
	const next = await graph(page, '/posts?page=2')
	expect(next['@type']).toBe('CollectionPage')
	await expect(page).toHaveTitle(/第 2 页/)
	await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', `${baseURL}/posts?page=2`)
	await expect(page.locator('link[hreflang]')).toHaveCount(0)
	await expect(page.locator('a[aria-label="上一页"]')).toHaveAttribute('href', '/posts')
	const links = await page
		.locator('.cards article a')
		.evaluateAll((nodes) => nodes.map((a) => (a as HTMLAnchorElement).href))
	expect(next.mainEntity.itemListElement.map((entry: { url: string }) => entry.url)).toEqual(links)
	expect(index.mainEntity.itemListElement[0].url).not.toBe(links[0])
	expect((await page.request.get('/posts?page=2')).headers()['x-page-cache']).toBe('HIT')
	expect((await page.request.get('/posts?page=3')).status()).toBe(404)
	expect((await siteMap(page)).some((entry) => entry.url === `${baseURL}/posts?page=2` && !entry.links.length)).toBe(
		true
	)
	const filtered = await page.goto('/posts?q=TanStack')
	expect(filtered?.headers()['x-page-cache']).toBeUndefined()
	await expect(page.locator('meta[name=robots]')).toHaveAttribute('content', /noindex/)
	await expect(page.locator('link[hreflang]')).toHaveCount(0)
})
test('connects author profiles, media and project metadata to the public content', async ({ page, baseURL }) => {
	const identity = `${baseURL}/about#person`
	for (const prefix of ['', '/en']) {
		const about = await graph(page, `${prefix}/about`)
		expect(about.mainEntity).toMatchObject({ '@type': 'Person', '@id': identity })
		const gallery = await graph(page, `${prefix}/visions/blue-hour`)
		expect(gallery.author['@id']).toBe(identity)
		const img = page.locator('figure img').first()
		expect(gallery.hasPart[0]).toMatchObject({
			'@type': 'ImageObject',
			contentUrl: baseURL + String(await img.getAttribute('src')),
			width: Number(await img.getAttribute('width')),
			height: Number(await img.getAttribute('height'))
		})
		const thing = await graph(page, `${prefix}/things/rebuilding-forkpath`)
		expect(thing['@type']).toBe('CreativeWork')
		expect(thing.author['@id']).toBe(identity)
		expect(thing.headline).toBe(await page.locator('article h1').textContent())
	}
	const descriptions = new Set()
	for (const path of ['/', '/posts', '/visions', '/things', '/about']) {
		const g = await graph(page, path)
		descriptions.add(g.description)
	}
	expect(descriptions.size).toBe(5)
})
test('published revisions, translations, withdrawals and discovery documents agree without JavaScript', async ({
	page,
	request,
	baseURL
}) => {
	const send = async (op: string, data: object) => {
		const response = await request.post(`/api/${op}`, { headers: { origin: baseURL! }, data })
		expect(response.status(), op).toBe(200)
		return response.json()
	}
	await send('login', { password: 'local-e2e-password' })
	const save = (item: object, action: string): Promise<Entry> => send('save', { item, action })
	const entry = {
		...empty('posts'),
		slug: 'discovery-lifecycle',
		title: '开放 [索引] </script>',
		abstract: '摘要\n## 假标题 [测试](https://example.test)',
		tags: ['public-name'],
		body: '已发布的有效内容。'
	}
	const path = `/posts/${entry.slug}`
	const chinese = baseURL + path,
		english = `${baseURL}/en${path}`
	const zh = await save(entry, 'publish')
	const first = await graph(page, path)
	expect(first).toMatchObject({
		'@type': 'BlogPosting',
		headline: entry.title,
		url: chinese,
		author: { '@id': `${baseURL}/about#person` }
	})
	await expect(page.locator('link[hreflang]')).toHaveCount(0)
	const draft = await save({ ...zh, title: '未公开标题', tags: ['draft-name'] }, 'draft')
	const enDraft = await save({ ...entry, locale: 'en', title: 'Unpublished translation', tags: [] }, 'draft')
	expect((await page.request.get(path)).headers()['x-page-cache']).toBe('HIT')
	const originalMap = await siteMap(page)
	expect(originalMap.find((row) => row.url === chinese)).toMatchObject({ lastmod: first.dateModified, links: [] })
	expect(originalMap.some((row) => row.url === english)).toBe(false)
	const originalGuide = await page.request.get('/llms.txt')
	const text = await originalGuide.text()
	expect(text).toContain(chinese)
	for (const value of [
		'未公开标题',
		'Unpublished translation',
		english,
		'\n## 假标题',
		'[测试](https://example.test)',
		'</script>'
	])
		expect(text).not.toContain(value)
	const etag = originalGuide.headers().etag
	expect(etag).toBeTruthy()
	expect((await page.request.get('/llms.txt', { headers: { 'If-None-Match': etag } })).status()).toBe(304)
	await send('taxonomy', { type: 'tag', name: 'public-name', next: 'updated-name' })
	const renamed = await graph(page, path)
	expect(renamed.keywords).toContain('updated-name')
	expect(Date.parse(renamed.dateModified)).toBeGreaterThan(Date.parse(first.dateModified))
	expect((await siteMap(page)).find((row) => row.url === chinese)?.lastmod).toBe(renamed.dateModified)
	const en = await save(
		{ ...enDraft, title: 'English edition', abstract: '', body: 'The public text of this edition.' },
		'publish'
	)
	const guide = await page.request.get('/llms.txt', { headers: { 'if-none-match': etag } })
	expect(guide.status()).toBe(200)
	expect(await guide.text()).toContain(english)
	const links = [
		['zh-CN', chinese],
		['en', english],
		['x-default', chinese]
	]
	const map = await siteMap(page)
	for (const uri of [chinese, english]) {
		expect(map.find((row) => row.url === uri)?.links).toEqual(links)
		const g = await graph(page, uri)
		expect(g.url).toBe(uri)
		if (uri === english) expect(g.description).toContain('The public text')
		for (const [lang, target] of links)
			await expect(page.locator(`link[hreflang="${lang}"]`)).toHaveAttribute('href', target)
	}
	await save(en, 'withdraw')
	expect((await page.request.get(english)).status()).toBe(404)
	await graph(page, path)
	await expect(page.locator('link[hreflang]')).toHaveCount(0)
	const lastMap = await siteMap(page)
	expect(lastMap.find((row) => row.url === chinese)?.links).toEqual([])
	expect(lastMap.some((row) => row.url === english)).toBe(false)
	expect(await (await page.request.get('/llms.txt')).text()).not.toContain(english)
	const dashboard = await send('dashboard', {})
	const saved = dashboard.items.find((item: Entry) => item.id === draft.id)
	expect(saved.title).toBe('未公开标题')
	await save(saved, 'withdraw')
	expect((await page.request.get(chinese)).status()).toBe(404)
	expect(await (await page.request.get('/llms.txt')).text()).not.toContain(chinese)
	expect((await siteMap(page)).some((row) => row.url === chinese)).toBe(false)
})

test('every sitemap URL returns its own indexable SSR page and reciprocal language cluster', async ({
	page,
	baseURL
}) => {
	const map = await siteMap(page)
	const paths = new Map(map.map((row) => [row.url, row]))
	// Per language the demo has five main pages, a second page of posts, and 7 + 4 + 2 details.
	expect(map).toHaveLength(38)
	expect(paths.size).toBe(map.length)
	for (const row of map) {
		const uri = row.url!
		expect(new URL(uri).origin).toBe(baseURL)
		const response = await page.request.get(uri, { maxRedirects: 0 })
		expect(response.status(), uri).toBe(200)
		const actual = await page.evaluate(
			(body) => {
				const doc = new DOMParser().parseFromString(body, 'text/html')
				const ld = JSON.parse(doc.querySelector('script[type="application/ld+json"]')!.textContent!)
				return {
					canonical: Array.from(doc.querySelectorAll('link[rel=canonical]'), (link) => link.getAttribute('href')),
					heading: doc.querySelector('main h1')?.textContent,
					title: doc.title,
					lang: doc.documentElement.lang,
					robots: doc.querySelector('meta[name=robots]')?.getAttribute('content'),
					og: doc.querySelector('meta[property="og:url"]')?.getAttribute('content'),
					url: ld.url,
					modified: ld.dateModified,
					links: Array.from(doc.querySelectorAll('link[rel=alternate][hreflang]'), (link) => [
						link.getAttribute('hreflang'),
						link.getAttribute('href')
					])
				}
			},
			await response.text()
		)
		expect(actual.heading, uri).toBeTruthy()
		expect(actual.title, uri).toContain('Forkpath')
		expect(actual.robots, uri).toMatch(/^index,/)
		expect(actual.lang, uri).toBe(/^\/en(\/|$)/.test(new URL(uri).pathname) ? 'en' : 'zh-CN')
		expect(actual.canonical, uri).toEqual([uri])
		expect(actual.og, uri).toBe(uri)
		expect(actual.url, uri).toBe(uri)
		expect(actual.modified, uri).toBe(row.lastmod)
		expect(actual.links, uri).toEqual(row.links)
		for (const [, other] of row.links) expect(paths.get(other)?.links, uri).toEqual(row.links)
	}
})

test('unequal catalogues expose only real page numbers and retire a cached page after withdrawal', async ({
	page,
	request,
	baseURL
}) => {
	const headers = { origin: baseURL! }
	expect((await request.post('/api/login', { headers, data: { password: 'local-e2e-password' } })).ok()).toBe(true)
	const save = async (item: object, action: string): Promise<Entry> => {
		const result = await request.post('/api/save', { headers, data: { item, action } })
		expect(result.status()).toBe(200)
		return result.json()
	}
	const created: Entry[] = []
	const zh = '/things?page=2',
		en = '/en/things?page=2'
	try {
		for (let n = 0; n < 5; n++) {
			created.push(
				await save(
					{ ...empty('things'), title: `分页项目 ${n}`, slug: `index-sample-${n}`, body: '分页测试' },
					'publish'
				)
			)
		}
		const doc = await graph(page, zh)
		expect(doc.url).toBe(baseURL + zh)
		await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', baseURL + zh)
		await expect(page.locator('link[hreflang]')).toHaveCount(0)
		expect((await page.request.get(en)).status()).toBe(404)
		const map = await siteMap(page)
		expect(map.find((row) => row.url === baseURL + zh)?.links).toEqual([])
		expect(map.some((row) => row.url === baseURL + en)).toBe(false)
		expect((await page.request.get(zh)).headers()['x-page-cache']).toBe('HIT')
		await save(created.pop()!, 'withdraw')
		expect((await page.request.get(zh)).status()).toBe(404)
		expect((await siteMap(page)).some((row) => row.url === baseURL + zh)).toBe(false)
	} finally {
		for (const project of created) await save(project, 'withdraw')
	}
})
