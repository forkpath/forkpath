import type { DatabaseSync } from 'node:sqlite'

const day = 86400000
const zone = 8 * 3600000
const gap = 30 * 60000
const date = (time: number) => new Date(time + zone).toISOString().slice(0, 10)
type Group = { label: string; n: number; uv: number }
const groupRow = (row: Record<string, unknown>): Group => ({
	label: String(row.label),
	n: Number(row.n),
	uv: Number(row.uv)
})

// This module has no application imports. The read-only reporting worker and the
// in-memory tests both run the same queries against one consistent snapshot.
export function analytics(db: DatabaseSync, days: number, siteHost = '') {
	db.exec('BEGIN')
	try {
		const result = report(db, days, siteHost, Date.now())
		db.exec('COMMIT')
		return result
	} catch (error) {
		db.exec('ROLLBACK')
		throw error
	}
}
function report(db: DatabaseSync, days: number, siteHost: string, now: number) {
	const since = Math.floor((now + zone) / day) * day - zone - (days - 1) * day
	const views = " FROM events WHERE at BETWEEN ? AND ? AND action='view'"
	const actions = " FROM events WHERE at BETWEEN ? AND ? AND action!='view'"
	const stats = db.prepare(`SELECT count(*) pv,count(DISTINCT visitor) uv${views}`).get(since, now)!
	// The lookback prevents a session spanning local midnight from counting as another entry.
	// Only the first page in each session contributes to its source, even after internal navigation.
	const sessions = db
		.prepare(`WITH views AS (
		SELECT path,visitor,at,referrer,lag(at) OVER (PARTITION BY visitor ORDER BY at,id) AS previous
		FROM events WHERE action='view' AND at BETWEEN ? AND ?
	), starts AS (
		SELECT path,visitor,CASE WHEN referrer=? THEN 'internal' ELSE coalesce(referrer,'direct') END AS source
		FROM views WHERE at>=? AND (previous IS NULL OR at-previous>=?)
	)
	SELECT 'path' AS dimension,path AS label,count(*) AS n,count(DISTINCT visitor) AS uv
		FROM starts GROUP BY path
	UNION ALL
	SELECT 'source',source,count(*),count(DISTINCT visitor) FROM starts GROUP BY source
	ORDER BY n DESC,label`)
		.all(since - gap, now, siteHost, since, gap)
	const entries = sessions.filter((row) => row.dimension === 'path').map(groupRow)
	function group(key: string, where = views, order = 'n DESC,label', extra: string[] = []) {
		return db
			.prepare(`SELECT ${key} AS label,count(*) n,count(DISTINCT visitor) uv${where}
			GROUP BY label ORDER BY ${order} LIMIT 90`)
			.all(...extra, since, now)
			.map(groupRow)
	}
	const events = group('action', actions)
	return {
		period: { days, start: date(since), end: date(now) },
		pv: Number(stats.pv),
		uv: Number(stats.uv),
		sessions: entries.reduce((sum, row) => sum + row.n, 0),
		entries: entries.slice(0, 90),
		sessionSources: sessions
			.filter((row) => row.dimension === 'source')
			.slice(0, 90)
			.map(groupRow),
		paths: group('path'),
		sources: group("CASE WHEN referrer=? THEN 'internal' ELSE coalesce(referrer,'direct') END", views, 'n DESC,label', [
			siteHost
		]),
		devices: group('device'),
		languages: group('locale'),
		actions: events,
		interactions: events.reduce((sum, row) => sum + row.n, 0),
		interactionPages: group('path', actions),
		trend: group("date(at/1000,'unixepoch','+8 hours')", views, 'label'),
		published: Number(db.prepare('SELECT count(*) n FROM items WHERE live IS NOT NULL').get()!.n),
		pending: Number(db.prepare("SELECT count(*) n FROM comments WHERE status='pending'").get()!.n)
	}
}
export type Analytics = ReturnType<typeof analytics>
