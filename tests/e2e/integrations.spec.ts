import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, type Page, test } from '@playwright/test'

const analyticsOrigin = 'http://127.0.0.1:3188'
const drawing = 'dist/client/art/coast.webp'
const imageId = createHash('sha256').update(readFileSync(drawing)).digest('hex').slice(0, 32)
const imageURL = `https://assets.example.test/static/${imageId}/art/coast.webp`
const google = 'https://www.googletagmanager.com/gtag/js?id=G-QA12345678'
const baidu = 'https://hm.baidu.com/hm.js?0123456789abcdef0123456789abcdef'
const password = 'local-e2e-password'

async function observe(page: Page, mode: 'visitor' | 'dnt' | 'probe') {
	const scripts: string[] = []
	const views: string[] = []
	await page.addInitScript((mode) => {
		Object.defineProperty(navigator, 'doNotTrack', { value: mode === 'dnt' ? '1' : '0' })
		if (mode === 'probe') Object.defineProperty(window, '__forkpathProbe', { value: true })
	}, mode)
	// No third-party request can leave the isolated browser, even if a script URL changes.
	await page.route('**/*', async (route) => {
		const url = new URL(route.request().url())
		if (url.origin === analyticsOrigin) {
			if (url.pathname === '/api/track') views.push(url.pathname)
			await route.continue()
		} else if (url.href === imageURL) {
			await route.fulfill({ path: drawing, contentType: 'image/webp' })
		} else {
			scripts.push(url.href)
			await route.fulfill({ status: 200, contentType: 'application/javascript', body: '/* test stub */' })
		}
	})
	return async (path: string) => {
		scripts.length = 0
		views.length = 0
		const tracked = mode === 'visitor' ? page.waitForResponse((r) => r.url() === `${analyticsOrigin}/api/track`) : null
		await page.goto(analyticsOrigin + path)
		if (path === '/' || path === '/en') {
			await expect(page.locator('.hero .drawing')).toHaveAttribute('src', imageURL)
			await expect(page.locator('.hero .drawing')).toHaveJSProperty('naturalWidth', 1800)
		}
		await page
			.getByRole('banner')
			.getByRole('button', { name: /^(搜索|Search)$/ })
			.click()
		await expect(page.getByRole('dialog')).toBeVisible()
		if (tracked) expect((await tracked).status()).toBe(200)
		if (mode !== 'dnt') await expect.poll(() => scripts.length).toBe(2)
		expect(scripts.sort()).toEqual(mode === 'dnt' ? [] : [baidu, google])
		expect(views).toHaveLength(mode === 'visitor' ? 1 : 0)
		const config = await page.evaluate(() =>
			Array.from((window as Window & { dataLayer?: ArrayLike<string>[] }).dataLayer?.[1] || [])
		)
		expect(config).toEqual(mode === 'dnt' ? [] : ['config', 'G-QA12345678'])
	}
}

test('analytics counts two visitors and three views, isolates probes and respects DNT', async ({
	page,
	browser,
	request
}) => {
	const first = await observe(page, 'visitor')
	await first('/')
	await first('/en')
	for (const mode of ['visitor', 'dnt', 'probe'] as const) {
		const other = await browser.newPage()
		try {
			await (await observe(other, mode))('/posts')
		} finally {
			await other.close()
		}
	}
	const headers = { origin: analyticsOrigin }
	const login = await request.post(`${analyticsOrigin}/api/login`, { data: { password }, headers })
	expect(login.status()).toBe(200)
	const result = await request.post(`${analyticsOrigin}/api/dashboard`, { data: { days: 7 }, headers })
	expect(result.status()).toBe(200)
	const { analytics, services } = await result.json()
	expect(analytics).toMatchObject({ pv: 3, uv: 2, sessions: 2 })
	expect(analytics.entries.map((item: { label: string }) => item.label).sort()).toEqual(['/', '/posts'])
	expect(analytics.languages).toEqual([
		{ label: 'zh', n: 2, uv: 2 },
		{ label: 'en', n: 1, uv: 1 }
	])
	expect(analytics.trend.reduce((n: number, day: { n: number }) => n + day.n, 0)).toBe(3)
	expect(services).toMatchObject({ google: 'configured', baidu: 'configured', ai: 'incomplete' })
	expect(await result.text()).not.toContain('synthetic-incomplete')
})

test('SSR references the current immutable CDN object in the page and social preview', async ({ request }) => {
	const html = await (await request.get(analyticsOrigin)).text()
	expect(html).toContain(`src="${imageURL}"`)
	expect(html).toContain(`content="${imageURL}"`)
})

test('pinned items are marked in both languages including filtered catalogues', async ({ page }) => {
	for (const prefix of ['', '/en']) {
		for (const kind of ['posts', 'visions', 'things']) {
			await page.goto(`${prefix}/${kind}?year=2026`)
			const cards = page.locator('.cards article')
			await expect(cards.first().locator('a')).toHaveAttribute('href', `${prefix}/${kind}/rebuilding-forkpath`)
			await expect(cards.first().getByRole('img', { name: prefix ? 'Pinned' : '置顶' })).toBeVisible()
			await expect(cards.nth(1).getByRole('img', { name: prefix ? 'Pinned' : '置顶' })).toHaveCount(0)
		}
	}
	await page.goto('/posts?page=2')
	await expect(page.locator('.cards article')).toHaveCount(1)
	await expect(page.getByRole('img', { name: '置顶' })).toHaveCount(0)
})

test('keeps archived screenshots and the WeChat contact QR out of a fresh deployment', async ({ page, request }) => {
	await page.goto('/')
	await expect(page.locator('footer span[title="WeChat"] svg')).toHaveCount(1)
	await expect(page.locator('footer a[title="WeChat"]')).toHaveCount(0)
	for (const path of ['/qrcode.jpg', '/images/using-claude-code-in-cursor-via-custom-model/success.png']) {
		expect((await request.get(path)).status()).toBe(404)
	}
})

test('uploads, rotates, publishes and streams a captioned MP4 through the console', async ({ page, request }) => {
	const movie = execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', [
		'-v',
		'error',
		'-f',
		'lavfi',
		'-i',
		'color=blue:size=240x160:duration=0.4',
		'-c:v',
		'libx264',
		'-movflags',
		'frag_keyframe+empty_moov',
		'-f',
		'mp4',
		'pipe:1'
	])
	await page.goto('/console')
	await page.getByLabel('管理密码').fill(password)
	await page.getByRole('button', { name: '登录' }).click()
	await page.locator('nav').getByText('影像', { exact: true }).click()
	await page.getByRole('button', { name: '新建' }).click()
	await page.getByLabel('标题', { exact: true }).fill('视频样本')
	await page.getByLabel('固定链接').fill('sample-video')
	await page.getByRole('combobox', { name: '类型', exact: true }).selectOption('video')
	await page.locator('.drop input').setInputFiles({ name: 'sample.mp4', mimeType: 'video/mp4', buffer: movie })
	await page.getByLabel(/WebVTT/).fill('temporary')
	await page.getByRole('button', { name: '撤销修改' }).click()
	await expect(page.getByLabel(/WebVTT/)).toHaveValue('')
	await page.getByLabel('旋转').selectOption('90')
	await page.getByLabel('滤镜').selectOption('vivid')
	await page.getByRole('button', { name: '预览首帧' }).click()
	const frame = page.locator('.media-panel img[src^="blob:"]')
	await expect(frame).toHaveJSProperty('naturalWidth', 160)
	await expect(frame).toHaveJSProperty('naturalHeight', 240)
	await page.getByLabel('说明', { exact: true }).fill('测试字幕')
	await page.getByLabel(/WebVTT/).fill('WEBVTT\n\n00:00:00.000 --> 00:00:00.300\n字幕')
	await page.getByRole('button', { name: '应用编辑' }).click()
	await expect(page.getByText('请先应用编辑，再保存合集')).toHaveCount(0)
	await page.getByRole('button', { name: '发布', exact: true }).click()
	await expect(page.getByRole('status').first()).toContainText('已发布')
	const html = await (await request.get('/visions/sample-video')).text()
	expect(html).toContain('测试字幕')
	expect(html).not.toContain('originals/')
	const reader = await page.context().newPage()
	await reader.goto('/visions/sample-video')
	const video = reader.locator('figure video')
	await expect(video).toHaveAttribute('width', '160')
	await expect(video).toHaveAttribute('height', '240')
	// A portrait video should fit with its native seek bar visible on a laptop.
	await reader.setViewportSize({ width: 1280, height: 720 })
	await video.evaluate((element) => element.scrollIntoView({ block: 'center', behavior: 'instant' }))
	await expect(video).toBeInViewport({ ratio: 0.99 })
	await expect(video.locator('track')).toHaveAttribute('src', /^data:text\/vtt/)
	const url = await video.getAttribute('src')
	expect(url).toMatch(/^\/media\/[a-f\d-]+\.mp4$/)
	const gallery = JSON.parse((await reader.locator('head script[type="application/ld+json"]').textContent())!)
	expect(gallery.hasPart).toEqual([
		expect.objectContaining({
			'@type': 'VideoObject',
			contentUrl: new URL(url!, reader.url()).href,
			width: 160,
			height: 240,
			caption: '测试字幕'
		})
	])
	expect(gallery.hasPart[0].thumbnailUrl).toBeUndefined()
	const partial = await request.get(url!, { headers: { range: 'bytes=0-15' } })
	expect(partial.status()).toBe(206)
	expect(partial.headers()['content-range']).toMatch(/^bytes 0-15\/[0-9]+$/)
	const bytes = await partial.body()
	expect(bytes).toHaveLength(16)
	expect(bytes.toString('ascii', 4, 8)).toBe('ftyp')
	await reader.close()
	page.once('dialog', (dialog) => dialog.accept())
	await page.getByRole('button', { name: '撤回' }).click()
	await expect(page.getByRole('status').first()).toContainText('已撤回')
})
