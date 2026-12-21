import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { adminList, detail, save } from '../src/server/content'
import { connect } from '../src/server/db'
import { translate, translateDraft } from '../src/server/translate'
import { empty, type Item } from '../src/shared/models'

const body = [
	'## 标题',
	'<Callout>这是 <Marker>示例</Marker>。</Callout>',
	'见 [原文](https://example.org/docs) 和 `run()`。',
	'![图片](/images/diagram.png)',
	'```ts\nconst value = 1\n```'
].join('\n\n')
const zh = {
	...empty('posts'),
	title: '测试',
	slug: 'translation-check',
	body,
	tags: ['测试'],
	abstract: '摘要',
	keywords: '文章',
	cover: '/images/cn.png'
}
const en = {
	title: 'Test',
	abstract: 'Overview',
	keywords: 'Article',
	tags: ['test'],
	body: body
		.replace('标题', 'Heading')
		.replace('这是', 'An')
		.replace('示例', 'example')
		.replace('见', 'See')
		.replace('原文', 'source')
		.replace('和', 'and')
		.replace('图片', 'Photo')
}
const revision = ({ id, version }: Item) => ({ id, version })
function answer(data: unknown = en, reason = 'stop') {
	return Response.json({ choices: [{ message: { content: JSON.stringify(data) }, finish_reason: reason }] })
}
let db: ReturnType<typeof connect>
beforeEach(() => {
	db = connect(':memory:')
	vi.stubEnv('AI_BASE_URL', 'https://model.example.test/v1')
	vi.stubEnv('AI_MODEL', 'demo')
	vi.stubEnv('AI_API_KEY', 'synthetic')
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => answer())
	)
})
afterEach(() => {
	db.close()
	vi.unstubAllEnvs()
	vi.unstubAllGlobals()
})

it('translates only saved article fields and retains an existing English version until manual publication', async () => {
	const source = save(db, zh, 'publish')
	const request = { source: revision(source), target: null }
	const draft = await translateDraft(db, request)
	expect(draft).toMatchObject({ ...en, locale: 'en', slug: source.slug, cover: source.cover, live: false })
	const [url, options] = vi.mocked(fetch).mock.calls[0]
	expect(url).toBe('https://model.example.test/v1/chat/completions')
	expect(options?.redirect).toBe('error')
	const outbound = JSON.parse(JSON.parse(String(options?.body)).messages[1].content)
	expect(outbound).toEqual({
		title: zh.title,
		body: zh.body,
		tags: zh.tags,
		keywords: zh.keywords,
		abstract: zh.abstract
	})
	const live = save(db, { ...draft, title: 'Reviewed', cover: '/images/en.png', pinned: true }, 'publish')
	const next = await translateDraft(db, { ...request, target: revision(live) })
	expect(next).toMatchObject({
		id: live.id,
		title: en.title,
		cover: live.cover,
		pinned: true,
		live: true,
		changed: true,
		version: 3
	})
	expect(detail(db, 'posts', 'en', zh.slug)?.title).toBe('Reviewed')
	expect(adminList(db).find((x) => x.locale === 'zh')).toEqual(source)
})

it('checks both expected revisions before transmitting text', async () => {
	const source = save(db, zh, 'draft')
	const target = save(db, { ...zh, locale: 'en' }, 'draft')
	const old = { source: revision(source), target: revision(target) }
	await expect(translateDraft(db, { ...old, target: null })).rejects.toMatchObject({ status: 409 })
	await expect(translateDraft(db, { ...old, target: { id: 'wrong', version: target.version } })).rejects.toMatchObject({
		status: 409
	})
	save(db, { ...source, title: 'Changed' }, 'draft')
	await expect(translateDraft(db, old)).rejects.toMatchObject({ status: 409 })
	expect(fetch).not.toHaveBeenCalled()
})

for (const scenario of ['source', 'target', 'new target'])
	it(`keeps concurrent changes to the ${scenario} while a translation is in flight`, async () => {
		const source = save(db, zh, 'publish')
		const target = scenario === 'new target' ? null : save(db, { ...zh, locale: 'en', title: 'Old' }, 'publish')
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				const edit = scenario === 'source' ? source : (target ?? { ...zh, locale: 'en' as const })
				save(db, { ...edit, title: 'Concurrent' }, 'draft')
				return answer()
			})
		)
		await expect(
			translateDraft(db, { source: revision(source), target: target ? revision(target) : null })
		).rejects.toMatchObject({ status: 409 })
		expect(adminList(db).find((x) => x.title === 'Concurrent')).toBeDefined()
		expect(detail(db, 'posts', 'en', zh.slug)?.title).toBe(target?.title)
		expect(db.prepare('SELECT count(*) n FROM revisions').get()?.n).toBe(target ? 3 : 2)
	})

it('rejects changes to structure, code, link or image destinations and incomplete responses', async () => {
	const source = save(db, zh, 'publish')
	const replacements = [
		['## Heading', '# Heading'],
		['## Heading\n\n', ''],
		['run()', 'delete()'],
		['value = 1', 'value = 2'],
		['```ts', '```js'],
		['https://example.org/docs', 'https://wrong.test/'],
		['/images/diagram.png', '/images/other.png'],
		['<Marker>example</Marker>', 'example'],
		['<Marker>example</Marker>', '<Marker></Marker>'],
		['[source]', '[ ]']
	]
	for (const [a, b] of replacements) {
		expect(en.body).toContain(a)
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => answer({ ...en, body: en.body.replace(a, b) }))
		)
		await expect(translateDraft(db, { source: revision(source), target: null })).rejects.toMatchObject({ status: 502 })
	}
	for (const bad of [
		new Response('{'),
		new Response('unexpected', { status: 503 }),
		answer(en, 'length'),
		answer({ title: 'partial' }),
		answer({ ...en, body: '' }),
		answer({ ...en, abstract: '' }),
		answer({ ...en, tags: [] }),
		new Response('{}', { headers: { 'content-length': '10000000' } }),
		Response.json({ choices: [{ message: { content: JSON.stringify(en), refusal: 'rejected' } }] })
	]) {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => bad)
		)
		await expect(translateDraft(db, { source: revision(source), target: null })).rejects.toMatchObject({ status: 502 })
	}
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => {
			throw new DOMException('expired', 'TimeoutError')
		})
	)
	await expect(translateDraft(db, { source: revision(source), target: null })).rejects.toMatchObject({ status: 504 })
	expect(adminList(db)).toEqual([source])
	expect(db.prepare('SELECT count(*) n FROM revisions').get()?.n).toBe(1)
})
it('rejects unsendable sources before the provider call', async () => {
	for (const input of [
		{ ...zh, body: ' ' },
		{ ...zh, body: '{unsafe()}' },
		{ ...zh, kind: 'visions' as const },
		{ ...zh, locale: 'en' as const }
	])
		await expect(translate(input)).rejects.toMatchObject({ status: 400 })
	expect(fetch).not.toHaveBeenCalled()
})
