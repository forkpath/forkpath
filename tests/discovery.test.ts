import { afterEach, expect, it, vi } from 'vitest'
import { cached, invalidate } from '../src/server/cache'
import { detail, rename, save } from '../src/server/content'
import { connect } from '../src/server/db'
import { empty } from '../src/shared/models'

afterEach(() => {
	invalidate()
	vi.useRealTimers()
})
function html(body: string, headers: Record<string, string> = {}) {
	return new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8', ...headers } })
}
it('publishes a new modification time for public metadata only', () => {
	vi.useFakeTimers()
	const db = connect(':memory:')
	try {
		const post = save(
			db,
			{ ...empty('posts'), slug: 'public-date', title: '发布', tags: ['public'], body: 'first' },
			'publish'
		)
		const read = () => detail(db, 'posts', 'zh', post.slug)!
		const first = read().modified
		vi.advanceTimersByTime(3000)
		const unchanged = save(db, post, 'publish')
		expect(read().modified).toBe(first)
		save(db, { ...unchanged, tags: ['draft'], body: 'unpublished' }, 'draft')
		rename(db, 'tag', 'draft', 'private-tag')
		expect(read().modified).toBe(first)
		vi.advanceTimersByTime(3000)
		rename(db, 'tag', 'public', 'released')
		expect(read().modified).toBe(new Date().toISOString())
		expect(read().tags).toEqual(['released'])
		expect(read().html).not.toContain('unpublished')
	} finally {
		db.close()
	}
})
it.each([
	{ 'Cache-Control': 'Private, max-age=300' },
	{ 'Cache-Control': 'no-store' },
	{ 'Cache-Control': 'no-cache' },
	{ 'Cache-Control': 'private="Set-Cookie"' },
	{ Vary: 'Cookie' },
	{ Vary: 'accept-encoding, accept-language' },
	{ Vary: '*' },
	{ 'Set-Cookie': 'visitor=1' }
] as Record<string, string>[])('never converts restricted responses into shared HTML: %j', async (headers) => {
	const first = await cached('/posts', async () => html('restricted', headers))
	expect(first.headers.get('x-page-cache')).toBeNull()
	expect(first.headers.get('cache-control')).toBe(headers['Cache-Control'] ?? null)
	expect(await (await cached('/posts', async () => html('fresh'))).text()).toBe('fresh')
})
it.each([404, 410])('drops stale HTML on a confirmed %i and preserves newer generations', async (status) => {
	vi.useFakeTimers()
	await cached('/obsolete', async () => html('old'))
	vi.advanceTimersByTime(61000)
	const gone = async () => new Response(null, { status })
	expect((await cached('/obsolete', gone)).headers.get('x-page-cache')).toBe('STALE')
	await vi.runAllTimersAsync()
	expect((await cached('/obsolete', gone)).status).toBe(status)
	await cached('/obsolete', async () => html('back'))
	vi.advanceTimersByTime(61000)
	let finish!: (r: Response) => void
	const wait = new Promise<Response>((resolve) => {
		finish = resolve
	})
	await cached('/obsolete', () => wait)
	invalidate()
	await cached('/obsolete', async () => html('new'))
	finish(await gone())
	await vi.runAllTimersAsync()
	expect(await (await cached('/obsolete', gone)).text()).toBe('new')
})
it('evicts a stale public snapshot if the replacement is private and keeps it during a transient 503', async () => {
	vi.useFakeTimers()
	await cached('/posts', async () => html('public'))
	vi.advanceTimersByTime(61000)
	await cached('/posts', async () => new Response(null, { status: 503 }))
	await vi.runAllTimersAsync()
	const privatePage = async () => html('private', { 'Cache-Control': 'private,no-store' })
	expect(await (await cached('/posts', privatePage)).text()).toBe('public')
	await vi.runAllTimersAsync()
	expect((await cached('/posts', privatePage)).headers.get('x-page-cache')).toBeNull()
})
