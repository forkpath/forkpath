import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { validateAsset, validateVideo } from '../scripts/probe-assets.ts'
import { objectKey, publicManifest, staticMime } from '../scripts/static-assets.ts'
import { render } from '../src/server/mdx'
import { asset } from '../src/shared/models'

const origin = 'https://site.example'
const font = Buffer.from('wOF2body')
const headers = { 'Content-Type': 'font/woff2', 'Access-Control-Allow-Origin': origin }

it('bundles the exact font notices and limits an early CDN sync to fonts, notices and the cover', () => {
	for (const [name, source] of [
		['ibm-plex-mono', '@fontsource/ibm-plex-mono'],
		['noto-sans-sc', '@fontsource-variable/noto-sans-sc']
	]) {
		const path = `licenses/${name}.txt`
		expect(staticMime(path, 'homepage')).toBe('text/plain')
		expect(readFileSync(`public/${path}`)).toEqual(readFileSync(`node_modules/${source}/LICENSE`))
		expect(publicManifest()[`/${path}`]).toContain(`/${path}`)
	}
	expect(staticMime('assets/noto-sans-sc-105-wght-normal-t_est1234.woff2', 'homepage')).toBe('font/woff2')
	expect(staticMime('assets/ibm-plex-mono-latin-400-normal-XYZ-abcd.woff', 'homepage')).toBe('font/woff')
	expect(staticMime('art/coast.webp', 'homepage')).toBe('image/webp')
	for (const file of [
		'art/layers.webp',
		'qrcode.jpg',
		'images/old.png',
		'fonts/old.woff',
		'assets/another.woff2',
		'assets/../coast.webp'
	]) {
		expect(staticMime(file, 'homepage')).toBeUndefined()
	}
	expect(staticMime('images/old.png', 'release')).toBe('image/png')
	for (const file of ['licenses/private.txt', 'internal.txt', '.env', 'assets/something.js']) {
		expect(staticMime(file, 'release')).toBeUndefined()
		expect(staticMime(file, 'homepage')).toBeUndefined()
	}
})

it('excludes archived personal contact details and old post screenshots from CDN releases', () => {
	const files = publicManifest()
	expect(files['/qrcode.jpg']).toBeUndefined()
	expect(
		Object.keys(files).some((file) => file.startsWith('/images/using-claude-code-in-cursor-via-custom-model/'))
	).toBe(false)
})

it('keeps an older CDN image reachable when a new release changes the same filename', async () => {
	const path = 'art/coast.webp'
	const original = readFileSync(`public/${path}`)
	const changed = Buffer.concat([original, Buffer.from('new version')])
	const key = objectKey(path, original)
	const other = objectKey(path, changed)
	const cache = new Map([
		[key, original],
		[other, changed]
	])
	expect(key).toMatch(/^static\/[a-f0-9]{32}\/art\/coast\.webp$/)
	expect(other).not.toBe(key)
	expect(publicManifest()[`/${path}`]).toBe(key)
	expect(asset(`/${path}`, origin)).toBe(`${origin}/${key}`)
	expect(asset(`/${path}?w=640#photo`, origin)).toBe(`${origin}/${key}?w=640#photo`)
	expect(render(`![coast](/${path})`, origin).html).toContain(`${origin}/${key}`)
	expect(asset(`/${path}`, '')).toBe(`/${path}`)
	expect(asset('https://other.example/art/coast.webp', origin)).toBe('https://other.example/art/coast.webp')
	for (const [name, data] of [
		[other, changed],
		[key, original]
	] as const) {
		const response = new Response(cache.get(name), { headers: { 'Content-Type': 'image/webp' } })
		await validateAsset(response, origin, data, 'image/webp')
	}
	expect(objectKey('assets/sample-123.woff2', font)).toBe('static/assets/sample-123.woff2')
})

it('checks a configured CDN font against its build, including cross-origin permission', async () => {
	const fallback = new Response(font, { headers: { 'Content-Type': 'font/woff' } })
	await expect(validateAsset(fallback, origin, font, 'font/woff')).rejects.toThrow('cross-origin')
	await validateAsset(new Response(font, { headers }), origin, font, 'font/woff2')
	for (const bad of [
		new Response(font, { headers: { ...headers, 'Access-Control-Allow-Origin': 'https://other.example' } }),
		new Response(font, { headers: { ...headers, 'Content-Type': 'text/html' } }),
		new Response('incorrect', { headers }),
		new Response(null, { status: 404 })
	])
		await expect(validateAsset(bad, origin, font, 'font/woff2')).rejects.toThrow()
})
it('requires genuine video range access and cancels a full transfer', async () => {
	const video = Buffer.from('0000ftyp00000000')
	const part = { status: 206, headers: { 'Content-Type': 'video/mp4', 'Content-Range': 'bytes 0-15/100' } }
	await validateVideo(new Response(video, part))
	const cancel = vi.fn()
	await expect(validateVideo(new Response(new ReadableStream({ cancel })))).rejects.toThrow()
	expect(cancel).toHaveBeenCalled()
	await expect(validateVideo(new Response(video.subarray(2), part))).rejects.toThrow()
	await expect(validateVideo(new Response(Buffer.from('invalid-contents'), part))).rejects.toThrow()
})
