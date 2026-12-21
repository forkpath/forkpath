import { RefreshCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { Analytics } from '../server/analytics'
import type { Dashboard } from '../server/api'
import { call, RequestError } from '../shared/client'
import type { Text } from './MediaEditor'

type Report = { analytics: Analytics; services: Dashboard['services'] }
type Row = Analytics['trend'][number]

function daysOfReport(data: Analytics) {
	// Always use the server's calendar. Client time zones and clock drift cannot shift the graph.
	const start = Date.parse(`${data.period.start}T00:00:00Z`)
	const rows = new Map(data.trend.map((row) => [row.label, row]))
	return Array.from({ length: data.period.days }, (_, i) => {
		const label = new Date(start + i * 86400000).toISOString().slice(0, 10)
		return rows.get(label) ?? { label, n: 0, uv: 0 }
	})
}

function DailyTrend({ data, t }: { data: Analytics; t: Text }) {
	const days = daysOfReport(data)
	const [index, inspect] = useState(days.length - 1)
	const selected = days[index]
	const max = Math.max(1, ...days.map((d) => d.n))
	return (
		<section className='panel daily'>
			<div className='flex flex-wrap justify-between items-center gap-3'>
				<h2>{t('每日访问趋势', 'Daily traffic')}</h2>
				<div className='flex items-center gap-3 text-xs tabular-nums'>
					<time>{selected.label}</time>
					<span className='text-accent font-bold'>PV {selected.n}</span>
					<span>UV {selected.uv}</span>
				</div>
			</div>
			<div className='trend-chart'>
				{days.map((d, i) => (
					<div key={d.label} className={i === index ? 'selected' : ''} aria-hidden='true'>
						<span style={{ height: `${(d.n / max) * 100}%` }} />
						<span style={{ height: `${(d.uv / max) * 100}%` }} />
					</div>
				))}
				<input
					type='range'
					min='0'
					max={days.length - 1}
					step='1'
					value={index}
					aria-label={t('查看每日数据', 'Inspect daily traffic')}
					aria-valuetext={`${selected.label} · PV ${selected.n} · UV ${selected.uv}`}
					onChange={(e) => inspect(Number(e.currentTarget.value))}
					onMouseMove={(e) => {
						const bounds = e.currentTarget.getBoundingClientRect()
						inspect(
							Math.min(
								days.length - 1,
								Math.max(0, Math.floor(((e.clientX - bounds.left) / bounds.width) * days.length))
							)
						)
					}}
				/>
			</div>
			<div className='flex justify-between mt-2 text-xs text-muted'>
				<span>{days[0].label.slice(5)}</span>
				<span>{t('点击或用方向键查看', 'Tap or use arrow keys')}</span>
				<span>{days.at(-1)!.label.slice(5)}</span>
			</div>
			<details className='mt-4'>
				<summary className='text-xs cursor-pointer'>{t('每日数据表', 'Daily breakdown')}</summary>
				<div className='max-h-72 overflow-auto mt-2'>
					<table className='w-full text-right text-xs tabular-nums'>
						<thead>
							<tr>
								<th scope='col'>{t('日期', 'Date')}</th>
								<th scope='col'>PV</th>
								<th scope='col'>UV</th>
							</tr>
						</thead>
						<tbody>
							{days.toReversed().map((day) => (
								<tr key={day.label}>
									<th scope='row'>{day.label}</th>
									<td>{day.n}</td>
									<td>{day.uv}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			</details>
		</section>
	)
}
function Breakdown({
	title,
	rows,
	units = 'PV / UV',
	names,
	t
}: {
	title: string
	rows: Row[]
	units?: string
	names?: Map<string, string>
	t: Text
}) {
	const max = rows[0]?.n || 1
	return (
		<section className='panel breakdown'>
			<div className='flex items-center justify-between gap-2 flex-wrap'>
				<h2>{title}</h2>
				<span className='text-xs text-muted'>{units}</span>
			</div>
			{rows.length ? (
				<div className='mt-4 max-h-64 overflow-auto'>
					{rows.map((row) => (
						<div className='record relative' key={row.label}>
							<span className='min-w-0'>{names?.get(row.label) ?? row.label}</span>
							<b className='shrink-0 tabular-nums'>
								{row.n} / {row.uv}
							</b>
							<span
								className='absolute left-0 bottom-0 h-0.5 bg-accent opacity-40'
								style={{ width: `${(row.n / max) * 100}%` }}
								aria-hidden='true'
							/>
						</div>
					))}
				</div>
			) : (
				<p className='py-5 text-sm text-muted'>{t('暂无记录', 'No data yet')}</p>
			)}
		</section>
	)
}
function Results({ report, t }: { report: Report; t: Text }) {
	const { analytics: a, services } = report
	const states = {
		configured: t('已配置', 'Configured'),
		incomplete: t('配置不完整', 'Incomplete'),
		off: t('未配置', 'Not configured')
	}
	const sources = new Map([
		['internal', t('站内跳转', 'Internal')],
		['direct', t('直接或未知', 'Direct or unknown')]
	])
	const devices = new Map([
		['Tablet', t('平板', 'Tablet')],
		['Mobile', t('手机', 'Mobile')],
		['Desktop', t('电脑', 'Desktop')]
	])
	const languages = new Map([
		['zh', t('中文', 'Chinese')],
		['en', t('英文', 'English')]
	])
	const actions = new Map([
		['like', t('点赞', 'Like')],
		['undo', t('取消投票', 'Vote removed')],
		['dislike', t('点踩', 'Dislike')],
		['comment', t('提交评论', 'Comment submitted')]
	])
	const sessions = t('会话 / 访客', 'Sessions / Visitors')
	const events = t('次数 / 访客', 'Events / Visitors')
	return (
		<>
			<div className='flex items-center justify-between flex-wrap gap-2 text-xs text-muted'>
				<p data-period={a.period.days}>
					{a.period.start} – {a.period.end} · UTC+8
				</p>
				<p>
					{t('已发布', 'Published')} {a.published} · {t('待审核', 'Pending')} {a.pending}
				</p>
			</div>
			<div className='metrics'>
				{[
					[t('浏览量', 'Page views'), a.pv],
					[t('访客', 'Visitors'), a.uv],
					[t('会话', 'Sessions'), a.sessions],
					[t('互动', 'Interactions'), a.interactions]
				].map(([label, n]) => (
					<div key={label} className='panel'>
						<p>{label}</p>
						<b className='tabular-nums'>{n}</b>
					</div>
				))}
			</div>
			<DailyTrend key={`${a.period.days}-${a.period.end}`} data={a} t={t} />
			<div className='grid gap-4 md:grid-cols-2'>
				<Breakdown t={t} title={t('热门页面', 'Pages')} rows={a.paths} />
				<Breakdown t={t} title={t('入口页', 'Landing pages')} rows={a.entries} units={sessions} />
				<Breakdown
					t={t}
					title={t('会话来源', 'Session sources')}
					rows={a.sessionSources}
					units={sessions}
					names={sources}
				/>
				<Breakdown t={t} title={t('浏览来源', 'Page referrers')} rows={a.sources} names={sources} />
				<Breakdown t={t} title={t('设备', 'Devices')} rows={a.devices} names={devices} />
				<Breakdown t={t} title={t('页面语言', 'Page language')} rows={a.languages} names={languages} />
				<Breakdown t={t} title={t('互动类型', 'Interaction types')} rows={a.actions} units={events} names={actions} />
				<Breakdown t={t} title={t('互动页面', 'Interaction pages')} rows={a.interactionPages} units={events} />
			</div>
			<div className='mt-5 text-xs text-muted leading-6 grid gap-2'>
				<p>
					{t(
						'本站按匿名浏览器标识统计访客。两次浏览间隔达到 30 分钟即开始新会话。会话来源取首次浏览的来源，浏览来源按每次访问统计。各榜单最多显示 90 项。',
						'Visitors count distinct anonymous browser IDs. A gap of 30 minutes starts a new session. Session sources use the first view. Page referrers count each view. Lists show up to 90 entries.'
					)}
				</p>
				<p>
					{services.storage} · GA4 {states[services.google]} · {t('百度统计', 'Baidu')} {states[services.baidu]} · AI{' '}
					{states[services.ai]}
				</p>
			</div>
		</>
	)
}

export function Overview({ t, expired }: { t: Text; expired: () => void }) {
	const [query, select] = useState({ days: 30 })
	const [report, set] = useState<Report>()
	const [phase, transition] = useState<'loading' | 'ready' | 'error'>('loading')
	function request(days: number) {
		transition('loading')
		select({ days })
	}
	useEffect(() => {
		const controller = new AbortController()
		void call<Report>('analytics', query, controller.signal)
			.then((result) => {
				if (controller.signal.aborted) return
				set(result)
				transition('ready')
			})
			.catch((error) => {
				if (controller.signal.aborted) return
				if (error instanceof RequestError && error.status === 401) expired()
				else transition('error')
			})
		return () => controller.abort()
	}, [query, expired])
	const days = phase === 'error' && report ? report.analytics.period.days : query.days
	return (
		<div className='overview' aria-busy={phase === 'loading'}>
			<div className='report-controls flex flex-wrap items-center gap-2'>
				<select
					className='field'
					aria-label={t('统计范围', 'Period')}
					value={days}
					onChange={(e) => request(Number(e.target.value))}
				>
					{[7, 30, 90].map((d) => (
						<option key={d} value={d}>
							{d}
							{t(' 天', ' days')}
						</option>
					))}
				</select>
				<button
					type='button'
					className='btn'
					disabled={phase === 'loading'}
					onClick={() => request(days)}
					aria-label={t('刷新统计', 'Refresh analytics')}
				>
					<RefreshCw size={15} />
				</button>
			</div>
			{phase === 'error' && (
				<p role='alert' className='my-4 text-sm'>
					{t(`${query.days} 天统计加载失败。`, `Could not load ${query.days} days of data.`)}
					{report && t('保留上次加载的结果。', 'Showing the previous results.')}
					<button type='button' className='ml-2 underline' onClick={() => request(query.days)}>
						{t('重试', 'Retry')}
					</button>
				</p>
			)}
			{phase === 'loading' ? (
				<p role='status' className='panel text-sm text-muted'>
					{t('正在读取统计…', 'Loading analytics…')}
				</p>
			) : (
				report && <Results report={report} t={t} />
			)}
		</div>
	)
}
