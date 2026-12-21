import server, { createServerEntry } from '@tanstack/react-start/server-entry'
import { cached } from './server/cache'
import { origin } from './server/content'
import { database } from './server/db'
import { discovery } from './server/discovery'
import { localFile } from './server/media'
export default createServerEntry({
	async fetch(request, options) {
		const { pathname: path, search } = new URL(request.url)
		if (path === '/healthz') {
			database().prepare('SELECT 1').get()
			return Response.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } })
		}
		if (path.startsWith('/media/')) return localFile(request, path.slice(7))
		if (['/sitemap.xml', '/robots.txt', '/llms.txt'].includes(path))
			return discovery(request, path, database(), origin())
		const legacy = path.match(/^(\/en|\/zh)?\/(vision|tool|pattern|method|principle)(\/[a-z0-9-]+)?\/?$/)
		if (legacy || /^\/zh(\/|$)/.test(path)) {
			// A few historical English URLs held Chinese copies. Re-evaluate on every visit until translated.
			if (legacy?.[1] === '/en' && legacy[3]) {
				const section = legacy[2] === 'vision' ? 'visions' : 'posts'
				const locales = database()
					.prepare('SELECT locale FROM items WHERE kind=? AND slug=? AND live IS NOT NULL')
					.all(section, legacy[3].slice(1))
				if (locales.length === 1 && locales[0].locale === 'zh')
					return new Response(null, {
						status: 307,
						headers: { Location: `${origin()}/${section}${legacy[3]}${search}`, 'Cache-Control': 'no-store' }
					})
			}
			const dest = legacy
				? (legacy[1] === '/en' ? '/en' : '') + (legacy[2] === 'vision' ? '/visions' : '/posts') + (legacy[3] || '')
				: path.slice(3) || '/'
			return new Response(null, { status: 308, headers: { Location: origin() + dest + search } })
		}
		const run = async () => server.fetch(request, options)
		const numbered =
			/^\/(?:en\/)?(?:posts|things|visions)$/.test(path) && /^\?page=(?:[2-9]|[1-9]\d{1,4}|100000)$/.test(search)
		const publicPage = !search && /^\/(?:en(?:\/|$))?(?:(?:posts|things|visions)(?:\/[a-z0-9-]+)?|about)?$/.test(path)
		const cacheable = import.meta.env.PROD && request.method === 'GET' && (publicPage || numbered)
		const response = await (cacheable ? cached(path + search, run) : run())
		if (path.startsWith('/console') || path.startsWith('/api/') || path.startsWith('/_server'))
			response.headers.set('Cache-Control', 'private, no-store')
		if (path.startsWith('/console')) response.headers.set('X-Robots-Tag', 'noindex, nofollow')
		response.headers.set('X-Content-Type-Options', 'nosniff')
		response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')
		response.headers.set('X-Frame-Options', 'DENY')
		return response
	}
})
