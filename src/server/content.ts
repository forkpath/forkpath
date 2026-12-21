import { randomUUID } from 'node:crypto'
import {
	type Action,
	asset,
	type Entry,
	exifSchema,
	type Filters,
	type Item,
	itemSchema,
	type Kind,
	type Locale,
	Problem,
	pageSize,
	querySchema,
	revision,
	type Social,
	type TranslationRequest
} from '../shared/models'
import { type Db, transaction } from './db'
import { render } from './mdx'
import { indexBody, normalizeQuery } from './search'

export const cdn = () => process.env.CDN_URL?.replace(/\/$/, '') ?? ''
export const origin = () => process.env.SITE_URL?.replace(/\/$/, '') || 'http://localhost:3000'
export function social(db: Db): Social {
	const value = db.prepare("SELECT value FROM settings WHERE key='social'").get()?.value
	return value
		? JSON.parse(String(value))
		: {
				github: 'https://github.com/forkpath',
				x: 'https://x.com/_forkpath_',
				wechat: '',
				youtube: '',
				xiaohongshu: ''
			}
}
function entry(row: Record<string, unknown>): Entry {
	const item = JSON.parse(String(row.draft)) as Item
	return { ...item, live: !!row.live, changed: row.live !== row.draft }
}
export function adminList(db: Db) {
	return db.prepare('SELECT draft,live FROM items ORDER BY updated DESC').all().map(entry)
}
export function remember(db: Db, type: string, name: string) {
	db.prepare('INSERT OR IGNORE INTO taxonomy VALUES(?,?)').run(type, name)
}
export function save(db: Db, input: unknown, action: Action, importSource?: string): Entry {
	if (action === 'withdraw') {
		// Withdrawal is independent of the open form and any newer validation rules.
		const { id, version } = revision.parse(input)
		return transaction(db, () => {
			const row = db.prepare('SELECT draft FROM items WHERE id=? AND version=?').get(id, version)
			if (!row) throw new Problem('Version conflict. Reload before saving.', 409)
			return write(db, JSON.parse(String(row.draft)), action)
		})
	}
	const value = itemSchema.parse(input)
	if (action === 'publish') {
		if (value.kind === 'visions' && (!value.media.length || value.media.some((m) => !m.src)))
			throw new Problem('Missing media')
		if (value.kind !== 'visions' && !value.body.trim()) throw new Problem('Missing article body')
		render(value.body)
	}
	return transaction(db, () => write(db, value, action, importSource))
}

// Both normal saves and generated drafts enter through a single write transaction.
function write(db: Db, value: Item, action: Action, importSource?: string): Entry {
	const old = value.id ? db.prepare('SELECT * FROM items WHERE id=?').get(value.id) : undefined
	if (value.id && (!old || old.version !== value.version))
		throw new Problem('Version conflict. Reload before saving.', 409)
	if (old && (old.kind !== value.kind || old.locale !== value.locale || old.slug !== value.slug))
		throw new Problem('Saved URLs are immutable')
	if (
		!old &&
		db.prepare('SELECT id FROM items WHERE kind=? AND locale=? AND slug=?').get(value.kind, value.locale, value.slug)
	)
		throw new Problem('This URL already exists', 409)
	if (action !== 'withdraw' && value.media.length) {
		const previous: Item['media'] = old ? JSON.parse(String(old.draft)).media : []
		for (const media of value.media) {
			const check = exifSchema.safeParse(media.exif)
			if (check.success) continue
			// Only a previously saved, unchanged set of fields on the same derivative is grandfathered.
			const unchanged = previous.some(
				(m) =>
					m.original === media.original &&
					m.src === media.src &&
					m.type === media.type &&
					(Object.keys(media.exif) as (keyof typeof media.exif)[]).every((key) => media.exif[key] === m.exif[key])
			)
			if (!unchanged) throw check.error
		}
	}
	const item = { ...value, id: value.id || randomUUID(), version: value.version + 1, tags: [...new Set(value.tags)] }
	const draft = JSON.stringify(item)
	const live = action === 'publish' ? draft : action === 'withdraw' ? null : (old?.live ?? null)
	const now = Date.now()
	// A save increments the revision even when the visible document is identical.
	const liveChanged =
		action === 'publish' &&
		(!old?.live || JSON.stringify({ ...JSON.parse(String(old.live)), version: item.version }) !== draft)
	db.prepare(`INSERT INTO items VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
 draft=excluded.draft,live=excluded.live,version=excluded.version,updated=excluded.updated,published=excluded.published`).run(
		item.id,
		item.kind,
		item.locale,
		item.slug,
		draft,
		live,
		item.version,
		now,
		liveChanged ? now : (old?.published ?? null)
	)
	db.prepare('INSERT INTO revisions VALUES(?,?,?,?,?)').run(item.id, item.version, draft, action, now)
	if (action === 'publish') indexBody(db, item.id, item.body)
	if (action === 'withdraw') db.prepare('DELETE FROM published_text WHERE item=?').run(item.id)
	for (const tag of item.tags) remember(db, 'tag', tag)
	if (item.category) remember(db, 'category', item.category)
	if (importSource) db.prepare('INSERT INTO imports VALUES(?,?)').run(importSource, item.id)
	return entry({ draft, live })
}

export function translationPair(db: Db, request: TranslationRequest) {
	const { source, target } = request
	const row = db
		.prepare("SELECT draft FROM items WHERE id=? AND version=? AND locale='zh' AND kind IN ('posts','things')")
		.get(source.id, source.version)
	if (!row) throw new Problem('Source has changed. Reopen the latest revision.', 409)
	const chinese = JSON.parse(String(row.draft)) as Item
	const english = db
		.prepare("SELECT id,version,draft FROM items WHERE kind=? AND slug=? AND locale='en'")
		.get(chinese.kind, chinese.slug)
	if (english?.id !== target?.id || english?.version !== target?.version)
		throw new Problem('English draft has changed. Reopen the latest revision.', 409)
	return { chinese, english: english ? (JSON.parse(String(english.draft)) as Item) : null }
}

export function saveTranslation(
	db: Db,
	request: TranslationRequest,
	fields: Pick<Item, 'title' | 'abstract' | 'body' | 'tags' | 'keywords'>
) {
	return transaction(db, () => {
		const { chinese, english } = translationPair(db, request)
		const base = english ?? { ...chinese, id: '', version: 0, locale: 'en' as const }
		return write(db, itemSchema.parse({ ...base, ...fields }), 'draft')
	})
}
// A taxonomy operation changes the two snapshots independently, never publishing an unrelated draft.
export function rename(db: Db, type: 'tag' | 'category', name: string, next: string) {
	transaction(db, () => {
		if (name === next) {
			remember(db, type, next)
			return
		}
		if (name) {
			const replace = (data: string, version: number) => {
				const item: Item = JSON.parse(data)
				if (type === 'tag' && item.tags.includes(name))
					item.tags = [...new Set(item.tags.map((t) => (t === name ? next : t)).filter(Boolean))]
				else if (type === 'category' && item.category === name) item.category = next
				else return data
				item.version = version
				return JSON.stringify(item)
			}
			for (const row of db.prepare('SELECT * FROM items').all()) {
				const version = Number(row.version) + 1
				let draft = replace(String(row.draft), version)
				const live = row.live ? replace(String(row.live), version) : null
				if (row.draft === draft && live === row.live) continue
				draft = JSON.stringify({ ...JSON.parse(draft), version })
				const now = Date.now()
				db.prepare('UPDATE items SET draft=?,live=?,version=?,updated=?,published=? WHERE id=?').run(
					draft,
					live,
					version,
					now,
					live !== row.live ? now : row.published,
					row.id
				)
				db.prepare("INSERT INTO revisions VALUES(?,?,?,'taxonomy',?)").run(row.id, version, draft, now)
			}
			db.prepare('DELETE FROM taxonomy WHERE type=? AND name=?').run(type, name)
		}
		if (next) remember(db, type, next)
	})
}
export function summary(item: Item) {
	const { id, kind, locale, slug, title, abstract, tags, pinned, date, category, medium, projectType } = item
	const first = item.media[0]
	return {
		id,
		kind,
		locale,
		slug,
		title,
		abstract,
		tags,
		pinned,
		date,
		category,
		medium,
		projectType,
		cover: asset(item.cover || first?.src || '', cdn()),
		video: !item.cover && first?.type === 'video',
		minutes: Math.max(1, Math.ceil(item.body.length / (locale === 'zh' ? 450 : 1050))),
		count: item.media.length
	}
}
export type Card = ReturnType<typeof summary>
export function list(db: Db, kind: Kind, locale: Locale, filters: Filters) {
	const { q, tag, year, medium, category, page } = querySchema.parse(filters)
	const clauses = ['live IS NOT NULL', 'kind=?', 'locale=?']
	const args: string[] = [kind, locale]
	if (q) {
		clauses.push(`(instr(lower(json_extract(live,'$.title')),lower(?))>0
			OR EXISTS(SELECT 1 FROM json_each(live,'$.tags') WHERE instr(lower(value),lower(?))>0)
			OR EXISTS(SELECT 1 FROM published_text WHERE item=items.id AND instr(body,?)>0))`)
		args.push(q, q, normalizeQuery(q))
	}
	if (tag) {
		clauses.push("EXISTS(SELECT 1 FROM json_each(live,'$.tags') WHERE value=?)")
		args.push(tag)
	}
	for (const [key, value] of Object.entries({ medium, category }))
		if (value) {
			clauses.push(`json_extract(live,'$.${key}')=?`)
			args.push(value)
		}
	if (year) {
		clauses.push("substr(json_extract(live,'$.date'),1,4)=?")
		args.push(year)
	}
	const where = clauses.join(' AND ')
	const total = Number(db.prepare(`SELECT count(*) n FROM items WHERE ${where}`).get(...args)?.n)
	const items = db
		.prepare(
			`SELECT live FROM items WHERE ${where} ORDER BY json_extract(live,'$.pinned') DESC,json_extract(live,'$.date') DESC,id LIMIT ? OFFSET ?`
		)
		.all(...args, pageSize, (page - 1) * pageSize)
		.map((row) => summary(JSON.parse(String(row.live))))
	return { items, total, page }
}
export function facets(db: Db, kind: Kind, locale: Locale) {
	const rows = db
		.prepare(
			`SELECT json_extract(live,'$.tags') tags,substr(json_extract(live,'$.date'),1,4) year,json_extract(live,'$.category') category FROM items WHERE live IS NOT NULL AND kind=? AND locale=?`
		)
		.all(kind, locale)
	return {
		tags: [...new Set(rows.flatMap((r) => JSON.parse(String(r.tags)) as string[]))].sort(),
		years: [...new Set(rows.map((r) => String(r.year)))].sort().reverse(),
		categories: [...new Set(rows.map((r) => String(r.category)).filter(Boolean))].sort()
	}
}
export function detail(db: Db, kind: Kind, locale: Locale, slug: string) {
	const row = db
		.prepare('SELECT live,published FROM items WHERE live IS NOT NULL AND kind=? AND locale=? AND slug=?')
		.get(kind, locale, slug)
	if (!row) return null
	const item: Item = JSON.parse(String(row.live))
	const { html, toc, plain } = render(item.body, cdn())
	const translated = !!db
		.prepare('SELECT 1 FROM items WHERE live IS NOT NULL AND kind=? AND locale<>? AND slug=?')
		.get(kind, locale, slug)
	const related = db
		.prepare(`SELECT live FROM items WHERE live IS NOT NULL AND kind=? AND locale=? AND id<>?
 ORDER BY (SELECT count(*) FROM json_each(live,'$.tags') WHERE value IN(SELECT value FROM json_each(?))) DESC,published DESC LIMIT 3`)
		.all(kind, locale, item.id, JSON.stringify(item.tags))
		.map((r) => summary(JSON.parse(String(r.live))))
	return {
		...summary(item),
		html,
		excerpt: item.abstract.trim()
			? undefined
			: Array.from(plain.replace(/\s+/g, ' ').trim().slice(0, 322)).slice(0, 160).join(''),
		toc,
		translated,
		keywords: item.keywords,
		projectUrl: item.projectUrl,
		modified: new Date(Number(row.published)).toISOString(),
		related,
		media: item.media.map(({ src, type, alt, caption, subtitles, exif, width, height }) => ({
			width,
			height,
			src: asset(src, cdn()),
			type,
			alt,
			caption,
			subtitles,
			exif
		}))
	}
}
