import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { empty } from '../../src/shared/models'

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
test('mobile collection isolates late previews, EXIF, pending edits and published versions', async ({
	page,
	request
}) => {
	await page.goto('/console')
	await page.getByLabel('管理密码').fill('local-e2e-password')
	await page.getByRole('button', { name: '登录' }).click()
	await page.locator('nav').getByText('影像', { exact: true }).click()
	await page.getByRole('button', { name: '新建' }).tap()
	await page.getByLabel('标题', { exact: true }).fill('两张独立照片')
	await page.getByLabel('固定链接').fill('mobile-collection')
	await page.locator('.drop input').setInputFiles(['public/art/ridge.webp', 'public/art/layers.webp'])
	const panels = page.locator('.media-panel')
	await expect(panels).toHaveCount(2)
	const first = panels.first(),
		second = panels.last()
	const crop = first.getByRole('combobox', { name: '裁切', exact: true })
	const picture = first.locator('img[src^="blob:"]')
	const requests: string[] = []
	let release!: () => void
	const delay = new Promise<void>((resolve) => {
		release = resolve
	})
	await page.route('**/api/preview-media', async (route) => {
		const data = route.request().postDataJSON().media
		requests.push(data.original)
		expect(Object.keys(data).sort()).toEqual(['edit', 'original', 'type'])
		const response = await route.fetch()
		expect(response.status()).toBe(200)
		expect(response.headers()['cache-control']).toContain('private, no-store')
		expect(response.headers()['content-type']).toBe('image/jpeg')
		if (data.edit.crop === '4:3') await delay
		await route.fulfill({ response })
	})
	await crop.selectOption('4:3')
	await expect.poll(() => requests.length).toBe(1)
	await crop.selectOption('1:1')
	await first.getByRole('slider', { name: /裁切位置 x/ }).press('End')
	await expect(first.getByRole('slider', { name: /裁切位置 x/ })).toHaveValue('100')
	await expect(picture).toBeVisible()
	const current = await picture.getAttribute('src')
	release()
	await second.getByLabel('滤镜').selectOption('warm')
	await expect(second.locator('img[src^="blob:"]')).toBeVisible()
	await expect(picture).toHaveAttribute('src', current!)
	expect(new Set(requests).size).toBe(2)
	expect(
		await picture.evaluate((img: HTMLImageElement) => img.naturalWidth === img.naturalHeight && img.naturalWidth > 0)
	).toBe(true)
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
	await first.getByLabel('说明', { exact: true }).fill('第一张山景')
	await second.getByLabel('说明', { exact: true }).fill('第二张风景')
	await second.locator('summary').tap()
	await second.getByLabel('曝光时间').fill('1/0')
	await expect(second.getByLabel('曝光时间')).toHaveAttribute('aria-invalid', 'true')
	await expect(second.getByRole('button', { name: '应用编辑' })).toBeDisabled()
	await second.getByLabel('曝光时间').fill('1/125')
	await second.getByLabel('拍摄时间').fill('2024-03-08T11:12:13')
	await second.getByRole('button', { name: '应用编辑' }).tap()
	await expect(second.locator('img')).toHaveAttribute('src', /^\/media\//)
	await page.getByRole('button', { name: '保存草稿' }).tap()
	await expect(page.getByRole('status').first()).toContainText('请先应用影像编辑')
	await expect(first.getByLabel('说明', { exact: true })).toHaveValue('第一张山景')
	await first.getByRole('button', { name: '应用编辑' }).tap()
	await expect(picture).toHaveCount(0)
	await page.getByRole('button', { name: '保存草稿' }).tap()
	await expect(page.getByRole('status').first()).toContainText('草稿已保存')
	await page.getByRole('button', { name: '返回' }).tap()
	await page.locator('.record').filter({ hasText: '两张独立照片' }).tap()
	await expect(crop).toHaveValue('1:1')
	await expect(second.getByLabel('滤镜')).toHaveValue('warm')
	const applied = await first.locator('img').getAttribute('src')
	await first.getByLabel('替代文字').fill('山景替代文字')
	await first.getByRole('button', { name: '应用编辑' }).tap()
	await expect(first.locator('img')).toHaveAttribute('src', applied!)
	await page.getByRole('button', { name: '发布', exact: true }).tap()
	await expect(page.getByRole('status').first()).toContainText('已发布')
	const html = await (await request.get('/visions/mobile-collection')).text()
	for (const text of ['第一张山景', '第二张风景', '山景替代文字', '1/125', '2024-03-08', '11:12:13'])
		expect(html).toContain(text)
	for (const id of requests) expect(html).not.toContain(id)
	expect(html).not.toContain('blob:')
	await first.getByLabel('说明', { exact: true }).fill('保留此条未应用修改')
	page.once('dialog', (dialog) => dialog.accept())
	await page.getByRole('button', { name: '撤回' }).tap()
	await expect(page.getByRole('status').first()).toContainText('已撤回')
	expect((await request.get('/visions/mobile-collection')).status()).toBe(404)
	await expect(first.getByLabel('说明', { exact: true })).toHaveValue('保留此条未应用修改')
	await first.getByRole('button', { name: '撤销修改' }).tap()
	await expect(first.getByLabel('说明', { exact: true })).toHaveValue('第一张山景')
})

test('duplicate uses of the same original retain independent edits when another entry is removed', async ({
	page,
	baseURL
}) => {
	const headers = { origin: baseURL! }
	const api = page.request
	expect((await api.post('/api/login', { headers, data: { password: 'local-e2e-password' } })).ok()).toBe(true)
	const upload = await api.post('/api/upload', { headers, data: readFileSync('public/art/ridge.webp') })
	expect(upload.ok()).toBe(true)
	const photo = await upload.json()
	const item = {
		...empty('visions'),
		title: '同图双份',
		slug: 'two-crops',
		media: [
			{ ...photo, caption: '左' },
			{ ...photo, caption: '右' }
		]
	}
	expect((await api.post('/api/save', { headers, data: { item, action: 'draft' } })).ok()).toBe(true)
	await page.goto('/console')
	await page.locator('nav').getByText('影像', { exact: true }).click()
	await page.locator('.record').filter({ hasText: item.title }).tap()
	const panels = page.locator('.media-panel')
	const first = panels.first(),
		second = panels.last()
	await second.getByLabel('说明', { exact: true }).fill('右侧保留')
	await first.getByLabel('滤镜').selectOption('mono')
	await first.getByRole('button', { name: '应用编辑' }).tap()
	await expect(first.getByRole('button', { name: '撤销修改' })).toHaveCount(0)
	await expect(second.getByLabel('滤镜')).toHaveValue('none')
	await expect(second.locator('img')).toHaveAttribute('src', photo.src)
	await page.getByRole('button', { name: '保存草稿' }).tap()
	await expect(page.getByRole('status').first()).toContainText('请先应用影像编辑')
	await first.getByRole('button', { name: '移出合集' }).tap()
	await expect(panels).toHaveCount(1)
	await expect(panels.getByLabel('说明', { exact: true })).toHaveValue('右侧保留')
	await panels.getByRole('button', { name: '应用编辑' }).tap()
	await page.getByRole('button', { name: '保存草稿' }).tap()
	await expect(page.getByRole('status').first()).toContainText('草稿已保存')
	await page.getByRole('button', { name: '返回' }).tap()
	await page.locator('.record').filter({ hasText: item.title }).tap()
	await expect(panels).toHaveCount(1)
	await expect(panels.getByLabel('说明', { exact: true })).toHaveValue('右侧保留')
})
