import { ArrowRight, ChevronLeft, ChevronRight, LayoutGrid, List, Pin, Play, Search } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Card } from '../server/content'
import { call } from '../shared/client'
import { labels } from '../shared/metadata'
import { asset, href, pageSize, url } from '../shared/models'
import type { Page } from '../shared/page'
import { More } from './Frame'

function Hero({ page }: { page: Page }) {
	const en = page.locale === 'en'
	return (
		<section className='hero'>
			<div className='hero-copy'>
				<h1>
					{en ? 'Hi, I’m ' : '你好，我是'}
					<span>
						{en ? 'Forkpath' : '支线'}
						<svg viewBox='0 0 126 14' preserveAspectRatio='none' aria-hidden='true'>
							<path
								d='M2 10Q48 -2 123 5Q76 4 45 12'
								fill='none'
								stroke='currentColor'
								strokeWidth='3.1'
								strokeLinecap='round'
								strokeLinejoin='round'
							/>
						</svg>
					</span>
				</h1>
				<p>{en ? 'I write code, take photos and make things.' : '写代码，拍照片，做一些有趣的东西。'}</p>
				<a className='intro-link' href={url(page.locale, '/about')}>
					{en ? 'More about me' : '更多关于我'}
					<ArrowRight size={15} />
				</a>
			</div>
			<img
				src={asset('/art/coast.webp', page.cdn)}
				className='drawing'
				width='1800'
				height='667'
				alt=''
				fetchPriority='high'
			/>
		</section>
	)
}
export function Cover({ card, lazy = false }: { card: Card; lazy?: boolean }) {
	if (!card.cover)
		return (
			<div className='fallback'>
				{card.kind} / {card.date.slice(0, 4)}
			</div>
		)
	return card.video ? (
		<video muted playsInline preload='metadata' src={`${card.cover}#t=0.1`} aria-label={card.title} />
	) : (
		<img src={card.cover} loading={lazy ? 'lazy' : 'eager'} alt='' />
	)
}
export function Cards({ items, list = false }: { items: Card[]; list?: boolean }) {
	return (
		<div className={`cards ${list ? 'rows' : 'tiles'} ${items[0]?.kind || ''}`}>
			{items.map((item, i) => {
				const en = item.locale === 'en'
				const pin = item.pinned && (
					<Pin
						role='img'
						aria-label={en ? 'Pinned' : '置顶'}
						size={13}
						fill='currentColor'
						className='text-accent rotate-35'
					/>
				)
				return (
					<article key={item.id}>
						<a href={href(item)}>
							<div className='art'>
								<Cover card={item} lazy={i > 2} />
								{item.video && <Play className='absolute top-4 left-4 text-white' />}
							</div>
							<div className='card-copy'>
								{item.kind === 'posts' && (
									<div className='meta'>
										{pin}
										<time>{item.date.replaceAll('-', '.')}</time>
										<b />
										{item.tags[0] || (en ? 'Notes' : '随笔')}
										<b />
										{item.minutes}
										{en ? ' min' : ' 分钟'}
									</div>
								)}
								{item.kind === 'things' && (
									<span className='project-type inline-flex gap-2 items-center'>
										{pin}
										{item.projectType || (en ? 'Project' : '项目')} / {item.date.slice(0, 4)}
									</span>
								)}
								<h3>{item.title}</h3>
								{item.kind === 'visions' ? (
									<div className='meta'>
										{pin}
										{item.date}
										<b />
										{item.category || item.medium}
										<b />
										{item.count}
										{en ? ' works' : ' 件作品'}
									</div>
								) : (
									<p>{item.abstract}</p>
								)}
							</div>
						</a>
					</article>
				)
			})}
		</div>
	)
}
function Filters({ page }: { page: Page }) {
	const { kind, locale, facets, filters } = page
	const en = locale === 'en'
	function select(name: 'tag' | 'year' | 'category' | 'medium', label: string, values: string[]) {
		return (
			<select
				name={name}
				aria-label={label}
				defaultValue={filters[name]}
				onChange={(e) => e.target.form?.requestSubmit()}
			>
				<option value=''>{label}</option>
				{values.map((value) => (
					<option key={value} value={value}>
						{name === 'medium' && !en
							? ({ photo: '摄影', video: '视频', design: '设计' } as Record<string, string>)[value]
							: value}
					</option>
				))}
			</select>
		)
	}
	return (
		<form className='filters' action={url(locale, `/${kind}`)}>
			{kind === 'visions' ? (
				<>
					{select('year', en ? 'All years' : '全部年份', facets.years)}
					{select('medium', en ? 'All types' : '全部类型', ['photo', 'video', 'design'])}
					{select('category', en ? 'Categories' : '全部分类', facets.categories)}
				</>
			) : (
				<label>
					<Search size={17} />
					<input
						name='q'
						maxLength={100}
						defaultValue={filters.q}
						placeholder={en ? 'Search titles, tags or text' : '搜索标题、标签或正文'}
						aria-label={en ? 'Search' : '搜索'}
					/>
				</label>
			)}
			{select('tag', en ? 'All tags' : '全部标签', facets.tags)}
			<button type='submit' className='btn'>
				{kind === 'visions' ? (en ? 'Filter' : '筛选') : en ? 'Search' : '搜索'}
			</button>
			<a href={url(locale, `/${kind}`)}>{en ? 'Reset' : '重置'}</a>
		</form>
	)
}
export function Catalog({ page }: { page: Page }) {
	const { catalog, kind, locale, section, filters } = page
	const home = section === 'home'
	const en = locale === 'en'
	const [list, change] = useState(false)
	const [items, setItems] = useState(catalog.items)
	const [num, next] = useState(catalog.page)
	const [failed, fail] = useState(false)
	const ref = useRef<HTMLDivElement>(null)
	const pages = Math.ceil(catalog.total / pageSize)
	useEffect(() => {
		change(localStorage.getItem('layout') === 'list')
	}, [])
	useEffect(() => {
		if (!ref.current || num >= pages || home || failed || !matchMedia('(max-width: 767px)').matches) return
		const controller = new AbortController()
		const observer = new IntersectionObserver(
			(entries) => {
				if (!entries[0].isIntersecting) return
				observer.disconnect()
				call<Page['catalog']>('list', { kind, locale, ...filters, page: num + 1 }, controller.signal)
					.then((batch) => {
						setItems((previous) => [
							...previous,
							...batch.items.filter((i) => !previous.some((old) => old.id === i.id))
						])
						next(num + 1)
					})
					.catch(() => {
						if (!controller.signal.aborted) fail(true)
					})
			},
			{ rootMargin: '240px' }
		)
		observer.observe(ref.current)
		return () => {
			observer.disconnect()
			controller.abort()
		}
	}, [num, pages, home, kind, locale, filters, failed])
	function toggle(value: boolean) {
		change(value)
		localStorage.setItem('layout', value ? 'list' : 'grid')
	}
	function pageLink(n: number) {
		const query = new URLSearchParams()
		for (const [k, v] of Object.entries(filters)) if (v && k !== 'page') query.set(k, String(v))
		if (n > 1) query.set('page', String(n))
		return url(locale, `/${kind}`) + (query.size ? `?${query}` : '')
	}
	const Heading = home ? 'h2' : 'h1'
	return (
		<>
			{home && <Hero page={page} />}
			<section className={home ? 'latest' : 'archive'}>
				<div className='section-head'>
					<Heading>{home ? (en ? 'Latest posts' : '最新文章') : labels[kind][en ? 1 : 0]}</Heading>
					<div className='flex items-center gap-5'>
						{home && <More to={url(locale, '/posts')}>{en ? 'All posts' : '全部文章'}</More>}
						{kind === 'posts' && (
							<div className='switch'>
								<button
									type='button'
									aria-label={en ? 'Grid' : '网格视图'}
									aria-pressed={!list}
									onClick={() => toggle(false)}
								>
									<LayoutGrid size={17} />
								</button>
								<button
									type='button'
									aria-label={en ? 'List' : '列表视图'}
									aria-pressed={list}
									onClick={() => toggle(true)}
								>
									<List size={18} />
								</button>
							</div>
						)}
					</div>
				</div>
				{!home && <Filters page={page} />}
				{items.length ? (
					<Cards items={items} list={kind === 'posts' && list} />
				) : (
					<p className='py-24 text-center text-muted'>{en ? 'No matching entries.' : '暂时没有符合条件的内容。'}</p>
				)}
				{home && pages > 1 && (
					<div className='mt-14 text-center'>
						<More to={url(locale, '/posts')}>{en ? 'Browse all posts' : '浏览全部文章'}</More>
					</div>
				)}
				{!home && pages > 1 && (
					<div className='pagination' ref={ref}>
						{catalog.page > 1 && (
							<a aria-label={en ? 'Previous' : '上一页'} href={pageLink(catalog.page - 1)}>
								<ChevronLeft size={18} />
							</a>
						)}
						{Array.from({ length: pages }, (_, i) => i + 1)
							.filter((n) => Math.abs(n - num) <= 2 || n === 1 || n === pages)
							.map((n) => (
								<a aria-current={n === num ? 'page' : undefined} key={n} href={pageLink(n)}>
									{n}
								</a>
							))}
						{num < pages && (
							<a href={pageLink(num + 1)} aria-label={en ? 'Next' : '下一页'}>
								<ChevronRight size={18} />
							</a>
						)}
					</div>
				)}
			</section>
		</>
	)
}
