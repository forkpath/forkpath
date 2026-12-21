import { createHash } from 'node:crypto'
import { alternates, labels } from '../shared/metadata'
import { href, type Kind, kinds, type Locale, pageSize, url } from '../shared/models'
import type { Db } from './db'

type Published = {
	kind: Kind
	locale: Locale
	slug: string
	title: string
	abstract: string
	published: number
}
const locales = ['zh', 'en'] as const
function xml(value: string) {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&apos;')
}
function sitemap(base: string, items: Published[]) {
	const pages: string[] = []
	const live = new Set(items.map(href))
	function add(locale: Locale, path: string, paired: boolean, date?: number) {
		const links = paired
			? alternates(base, path)
					.map((link) => `<xhtml:link rel="alternate" hreflang="${link.hrefLang}" href="${xml(link.href)}"/>`)
					.join('')
			: ''
		const lastmod = date === undefined ? '' : `<lastmod>${new Date(date).toISOString()}</lastmod>`
		pages.push(`<url><loc>${xml(base + url(locale, path))}</loc>${lastmod}${links}</url>`)
	}
	for (const locale of locales) {
		add(locale, '', true)
		add(locale, '/about', true)
		for (const kind of kinds) {
			add(locale, `/${kind}`, true)
			const count = items.filter((row) => row.locale === locale && row.kind === kind).length
			// Page numbers in different languages need not contain the same work.
			for (let page = 2; page <= Math.ceil(count / pageSize); page++) add(locale, `/${kind}?page=${page}`, false)
		}
	}
	for (const item of items) {
		const path = `/${item.kind}/${item.slug}`
		add(item.locale, path, live.has(url(item.locale === 'zh' ? 'en' : 'zh', path)), item.published)
	}
	return (
		'<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n' +
		pages.join('\n') +
		'\n</urlset>\n'
	)
}

// Metadata is plain text. An author's line break or Markdown link must not change the index structure.
function markdown(value: string) {
	return value
		.replace(/\s+/gu, ' ')
		.trim()
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replace(/[\\[\]*_`~|]/g, '\\$&')
}
function guide(base: string, items: Published[]) {
	const sections = [
		'# Forkpath · 支线',
		'> 支线的个人博客。中文为默认语言，英文内容位于 /en。\n> A bilingual journal of software, photography and DIY projects.'
	]
	for (const locale of locales) {
		const lang = locale === 'zh' ? 0 : 1
		for (const kind of kinds) {
			const entries = items.filter((row) => row.kind === kind && row.locale === locale)
			if (!entries.length) continue
			const links = entries.map((item) => {
				const summary = markdown(item.abstract)
				return `- [${markdown(item.title)}](${base}${href(item)})${summary ? ` — ${summary}` : ''}`
			})
			sections.push(`## ${labels[kind][lang]}\n\n${links.join('\n')}`)
		}
	}
	sections.push(`## 关于 · About\n\n- [关于支线](${base}/about)\n- [About Forkpath](${base}/en/about)`)
	return `${sections.join('\n\n')}\n`
}

export function discovery(request: Request, path: string, db: Db, base: string) {
	if (request.method !== 'GET' && request.method !== 'HEAD')
		return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })
	let content: string
	if (path === '/robots.txt')
		content = `User-agent: *\nAllow: /\nDisallow: /console\nDisallow: /api/\nDisallow: /_server\nSitemap: ${base}/sitemap.xml\n`
	else {
		// Select only public fields. Avoid deserializing full bodies, private original IDs and draft revisions.
		const items = db
			.prepare(`SELECT kind,locale,slug,published,json_extract(live,'$.title') AS title,json_extract(live,'$.abstract') AS abstract
			FROM items WHERE live IS NOT NULL ORDER BY published DESC,kind,locale,slug`)
			.all() as Published[]
		content = path === '/sitemap.xml' ? sitemap(base, items) : guide(base, items)
	}
	const etag = `"${createHash('sha256').update(content).digest('hex')}"`
	const headers = {
		'Content-Type': path === '/sitemap.xml' ? 'application/xml; charset=utf-8' : 'text/plain; charset=utf-8',
		'Cache-Control': 'public, max-age=0, must-revalidate',
		'X-Content-Type-Options': 'nosniff',
		ETag: `W/${etag}`
	}
	const matches = request.headers
		.get('if-none-match')
		?.split(',')
		.some((value) => value.trim() === '*' || value.trim().replace(/^W\//, '') === etag)
	if (matches) return new Response(null, { status: 304, headers })
	return new Response(request.method === 'HEAD' ? null : content, { headers })
}
