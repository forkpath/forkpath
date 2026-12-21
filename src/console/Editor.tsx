import { ArrowLeft, Sparkles } from 'lucide-react'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import type { Dashboard } from '../server/api'
import { call, RequestError } from '../shared/client'
import { type Action, type Entry, href, type Item, type Media, type TranslationRequest } from '../shared/models'
import { MediaEditor, type Text } from './MediaEditor'

const Writer = lazy(() => import('./Writer'))
function Preview({ body, t }: { body: string; t: Text }) {
	const [result, set] = useState<{ body: string; html?: string; error?: string }>()
	const current = result?.body === body ? result : undefined
	useEffect(() => {
		const controller = new AbortController()
		const timer = setTimeout(() => {
			call<{ html: string }>('preview', { body }, controller.signal)
				.then(({ html }) => {
					if (!controller.signal.aborted) set({ body, html })
				})
				.catch((e) => {
					if (!controller.signal.aborted) set({ body, error: e.message })
				})
		}, 240)
		return () => {
			clearTimeout(timer)
			controller.abort()
		}
	}, [body])
	return (
		<div className='preview' aria-busy={!current}>
			<h3>
				{t('实时预览', 'Live preview')}
				{!current && <span className='ml-3 text-xs text-muted'>{t('更新中…', 'Updating…')}</span>}
			</h3>
			{current?.error ? (
				<p role='alert' className='p-5'>
					{current.error}
				</p>
			) : result?.html !== undefined ? (
				<div
					className={`prose p-5 ${current ? '' : 'opacity-60'}`}
					inert={!current}
					// biome-ignore lint/security/noDangerouslySetInnerHtml: only sanitized output from server/mdx.ts
					dangerouslySetInnerHTML={{ __html: result.html }}
				/>
			) : null}
		</div>
	)
}
type Props = {
	initial: Item
	data: Dashboard
	t: Text
	close: () => void
	refresh: (confirmed?: Entry) => Promise<void>
}
export function Editor({ initial, data, t, close, refresh }: Props) {
	const [item, set] = useState(initial)
	const [busy, lock] = useState(false)
	const [message, say] = useState('')
	const [tags, setTags] = useState(initial.tags.join(', '))
	const [modified, mark] = useState(false)
	// Keys belong to gallery entries. Two crops can share an original or even the same URL.
	const [slots, setSlots] = useState(() => initial.media.map((_, i) => i))
	const nextSlot = useRef(initial.media.length)
	const [unapplied, flag] = useState<Record<number, boolean>>({})
	const pending = slots.some((key) => unapplied[key])
	const dirty = modified || pending
	function pendingEdit(key: number, value: boolean) {
		flag((previous) => ({ ...previous, [key]: value }))
		say('')
	}
	const saved = data.items.find((i) => i.id === item.id)
	const live = saved?.live
	const vision = item.kind === 'visions'
	const aiReady = data.services.ai === 'configured'
	useEffect(() => {
		const protect = (event: BeforeUnloadEvent) => {
			if (dirty) {
				event.preventDefault()
				event.returnValue = true
			}
		}
		window.addEventListener('beforeunload', protect)
		return () => window.removeEventListener('beforeunload', protect)
	}, [dirty])
	function updateMedia(index: number, replacement?: Media) {
		if (!replacement) setSlots((keys) => keys.filter((_, i) => i !== index))
		set((current) => {
			const source = current.media[index]
			const media = replacement ? current.media.with(index, replacement) : current.media.toSpliced(index, 1)
			const updateCover = current.cover === source.src && !media.some((m) => m.src === current.cover)
			return { ...current, media, cover: updateCover ? replacement?.src || '' : current.cover }
		})
		mark(true)
		say('')
	}
	function patch(part: Partial<Item>) {
		set((current) => ({ ...current, ...part }))
		mark(true)
		say('')
	}
	async function run(fn: () => Promise<void>) {
		lock(true)
		say('')
		try {
			await fn()
		} catch (error) {
			say((error as Error).message)
		} finally {
			lock(false)
		}
	}
	function persist(action: Action) {
		if (pending && action !== 'withdraw') {
			say(t('请先应用影像编辑', 'Apply media edits first'))
			return
		}
		if (action === 'withdraw' && !confirm(t('确定撤回线上版本？', 'Withdraw the live version?'))) return
		void run(async () => {
			const withdrawing = action === 'withdraw'
			const value = await call<Entry>('save', {
				item: withdrawing ? { id: item.id, version: item.version } : item,
				action
			})
			if (withdrawing) set((current) => ({ ...current, version: value.version }))
			else {
				set(value)
				mark(false)
			}
			await refresh(value)
			say(
				action === 'draft'
					? t('草稿已保存', 'Draft saved')
					: action === 'publish'
						? t('已发布', 'Published')
						: t('已撤回', 'Withdrawn')
			)
		})
	}
	function translate() {
		const existing = data.items.find((i) => i.slug === item.slug && i.kind === item.kind && i.locale === 'en')
		const disclosure = t(
			'将已保存的标题、摘要、关键词、标签和正文发送给已配置的 AI 服务。',
			'Send the saved title, abstract, keywords, tags and body to the configured AI service.'
		)
		const question = existing
			? t(
					'替换英文草稿并保留线上版本和修订记录？',
					'Replace the English draft and keep the live version and revision history?'
				)
			: t('生成英文草稿？', 'Create an English draft?')
		if (!confirm(`${disclosure}\n${question}`)) return
		void run(async () => {
			const request: TranslationRequest = {
				source: { id: item.id, version: item.version },
				target: existing ? { id: existing.id, version: existing.version } : null
			}
			let next: Entry
			try {
				next = await call<Entry>('translate', request)
			} catch (error) {
				if (!(error instanceof RequestError)) throw error
				if (error.status === 409) {
					await refresh()
					return say(t('稿件已更新，请返回列表重新打开。', 'Draft changed. Reopen it from the list.'))
				}
				if (error.status === 504) return say(t('翻译超时，请稍后重试。', 'Translation timed out. Please try again.'))
				if (error.status === 502)
					return say(
						t(
							'翻译失败或译文结构不完整，原稿和译稿均未更改。',
							'Translation failed or changed the structure. Both drafts are unchanged.'
						)
					)
				throw error
			}
			set(next)
			setTags(next.tags.join(', '))
			mark(false)
			await refresh(next)
			say(t('英文草稿已生成，请校对后发布。', 'Review the English draft before publishing.'))
		})
	}
	function attach(files: FileList | null, cover = false) {
		if (!files?.length) return
		const chosen = Array.from(files)
		void run(async () => {
			for (const file of chosen) {
				const result = await call<Media>('upload', file)
				if (cover) patch({ cover: result.src })
				else {
					const slot = nextSlot.current++
					setSlots((keys) => [...keys, slot])
					set((old) => ({ ...old, media: [...old.media, result] }))
					mark(true)
				}
			}
		})
	}
	function field(
		key: 'title' | 'slug' | 'date' | 'keywords' | 'projectUrl' | 'projectType' | 'cover' | 'category',
		label: string
	) {
		return (
			<label>
				{label}
				<input
					className='field'
					type={key === 'date' ? 'date' : 'text'}
					disabled={key === 'slug' && !!item.id}
					placeholder={key === 'slug' ? 'my-first-post' : ''}
					list={key === 'category' ? 'categories' : undefined}
					value={item[key]}
					onChange={(e) => patch({ [key]: e.target.value })}
				/>
			</label>
		)
	}
	return (
		<fieldset disabled={busy} className='editor'>
			<div className='edit-actions'>
				<button
					type='button'
					className='more'
					onClick={() => {
						if (!dirty || confirm(t('放弃未保存的修改？', 'Discard unsaved changes?'))) close()
					}}
				>
					<ArrowLeft size={16} />
					{t('返回', 'Back')}
				</button>
				{live && (
					<a className='text-xs' target='_blank' rel='noreferrer' href={href(item)}>
						{t('查看线上版本', 'View live')} ↗
					</a>
				)}
				<span className='flex-1 text-xs text-accent' role='status'>
					{busy ? t('处理中…', 'Working…') : message}
				</span>
				{live && (
					<button className='btn' type='button' onClick={() => persist('withdraw')}>
						{t('撤回', 'Withdraw')}
					</button>
				)}
				<button type='button' className='btn' onClick={() => persist('draft')}>
					{t('保存草稿', 'Save draft')}
				</button>
				<button type='button' className='btn primary' onClick={() => persist('publish')}>
					{t('发布', 'Publish')}
				</button>
			</div>
			<section className='panel grid gap-5'>
				<div className='input-grid'>
					{field('title', t('标题', 'Title'))}
					{field('slug', t('固定链接', 'Slug'))}
					<label>
						{t('语言', 'Language')}
						<select
							className='field'
							value={item.locale}
							disabled={!!item.id}
							onChange={(e) => patch({ locale: e.target.value as Item['locale'] })}
						>
							<option value='zh'>中文</option>
							<option value='en'>English</option>
						</select>
					</label>
					{field('date', t('日期', 'Date'))}
					<label>
						{t('标签（逗号分隔）', 'Tags (comma-separated)')}
						<input
							className='field'
							list='tags'
							value={tags}
							onChange={(e) => {
								setTags(e.target.value)
								patch({
									tags: e.target.value
										.split(/[,，]/)
										.map((s) => s.trim())
										.filter(Boolean)
								})
							}}
						/>
					</label>
					{field('keywords', t('SEO 关键词', 'SEO keywords'))}
					{item.kind === 'things' && (
						<>
							{field('projectType', t('项目类型', 'Project type'))}
							{field('projectUrl', t('项目链接', 'Project URL'))}
						</>
					)}
					{vision && (
						<>
							{field('category', t('分类', 'Category'))}
							<label>
								{t('类型', 'Type')}
								<select
									className='field'
									value={item.medium}
									onChange={(e) => patch({ medium: e.target.value as Item['medium'] })}
								>
									<option value='photo'>{t('摄影', 'Photo')}</option>
									<option value='video'>{t('视频', 'Video')}</option>
									<option value='design'>{t('设计', 'Design')}</option>
								</select>
							</label>
						</>
					)}
				</div>
				<datalist id='tags'>
					{data.taxonomy
						.filter((v) => v.type === 'tag')
						.map((v) => (
							<option key={v.name} value={v.name} />
						))}
				</datalist>
				<datalist id='categories'>
					{data.taxonomy
						.filter((v) => v.type === 'category')
						.map((v) => (
							<option key={v.name} value={v.name} />
						))}
				</datalist>
				<label>
					{t('摘要', 'Abstract')}
					<textarea
						rows={2}
						className='field'
						value={item.abstract}
						onChange={(e) => patch({ abstract: e.target.value })}
					/>
				</label>
				<div className='flex flex-wrap gap-4 items-center'>
					{item.cover && <img className='rounded-md w-28 h-16 object-cover' alt='' src={item.cover} />}
					{field('cover', t('封面地址', 'Cover URL'))}
					<label className='btn cursor-pointer'>
						{t('上传封面', 'Upload cover')}
						<input className='sr-only' type='file' accept='image/*' onChange={(e) => attach(e.target.files, true)} />
					</label>
					<label className='check'>
						<input type='checkbox' checked={item.pinned} onChange={(e) => patch({ pinned: e.target.checked })} />
						{t('置顶', 'Pin')}
					</label>
					{!vision && item.locale === 'zh' && (
						<button
							className='btn'
							type='button'
							disabled={!item.id || dirty || !item.body.trim() || !aiReady}
							title={
								aiReady
									? t('翻译已保存的中文稿', 'Translate the saved Chinese draft')
									: t('请先配置翻译服务', 'Configure translation first')
							}
							onClick={translate}
						>
							<Sparkles size={16} />
							{aiReady ? t('AI 英译', 'Translate to English') : t('AI 英译未配置', 'Translation unavailable')}
						</button>
					)}
				</div>
			</section>
			{vision ? (
				<>
					<label className='drop'>
						{t('上传照片或视频', 'Upload photos or videos')} · JPG / PNG / WebP / MP4 / WebM · 100 MiB
						<input
							multiple
							type='file'
							accept='image/jpeg,image/webp,image/png,video/mp4,video/webm'
							onChange={(e) => attach(e.target.files)}
						/>
					</label>
					{item.media.map((m, index) => (
						<MediaEditor
							key={slots[index]}
							media={m}
							pending={(value) => pendingEdit(slots[index], value)}
							change={(v) => updateMedia(index, v)}
							remove={() => updateMedia(index)}
							t={t}
							lock={lock}
						/>
					))}
				</>
			) : (
				<div className='write-grid'>
					<div className='writer' inert={busy}>
						<Suspense fallback={<p className='p-5'>{t('加载编辑器…', 'Loading editor…')}</p>}>
							<Writer
								readOnly={busy}
								key={item.locale}
								value={item.body}
								saved={saved?.body ?? ''}
								change={(body) => {
									if (!busy && body !== item.body) patch({ body })
								}}
							/>
						</Suspense>
					</div>
					<Preview key={item.locale} body={item.body} t={t} />
				</div>
			)}
		</fieldset>
	)
}
