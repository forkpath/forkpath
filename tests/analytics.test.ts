import { afterEach, expect, it, vi } from 'vitest'
import { analytics } from '../src/server/analytics'
import { discuss, event } from '../src/server/community'
import { save } from '../src/server/content'
import { connect } from '../src/server/db'
import { serviceStatus, trackingIds, translationTarget } from '../src/server/integrations'
import { translate } from '../src/server/translate'
import { empty } from '../src/shared/models'

afterEach(() => {
	vi.useRealTimers()
	vi.unstubAllEnvs()
	vi.unstubAllGlobals()
})
it('distinguishes disabled, malformed and configured services without exposing provider credentials', () => {
	const env = { GA_MEASUREMENT_ID: '', BAIDU_SITE_ID: '', AI_API_KEY: '', AI_MODEL: '', AI_BASE_URL: '' }
	expect(serviceStatus(env)).toEqual({ google: 'off', baidu: 'off', ai: 'off' })
	const invalid = { ...env, GA_MEASUREMENT_ID: 'bad', BAIDU_SITE_ID: 'abc', AI_API_KEY: 'private' }
	expect(serviceStatus(invalid)).toEqual({ google: 'incomplete', baidu: 'incomplete', ai: 'incomplete' })
	expect(trackingIds(invalid)).toEqual({ ga: '', baidu: '' })
	const ready = {
		...invalid,
		GA_MEASUREMENT_ID: 'G-QA12345678',
		BAIDU_SITE_ID: '0'.repeat(32),
		AI_MODEL: 'test',
		AI_BASE_URL: 'https://model.example/v1/'
	}
	expect(trackingIds(ready)).toEqual({ ga: ready.GA_MEASUREMENT_ID, baidu: ready.BAIDU_SITE_ID })
	expect(serviceStatus(ready)).toEqual({ google: 'configured', baidu: 'configured', ai: 'configured' })
	expect(translationTarget(ready)?.endpoint).toBe('https://model.example/v1/chat/completions')
})
it('rejects invalid translation targets before transmitting any content', async () => {
	const fetch = vi.fn()
	vi.stubGlobal('fetch', fetch)
	vi.stubEnv('AI_MODEL', 'demo')
	vi.stubEnv('AI_API_KEY', 'test')
	for (const base of [
		'https://',
		'http://insecure.example',
		'https://user:pass@example.test/v1',
		'https://example.test/v1?token=test',
		'https://example.test/v1/chat/completions',
		'https://example.test/v1#test'
	]) {
		vi.stubEnv('AI_BASE_URL', base)
		expect(serviceStatus().ai).toBe('incomplete')
		await expect(translate(empty('posts'))).rejects.toThrow('not configured')
	}
	expect(fetch).not.toHaveBeenCalled()
})
it('counts session starts after 30 minutes, excluding earlier ongoing sessions at UTC+8 midnight', () => {
	vi.useFakeTimers()
	const midnight = Date.parse('2026-12-18T16:00:00Z')
	vi.setSystemTime(midnight + 4 * 3600000)
	const db = connect(':memory:')
	const add = (visitor: string, minute: number, path: string, action = 'view') =>
		db
			.prepare('INSERT INTO events(at,path,visitor,action) VALUES(?,?,?,?)')
			.run(midnight + minute * 60000, path, visitor, action)
	add('reader', -10, '/about')
	add('reader', 0, '/posts')
	add('reader', 29, '/things')
	add('reader', 50, '/things', 'like')
	add('reader', 59, '/visions')
	add('reader', 59, '/posts')
	add('reader', 89, '/visions')
	add('guest', 59, '/visions')
	add('third', -30, '/about')
	add('third', 0, '/en')
	const result = analytics(db, 1)
	expect(result).toMatchObject({
		pv: 7,
		uv: 3,
		sessions: 4,
		entries: [
			{ label: '/visions', n: 3, uv: 2 },
			{ label: '/en', n: 1, uv: 1 }
		]
	})
	expect(result.trend).toEqual([{ label: '2026-12-19', n: 7, uv: 3 }])
	expect(analytics(db, 2).sessions).toBe(6)
	db.close()
})

it('uses server calendar dates and counts session sources once despite internal navigation', () => {
	vi.useFakeTimers()
	vi.stubEnv('SITE_URL', 'https://site.example')
	const db = connect(':memory:')
	try {
		const now = Date.parse('2026-12-31T16:05:00Z')
		vi.setSystemTime(now)
		const reader = new Request('https://site.example/', {
			headers: {
				'user-agent': 'Mozilla/5.0 (Linux; Android 13; Pixel Tablet) AppleWebKit Chrome/150.0.0.0 Safari/537.36'
			}
		})
		const phone = new Request('https://site.example/', {
			headers: { 'user-agent': 'Linux Android Chrome/150.0 Mobile Safari/537.36' }
		})
		event(db, reader, 'one', '/', 'view', 'https://search.example/find?q=private-keyword')
		vi.setSystemTime(now + 1000)
		event(db, reader, 'one', '/posts', 'view', 'https://site.example/?q=private-keyword')
		event(db, phone, 'two', '/en', 'view', 'mailto:somebody@example.org')
		vi.setSystemTime(now + 31 * 60 * 1000)
		event(db, reader, 'one', '/visions', 'view', 'https://search.example/video')
		vi.setSystemTime(now + 32 * 60 * 1000)
		event(db, reader, 'future', '/about', 'view')
		vi.setSystemTime(now + 31 * 60 * 1000)
		const report = analytics(db, 7)
		expect(report).toMatchObject({
			pv: 4,
			uv: 2,
			sessions: 3,
			period: { days: 7, start: '2026-12-26', end: '2027-01-01' }
		})
		expect(report.sessionSources).toEqual([
			{ label: 'search.example', n: 2, uv: 1 },
			{ label: 'direct', n: 1, uv: 1 }
		])
		expect(report.sources).toContainEqual({ label: 'internal', n: 1, uv: 1 })
		expect(report.devices).toEqual([
			{ label: 'Tablet', n: 3, uv: 1 },
			{ label: 'Mobile', n: 1, uv: 1 }
		])
		expect(report.languages).toContainEqual({ label: 'en', n: 1, uv: 1 })
		expect(JSON.stringify(db.prepare('SELECT * FROM events').all())).not.toContain('private-keyword')
		expect(JSON.stringify(report)).not.toContain('somebody')
	} finally {
		db.close()
	}
})
it('records only vote changes, preserving undo and per-article interactions', () => {
	const db = connect(':memory:')
	try {
		const { id } = save(db, { ...empty('posts'), slug: 'feedback', title: '文章', body: 'Some writing.' }, 'publish')
		const request = new Request('https://example.org')
		for (const vote of [0, 1, 1, -1, -1, 0, 0]) discuss(db, request, 'reader', 'vote', { id, vote })
		const report = analytics(db, 1)
		expect(report.actions).toEqual(['dislike', 'like', 'undo'].map((label) => ({ label, n: 1, uv: 1 })))
		expect(report.interactionPages).toEqual([{ label: '/posts/feedback', n: 3, uv: 1 }])
		expect(report.interactions).toBe(3)
	} finally {
		db.close()
	}
})
it('totals every session even when unique paths and sources exceed the top 90', () => {
	const db = connect(':memory:')
	try {
		const request = new Request('https://example.org')
		for (let n = 0; n < 120; n++)
			event(db, request, `reader-${n}`, `/posts/${n}`, 'view', `https://s${n}.example.org/ref`)
		const report = analytics(db, 7)
		expect(report.sessions).toBe(120)
		expect(report.entries).toHaveLength(90)
		expect(report.sessionSources).toHaveLength(90)
	} finally {
		db.close()
	}
})
