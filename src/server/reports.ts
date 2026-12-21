import { resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import { Problem } from '../shared/models'
import type { Analytics } from './analytics'

type Job = {
	days: number
	promise: Promise<Analytics>
	done: (value: Analytics) => void
	fail: (error: Problem) => void
	timer: NodeJS.Timeout
}
const entry = () =>
	resolve(import.meta.env.PROD ? 'dist/server/reports/analytics-worker.js' : 'src/server/analytics-worker.ts')

// One queue per serving process and database. Coalesce the same period. The
// worker must exit before its replacement starts, even when native SQL is slow.
export function reportQueue(file: string, host: string, workerPath = entry(), timeout = 15000) {
	const jobs = new Map<number, Job>()
	let active: { thread: Worker; job: Job } | undefined
	function start() {
		const job = jobs.values().next().value
		if (!job || active) return
		let report: Analytics | undefined
		const finish = (success: boolean) => {
			clearTimeout(job.timer)
			if (jobs.get(job.days) === job) jobs.delete(job.days)
			active = undefined
			if (success && report) job.done(report)
			else job.fail(new Problem('Analytics unavailable', 503))
			start()
		}
		try {
			const thread = new Worker(workerPath, { workerData: { file, host, days: job.days }, env: {}, execArgv: [] })
			active = { thread, job }
			thread.once('message', (result) => {
				report = result
			})
			thread.once('error', () => {
				report = undefined
			})
			thread.once('exit', (code) => finish(code === 0))
		} catch {
			finish(false)
		}
	}
	return function request(days: number) {
		const existing = jobs.get(days)
		if (existing) return existing.promise
		if (jobs.size >= 4) return Promise.reject(new Problem('Analytics busy', 429))
		let done!: Job['done'], fail!: Job['fail']
		const promise = new Promise<Analytics>((resolve, reject) => {
			done = resolve
			fail = reject
		})
		const timer = setTimeout(() => {
			const running = active?.job === job ? active.thread : undefined
			jobs.delete(days)
			fail(new Problem('Analytics timed out', 504))
			if (running) void running.terminate().catch(() => {})
		}, timeout)
		const job = { days, promise, done, fail, timer }
		jobs.set(days, job)
		start()
		return promise
	}
}
