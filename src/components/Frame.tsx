import { ArrowUpRight, Menu, Monitor, Moon, Search, Sun, X } from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { siGithub, siWechat, siX, siXiaohongshu, siYoutube } from 'simple-icons'
import { call, recordView } from '../shared/client'
import { labels } from '../shared/metadata'
import { asset, href, networks, url } from '../shared/models'
import type { Page } from '../shared/page'

export function Logo({ home = '/' }: { home?: string }) {
	return (
		<a href={home} className='brand' aria-label='Forkpath'>
			<svg viewBox='0 0 36 36' aria-hidden='true'>
				<path d='M7 32V15Q7 5 17 5H27M7 28Q10 17 19 17H30' fill='none' stroke='currentColor' strokeWidth='5.4' />
				<circle cx='27' cy='29' r='3.5' fill='var(--blue)' />
			</svg>
			forkpath
		</a>
	)
}
export function Theme({ en }: { en: boolean }) {
	const [mode, set] = useState('system')
	useEffect(() => {
		set(document.documentElement.dataset.theme || 'system')
	}, [])
	const ref = useRef<HTMLDivElement>(null)
	const trigger = useRef<HTMLButtonElement>(null)
	const [open, toggle] = useState(false)
	const options = [
		['system', en ? 'System' : '跟随系统', Monitor],
		['light', en ? 'Light' : '浅色', Sun],
		['dark', en ? 'Dark' : '深色', Moon]
	] as const
	const [, name, Icon] = options.find(([key]) => key === mode) ?? options[0]
	const title = (en ? 'Theme · ' : '主题 · ') + name
	useEffect(() => {
		if (!open) return
		function close(e: PointerEvent) {
			if (!ref.current?.contains(e.target as Node)) toggle(false)
		}
		function onEscape(e: KeyboardEvent) {
			if (e.key === 'Escape') {
				toggle(false)
				trigger.current?.focus()
			}
		}
		document.addEventListener('pointerdown', close)
		document.addEventListener('keydown', onEscape)
		return () => {
			document.removeEventListener('pointerdown', close)
			document.removeEventListener('keydown', onEscape)
		}
	}, [open])
	return (
		<div ref={ref} className='relative'>
			<button
				type='button'
				className='icon'
				aria-label={title}
				ref={trigger}
				title={title}
				aria-expanded={open}
				onClick={() => toggle(!open)}
			>
				<Icon size={19} />
			</button>
			{open && (
				<div className='absolute z-20 top-full right-0 mt-1 w-36 rounded-xl border border-line bg-paper p-1 shadow-lg'>
					{options.map(([key, label, OptionIcon]) => (
						<button
							type='button'
							key={key}
							className='w-full p-3 text-sm flex gap-3 items-center rounded-lg hover:bg-soft aria-pressed:text-accent'
							aria-pressed={mode === key}
							onClick={() => {
								set(key)
								document.documentElement.dataset.theme = key
								localStorage.setItem('theme', key)
								trigger.current?.focus()
								toggle(false)
							}}
						>
							<OptionIcon size={16} />
							{label}
						</button>
					))}
				</div>
			)}
		</div>
	)
}
function SearchDialog({ page }: { page: Page }) {
	const dialog = useRef<HTMLDialogElement>(null)
	const en = page.locale === 'en'
	const [q, set] = useState('')
	const [suggestions, show] = useState<{ query: string; items: Page['catalog']['items'] | null }>()
	const query = q.trim()
	const matches = suggestions?.query === query ? suggestions.items : undefined
	useEffect(() => {
		function key(e: KeyboardEvent) {
			if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
				e.preventDefault()
				dialog.current?.showModal()
			}
		}
		document.addEventListener('keydown', key)
		return () => document.removeEventListener('keydown', key)
	}, [])
	useEffect(() => {
		if (!query) return
		const controller = new AbortController()
		const timer = setTimeout(() => {
			call<Page['catalog']>('list', { q: query, kind: 'posts', locale: page.locale }, controller.signal)
				.then(({ items }) => {
					if (!controller.signal.aborted) show({ query, items })
				})
				.catch(() => {
					if (!controller.signal.aborted) show({ query, items: null })
				})
		}, 180)
		return () => {
			clearTimeout(timer)
			controller.abort()
		}
	}, [page.locale, query])
	return (
		<>
			<button
				type='button'
				className='icon'
				aria-label={en ? 'Search' : '搜索'}
				onClick={() => dialog.current?.showModal()}
			>
				<Search size={20} />
			</button>
			<dialog
				ref={dialog}
				className='search-dialog'
				aria-label={en ? 'Search posts' : '搜索文章'}
				onClose={() => {
					set('')
					show(undefined)
				}}
			>
				<form action={url(page.locale, '/posts')} className='flex items-center gap-3'>
					<Search size={20} />
					<input
						className='flex-1 min-w-0'
						aria-label={en ? 'Search posts' : '搜索文章'}
						name='q'
						maxLength={100}
						value={q}
						onChange={(e) => {
							if (e.target.value.trim() !== query) show(undefined)
							set(e.target.value)
						}}
						placeholder={en ? 'Search titles, tags or text' : '搜索标题、标签或正文'}
					/>
					<button type='button' aria-label={en ? 'Close' : '关闭'} onClick={() => dialog.current?.close()}>
						<X size={19} />
					</button>
				</form>
				{query && !matches?.length && (
					<p className='py-3 text-sm text-muted line-top' role='status'>
						{matches === undefined
							? en
								? 'Searching…'
								: '正在搜索…'
							: matches === null
								? en
									? 'Suggestions unavailable. Try the full results below.'
									: '暂时无法加载建议，请查看完整搜索结果。'
								: en
									? 'No posts found.'
									: '没有找到匹配的文章。'}
					</p>
				)}
				{matches?.map((item) => (
					<a className='block py-3 line-top' href={href(item)} key={item.id}>
						{item.title}
					</a>
				))}
				{query && (
					<a
						className='block pt-3 line-top text-sm text-accent'
						href={`${url(page.locale, '/posts')}?q=${encodeURIComponent(query)}`}
					>
						{en ? 'View results' : '查看搜索结果'} →
					</a>
				)}
			</dialog>
		</>
	)
}
function Tracking({ page }: { page: Page }) {
	useEffect(() => {
		const { ga, baidu } = page.stats
		const w = window as Window & { dataLayer?: unknown[]; _hmt?: unknown[]; __forkpathProbe?: boolean }
		const script = (src: string) => {
			const el = document.createElement('script')
			el.async = true
			el.src = src
			document.head.append(el)
		}
		if (navigator.doNotTrack === '1') return
		if (!w.__forkpathProbe) recordView()
		if (ga && !w.dataLayer) {
			w.dataLayer = []
			function gtag(..._args: unknown[]) {
				// biome-ignore lint/complexity/noArguments: gtag consumes the Arguments object
				w.dataLayer?.push(arguments)
			}
			gtag('js', new Date())
			gtag('config', ga)
			script(`https://www.googletagmanager.com/gtag/js?id=${ga}`)
		}
		if (baidu && !w._hmt) {
			w._hmt = []
			script(`https://hm.baidu.com/hm.js?${baidu}`)
		}
	}, [page.stats])
	return null
}
const icons = { github: siGithub, x: siX, wechat: siWechat, youtube: siYoutube, xiaohongshu: siXiaohongshu }
export function Frame({ page, children, other }: { page: Page; children: ReactNode; other: string }) {
	const { locale, section, social } = page
	const en = locale === 'en'
	const [open, toggle] = useState(false)
	return (
		<div className='min-h-dvh flex flex-col'>
			<a className='sr-only focus:not-sr-only' href='#main'>
				{en ? 'Skip to content' : '跳至正文'}
			</a>
			<header className='site-head'>
				<div className='wrap topbar'>
					<Logo home={url(locale)} />
					<nav className={open ? 'site-nav open' : 'site-nav'}>
						{(Object.keys(labels) as Array<keyof typeof labels>).map((k) => (
							<a
								key={k}
								href={url(locale, k === 'home' ? '' : `/${k}`)}
								aria-current={section === k ? 'page' : undefined}
							>
								{labels[k][en ? 1 : 0]}
							</a>
						))}
					</nav>
					<div className='tools'>
						<SearchDialog page={page} />
						<i />
						<a href={other} hrefLang={en ? 'zh' : 'en'} aria-label={en ? '中文' : 'English'} className='language'>
							{en ? '中' : 'EN'}
						</a>
						<Theme en={en} />
						<button
							type='button'
							aria-label={en ? 'Menu' : '菜单'}
							className='icon md:hidden!'
							aria-expanded={open}
							onClick={() => toggle(!open)}
						>
							{open ? <X /> : <Menu />}
						</button>
					</div>
				</div>
			</header>
			<main id='main' className='wrap flex-1'>
				{children}
			</main>
			<footer className='wrap flex flex-wrap items-center justify-between gap-5'>
				<span>© {new Date().getFullYear()} Forkpath</span>
				<div className='flex gap-5 items-center'>
					{networks.map((k) => {
						const icon = icons[k]
						const svg = (
							<svg
								key={k}
								viewBox='0 0 24 24'
								fill='currentColor'
								width={k === 'xiaohongshu' ? 28 : 18}
								height={k === 'xiaohongshu' ? 28 : 18}
								aria-hidden='true'
							>
								<path d={icon.path} />
							</svg>
						)
						return social[k] ? (
							<a
								key={k}
								target='_blank'
								rel='noopener noreferrer'
								aria-label={icon.title}
								title={icon.title}
								href={asset(social[k], page.cdn)}
							>
								{svg}
							</a>
						) : (
							<span key={k} className='opacity-40' title={icon.title}>
								{svg}
							</span>
						)
					})}
				</div>
			</footer>
			<Tracking page={page} />
		</div>
	)
}
export function More({ to, children }: { to: string; children: ReactNode }) {
	return (
		<a href={to} className='more'>
			{children}
			<ArrowUpRight size={16} />
		</a>
	)
}
