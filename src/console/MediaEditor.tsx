import { useState } from 'react'
import { call } from '../shared/client'
import { validExif } from '../shared/exif'
import type { Media } from '../shared/models'
import { MediaPreview } from './MediaPreview'

function differs<T extends object>(a: T, b: T) {
	return (Object.keys(a) as (keyof T)[]).some((key) => a[key] !== b[key])
}
function changed(a: Media, b: Media) {
	return (
		a.alt !== b.alt ||
		a.caption !== b.caption ||
		(a.subtitles || '') !== (b.subtitles || '') ||
		differs(a.edit, b.edit) ||
		differs(a.exif, b.exif)
	)
}
export type Text = (zh: string, en: string) => string
export function MediaEditor({
	media,
	pending,
	change,
	remove,
	t,
	lock
}: {
	media: Media
	pending: (value: boolean) => void
	change: (media: Media) => void
	remove: () => void
	t: Text
	lock: (busy: boolean) => void
}) {
	const [edited, set] = useState(media)
	const [error, warn] = useState('')
	const [showFrame, previewFrame] = useState(false)
	const { edit, exif } = edited
	const visualChange = Boolean(media.original) && differs(edit, media.edit)
	const dirty = changed(edited, media)
	const video = media.type === 'video'
	const preview =
		visualChange && (!video || showFrame)
			? JSON.stringify({ media: { original: media.original, type: media.type, edit } })
			: ''
	const embeddedChange = video
		? edited.caption !== media.caption || exif.credit !== media.exif.credit
		: differs(exif, media.exif)
	const encode = media.original && (visualChange || embeddedChange || !media.width || !media.height)
	const invalid =
		(encode || differs(exif, media.exif)) && Object.entries(exif).some(([key, value]) => !validExif(key, value))
	const hints: Partial<Record<keyof Media['exif'], string>> = {
		iso: '1–65535',
		aperture: '2.8',
		exposure: '1/250',
		taken: t('相机本地时间', 'Camera local time')
	}
	const properties = {
		camera: t('相机', 'Camera'),
		lens: t('镜头', 'Lens'),
		aperture: t('光圈', 'Aperture'),
		iso: 'ISO',
		exposure: t('曝光时间', 'Exposure'),
		credit: t('作者', 'Credit'),
		taken: t('拍摄时间', 'Capture date')
	}
	function reset() {
		previewFrame(false)
		warn('')
		set(media)
		pending(false)
	}
	function patch(part: Partial<Media>) {
		if (part.edit) previewFrame(false)
		warn('')
		const next = { ...edited, ...part }
		set(next)
		pending(changed(next, media))
	}
	async function apply() {
		lock(true)
		warn('')
		try {
			// Alt text, WebVTT and photo captions live on the page and do not require a new file.
			const value = encode ? await call<Media>('edit-media', { media: edited }) : edited
			previewFrame(false)
			pending(false)
			change(value)
			set(value)
		} catch (e) {
			warn((e as Error).message)
		} finally {
			lock(false)
		}
	}
	return (
		<section className='panel media-panel'>
			<div className='media-stage'>
				{preview ? (
					<MediaPreview key={preview} body={preview} media={media} t={t} />
				) : media.type === 'image' ? (
					<img src={media.src} alt={media.alt} />
				) : (
					<video src={media.src} controls playsInline muted aria-label={media.alt} />
				)}
			</div>
			<div className='grid gap-4 min-w-0'>
				<div className='input-grid'>
					<label>
						{t('替代文字', 'Alt text')}
						<input className='field' value={edited.alt} onChange={(e) => patch({ alt: e.target.value })} />
					</label>
					<label>
						{t('说明', 'Caption')}
						<input className='field' value={edited.caption} onChange={(e) => patch({ caption: e.target.value })} />
					</label>
				</div>
				{media.type === 'video' && (
					<label>
						{t('字幕', 'Subtitles')} (WebVTT)
						<textarea
							className='field'
							value={edited.subtitles || ''}
							onChange={(e) => patch({ subtitles: e.target.value })}
						/>
					</label>
				)}
				{media.original && (
					<div className='input-grid'>
						<label>
							{t('裁切', 'Crop')}
							<select
								className='field'
								value={edit.crop}
								onChange={(e) => patch({ edit: { ...edit, crop: e.target.value as Media['edit']['crop'] } })}
							>
								{['original', '1:1', '4:3', '16:9', '3:4'].map((v) => (
									<option key={v} value={v}>
										{v === 'original' ? t('原比例', 'Original') : v}
									</option>
								))}
							</select>
						</label>
						<label>
							{t('旋转', 'Rotation')}
							<select
								className='field'
								value={edit.rotation}
								onChange={(e) =>
									patch({ edit: { ...edit, rotation: Number(e.target.value) as Media['edit']['rotation'] } })
								}
							>
								{[0, 90, 180, 270].map((v) => (
									<option key={v} value={v}>
										{v}°
									</option>
								))}
							</select>
						</label>
						<label>
							{t('滤镜', 'Filter')}
							<select
								className='field'
								value={edit.filter}
								onChange={(e) => patch({ edit: { ...edit, filter: e.target.value as Media['edit']['filter'] } })}
							>
								{['none', 'mono', 'warm', 'vivid'].map((v, i) => (
									<option key={v} value={v}>
										{t(['原色', '黑白', '暖调', '鲜艳'][i], v)}
									</option>
								))}
							</select>
						</label>
						{edit.crop !== 'original' &&
							(['x', 'y'] as const).map((key) => (
								<label key={key}>
									{t('裁切位置', 'Crop position')} {key} {edit[key]}%
									<input
										type='range'
										value={edit[key]}
										onChange={(e) => patch({ edit: { ...edit, [key]: Number(e.target.value) } })}
									/>
								</label>
							))}
					</div>
				)}
				{video && visualChange && (
					<button type='button' className='btn justify-self-start' onClick={() => previewFrame(!showFrame)}>
						{showFrame ? t('查看已应用视频', 'Show applied video') : t('预览首帧', 'Preview first frame')}
					</button>
				)}
				<details>
					<summary>
						{!video && 'EXIF / '}
						{t('元数据', 'Metadata')}
					</summary>
					<p className='text-xs text-muted mt-2'>
						{video
							? t(
									'说明和作者写入视频，其余信息在网页展示。',
									'Caption and credit are embedded in the video. Other fields appear on the page.'
								)
							: media.original
								? t(
										'拍摄时间按相机本地时间记录。公开照片会移除 GPS 坐标。',
										'Capture time uses the camera clock. GPS is stripped from public photos.'
									)
								: t('信息仅在网页展示。', 'Metadata appears on the page only.')}
					</p>
					<div className='input-grid pt-4'>
						{(Object.keys(properties) as Array<keyof typeof properties>).map((k) => (
							<label key={k}>
								{properties[k]}
								<input
									className='field'
									type={k === 'taken' && validExif(k, media.exif[k]) ? 'datetime-local' : 'text'}
									step={k === 'taken' ? 1 : undefined}
									placeholder={hints[k]}
									aria-label={properties[k]}
									aria-invalid={!validExif(k, exif[k])}
									value={exif[k]}
									onChange={(e) => patch({ exif: { ...exif, [k]: e.target.value } })}
								/>
								{!validExif(k, exif[k]) && (
									<span className='text-accent'>
										{t('请检查格式，例如', 'Check the format, e.g.')} {hints[k]}
									</span>
								)}
							</label>
						))}
					</div>
				</details>
				<div className='flex flex-wrap gap-3 items-center'>
					<button
						type='button'
						className='btn'
						disabled={invalid || (!dirty && !!media.width && !!media.height)}
						onClick={apply}
					>
						{t('应用编辑', 'Apply edits')}
					</button>
					{dirty && (
						<button type='button' className='btn' onClick={reset}>
							{t('撤销修改', 'Discard edits')}
						</button>
					)}
					<button type='button' className='text-xs text-muted' onClick={remove}>
						{t('移出合集', 'Detach')}
					</button>
					{dirty && (
						<span className='text-xs text-accent'>{t('请先应用编辑，再保存合集', 'Apply edits before saving')}</span>
					)}
				</div>
				{invalid && (
					<p role='alert' className='text-xs text-accent'>
						{t('请检查元数据中标出的字段。', 'Check the highlighted metadata fields.')}
					</p>
				)}
				{error && <p role='alert'>{error}</p>}
			</div>
		</section>
	)
}
