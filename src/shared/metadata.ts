import { asset, href, pageSize, url } from './models'
import type { Page } from './page'

export const labels = {
	home: ['首页', 'Home'],
	posts: ['文章', 'Posts'],
	visions: ['影像', 'Visions'],
	things: ['造物', 'Things'],
	about: ['关于', 'About']
} as const
const descriptions = {
	home: [
		'支线的个人博客，记录软件开发、摄影与动手造物的过程。',
		'Forkpath’s personal journal of code, photography and things made by hand.'
	],
	posts: [
		'支线的技术文章和个人随笔。按标题、标签或正文查找文章。',
		'Browse technical notes and personal essays by Forkpath. Search titles, tags and text.'
	],
	visions: [
		'支线的摄影、视频和设计合集，可按年份、类型、分类和标签浏览。',
		'Explore Forkpath’s photography, films and designs by year, medium, category or tag.'
	],
	things: [
		'支线的造物记录，收录软件项目、硬件实验和手工制作过程。',
		'Software projects, hardware experiments and DIY builds by Forkpath.'
	],
	about: ['关于支线、这个博客和我的联系方式。', 'About Forkpath, the journal and how to get in touch.']
} as const

// Both sitemap and <head> use the same reciprocal cluster. Only call for paired pages.
export function alternates(base: string, path: string) {
	const zh = base + url('zh', path)
	return [
		{ rel: 'alternate', hrefLang: 'zh-CN', href: zh },
		{ rel: 'alternate', hrefLang: 'en', href: base + url('en', path) },
		{ rel: 'alternate', hrefLang: 'x-default', href: zh }
	]
}
function sectionPath(page: Page) {
	return page.section === 'home' ? '' : `/${page.section}`
}
export function languagePath(page: Page) {
	const { locale, item } = page
	return url(locale === 'en' ? 'zh' : 'en', sectionPath(page) + (item?.translated ? `/${item.slug}` : ''))
}

function structuredData(page: Page, canonical: string, title: string, description: string, cover: string) {
	const { base, locale, section, item, catalog } = page
	const author = {
		'@type': 'Person',
		'@id': `${base}/about#person`,
		name: 'Forkpath',
		alternateName: '支线',
		url: base + url(locale, '/about')
	}
	const common = {
		'@context': 'https://schema.org',
		url: canonical,
		name: item?.title || title,
		description,
		inLanguage: locale === 'zh' ? 'zh-CN' : 'en',
		author
	}
	if (section === 'about')
		return {
			...common,
			'@type': 'ProfilePage',
			mainEntity: { ...author, image: new URL(asset('/avatar.webp', page.cdn), base).href }
		}
	if (section === 'home')
		return { ...common, '@type': 'WebSite', name: 'Forkpath', alternateName: '支线', image: cover }
	if (!item)
		return {
			...common,
			'@type': 'CollectionPage',
			mainEntity: {
				'@type': 'ItemList',
				numberOfItems: catalog.total,
				itemListElement: catalog.items.map((card, i) => ({
					'@type': 'ListItem',
					position: (catalog.page - 1) * pageSize + i + 1,
					url: base + href(card),
					name: card.title
				}))
			}
		}
	const work = {
		...common,
		headline: item.title,
		datePublished: item.date,
		dateModified: item.modified,
		keywords: item.keywords || item.tags.join(', '),
		mainEntityOfPage: canonical,
		image: item.cover && !item.video ? cover : undefined
	}
	if (item.kind === 'visions')
		return {
			...work,
			'@type': 'ImageGallery',
			hasPart: item.media.map((media) => ({
				'@type': media.type === 'video' ? 'VideoObject' : 'ImageObject',
				contentUrl: new URL(media.src, base).href,
				name: media.alt || media.caption || item.title,
				caption: media.caption || undefined,
				creditText: media.exif.credit || undefined,
				width: media.width,
				height: media.height
			}))
		}
	if (item.kind === 'things') return { ...work, '@type': 'CreativeWork', genre: item.projectType || undefined }
	return { ...work, '@type': 'BlogPosting' }
}

export function head(page: Page) {
	const { locale, base, item, section, filters, cdn } = page
	const en = locale === 'en'
	const path = sectionPath(page) + (item ? `/${item.slug}` : '')
	const canonical = base + url(locale, path) + (filters.page > 1 ? `?page=${filters.page}` : '')
	const suffix = filters.page > 1 ? (en ? ` · Page ${filters.page}` : ` · 第 ${filters.page} 页`) : ''
	const title = `${item?.title || labels[section][en ? 1 : 0]}${suffix} · ${en ? 'Forkpath' : '支线 Forkpath'}`
	const description =
		item?.abstract.trim() ||
		item?.excerpt ||
		item?.media[0]?.caption ||
		item?.title ||
		descriptions[section][en ? 1 : 0]
	const cover = new URL(item?.cover && !item.video ? item.cover : asset('/art/coast.webp', cdn), base).href
	const schema = structuredData(page, canonical, title, description, cover)
	const filtered = !!(filters.q || filters.tag || filters.medium || filters.category || filters.year)
	const paired = !filtered && filters.page === 1 && (!item || item.translated)
	return {
		meta: [
			{ title },
			{ name: 'description', content: description },
			{ name: 'robots', content: filtered ? 'noindex,follow' : 'index,follow,max-image-preview:large' },
			{ name: 'keywords', content: item?.keywords || item?.tags.join(',') || 'Forkpath' },
			{ property: 'og:type', content: item?.kind === 'posts' ? 'article' : 'website' },
			{ property: 'og:site_name', content: 'Forkpath' },
			{ property: 'og:title', content: title },
			{ property: 'og:description', content: description },
			{ property: 'og:url', content: canonical },
			{ property: 'og:image', content: cover },
			{ name: 'twitter:card', content: 'summary_large_image' }
		],
		links: [{ rel: 'canonical', href: canonical }, ...(paired ? alternates(base, path) : [])],
		scripts: [{ type: 'application/ld+json', children: JSON.stringify(schema).replaceAll('<', '\\u003c') }]
	}
}
