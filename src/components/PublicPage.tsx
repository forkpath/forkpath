import { notFound, useLoaderData } from '@tanstack/react-router'
import { head, languagePath } from '../shared/metadata'
import { asset, type Kind, pageSize, querySchema } from '../shared/models'
import { type Page, readPage } from '../shared/page'
import { Catalog } from './Catalog'
import { Detail } from './Detail'
import { Frame } from './Frame'

export function pageOptions(section: Kind | 'home' | 'about') {
	return {
		loader: async ({ location }: { location: { pathname: string; searchStr: string } }) => {
			const parts = location.pathname.split('/').filter(Boolean)
			const locale = parts[0] === 'en' ? 'en' : 'zh'
			if (locale === 'en') parts.shift()
			if (
				(parts.shift() ?? '') !== (section === 'home' ? '' : section) ||
				parts.length > 1 ||
				(parts[0] && !/^[a-z0-9-]{1,120}$/.test(parts[0]))
			)
				throw notFound()
			const filters = querySchema.parse(
				parts[0] || section === 'home' || section === 'about'
					? {}
					: Object.fromEntries(new URLSearchParams(location.searchStr))
			)
			const page = await readPage({ data: { locale, section, slug: parts[0], filters } })
			if (parts[0] && !page.item) throw notFound()
			if (
				!page.item &&
				section !== 'about' &&
				section !== 'home' &&
				filters.page > Math.max(1, Math.ceil(page.catalog.total / pageSize))
			)
				throw notFound()
			return page
		},
		head: ({ loaderData }: { loaderData?: Page }) => (loaderData ? head(loaderData) : {}),
		component: PublicPage
	}
}
function PublicPage() {
	const page = useLoaderData({ strict: false }) as Page
	const en = page.locale === 'en'
	// Keep portable filters for readers. Search results are excluded from language clusters.
	const filters = new URLSearchParams()
	if (!page.item && page.section === 'visions') {
		if (page.filters.medium) filters.set('medium', page.filters.medium)
		if (page.filters.year) filters.set('year', page.filters.year)
	} else if (page.filters.q) filters.set('q', page.filters.q)
	const other = languagePath(page) + (filters.size ? `?${filters}` : '')
	return (
		<Frame page={page} other={other}>
			{page.item ? (
				<Detail page={page} item={page.item} />
			) : page.section === 'about' ? (
				<section className='about mx-auto max-w-3xl py-16 md:py-28'>
					<img
						className='mb-8 size-24 rounded-full object-cover'
						src={asset('/avatar.webp', page.cdn)}
						alt='Forkpath'
					/>
					<h1 className='mb-6 text-4xl font-bold'>{en ? 'About Forkpath' : '关于支线'}</h1>
					<div className='prose'>
						<p>
							{en
								? 'A student of Bayesian thinking, optimistic about AI, learning from nature and trying to be a friend to time.'
								: '贝叶斯主义门徒，AI 拯救派，信仰道法自然，愿做时间之友。'}
						</p>
						<p>
							{en
								? 'I write about software, collect images and document the things I build. This is my corner of the web.'
								: '我在这里写下开发过程中的发现，收集镜头里的片段，也记录从想法到实物的过程。'}
						</p>
						<a href='mailto:forkpath@gmail.com'>forkpath@gmail.com ↗</a>
					</div>
					<img className='drawing mt-12' src={asset('/art/coast.webp', page.cdn)} alt='' />
				</section>
			) : (
				<Catalog key={JSON.stringify(page.filters)} page={page} />
			)}
		</Frame>
	)
}
