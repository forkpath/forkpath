import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { analytics } from '../src/server/analytics'
import { connect } from '../src/server/db'
import { reportQueue } from '../src/server/reports'

const dirs: string[] = []
function dir() {
	const path = mkdtempSync(join(tmpdir(), 'forkpath-reports-'))
	dirs.push(path)
	return path
}
afterEach(() => {
	for (const path of dirs.splice(0)) rmSync(path, { recursive: true, force: true })
})
it('reads committed WAL writes in a separate worker, coalesces the period and does not initialize missing files', async () => {
	const file = join(dir(), 'db.sqlite')
	const read = reportQueue(file, 'site.example')
	await expect(read(30)).rejects.toMatchObject({ status: 503 })
	expect(existsSync(file)).toBe(false)
	const db = connect(file)
	try {
		const insert = db.prepare(
			"INSERT INTO events(at,path,visitor,action,referrer) VALUES(?,'/posts',?,'view','site.example')"
		)
		insert.run(Date.now(), 'reader-1')
		db.exec('BEGIN IMMEDIATE')
		insert.run(Date.now(), 'reader-2')
		const first = read(30)
		expect(read(30)).toBe(first)
		const snapshot = await first
		expect(snapshot).toMatchObject({ pv: 1, uv: 1, sessions: 1, sessionSources: [{ label: 'internal', n: 1, uv: 1 }] })
		db.exec('COMMIT')
		expect(await read(30)).toEqual(analytics(db, 30, 'site.example'))
	} finally {
		db.close()
	}
}, 15000)

it('limits waiting requests, stops a timed-out worker, and can serve a new report after failure', async () => {
	const worker = join(dir(), 'fixture.mjs')
	writeFileSync(
		worker,
		`import {parentPort,workerData} from 'node:worker_threads'
	if(workerData.days===30) setInterval(()=>{},500)
	else if(workerData.days===90) throw Error('unavailable')
	else parentPort.postMessage({period:{days:workerData.days}})`
	)
	const read = reportQueue('unused', 'test', worker, 2000)
	const waiting = Promise.allSettled([read(30), read(29), read(28), read(27)])
	await expect(read(7)).rejects.toMatchObject({ status: 429 })
	const completed = await waiting
	expect(completed[0]).toMatchObject({ status: 'rejected', reason: { status: 504 } })
	await expect(read(90)).rejects.toMatchObject({ status: 503 })
	await expect(read(7)).resolves.toEqual({ period: { days: 7 } })
}, 15000)

it('reports internally consistent totals while new visits arrive', async () => {
	const file = join(dir(), 'live.sqlite')
	const db = connect(file)
	const read = reportQueue(file, 'site.example')
	const visit = db.prepare(
		"INSERT INTO events(at,path,visitor,action,referrer,device,locale) VALUES(?,'/posts',?,'view','direct','Desktop','zh')"
	)
	db.prepare(`WITH RECURSIVE sample(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM sample WHERE n<18000)
	INSERT INTO events(at,path,visitor,action,referrer,device,locale)
	SELECT ?,'/posts','reader-'||n,'view','direct','Desktop','zh' FROM sample`).run(Date.now() - 10000)
	let writes = 0
	const timer = setInterval(() => {
		visit.run(Date.now(), `other-${writes++}`)
	}, 5)
	try {
		const report = await read(7)
		expect(writes).toBeGreaterThan(0)
		expect(report.pv).toBeGreaterThanOrEqual(18000)
		expect(report.pv).toBe(report.uv)
		expect(report.sessions).toBe(report.pv)
		for (const rows of [
			report.trend,
			report.devices,
			report.entries,
			report.sessionSources,
			report.paths,
			report.languages
		]) {
			expect(rows.reduce((sum, row) => sum + row.n, 0)).toBe(report.pv)
		}
	} finally {
		clearInterval(timer)
		db.close()
	}
}, 15000)
