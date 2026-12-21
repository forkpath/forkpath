import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { expect, type Page, test } from '@playwright/test'
import { empty } from '../../src/shared/models'

const origin = 'http://127.0.0.1:3187'
const release = `${'b'.repeat(40)}-2-1`
const password = 'local-e2e-password'
async function login(page: Page) {
	await page.goto('/console')
	await page.getByLabel('管理密码').fill(password)
	await page.getByRole('button', { name: '登录' }).click()
	await expect(page.getByRole('heading', { name: '概览' })).toBeVisible()
}
test('the release probe accepts the serving process and rejects a different release', async ({ request }) => {
	expect((await request.get('/healthz')).headers()['cache-control']).toBe('no-store')
	const probe = (id: string) =>
		spawnSync('bash', ['scripts/check-health.sh', origin, id], { encoding: 'utf8', timeout: 15000 })
	const current = probe(release)
	expect(current.status, current.stderr).toBe(0)
	const stale = probe(`${'b'.repeat(40)}-2-2`)
	expect(stale.status).toBe(1)
	expect(stale.stderr).toContain('expected Forkpath release')
})
test('public HTML, language alternates, discovery, restricted console and origin checks', async ({ request }) => {
	const url = '/posts/rebuilding-forkpath'
	const result = await request.get(url)
	expect(result.status()).toBe(200)
	expect(result.headers()['x-forkpath-release']).toBe(createHash('sha256').update(release).digest('hex'))
	const html = await result.text()
	expect(html).toContain('一篇文章从空白文档开始')
	expect(html).toContain('href="#user-content-section-1"')
	expect(html).toContain('application/ld+json')
	expect(html).toContain('hrefLang="en"')
	expect(html).not.toContain('Writer-')
	expect((await request.get(url)).headers()['x-page-cache']).toBe('HIT')
	expect((await request.get('/posts/missing')).status()).toBe(404)
	expect((await request.get('/tool/old', { maxRedirects: 0 })).status()).toBe(308)
	expect(await (await request.get('/sitemap.xml')).text()).toContain('/en/posts/rebuilding-forkpath')
	expect(await (await request.get('/llms.txt')).text()).toContain('重建个人博客')
	const consolePage = await request.get('/console')
	expect(consolePage.headers()['cache-control']).toContain('no-store')
	expect(await consolePage.text()).not.toContain('管理密码')
	for (const op of [
		'dashboard',
		'session',
		'content',
		'analytics',
		'save',
		'upload',
		'translate',
		'social',
		'taxonomy',
		'edit-media',
		'preview-media',
		'preview',
		'moderate'
	]) {
		expect((await request.post(`/api/${op}`, { headers: { origin }, data: {} })).status()).toBe(401)
	}
	expect(
		(await request.post('/api/login', { headers: { origin: 'https://other.example' }, data: { password } })).status()
	).toBe(403)
})
test('archive search, list preferences, pagination and language', async ({ page }) => {
	const errors: string[] = []
	page.on('pageerror', (error) => errors.push(error.message))
	await page.goto('/posts')
	await expect(page.locator('.cards article')).toHaveCount(6)
	await page.getByRole('button', { name: '列表视图' }).click()
	await page.getByRole('link', { name: '下一页' }).click()
	await expect(page.locator('.rows article')).toHaveCount(1)
	await page.getByRole('searchbox').or(page.locator('.filters input')).first().fill('写到一半')
	await page.locator('.filters button').click()
	await expect(page.locator('.cards article')).toHaveCount(1)
	await page.getByRole('link', { name: 'English' }).click()
	await expect(page.locator('html')).toHaveAttribute('lang', 'en')
	await expect(page.locator('.filters input')).toHaveValue('写到一半')
	expect(new URL(page.url()).searchParams.has('page')).toBe(false)
	await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', `${origin}/en/posts`)
	await page.getByRole('button', { name: /Theme/ }).click()
	await page.getByRole('button', { name: 'Dark', exact: true }).click()
	await page.reload()
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
	await page.goto('/visions')
	await page.getByLabel('全部类型').selectOption('photo')
	await expect(page.locator('.cards article')).toHaveCount(1)
	await page.getByLabel('全部年份').selectOption('2026')
	await page.getByRole('link', { name: 'English' }).click()
	await expect(page.getByLabel('All types')).toHaveValue('photo')
	await expect(page.getByLabel('All years')).toHaveValue('2026')
	await expect(page.locator('.cards article')).toHaveCount(1)
	expect(errors).toEqual([])
})
test('search suggestions clear on failure and full SSR results stay available', async ({ page }) => {
	// The shortcut listener is installed on hydration, before the first-party view effect.
	await page.addInitScript(() => Object.defineProperty(navigator, 'doNotTrack', { value: '0' }))
	await Promise.all([page.waitForResponse((response) => response.url().endsWith('/api/track')), page.goto('/')])
	await page.keyboard.press('Control+k')
	const dialog = page.getByRole('dialog')
	const input = dialog.getByRole('textbox')
	await input.fill('TypeScript')
	await expect(dialog.locator('a[href="/posts/rebuilding-forkpath"]')).toBeVisible()
	await page.route('**/api/list', (route) => route.fulfill({ status: 503, json: { error: 'Test interruption' } }), {
		times: 1
	})
	await input.fill('一支镜头')
	await expect(dialog.locator('a[href="/posts/rebuilding-forkpath"]')).toHaveCount(0)
	await expect(dialog.getByRole('status')).toContainText('暂时无法加载')
	await dialog.getByRole('link', { name: /查看搜索结果/ }).click()
	await expect(page.locator('.cards article')).toHaveCount(1)
	await expect(page.locator('.cards article')).toContainText('只带一支镜头出门')
})
test('console switches and remembers its interface and document language', async ({ page }) => {
	await page.goto('/console')
	await page.getByRole('button', { name: 'EN', exact: true }).click()
	await expect(page.locator('html')).toHaveAttribute('lang', 'en')
	await page.reload()
	await expect(page.getByLabel('Password')).toBeVisible()
	await expect(page.locator('html')).toHaveAttribute('lang', 'en')
	await page.getByRole('button', { name: '中', exact: true }).click()
	await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
})
test('mobile continuous scrolling and tablet / wide layouts', async ({ page }) => {
	for (const width of [1920, 820, 390]) {
		await page.setViewportSize({ width, height: 850 })
		await page.goto('/')
		expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true)
	}
	await page.getByLabel('菜单').click()
	await page.locator('nav').getByText('文章').click()
	await page.locator('.pagination').scrollIntoViewIfNeeded()
	await expect(page.locator('.cards article')).toHaveCount(7)
})
test('vote, quote, moderation, link management and logout', async ({ page }) => {
	await page.goto('/posts/rebuilding-forkpath')
	const like = page.getByRole('button', { name: '点赞' })
	await like.click()
	await expect(like).toHaveText('1')
	await page.getByRole('button', { name: '点踩' }).click()
	await expect(like).toHaveText('0')
	await page
		.locator('.prose p')
		.first()
		.evaluate((node) => window.getSelection()?.selectAllChildren(node))
	await page.getByRole('button', { name: '引用评论' }).click()
	await expect(page.locator('form blockquote')).toContainText('空白文档')
	await page.getByLabel('评论内容').fill('很有帮助')
	await page.getByLabel('昵称').fill('读者')
	await page.getByRole('button', { name: '提交评论' }).click()
	await expect(page.getByRole('status')).toContainText('已提交')
	await login(page)
	await page.locator('nav').getByText('评论').click()
	await page.getByRole('button', { name: '通过' }).click()
	await expect(page.getByText(/approved/)).toBeVisible()
	await page.locator('nav').getByText('社媒链接').click()
	await page.getByLabel('youtube').fill('https://youtube.com/@test')
	await page.getByText('保存链接').click()
	await expect(page.getByRole('status')).toHaveText('已保存')
	await page.getByLabel('退出登录').click()
	await expect(page.getByLabel('管理密码')).toBeVisible()
	await page.goto('/posts/rebuilding-forkpath')
	await expect(page.locator('.community article')).toContainText('很有帮助')
	await expect(page.locator('footer a[href*="youtube"]')).toHaveCount(1)
})
for (const [name, kind] of [
	['文章', 'posts'],
	['造物', 'things'],
	['影像', 'visions']
] as const) {
	test(`console lifecycle ${kind}`, async ({ page, request }) => {
		await login(page)
		await page.locator('nav').getByText(name, { exact: true }).click()
		await page.getByRole('button', { name: '新建' }).click()
		await page.getByLabel('标题', { exact: true }).fill(`测试${name}`)
		await page.getByLabel('固定链接').fill('ui-roundtrip')
		await page.getByLabel('摘要').fill('Test summary')
		if (kind === 'visions') {
			await page.getByLabel('分类', { exact: true }).fill('旅行')
			await page.locator('.drop input').setInputFiles('public/art/ridge.webp')
			await page.getByRole('combobox', { name: '裁切', exact: true }).selectOption('1:1')
			await page.getByLabel('旋转').selectOption('90')
			await page.getByLabel('滤镜').selectOption('mono')
			await page.getByLabel('说明', { exact: true }).fill('山峦')
			await page.locator('summary').click()
			await page.getByLabel('相机').fill('X100')
			await page.getByRole('button', { name: '保存草稿' }).click()
			await expect(page.getByRole('status').first()).toContainText('请先应用影像编辑')
			page.once('dialog', (dialog) => dialog.dismiss())
			await page.getByRole('button', { name: '返回' }).click()
			await expect(page.getByLabel('相机')).toHaveValue('X100')
			await page.getByRole('button', { name: '应用编辑' }).click()
			await expect(page.getByText('请先应用编辑，再保存合集')).toHaveCount(0)
		} else {
			const editor = page.locator('.writer [contenteditable=true]').first()
			await editor.click()
			await page.keyboard.insertText('编辑器往返正文')
			await expect(page.locator('.preview')).toContainText('编辑器往返正文')
		}
		await page.getByRole('button', { name: '保存草稿' }).click()
		await expect(page.getByRole('status').first()).toContainText('草稿已保存')
		const path = `/${kind}/ui-roundtrip`
		expect((await request.get(path)).status()).toBe(404)
		await page.getByRole('button', { name: '发布', exact: true }).click()
		await expect(page.getByRole('status').first()).toContainText('已发布')
		expect(await (await request.get(path)).text()).toContain(kind === 'visions' ? 'X100' : '编辑器往返正文')
		await page.getByLabel('标题', { exact: true }).fill(`未公开${name}`)
		await page.getByRole('button', { name: '保存草稿' }).click()
		await expect(page.getByRole('status').first()).toContainText('草稿已保存')
		expect(await (await request.get(path)).text()).not.toContain(`未公开${name}`)
		page.once('dialog', (d) => d.accept())
		await page.getByRole('button', { name: '撤回' }).click()
		await expect(page.getByRole('status').first()).toContainText('已撤回')
		expect((await request.get(path)).status()).toBe(404)
	})
}
test('publishing invalidates cached lists and preserves safe MDX on edit', async ({ page }) => {
	await login(page)
	const api = page.context().request
	const options = {
		headers: { origin },
		data: {
			item: {
				...empty('posts'),
				slug: 'mdx',
				title: '组件测试',
				body: '## 标题\n\n<Callout>**Important**</Callout>\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n~~~ts\nconst x = 1\n~~~',
				pinned: true
			},
			action: 'publish'
		}
	}
	await api.get('/posts')
	expect((await api.post('/api/save', options)).status()).toBe(200)
	expect(await (await api.get('/posts')).text()).toContain('组件测试')
	await page.reload()
	await page.locator('nav').getByText('文章').click()
	await page.getByText('组件测试').click()
	await expect(page.locator('.writer [contenteditable=true]').first()).toBeVisible()
	await expect(page.locator('.preview aside strong')).toHaveText('Important')
	await page.getByRole('button', { name: '发布', exact: true }).click()
	await expect(page.getByRole('status').first()).toContainText('已发布')
	const html = await (await api.get('/posts/mdx')).text()
	for (const mark of ['<aside>', '<table>', 'const x = 1']) expect(html).toContain(mark)
})
test('freezes writing during save and creates a private translation through the real API', async ({ page }) => {
	await login(page)
	await page.locator('nav').getByText('文章').click()
	await page.getByRole('button', { name: '新建' }).click()
	await page.getByLabel('标题', { exact: true }).fill('原稿标题')
	await page.getByLabel('固定链接').fill('translation')
	await page.locator('.writer [contenteditable=true]').first().click()
	await page.keyboard.insertText('原稿内容')
	await expect(page.locator('.preview')).toContainText('原稿内容')
	let release!: () => void
	const hold = new Promise<void>((r) => {
		release = r
	})
	await page.route(
		'**/api/save',
		async (route) => {
			await hold
			await route.continue()
		},
		{ times: 1 }
	)
	await page.getByRole('button', { name: '发布', exact: true }).click()
	await expect(page.locator('.writer')).toHaveAttribute('inert', '')
	await page.keyboard.type('not accepted')
	release()
	await expect(page.getByRole('status').first()).toContainText('已发布')
	await expect(page.locator('.preview')).not.toContainText('not accepted')
	const calls: string[] = []
	page.on('request', (request) => {
		const path = new URL(request.url()).pathname
		if (path === '/api/translate' || path === '/api/save') calls.push(path)
	})
	page.once('dialog', (dialog) => dialog.dismiss())
	await page.getByText('AI 英译').click()
	expect(calls).toEqual([])
	page.once('dialog', (dialog) => dialog.accept())
	const response = page.waitForResponse((r) => r.url().endsWith('/api/translate'))
	await page.getByText('AI 英译').click()
	const translated = await response
	expect(translated.status()).toBe(200)
	expect(translated.request().postDataJSON()).toEqual({ source: { id: expect.any(String), version: 1 }, target: null })
	await expect(page.getByRole('status').first()).toContainText('英文草稿已生成')
	expect(calls).toEqual(['/api/translate'])
	await expect(page.locator('.preview')).toContainText('Original text')
	await expect(page.locator('.writer [contenteditable=true]').first()).toContainText('Original text')
	const api = page.context().request
	expect((await api.get('/en/posts/translation')).status()).toBe(404)
	expect(await (await api.get('/posts/translation')).text()).toContain('原稿内容')
	await page.getByRole('button', { name: '发布', exact: true }).click()
	await expect(page.getByRole('status').first()).toContainText('已发布')
	expect(await (await api.get('/en/posts/translation')).text()).toContain('Original text')
	expect(await (await api.get('/posts/translation')).text()).toContain('hrefLang="en"')
})
test('translation rejects modified code and keeps both public versions intact', async ({ page }) => {
	await login(page)
	const api = page.context().request
	const save = async (locale: 'zh' | 'en', title: string, body: string) => {
		const result = await api.post('/api/save', {
			headers: { origin },
			data: { action: 'publish', item: { ...empty('things', locale), title, body, slug: 'translation-guard' } }
		})
		expect(result.status()).toBe(200)
		return result.json()
	}
	const source = await save('zh', '保护项目代码', '修改代码 `keep()`')
	const target = await save('en', 'Reviewed project', 'The original `keep()`')
	await page.locator('nav').getByText('造物').click()
	await page.getByRole('button', { name: /保护项目代码/ }).click()
	page.once('dialog', (dialog) => dialog.accept())
	const response = page.waitForResponse((r) => r.url().endsWith('/api/translate'))
	await page.getByText('AI 英译').click()
	const refused = await response
	expect(refused.request().postDataJSON()).toEqual({
		source: { id: source.id, version: 1 },
		target: { id: target.id, version: 1 }
	})
	expect(refused.status()).toBe(502)
	await expect(page.getByRole('status').first()).toContainText('均未更改')
	await expect(page.getByLabel('标题', { exact: true })).toHaveValue('保护项目代码')
	expect(await (await api.get('/en/things/translation-guard')).text()).toContain('Reviewed project')
	expect(await (await api.get('/things/translation-guard')).text()).toContain('保护项目代码')
})
test('taxonomy changes propagate to published filters and page cache', async ({ page }) => {
	await login(page)
	await page.locator('nav').getByText('标签与分类').click()
	const form = page.locator('form').filter({ has: page.getByLabel('习作', { exact: true }) })
	await form.locator('input').fill('作品集')
	await form.getByRole('button', { name: '重命名' }).click()
	await expect(page.getByLabel('作品集', { exact: true })).toBeVisible()
	await page.goto('/visions')
	await page.getByLabel('全部分类').selectOption('作品集')
	await expect(page.locator('.cards article')).toHaveCount(4)
	await expect(page.locator('.cards article').first()).toContainText('作品集')
})

test('reading discussion with Do Not Track does not create a tracking identifier', async ({ page }) => {
	await page.addInitScript(() => {
		Object.defineProperty(navigator, 'doNotTrack', { value: '1' })
	})
	const discussion = page.waitForResponse('**/api/discussion')
	await page.goto('/posts/rebuilding-forkpath')
	await (await discussion).finished()
	expect((await page.context().cookies()).some((c) => c.name === 'visitor')).toBe(false)
	const like = page.getByRole('button', { name: '点赞' })
	await like.click()
	await expect(like).toHaveAttribute('aria-pressed', 'true')
	const restored = page.waitForResponse('**/api/discussion')
	await page.reload()
	await (await restored).finished()
	await expect(like).toHaveAttribute('aria-pressed', 'true')
})

test('legacy English links find the live Chinese post only until its translation goes live', async ({ request }) => {
	const post = { ...empty('posts'), title: '迁移路径', body: '迁移内容', slug: 'legacy-fallback' }
	const send = (action: string, data: object) => request.post(`/api/${action}`, { headers: { origin }, data })
	expect((await send('login', { password })).ok()).toBe(true)
	expect((await send('save', { item: post, action: 'publish' })).ok()).toBe(true)
	const english = await (
		await send('save', { item: { ...post, locale: 'en', title: 'English draft' }, action: 'draft' })
	).json()
	const path = '/en/tool/legacy-fallback?from=old'
	const redirect = await request.get(path, { maxRedirects: 0 })
	expect(redirect.status()).toBe(307)
	expect(redirect.headers().location).toBe(`${origin}/posts/legacy-fallback?from=old`)
	expect(redirect.headers()['cache-control']).toContain('no-store')
	expect((await request.get('/en/posts/legacy-fallback')).status()).toBe(404)
	expect((await send('save', { item: english, action: 'publish' })).ok()).toBe(true)
	const translated = await request.get(path, { maxRedirects: 0 })
	expect(translated.status()).toBe(308)
	expect(translated.headers().location).toBe(`${origin}/en/posts/legacy-fallback?from=old`)
})

test('gallery SSR keeps the same image box before and after the first photo arrives', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 })
	for (const locale of ['', '/en']) {
		let release!: () => void
		const delayed = new Promise<void>((resolve) => {
			release = resolve
		})
		await page.route('**/art/ridge.webp', async (route) => {
			await delayed
			await route.continue()
		})
		try {
			await page.goto(`${locale}/visions/blue-hour`, { waitUntil: 'domcontentloaded' })
			const picture = page.locator('figure img').first()
			await expect(picture).toHaveAttribute('loading', 'eager')
			await expect(picture).toHaveAttribute('width', '1152')
			await expect(picture).toHaveAttribute('height', '648')
			await page.evaluate(() => document.fonts.ready)
			expect(await picture.evaluate((node) => (node as HTMLImageElement).naturalWidth)).toBe(0)
			const box = await picture.boundingBox()
			expect(box).not.toBeNull()
			expect(box!.width / box!.height).toBeCloseTo(16 / 9, 2)
			release()
			await picture.evaluate((node) => (node as HTMLImageElement).decode())
			expect(await picture.boundingBox()).toEqual(box)
		} finally {
			release()
			await page.unroute('**/art/ridge.webp')
		}
	}
})
