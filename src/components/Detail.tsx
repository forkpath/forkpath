import { ArrowLeft, ArrowUpRight, Quote, ThumbsDown, ThumbsUp, X } from 'lucide-react'
import { type RefObject, useEffect, useRef, useState } from 'react'
import type { Discussion } from '../server/community'
import { call } from '../shared/client'
import { labels } from '../shared/metadata'
import { url } from '../shared/models'
import type { Page } from '../shared/page'
import { Cards, Cover } from './Catalog'

type Article = NonNullable<Page['item']>
function Community({ item, body }: { item: Article; body: RefObject<HTMLDivElement | null> }) {
	const en = item.locale === 'en'
	const [data, set] = useState<Discussion>({ comments: [], likes: 0, dislikes: 0, mine: 0 })
	const [quote, select] = useState('')
	const [selection, update] = useState('')
	const [message, say] = useState('')
	const [busy, wait] = useState(true)
	const field = useRef<HTMLTextAreaElement>(null)
	useEffect(() => {
		void call<Discussion>('discussion', { id: item.id }, AbortSignal.timeout(10000))
			.then(set)
			.catch(() => say(en ? 'Unable to load comments' : '评论加载失败'))
			.finally(() => wait(false))
		function capture() {
			const s = window.getSelection()
			update(
				s && body.current?.contains(s.anchorNode) && body.current.contains(s.focusNode)
					? s.toString().trim().slice(0, 500)
					: ''
			)
		}
		document.addEventListener('selectionchange', capture)
		return () => document.removeEventListener('selectionchange', capture)
	}, [en, item.id, body])
	async function act(action: string, payload: object, form?: HTMLFormElement) {
		wait(true)
		try {
			set(await call<Discussion>(action, { id: item.id, ...payload }))
			if (form) {
				select('')
				form.reset()
				say(en ? 'Submitted for review.' : '已提交，审核通过后显示。')
			}
		} catch (e) {
			say((e as Error).message)
		} finally {
			wait(false)
		}
	}
	return (
		<section className='community' id='comments'>
			<div className='flex gap-3 flex-wrap'>
				{[1, -1].map((n) => {
					const Icon = n === 1 ? ThumbsUp : ThumbsDown
					return (
						<button
							key={n}
							className='btn'
							disabled={busy}
							type='button'
							aria-pressed={data.mine === n}
							aria-label={n === 1 ? (en ? 'Like' : '点赞') : en ? 'Dislike' : '点踩'}
							onClick={() => act('vote', { vote: data.mine === n ? 0 : n })}
						>
							<Icon size={16} />
							{n === 1 ? data.likes : data.dislikes}
						</button>
					)
				})}
				<span className='self-center text-muted text-xs'>
					{en ? 'Select a passage to quote it.' : '选中正文即可引用评论'}
				</span>
			</div>
			{selection && (
				<button
					className='btn primary fixed bottom-8 left-1/2 -translate-x-1/2 z-10 shadow-xl'
					type='button'
					onMouseDown={(e) => e.preventDefault()}
					onClick={() => {
						select(selection)
						field.current?.focus()
						field.current?.scrollIntoView({ block: 'center' })
					}}
				>
					<Quote size={16} />
					{en ? 'Quote' : '引用评论'}
				</button>
			)}
			<h2 className='mt-10 mb-5 text-xl font-semibold'>
				{en ? 'Comments' : '评论'} ({data.comments.length})
			</h2>
			{data.comments.map((c) => (
				<article key={c.id} className='line-top py-5'>
					<strong>{c.name}</strong>{' '}
					<time className='text-xs text-muted'>{new Date(c.at).toISOString().slice(0, 10)}</time>
					{c.quote && <blockquote>{c.quote}</blockquote>}
					<p className='mt-2 whitespace-pre-line break-words'>{c.body}</p>
				</article>
			))}
			<form
				className='grid gap-3'
				onSubmit={(e) => {
					e.preventDefault()
					const form = e.currentTarget
					void act('comment', { ...Object.fromEntries(new FormData(form)), quote }, form)
				}}
			>
				{quote && (
					<blockquote>
						<button
							type='button'
							className='float-right'
							aria-label={en ? 'Remove quote' : '取消引用'}
							onClick={() => select('')}
						>
							<X size={16} />
						</button>
						{quote}
					</blockquote>
				)}
				<textarea
					name='body'
					ref={field}
					aria-label={en ? 'Comment' : '评论内容'}
					placeholder={en ? 'Join the discussion' : '写下你的想法'}
					required
					maxLength={1500}
					rows={4}
				/>
				<div className='flex gap-3'>
					<input
						className='flex-1 min-w-0'
						required
						name='name'
						maxLength={40}
						aria-label={en ? 'Name' : '昵称'}
						placeholder={en ? 'Name' : '昵称'}
					/>
					<button type='submit' className='btn primary' disabled={busy}>
						{en ? 'Submit' : '提交评论'}
					</button>
				</div>
				<p role='status' className='text-sm text-muted'>
					{message}
				</p>
			</form>
		</section>
	)
}
export function Detail({ page, item }: { page: Page; item: Article }) {
	const en = page.locale === 'en'
	const body = useRef<HTMLDivElement>(null)
	return (
		<div className='reading'>
			<a className='more' href={url(page.locale, `/${item.kind}`)}>
				<ArrowLeft size={16} />
				{labels[item.kind][en ? 1 : 0]}
			</a>
			<article>
				<header className='article-head'>
					<div className='meta'>
						{item.date}{' '}
						{item.kind === 'posts' && (
							<>
								<b />
								{item.minutes}
								{en ? ' min read' : ' 分钟阅读'}
							</>
						)}
						{item.tags.map((t) => (
							<a key={t} href={`${url(page.locale, `/${item.kind}`)}?tag=${encodeURIComponent(t)}`}>
								#{t}
							</a>
						))}
					</div>
					<h1>{item.title}</h1>
					<p>{item.abstract}</p>
					{item.projectUrl && (
						<a href={item.projectUrl} className='btn primary mt-6'>
							{en ? 'Open project' : '访问项目'}
							<ArrowUpRight size={17} />
						</a>
					)}
				</header>
				{item.kind === 'visions'
					? item.media.map((m, index) => (
							<figure key={`${m.src}-${index}`} className='mb-12'>
								{m.type === 'video' ? (
									<video
										className='mx-auto w-full h-auto max-h-[80svh] object-contain'
										width={m.width}
										height={m.height}
										style={{
											aspectRatio: m.width && m.height ? `${m.width} / ${m.height}` : '16 / 9',
											maxWidth: m.width && m.height ? `${(80 * m.width) / m.height}svh` : undefined
										}}
										src={m.src}
										aria-label={m.alt || item.title}
										controls
										playsInline
										preload='metadata'
									>
										<track
											kind='captions'
											srcLang={item.locale}
											src={m.subtitles ? `data:text/vtt;charset=utf-8,${encodeURIComponent(m.subtitles)}` : undefined}
										/>
									</video>
								) : (
									<img
										className='rounded-lg w-full h-auto object-contain'
										width={m.width}
										height={m.height}
										style={{ aspectRatio: m.width && m.height ? `${m.width} / ${m.height}` : '16 / 9' }}
										loading={index === 0 ? 'eager' : 'lazy'}
										fetchPriority={index === 0 ? 'high' : 'auto'}
										src={m.src}
										alt={m.alt || item.title}
									/>
								)}
								<figcaption className='py-4 text-sm'>
									{m.caption}
									<div className='meta mt-2'>
										{[
											m.exif.camera,
											m.exif.lens,
											m.exif.iso ? `ISO ${m.exif.iso}` : '',
											m.exif.aperture ? `ƒ/${m.exif.aperture}` : '',
											m.exif.exposure ? `${m.exif.exposure}s` : '',
											m.exif.taken,
											m.exif.credit
										]
											.filter(Boolean)
											.join(' · ')}
									</div>
								</figcaption>
							</figure>
						))
					: item.cover && (
							<div className='article-cover'>
								<Cover card={item} />
							</div>
						)}
				<div className='text-grid'>
					{!!item.toc.length && (
						<nav className='toc'>
							<strong>{en ? 'Contents' : '文章目录'}</strong>
							{item.toc.map((t) => (
								<a key={t.id} style={{ paddingInlineStart: Math.max(0, t.level - 2) * 14 }} href={`#${t.id}`}>
									{t.title}
								</a>
							))}
						</nav>
					)}
					<div className='min-w-0'>
						{/* biome-ignore lint/security/noDangerouslySetInnerHtml: only sanitized output from server/mdx.ts */}
						<div ref={body} className='prose' dangerouslySetInnerHTML={{ __html: item.html }} />
						{item.kind === 'posts' && <Community item={item} body={body} />}
					</div>
				</div>
			</article>
			{item.related.length > 0 && (
				<section className='mt-20 line-top pt-10'>
					<h2 className='text-2xl font-bold mb-7'>{en ? 'Related' : '相关推荐'}</h2>
					<Cards items={item.related} />
				</section>
			)}
		</div>
	)
}
