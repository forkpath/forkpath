import { expect, test } from '@playwright/test'
import { type Action, type Entry, empty, type Item } from '../../src/shared/models'

test('contents links jump to the correct duplicate heading and recommendations respect live revisions', async ({
	page,
	browser,
	request,
	baseURL
}) => {
	const headers = { origin: baseURL! }
	expect((await request.post('/api/login', { headers, data: { password: 'local-e2e-password' } })).ok()).toBe(true)
	const live = new Map<string, Entry>()
	async function save(item: Item, action: Action) {
		const response = await request.post('/api/save', { headers, data: { item, action } })
		expect(response.status()).toBe(200)
		const entry: Entry = await response.json()
		if (entry.live) live.set(entry.id, entry)
		else live.delete(entry.id)
		return entry
	}
	const article = (slug: string, title: string): Item => ({
		...empty('posts'),
		slug,
		title,
		tags: ['reader-fixture'],
		body: '测试正文。'
	})
	const path = '/posts/reader-chapters'
	const published = '/posts/reader-related'
	const offline = await browser.newContext({
		javaScriptEnabled: false,
		baseURL,
		viewport: { width: 1440, height: 900 }
	})
	try {
		const first = await save(article('reader-related', '公开的关联文章'), 'publish')
		const next = await save({ ...first, title: '改写中的标题', tags: [] }, 'draft')
		await save(article('reader-private', '从未发布的推荐'), 'draft')
		await save({ ...article('reader-english', 'English only'), locale: 'en' }, 'publish')
		const paragraphs = Array.from({ length: 22 }, (_, i) => `第 ${i + 1} 段，测试章节导航。`).join('\n\n')
		await save(
			{
				...article('reader-chapters', '读者导航'),
				body: `## 笔记\n\n${paragraphs}\n\n### 笔记\n\n第二节的内容。\n\n${paragraphs}`
			},
			'publish'
		)
		// The complete reading experience must remain in the initial HTML without hydration.
		const desktop = await offline.newPage()
		await page.setViewportSize({ width: 390, height: 844 })
		for (const reader of [desktop, page]) {
			await reader.goto(path)
			const links = reader.locator('.toc a')
			await expect(links).toHaveText(['笔记', '笔记'])
			const heading = reader.locator('.prose h3')
			await expect(heading).not.toBeInViewport()
			await links.nth(1).click()
			await expect(reader).toHaveURL(`${path}#user-content-section-2`)
			await expect(heading).toBeInViewport()
			const related = reader.locator('.reading .cards a')
			await expect(related.first()).toHaveAttribute('href', published)
			await expect(related.first()).toContainText('公开的关联文章')
			const targets = await related.evaluateAll((nodes) => nodes.map((n) => n.getAttribute('href')))
			expect(targets).toHaveLength(3)
			expect(targets.every((target) => target?.startsWith('/posts/'))).toBe(true)
			for (const excluded of [path, '/posts/reader-private', '/posts/reader-english'])
				expect(targets).not.toContain(excluded)
			await expect(reader.locator('.reading .cards')).not.toContainText('改写中的标题')
		}
		await save(next, 'withdraw')
		await desktop.reload()
		await expect(desktop.locator(`.reading .cards a[href="${published}"]`)).toHaveCount(0)
		await expect(desktop.locator('.reading .cards a')).toHaveCount(3)
		expect((await request.get(published)).status()).toBe(404)
	} finally {
		await offline.close()
		for (const entry of live.values()) await save(entry, 'withdraw')
		await request.post('/api/logout', { headers, data: {} })
	}
})

test('system theme reacts to OS changes and a manual override survives navigation to the console', async ({ page }) => {
	const root = page.locator('html')
	await page.emulateMedia({ colorScheme: 'dark' })
	await page.goto('/about')
	await expect(root).toHaveAttribute('data-theme', 'system')
	await expect(root).toHaveCSS('color-scheme', 'dark')
	await page.emulateMedia({ colorScheme: 'light' })
	await expect(root).toHaveCSS('color-scheme', 'light')
	await page.getByRole('button', { name: '主题 · 跟随系统' }).click()
	await page.getByRole('button', { name: '深色', exact: true }).click()
	await expect(root).toHaveCSS('color-scheme', 'dark')
	await page.goto('/console')
	await expect(root).toHaveCSS('color-scheme', 'dark')
	await page.getByRole('button', { name: '主题 · 深色' }).click()
	await page.getByRole('button', { name: '跟随系统', exact: true }).click()
	await expect(root).toHaveCSS('color-scheme', 'light')
	await page.goto('/en/about')
	await expect(page.getByRole('button', { name: 'Theme · System' })).toBeVisible()
	await page.emulateMedia({ colorScheme: 'dark' })
	await expect(root).toHaveCSS('color-scheme', 'dark')
})
