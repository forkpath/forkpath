import { BarChart3, BookOpen, Boxes, Camera, LogOut, MessageSquare, Plus, Share2, Tags } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Logo, Theme } from '../components/Frame'
import type { Dashboard } from '../server/api'
import { call, RequestError } from '../shared/client'
import { type Entry, empty, type Item, networks, type Social } from '../shared/models'
import { Editor } from './Editor'
import type { Text } from './MediaEditor'
import { Overview } from './Overview'
import './console.css'

const sections = {
	analytics: ['概览', 'Overview', BarChart3],
	posts: ['文章', 'Posts', BookOpen],
	visions: ['影像', 'Visions', Camera],
	things: ['造物', 'Things', Boxes],
	taxonomy: ['标签与分类', 'Taxonomy', Tags],
	comments: ['评论', 'Comments', MessageSquare],
	social: ['社媒链接', 'Social links', Share2]
} as const
type Tab = keyof typeof sections
export function Console() {
	const [en, language] = useState(false)
	const t: Text = (zh, enText) => (en ? enText : zh)
	const [tab, select] = useState<Tab>('analytics')
	const [data, set] = useState<Dashboard | null>(null)
	const [loading, load] = useState(true)
	const [error, warn] = useState('')
	const [signedIn, authorize] = useState(false)
	const contentRequest = useRef<AbortController | null>(null)
	const [item, edit] = useState<Item | null>(null)
	const [query, search] = useState('')
	const expired = useCallback(() => {
		contentRequest.current?.abort()
		authorize(false)
		set(null)
		edit(null)
		select('analytics')
	}, [])
	const refresh = useCallback(
		async (confirmed?: Entry) => {
			contentRequest.current?.abort()
			const controller = new AbortController()
			contentRequest.current = controller
			warn('')
			// A committed revision remains the diff baseline and the list's latest
			// entry even when refreshing related content fails.
			if (confirmed) {
				set(
					(current) =>
						current && {
							...current,
							items: [confirmed, ...current.items.filter((entry) => entry.id !== confirmed.id)]
						}
				)
			}
			try {
				const result = await call<Dashboard>('content', {}, controller.signal)
				if (!controller.signal.aborted) set(result)
			} catch (e) {
				if (controller.signal.aborted) return
				if (e instanceof RequestError && e.status === 401) expired()
				else warn((e as Error).message)
			}
		},
		[expired]
	)
	useEffect(() => {
		language(localStorage.getItem('console-lang') === 'en')
		const controller = new AbortController()
		void call('session', {}, controller.signal)
			.then(() => {
				if (!controller.signal.aborted) authorize(true)
			})
			.catch((e) => {
				if (!controller.signal.aborted && !(e instanceof RequestError && e.status === 401)) warn((e as Error).message)
			})
			.finally(() => {
				if (!controller.signal.aborted) load(false)
			})
		return () => {
			controller.abort()
			contentRequest.current?.abort()
		}
	}, [])
	useEffect(() => {
		document.documentElement.lang = en ? 'en' : 'zh-CN'
	}, [en])
	async function run(action: string, payload: unknown) {
		warn('')
		try {
			await call(action, payload)
			if (action === 'login') return authorize(true)
			if (action === 'logout') return expired()
			await refresh()
			if (action === 'social') warn(t('已保存', 'Saved'))
		} catch (e) {
			if (action !== 'login' && e instanceof RequestError && e.status === 401) expired()
			else warn((e as Error).message)
		}
	}
	const controls = (
		<div className='flex gap-4 items-center'>
			<button
				type='button'
				className='text-sm'
				onClick={() => {
					language(!en)
					localStorage.setItem('console-lang', en ? 'zh' : 'en')
				}}
			>
				{en ? '中' : 'EN'}
			</button>
			<Theme en={en} />
		</div>
	)
	if (loading)
		return (
			<div className='flex h-dvh justify-center items-center'>
				<Logo />
			</div>
		)
	if (!signedIn)
		return (
			<main className='login'>
				<form
					className='panel grid gap-6'
					onSubmit={(e) => {
						e.preventDefault()
						void run('login', { password: new FormData(e.currentTarget).get('password') })
					}}
				>
					<div className='flex items-center justify-between'>
						<Logo />
						{controls}
					</div>
					<h1>Console</h1>
					<label>
						{t('管理密码', 'Password')}
						<input required className='field' type='password' name='password' autoComplete='current-password' />
					</label>
					<button className='btn primary' type='submit'>
						{t('登录', 'Sign in')}
					</button>
					{error && <p role='alert'>{error}</p>}
				</form>
			</main>
		)
	const kind = tab === 'posts' || tab === 'visions' || tab === 'things' ? tab : null
	return (
		<div className='console'>
			<header className='console-head'>
				<Logo />
				<span className='flex-1 text-muted text-xs'>/ Console</span>
				{controls}
				<button
					type='button'
					aria-label={t('退出登录', 'Sign out')}
					disabled={!!item}
					onClick={() => run('logout', {})}
				>
					<LogOut size={17} />
				</button>
			</header>
			<div className={item ? 'desk writing' : 'desk'}>
				{!item && (
					<nav>
						{(Object.keys(sections) as Tab[]).map((key) => {
							const [zh, eng, Icon] = sections[key]
							return (
								<button
									key={key}
									type='button'
									aria-current={key === tab ? 'page' : undefined}
									onClick={() => {
										select(key)
										warn('')
										search('')
										contentRequest.current?.abort()
										set(null)
										if (key !== 'analytics') void refresh()
									}}
								>
									<Icon size={18} />
									{t(zh, eng)}
								</button>
							)
						})}
					</nav>
				)}
				<main>
					{error && (
						<p role='status' className='mb-4 text-sm text-accent'>
							{error}
						</p>
					)}
					{item && data ? (
						<Editor initial={item} data={data} t={t} close={() => edit(null)} refresh={refresh} />
					) : (
						<>
							<div className='flex justify-between items-center mb-6'>
								<h1>{t(sections[tab][0], sections[tab][1])}</h1>
								{kind && data && (
									<button type='button' className='btn primary' onClick={() => edit(empty(kind))}>
										<Plus size={16} />
										{t('新建', 'New')}
									</button>
								)}
							</div>
							{tab === 'analytics' && <Overview t={t} expired={expired} />}
							{tab !== 'analytics' &&
								!data &&
								(error ? (
									<button
										type='button'
										className='btn'
										onClick={() => {
											warn('')
											void refresh()
										}}
									>
										{t('重试', 'Retry')}
									</button>
								) : (
									<p className='text-sm text-muted'>{t('正在加载内容…', 'Loading content…')}</p>
								))}
							{kind && data && (
								<section className='panel'>
									<input
										className='field mb-4 w-full'
										type='search'
										value={query}
										onChange={(e) => search(e.target.value)}
										placeholder={t('查找内容', 'Find content')}
									/>
									{data.items
										.filter(
											(i) =>
												i.kind === kind && `${i.title} ${i.tags.join(' ')}`.toLowerCase().includes(query.toLowerCase())
										)
										.map((i) => (
											<button type='button' key={i.id} className='record text-left w-full' onClick={() => edit(i)}>
												<span className='flex-1'>
													<strong className='block mb-1'>
														{i.pinned ? '↑ ' : ''}
														{i.title}
													</strong>
													<small>
														{i.locale} · {i.date} · /{i.slug}
													</small>
												</span>
												<span className={i.live ? 'text-accent' : 'text-muted'}>
													{i.live ? (i.changed ? t('有修改', 'Edited') : t('已发布', 'Live')) : t('草稿', 'Draft')}
												</span>
											</button>
										))}
								</section>
							)}
							{tab === 'social' && data && (
								<form
									className='panel grid gap-5'
									onSubmit={(e) => {
										e.preventDefault()
										void run('social', Object.fromEntries(new FormData(e.currentTarget)) as Social)
									}}
								>
									{networks.map((name) => (
										<label key={name}>
											{name}
											<input className='field' defaultValue={data.social[name]} name={name} placeholder='https://' />
										</label>
									))}
									<button type='submit' className='btn primary w-fit'>
										{t('保存链接', 'Save links')}
									</button>
								</form>
							)}
							{tab === 'taxonomy' && data && (
								<div className='grid gap-6 lg:grid-cols-2'>
									{['tag', 'category'].map((type) => (
										<div key={type} className='panel'>
											<h2>{type === 'tag' ? t('内容标签', 'Tags') : t('影像分类', 'Vision categories')}</h2>
											{['', ...data.taxonomy.filter((v) => v.type === type).map((v) => v.name)].map((name) => (
												<form
													className='record'
													key={name}
													onSubmit={(e) => {
														e.preventDefault()
														const form = e.currentTarget
														const next = new FormData(form).get('next')
														void run('taxonomy', { type, name, next })
														if (!name) form.reset()
													}}
												>
													<input
														className='field flex-1 min-w-0'
														required
														maxLength={40}
														aria-label={name || type}
														placeholder={t('名称', 'Name')}
														name='next'
														defaultValue={name}
													/>
													<button type='submit'>{name ? t('重命名', 'Rename') : t('添加', 'Add')}</button>
													{name && (
														<button
															type='button'
															onClick={() => {
																if (confirm(`${t('从全部内容移除', 'Remove from all entries')} ${name}?`))
																	void run('taxonomy', { name, next: '', type })
															}}
														>
															{t('移除', 'Remove')}
														</button>
													)}
												</form>
											))}
										</div>
									))}
								</div>
							)}
							{tab === 'comments' && data && (
								<div className='grid gap-4'>
									{!data.comments.length && <div className='panel'>{t('暂无评论', 'No comments')}</div>}
									{data.comments.map((c) => (
										<article className='panel' key={c.id}>
											<p className='text-xs text-muted'>
												{data.items.find((i) => i.id === c.item)?.title} · {c.name} · {c.status}
											</p>
											{c.quote && <blockquote className='text-muted mt-4'>{c.quote}</blockquote>}
											<p className='py-4'>{c.body}</p>
											<div className='flex gap-3'>
												{['approved', 'hidden'].map((status) => (
													<button
														disabled={c.status === status}
														type='button'
														className='btn'
														key={status}
														onClick={() => run('moderate', { id: c.id, status })}
													>
														{status === 'approved' ? t('通过', 'Approve') : t('隐藏', 'Hide')}
													</button>
												))}
											</div>
										</article>
									))}
								</div>
							)}
						</>
					)}
				</main>
			</div>
		</div>
	)
}
