import { useEffect, useState } from 'react'
import type { Media } from '../shared/models'
import type { Text } from './MediaEditor'

// The parent keys this component by the visual parameters. A late response can only
// reach its own instance. Text and EXIF changes keep the same frame.
export function MediaPreview({ body, media, t }: { body: string; media: Media; t: Text }) {
	const [url, show] = useState('')
	const [failed, fail] = useState(false)
	const [attempt, retry] = useState(0)
	const video = media.type === 'video'
	useEffect(() => {
		const controller = new AbortController()
		let objectUrl = ''
		const timer = setTimeout(
			async () => {
				try {
					const response = await fetch('/api/preview-media', {
						method: 'POST',
						body,
						headers: { 'Content-Type': 'application/json' },
						signal: controller.signal
					})
					if (!response.ok || response.headers.get('content-type') !== 'image/jpeg')
						throw new Error('Preview unavailable')
					const blob = await response.blob()
					if (controller.signal.aborted) return
					objectUrl = URL.createObjectURL(blob)
					show(objectUrl)
				} catch {
					if (!controller.signal.aborted) fail(true)
				}
			},
			video || attempt > 0 ? 0 : 420
		)
		return () => {
			clearTimeout(timer)
			controller.abort()
			if (objectUrl) URL.revokeObjectURL(objectUrl)
		}
	}, [body, video, attempt])
	return (
		<>
			{url || !video ? (
				<img src={url || media.src} alt={media.alt} />
			) : (
				<video src={media.src} playsInline muted preload='metadata' aria-label={media.alt} />
			)}
			<div aria-live='polite' className='text-xs text-muted mt-2'>
				{failed ? (
					<>
						{t('预览失败，当前显示已应用的版本。', 'Preview failed. Showing the last applied version.')}{' '}
						<button
							className='underline'
							type='button'
							onClick={() => {
								fail(false)
								retry((n) => n + 1)
							}}
						>
							{t('重试', 'Retry')}
						</button>
					</>
				) : url ? (
					video ? (
						t('首帧预览 · 仅自己可见', 'First frame · Private preview')
					) : (
						t('效果预览 · 仅自己可见', 'Private preview')
					)
				) : (
					t('正在生成预览…', 'Generating preview…')
				)}
			</div>
		</>
	)
}
