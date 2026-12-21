import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '../src/server/api'
import * as body from '../src/server/body'
import { detail, save } from '../src/server/content'
import * as database from '../src/server/db'
import { connect } from '../src/server/db'
import { bucket, editMedia, previewMedia, upload } from '../src/server/media'
import * as security from '../src/server/security'
import { empty, initialEdits } from '../src/shared/models'

let reads = 0
const objects = new Map<string, { bytes: Buffer; headers: Record<string, string> }>()
vi.mock('ali-oss', () => ({
	default: class {
		async put(key: string, bytes: Buffer, options: { headers: Record<string, string> }) {
			objects.set(key, { bytes, headers: options.headers })
		}
		async get(key: string) {
			reads++
			return { content: objects.get(key)?.bytes }
		}
	}
}))
afterEach(() => {
	vi.restoreAllMocks()
	vi.unstubAllEnvs()
	objects.clear()
	reads = 0
})
it('fails closed when OSS is selected and credentials are incomplete', () => {
	vi.stubEnv('STORAGE', 'oss')
	vi.stubEnv('OSS_ACCESS_KEY_ID', '')
	expect(() => bucket()).toThrow(/configuration/)
})
it('writes originals and unique derivatives separately, exposing only CDN assets on the public page', async () => {
	for (const [key, value] of Object.entries({
		STORAGE: 'oss',
		OSS_REGION: 'oss-cn-hangzhou',
		OSS_BUCKET: 'unit',
		OSS_ACCESS_KEY_ID: 'test',
		OSS_ACCESS_KEY_SECRET: 'test',
		CDN_URL: 'https://cdn.example.test'
	}))
		vi.stubEnv(key, value)
	const db = connect(':memory:')
	const image = await upload(db, readFileSync('public/art/layers.webp'))
	expect(objects.get(`originals/${image.original}`)?.headers['Cache-Control']).toContain('private')
	const snapshot = [...objects.keys()]
	await expect(previewMedia(db, image, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
	expect(reads).toBe(0)
	const frames = Promise.all([
		previewMedia(db, image),
		previewMedia(db, { ...image, edit: { ...image.edit, filter: 'warm' } })
	])
	await expect(previewMedia(db, image)).rejects.toMatchObject({ status: 429 })
	await frames
	expect([...objects.keys()]).toEqual(snapshot)
	expect(reads).toBe(1)
	const other = connect(':memory:')
	await expect(previewMedia(other, image)).rejects.toMatchObject({ status: 404 })
	other.close()
	const next = await editMedia(db, { ...image, edit: { ...image.edit, filter: 'warm' } })
	expect(objects.size).toBe(3)
	expect(new URL(next.src).origin).toBe('https://cdn.example.test')
	expect(objects.has(new URL(next.src).pathname.slice(1))).toBe(true)
	save(db, { ...empty('visions'), title: 'Mock', slug: 'mock', media: [next] }, 'publish')
	const publicPage = detail(db, 'visions', 'zh', 'mock')
	expect(publicPage?.cover).toBe(next.src)
	expect(JSON.stringify(publicPage)).not.toContain(image.original)
	db.close()
})

it('treats only the current preview cancellation as a client disconnect', async () => {
	const db = connect(':memory:')
	try {
		const original = crypto.randomUUID()
		db.prepare('INSERT INTO uploads VALUES(?,?)').run(original, 'image')
		vi.spyOn(database, 'database').mockReturnValue(db)
		vi.spyOn(security, 'authenticated').mockReturnValue(true)
		const log = vi.spyOn(console, 'error').mockImplementation(() => {})
		const site = 'https://example.test'
		vi.stubEnv('SITE_URL', site)
		const signal = AbortSignal.abort('client disconnected')
		const request = () =>
			new Request(`${site}/api/preview-media`, {
				method: 'POST',
				headers: { origin: site, 'content-type': 'application/json' },
				signal,
				body: JSON.stringify({ media: { original, type: 'image', edit: initialEdits } })
			})
		const cancelled = await api(request(), 'preview-media')
		expect(cancelled.status).toBe(499)
		expect(cancelled.headers.get('cache-control')).toBe('private, no-store')
		expect(await cancelled.text()).toBe('')
		expect(log).not.toHaveBeenCalled()
		vi.spyOn(body, 'readBounded')
			.mockRejectedValueOnce(new Error('independent failure'))
			.mockRejectedValueOnce(signal.reason)
		expect((await api(request(), 'preview-media')).status).toBe(500)
		expect((await api(request(), 'save')).status).toBe(500)
		expect(log).toHaveBeenCalledTimes(2)
	} finally {
		db.close()
	}
})
