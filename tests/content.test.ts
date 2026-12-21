import { beforeEach, expect, it } from 'vitest'
import { detail, list, rename, save } from '../src/server/content'
import { connect } from '../src/server/db'
import { render } from '../src/server/mdx'
import { blankExif, empty, initialEdits } from '../src/shared/models'

let db: ReturnType<typeof connect>
beforeEach(() => {
	db = connect(':memory:')
})
const draft = {
	...empty('posts'),
	slug: 'notes',
	title: '笔记',
	body: '## 段落\n\nHello, **world**',
	tags: ['typescript']
}
it('keeps drafts private, detects stale revisions, isolates languages and withdraws', () => {
	const item = save(db, draft, 'draft')
	expect(list(db, 'posts', 'zh', {}).total).toBe(0)
	const live = save(db, item, 'publish')
	expect(() => save(db, item, 'publish')).toThrow()
	const next = save(db, { ...live, title: '新草稿' }, 'draft')
	expect(detail(db, 'posts', 'zh', 'notes')?.title).toBe('笔记')
	expect(detail(db, 'posts', 'en', 'notes')).toBeNull()
	save(db, next, 'withdraw')
	expect(detail(db, 'posts', 'zh', 'notes')).toBeNull()
})
it('filters title, body and tags, sorts pinned first, paginates and renames tags', () => {
	for (let n = 0; n < 8; n++) save(db, { ...draft, slug: `note-${n}`, pinned: n === 1 }, 'publish')
	for (const q of ['TYPEscript', 'WORLD', '笔记']) expect(list(db, 'posts', 'zh', { q }).total).toBe(8)
	expect(list(db, 'posts', 'zh', {}).items[0].slug).toBe('note-1')
	expect(list(db, 'posts', 'zh', { page: 2 }).items).toHaveLength(2)
	rename(db, 'tag', 'typescript', 'TS')
	expect(list(db, 'posts', 'zh', { tag: 'TS' }).total).toBe(8)
})
it('renders safe MDX and stable heading anchors', () => {
	const result = render('## 你好\n\n## 你好\n\n<Callout>**OK**</Callout>')
	expect(result.toc).toHaveLength(2)
	expect(result.toc[0].id).not.toBe(result.toc[1].id)
	expect(result.html).toContain('<strong>OK</strong>')
	expect(render('[oops](javascript:alert%281%29)').html).not.toContain('javascript:')
	for (const source of [
		'{process.env}',
		'import x from "fs"',
		'<script>alert(1)</script>',
		'<Callout onClick={alert}>x</Callout>'
	])
		expect(() => render(source)).toThrow()
})
it('renames a live-only tag without locking the draft or leaking it', async () => {
	const { adminList } = await import('../src/server/content')
	const item = save(db, draft, 'publish')
	save(db, { ...item, tags: [], title: 'Draft only' }, 'draft')
	rename(db, 'tag', 'typescript', 'renamed')
	expect(detail(db, 'posts', 'zh', 'notes')?.title).toBe('笔记')
	expect(save(db, adminList(db)[0], 'draft').tags).toEqual([])
})
it('keeps MDX links and media safe while serving static assets via the CDN', () => {
	const result = render(
		'![sample](/images/example.png)\n\n[bad](javascript:alert%281%29)\n\n<Marker>yes</Marker>',
		'https://cdn.example.test'
	)
	expect(result.html).toContain('https://cdn.example.test/static/images/example.png')
	expect(result.html).not.toContain('javascript:')
	expect(result.html).toContain('<mark>yes</mark>')
})

it('withdraws a saved revision independently of old EXIF and unsaved form values', () => {
	const photo = {
		type: 'image' as const,
		original: '',
		src: '/art/ridge.webp',
		alt: '',
		caption: '',
		edit: initialEdits,
		exif: blankExif
	}
	const live = save(db, { ...empty('visions'), title: 'Legacy', slug: 'legacy-photo', media: [photo] }, 'publish')
	const legacy = { ...live, media: [{ ...photo, exif: { ...blankExif, iso: 'auto', aperture: 'f/2', taken: '2018' } }] }
	db.prepare('UPDATE items SET draft=?,live=? WHERE id=?').run(JSON.stringify(legacy), JSON.stringify(legacy), live.id)
	const draft = save(db, { ...legacy, title: 'Saved edit' }, 'draft')
	expect(() => save(db, { ...legacy, id: '', version: 0, slug: 'new-photo' }, 'draft')).toThrow()
	expect(() => save(db, live, 'withdraw')).toThrow(/conflict/)
	const withdrawn = save(db, { id: draft.id, version: draft.version, title: '', media: [] }, 'withdraw')
	expect(withdrawn.live).toBe(false)
	expect(withdrawn.title).toBe('Saved edit')
	expect(withdrawn.media).toEqual(legacy.media)
	expect(detail(db, 'visions', 'zh', 'legacy-photo')).toBeNull()
})

it('resolves reference-style images before applying CDN paths and keeps link targets separate', () => {
	const result = render(
		'![封面][cover]\n\n[链接][cover]\n\n[cover]: /art/coast.webp?view=small#detail "海边"',
		'https://cdn.example.test'
	)
	expect(result.html).toMatch(
		/<img [^>]*src="https:\/\/cdn\.example\.test\/static\/[a-f0-9]{32}\/art\/coast\.webp\?view=small#detail"/
	)
	expect(result.html).toContain('loading="lazy"')
	expect(result.html).toContain('alt="封面"')
	expect(result.html).toContain('title="海边"')
	expect(result.html).toContain('<a href="/art/coast.webp?view=small#detail"')
	for (const ref of ['![photo][]', '![photo]']) {
		const image = render(`${ref}\n\n[photo]: /art/coast.webp`, 'https://cdn.example.test')
		expect(image.html).toMatch(/<img [^>]*src="https:\/\/cdn\.example\.test\/static\/[a-f0-9]{32}\/art\/coast\.webp"/)
		expect(image.html).toContain('loading="lazy"')
	}
	expect(render('![封面][bad]\n\n[bad]: javascript:invalid').html).not.toContain('javascript:')
})
it('renders callout blocks without placing an aside inside a paragraph', () => {
	const { html } = render('正文。\n\n<Callout>**重点**</Callout>\n\n正文中有 <Marker>标记</Marker>。')
	expect(html).toContain('<aside><strong>重点</strong></aside>')
	expect(html).not.toContain('<p><aside>')
	expect(html).toContain('<p>正文中有 <mark>标记</mark>。</p>')
	expect(render('说明 <Callout>提示</Callout> 更多').html).toContain('<span class="mdx-callout">提示</span>')
	expect(render('<Marker>\n\n第一段\n\n第二段\n\n</Marker>').html).toMatch(
		/<div class="mdx-marker">\s*<p>第一段<\/p>\s*<p>第二段<\/p>\s*<\/div>/
	)
})
