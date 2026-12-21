import { z } from 'zod'
import { href, type Item, Problem } from '../shared/models'
import { origin } from './content'
import { type Db, transaction } from './db'
import { render } from './mdx'
import { throttle } from './security'
export function publicPath(db: Db, input: string) {
	if (input.includes('//')) throw new Problem('Invalid page')
	const path = input === '/' ? '/' : input.replace(/\/$/, '')
	if (path === '/' || path === '/en' || path === '/about' || path === '/en/about') return path
	const route = path.match(/^\/(en\/)?(posts|visions|things)(?:\/([a-z0-9]+(?:-[a-z0-9]+)*))?$/)
	if (!route) throw new Problem('Invalid page')
	if (
		route[3] &&
		!db
			.prepare('SELECT 1 FROM items WHERE locale=? AND kind=? AND slug=? AND live IS NOT NULL')
			.get(route[1] ? 'en' : 'zh', route[2], route[3])
	)
		throw new Problem('Not found', 404)
	return path
}

export function event(db: Db, request: Request, user: string, path: string, action: string, referrer = '') {
	if (request.headers.get('dnt') === '1') return
	let source = 'direct'
	try {
		const incoming = new URL(referrer)
		if (incoming.protocol === 'http:' || incoming.protocol === 'https:')
			source = incoming.hostname === new URL(origin()).hostname ? 'internal' : incoming.hostname.slice(0, 253) || source
	} catch {}
	const ua = request.headers.get('user-agent') || ''
	const tablet = /iPad|Tablet/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))
	const device = tablet ? 'Tablet' : /mobile|android|iphone/i.test(ua) ? 'Mobile' : 'Desktop'
	db.prepare('INSERT INTO events(at,path,visitor,referrer,device,locale,action) VALUES(?,?,?,?,?,?,?)').run(
		Date.now(),
		path,
		user,
		source,
		device,
		path.startsWith('/en') ? 'en' : 'zh',
		action
	)
}
export type Comment = {
	id: number
	name: string
	body: string
	quote: string
	at: number
	status: string
	item: string
}
const comment = z.object({
	name: z.string().trim().min(1).max(40),
	body: z.string().trim().min(1).max(1500),
	quote: z.string().max(500)
})
export function discuss(db: Db, request: Request, user: string, action: string, input: Record<string, unknown>) {
	const id = z.uuid().parse(input.id)
	const row = db.prepare("SELECT live FROM items WHERE id=? AND kind='posts' AND live IS NOT NULL").get(id)
	if (!row) throw new Problem('Not found', 404)
	const item: Item = JSON.parse(String(row.live))
	if (action === 'vote') {
		throttle(request, 'vote', 50)
		const vote = z.union([z.literal(1), z.literal(-1), z.literal(0)]).parse(input.vote)
		transaction(db, () => {
			const result = vote
				? db
						.prepare(
							'INSERT INTO votes VALUES(?,?,?) ON CONFLICT(item,visitor) DO UPDATE SET value=excluded.value WHERE votes.value<>excluded.value'
						)
						.run(id, user, vote)
				: db.prepare('DELETE FROM votes WHERE visitor=? AND item=?').run(user, id)
			if (result.changes) event(db, request, user, href(item), vote === 1 ? 'like' : vote === -1 ? 'dislike' : 'undo')
		})
	}
	if (action === 'comment') {
		throttle(request, 'comment', 5, 300000)
		const { name, quote, body } = comment.parse(input)
		const normalize = (text: string) => text.replace(/\s/g, '')
		if (quote && !normalize(render(item.body).plain).includes(normalize(quote)))
			throw new Problem('Select text from the article')
		db.prepare('INSERT INTO comments(item,name,body,quote,at) VALUES(?,?,?,?,?)').run(id, name, body, quote, Date.now())
		event(db, request, user, href(item), 'comment')
	}
	const counts = db.prepare('SELECT sum(value=1) likes,sum(value=-1) dislikes FROM votes WHERE item=?').get(id)!
	return {
		likes: Number(counts.likes),
		dislikes: Number(counts.dislikes),
		mine: Number(db.prepare('SELECT value FROM votes WHERE item=? AND visitor=?').get(id, user)?.value || 0),
		comments: db
			.prepare("SELECT * FROM comments WHERE item=? AND status='approved' ORDER BY at DESC")
			.all(id) as Comment[]
	}
}
export type Discussion = ReturnType<typeof discuss>
