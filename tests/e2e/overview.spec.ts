import { expect, test } from '@playwright/test'

const origin = 'http://127.0.0.1:3187'
const password = 'local-e2e-password'
test('analytics keeps visitor privacy, validates live URLs and separates admin content', async ({ request }) => {
	const post = (op: string, data: object, extra = {}) =>
		request.post(`/api/${op}`, { headers: { origin, ...extra }, data })
	expect((await post('login', { password })).ok()).toBe(true)
	const report = async () => {
		const response = await post('analytics', { days: 7 })
		expect(response.status()).toBe(200)
		expect(response.headers()['cache-control']).toContain('no-store')
		const payload = await response.json()
		expect(Object.keys(payload).sort()).toEqual(['analytics', 'services'])
		expect(payload.analytics.period.days).toBe(7)
		return payload.analytics
	}
	const initial = await report()
	const skip = await post('track', { path: '/posts' }, { dnt: '1' })
	expect(skip.ok()).toBe(true)
	expect(skip.headers()['set-cookie']).toBeUndefined()
	expect((await post('track', { path: '/en/posts/not-published' })).status()).toBe(404)
	for (const path of ['/console', '//', '/posts?secret=1', '/posts//']) {
		expect((await post('track', { path })).status()).toBe(400)
	}
	expect((await request.storageState()).cookies.map((c) => c.name)).toEqual(['session'])
	expect((await report()).pv).toBe(initial.pv)
	expect(
		(
			await post('track', {
				path: '/en/posts/rebuilding-forkpath/',
				referrer: 'https://read.example.test/story?q=secret'
			})
		).ok()
	).toBe(true)
	const after = await report()
	expect(after.pv).toBe(initial.pv + 1)
	expect(after.uv).toBe(initial.uv + 1)
	expect(after.sessionSources).toContainEqual({ label: 'read.example.test', n: 1, uv: 1 })
	expect(JSON.stringify(after)).not.toContain('secret')
	for (const days of [0, 91, 7.5]) expect((await post('analytics', { days })).status()).toBe(400)
	const content = await (await post('content', {})).json()
	expect(content).not.toHaveProperty('analytics')
	expect(content.items.length).toBeGreaterThan(0)
})

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
test('mobile overview keeps the latest period, supports retries, and avoids background content queries', async ({
	page
}) => {
	let release!: () => void
	const hold = new Promise<void>((resolve) => {
		release = resolve
	})
	const actions: string[] = []
	let fail = false
	page.on('request', (req) => {
		if (req.url().includes('/api/')) actions.push(new URL(req.url()).pathname.slice(5))
	})
	await page.route('**/api/analytics', async (route) => {
		const { days } = route.request().postDataJSON()
		if (fail) return route.fulfill({ status: 503, json: { error: 'Unavailable' } })
		if (days !== 90) return route.continue()
		const response = await route.fetch()
		await hold
		await route.fulfill({ response })
	})
	await page.goto('/console')
	await page.getByLabel('管理密码').fill(password)
	await page.getByRole('button', { name: '登录' }).click()
	const period = page.locator('[data-period]')
	const select = page.getByLabel('统计范围')
	await expect(period).toHaveAttribute('data-period', '30')
	expect(actions).not.toContain('dashboard')
	expect(actions).not.toContain('content')
	const long = page.waitForRequest((req) => req.url().endsWith('/api/analytics') && req.postDataJSON().days === 90)
	await select.selectOption('90')
	await long
	await select.selectOption('7')
	await expect(period).toHaveAttribute('data-period', '7')
	release()
	const slider = page.getByRole('slider', { name: '查看每日数据' })
	const dates = (await period.innerText()).match(/\d{4}-\d{2}-\d{2}/g)!
	await slider.press('Home')
	await expect(slider).toHaveAttribute('aria-valuetext', new RegExp(`^${dates[0]}`))
	await slider.press('End')
	await expect(slider).toHaveAttribute('aria-valuetext', new RegExp(`^${dates[1]}`))
	await page.getByText('每日数据表').click()
	await expect(page.locator('.daily tbody tr')).toHaveCount(7)
	await expect(period).toHaveAttribute('data-period', '7')
	fail = true
	await select.selectOption('30')
	await expect(page.getByRole('alert')).toContainText('30 天统计加载失败')
	await expect(select).toHaveValue('7')
	await expect(period).toHaveAttribute('data-period', '7')
	fail = false
	await page.getByRole('button', { name: '重试' }).click()
	await expect(period).toHaveAttribute('data-period', '30')
	await page.getByRole('button', { name: 'EN', exact: true }).click()
	await page.getByText('Daily breakdown').click()
	await expect(page.locator('.daily tbody tr')).toHaveCount(30)
	await expect(page.getByRole('heading', { name: 'Session sources' })).toBeVisible()
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
	await page.setViewportSize({ width: 1440, height: 900 })
	await page.getByText('Daily breakdown').click()
	actions.length = 0
	await page.getByRole('button', { name: 'Posts', exact: true }).click()
	await expect(page.getByPlaceholder('Find content')).toBeVisible()
	expect(actions).toEqual(['content'])
	await page.getByRole('button', { name: 'Sign out' }).click()
	await expect(page.getByLabel('Password')).toBeVisible()
})
