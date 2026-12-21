import { resolve } from 'node:path'
import { z } from 'zod'
import { address, kinds, mediaSchema, networks, Problem, translationRequest } from '../shared/models'
import { readBounded } from './body'
import { invalidate } from './cache'
import { type Comment, discuss, event, publicPath } from './community'
import { adminList, cdn, list, origin, rename, save, social } from './content'
import { type Db, database, dataDir } from './db'
import { serviceStatus } from './integrations'
import { render } from './mdx'
import { editMedia, local, previewMedia, upload, uploadLimit } from './media'
import { reportQueue } from './reports'
import { authenticated, login, logout, sameOrigin, throttle, visitor } from './security'
import { translateDraft } from './translate'

const period = z.number().int().min(1).max(90)
let reports: ReturnType<typeof reportQueue> | undefined
function report(request: Request, days: number) {
	throttle(request, 'analytics', 60)
	reports ??= reportQueue(resolve(dataDir(), 'site.sqlite'), new URL(origin()).hostname)
	return reports(days)
}
function services() {
	return { storage: local() ? 'Local' : 'OSS', ...serviceStatus() }
}
function dashboard(db: Db) {
	return {
		items: adminList(db),
		social: social(db),
		taxonomy: db.prepare('SELECT * FROM taxonomy ORDER BY name').all() as { name: string; type: string }[],
		comments: db.prepare('SELECT * FROM comments ORDER BY at DESC').all() as Comment[],
		services: services()
	}
}
export type Dashboard = ReturnType<typeof dashboard>
async function handle(request: Request, action: string, headers: Headers) {
	sameOrigin(request)
	const db = database()
	const admin = authenticated(db, request)
	if (!admin && !['login', 'comment', 'vote', 'discussion', 'track', 'list'].includes(action))
		throw new Problem('Unauthorized', 401)
	if (action === 'upload') {
		throttle(request, 'upload', 40)
		return upload(db, await readBounded(request, uploadLimit))
	}
	if (!request.headers.get('content-type')?.startsWith('application/json')) throw new Problem('Expected JSON', 415)
	const input = z
		.record(z.string(), z.unknown())
		.parse(JSON.parse((await readBounded(request, admin ? 2 * 1024 * 1024 : 12000)).toString()))
	switch (action) {
		case 'login':
			await login(db, request, headers, z.string().min(1).max(512).parse(input.password))
			return true
		case 'logout':
			logout(db, request, headers)
			return true
		case 'track': {
			if (request.headers.get('dnt') === '1') return true
			throttle(request, 'track', 240)
			const path = publicPath(db, z.string().max(240).parse(input.path))
			event(db, request, visitor(request, headers), path, 'view', z.string().max(2048).catch('').parse(input.referrer))
			return true
		}
		case 'comment':
		case 'vote':
		case 'discussion':
			return discuss(db, request, visitor(request, action === 'discussion' ? undefined : headers), action, input)
		case 'list':
			return list(db, z.enum(kinds).parse(input.kind), z.enum(['zh', 'en']).parse(input.locale), input)
		case 'session':
			return true
		case 'analytics':
			return { analytics: await report(request, period.parse(input.days)), services: services() }
		case 'content':
			return dashboard(db)
		case 'dashboard':
			// Retain the combined response for existing administrative clients.
			return { ...dashboard(db), analytics: await report(request, period.catch(30).parse(input.days)) }
		case 'save': {
			const action = z.enum(['publish', 'draft', 'withdraw']).parse(input.action)
			const item = save(db, input.item, action)
			if (action !== 'draft') invalidate()
			return item
		}
		case 'preview':
			return render(z.string().max(250000).parse(input.body), cdn())
		case 'translate':
			throttle(request, 'translate', 10)
			return translateDraft(db, translationRequest.parse(input))
		case 'preview-media': {
			throttle(request, 'media-preview', 100)
			const media = mediaSchema
				.pick({ type: true, edit: true })
				.extend({ original: z.uuid() })
				.strict()
				.parse(input.media)
			const frame = await previewMedia(db, media, request.signal)
			headers.set('Content-Type', 'image/jpeg')
			headers.set('X-Content-Type-Options', 'nosniff')
			return new Response(new Uint8Array(frame), { headers })
		}
		case 'edit-media':
			throttle(request, 'edit', 60)
			return editMedia(db, mediaSchema.parse(input.media))
		case 'taxonomy': {
			const { name, next, type } = z
				.object({ name: z.string().trim().max(60), next: z.string().trim().max(40), type: z.enum(['tag', 'category']) })
				.parse(input)
			if (!name && !next) throw new Problem('Name required')
			rename(db, type, name, next)
			invalidate()
			return true
		}
		case 'social': {
			const value = z.record(z.enum(networks), address).parse(input)
			db.prepare("INSERT OR REPLACE INTO settings VALUES('social',?)").run(JSON.stringify(value))
			invalidate()
			return true
		}
		case 'moderate': {
			db.prepare('UPDATE comments SET status=? WHERE id=?').run(
				z.enum(['approved', 'hidden']).parse(input.status),
				z.number().int().parse(input.id)
			)
			return true
		}
		default:
			throw new Problem('Not found', 404)
	}
}
export async function api(request: Request, action: string) {
	const headers = new Headers({ 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex' })
	try {
		const result = await handle(request, action, headers)
		return result instanceof Response ? result : Response.json(result, { headers })
	} catch (error) {
		// A superseded preview may be cancelled while reading an original. An unrelated
		// failure racing the disconnect still goes through the normal error handling.
		if (action === 'preview-media' && request.signal.aborted && error === request.signal.reason)
			return new Response(null, { status: 499, headers })
		let problem: Problem
		if (error instanceof Problem) problem = error
		else if (error instanceof z.ZodError)
			problem = new Problem(`${error.issues[0].path.join('.')} ${error.issues[0].message}`)
		else if (error instanceof SyntaxError) problem = new Problem('Invalid JSON')
		else {
			console.error('API failure', action, error instanceof Error ? error.name : typeof error)
			problem = new Problem('Request failed', 500)
		}
		return Response.json({ error: problem.message }, { status: problem.status, headers })
	}
}
