import { expect, type Page, test } from '@playwright/test'
import { empty, type Item } from '../../src/shared/models'

async function open(
	page: Page,
	slug: string,
	body: string,
	{
		kind = 'posts',
		origin = 'http://127.0.0.1:3187',
		published
	}: {
		kind?: 'posts' | 'things'
		origin?: string
		published?: string
	} = {}
) {
	const api = page.context().request
	const post = (action: string, data: unknown) => api.post(`${origin}/api/${action}`, { headers: { origin }, data })
	expect((await post('login', { password: 'local-e2e-password' })).ok()).toBe(true)
	let item = { ...empty(kind), slug, title: slug }
	if (published) {
		const live = await post('save', { action: 'publish', item: { ...item, body: published } })
		expect(live.ok()).toBe(true)
		item = await live.json()
	}
	const result = await post('save', { action: 'draft', item: { ...item, body } })
	expect(result.ok()).toBe(true)
	const { id } = await result.json()
	await page.goto(`${origin}/console`)
	await page
		.locator('nav')
		.getByText(kind === 'posts' ? '文章' : '造物', { exact: true })
		.click()
	await page.getByText(slug, { exact: true }).click()
	await expect(page.locator('.writer')).toBeVisible()
	return async () => {
		const data = await (await post('content', {})).json()
		return data.items.find((x: Item) => x.id === id)
	}
}
const original = '## 标题\n\n* 一\n* 二\n\n~~~ts\nconst answer = 42\n~~~\n\n保留结尾。\n'
test('opening a post, toggling modes and editing only its title preserves the original MDX', async ({ page }) => {
	const read = await open(page, 'preserve-source', original)
	const dialogs: string[] = []
	page.on('dialog', async (dialog) => {
		dialogs.push(dialog.message())
		await dialog.accept()
	})
	const rich = page.locator('.writer .editor-body').first()
	await expect(rich).toBeVisible()
	await expect(page.locator('.preview h2')).toHaveText('标题')
	await page.getByRole('button', { name: '返回', exact: true }).click()
	expect(dialogs).toEqual([])
	await page.getByText('preserve-source', { exact: true }).click()
	await expect(rich).toBeVisible()
	await page.locator('.writer [aria-label="Source mode"]').click()
	await expect(page.locator('.writer .cm-content:visible').last()).toContainText('保留结尾。')
	await expect(page.locator('.writer .cm-content:visible').last()).toContainText('~~~ts')
	await page.locator('.writer [aria-label="Rich text"]').click()
	await expect(rich).toBeVisible()
	await page.getByLabel('标题', { exact: true }).fill('只修改标题')
	await page.getByRole('button', { name: '保存草稿', exact: true }).click()
	await expect(page.getByRole('status').first()).toHaveText('草稿已保存')
	expect(await read()).toMatchObject({ body: original, title: '只修改标题' })
})
test('unfinished project MDX remains editable and cannot replace live content with invalid syntax', async ({
	page
}) => {
	const raw = '## 项目\n\n<Callout>未完成的说明'
	const read = await open(page, 'recover-source', raw, { kind: 'things', published: '已发布的项目说明' })
	const live = async () => (await page.request.get('/things/recover-source')).text()
	expect(await live()).toContain('已发布的项目说明')
	await expect(page.locator('.preview [role=alert]')).toBeVisible()
	await page.getByRole('button', { name: '发布', exact: true }).click()
	await expect(page.locator('.edit-actions [role=status]')).toContainText('Invalid MDX')
	expect(await read()).toMatchObject({ body: raw, live: true })
	expect(await live()).toContain('已发布的项目说明')
	expect(await live()).not.toContain('未完成的说明')
	const source = page.locator('.writer .cm-content:visible').last()
	await expect(source).toContainText('未完成的说明')
	await source.click()
	await source.locator('.cm-line').last().click()
	await page.keyboard.press('End')
	await page.keyboard.insertText('</Callout>')
	await expect(page.locator('.preview aside')).toHaveText('未完成的说明')
	await page.locator('.writer [aria-label="Rich text"]').click()
	await expect(page.locator('.writer .editor-body').first()).toBeVisible()
	await page.getByRole('button', { name: '保存草稿', exact: true }).click()
	await expect(page.getByRole('status').first()).toHaveText('草稿已保存')
	expect(await read()).toMatchObject({ body: `${raw}</Callout>`, live: true })
	expect(await live()).toContain('已发布的项目说明')
	page.once('dialog', (dialog) => dialog.accept())
	await page.getByRole('button', { name: '撤回', exact: true }).click()
	await expect(page.locator('.edit-actions [role=status]')).toHaveText('已撤回')
})

test('reference images use the same CDN asset in the console preview and the published SSR post', async ({ page }) => {
	const origin = 'http://127.0.0.1:3188'
	const raw = '## 图片\n\n![海岸][pic]\n\n[pic]: /art/coast.webp "海边"'
	await page.route('https://assets.example.test/**/coast.webp', (route) =>
		route.fulfill({ path: 'dist/client/art/coast.webp', contentType: 'image/webp' })
	)
	const read = await open(page, 'reference-photo', raw, { origin })
	const image = page.locator('.preview img[alt=海岸]')
	await expect(image).toHaveAttribute(
		'src',
		/^https:\/\/assets\.example\.test\/static\/[a-f0-9]{32}\/art\/coast\.webp$/
	)
	await expect(image).toHaveAttribute('loading', 'lazy')
	await image.scrollIntoViewIfNeeded()
	await expect(image).toHaveJSProperty('naturalWidth', 1800)
	await expect(page.locator('.writer .cm-content:visible').last()).toContainText('![海岸][pic]')
	await page.getByRole('button', { name: '发布', exact: true }).click()
	await expect(page.locator('.edit-actions [role=status]')).toHaveText('已发布')
	expect(await read()).toMatchObject({ body: raw, live: true })
	const url = `${origin}/posts/reference-photo`
	const html = await (await page.request.get(url)).text()
	expect(html).toContain(`<img src="${await image.getAttribute('src')}" alt="海岸" title="海边" loading="lazy">`)
	page.once('dialog', (dialog) => dialog.accept())
	await page.getByRole('button', { name: '撤回', exact: true }).click()
	await expect(page.locator('.edit-actions [role=status]')).toHaveText('已撤回')
	expect((await page.request.get(url)).status()).toBe(404)
})

function deferred() {
	let resolve!: () => void
	const promise = new Promise<void>((done) => {
		resolve = done
	})
	return { promise, resolve }
}

test('source edits keep the last saved diff baseline and supersede slow previews', async ({ page }) => {
	const read = await open(page, 'diff-baseline', '第一稿')
	await expect(page.locator('.preview .prose')).toHaveText('第一稿')
	await page.locator('.writer [aria-label="Source mode"]').click()
	const source = page.locator('.writer .cm-content:visible').last()
	await source.click()
	const delayed = deferred()
	const started = deferred()
	const completed = deferred()
	await page.route('**/api/preview', async (route) => {
		if (route.request().postDataJSON().body !== '中间稿') return route.continue()
		started.resolve()
		await delayed.promise
		await route.fulfill({ json: { html: '<p>中间稿</p>' } })
		completed.resolve()
	})
	try {
		await page.keyboard.press('ControlOrMeta+a')
		await page.keyboard.insertText('中间稿')
		await started.promise
		await expect(page.locator('.preview')).toHaveAttribute('aria-busy', 'true')
		await expect(page.locator('.preview h3')).toContainText('更新中')
		await expect(page.locator('.preview .prose')).toHaveText('第一稿')
		await page.keyboard.press('ControlOrMeta+a')
		await page.keyboard.insertText('修订稿')
		await expect(page.locator('.preview .prose')).toHaveText('修订稿')
	} finally {
		delayed.resolve()
	}
	await completed.promise
	await page.locator('.writer [aria-label="Diff mode"]').click()
	const panes = page.locator('.mdxeditor-diff-editor .cm-content')
	await expect(panes).toHaveText(['第一稿', '修订稿'])
	await expect(page.locator('.preview .prose')).toHaveText('修订稿')
	await page.route('**/api/content', (route) => route.fulfill({ status: 503, json: { error: '刷新失败' } }), {
		times: 1
	})
	await page.getByRole('button', { name: '保存草稿' }).click()
	await expect(page.locator('.edit-actions [role=status]')).toHaveText('草稿已保存')
	await expect(page.getByText('刷新失败', { exact: true })).toBeVisible()
	await expect(panes).toHaveText(['修订稿', '修订稿'])
	expect(await read()).toMatchObject({ body: '修订稿' })
})
