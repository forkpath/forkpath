import { createHash } from 'node:crypto'
import type { Db } from './db'
import { visibleBody } from './mdx'

export const normalizeQuery = (value: string) => value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
// Bump the prefix when visibleBody or normalization changes. Draft revisions
// are deliberately excluded from both the digest and the searchable text.
const signature = (body: string) => `1:${createHash('sha256').update(body).digest('hex')}`

export function indexBody(db: Db, id: string, body: string, hash = signature(body)) {
	db.prepare('INSERT OR REPLACE INTO published_text(item,signature,body) VALUES(?,?,?)').run(
		id,
		hash,
		normalizeQuery(visibleBody(body))
	)
}

// A dispensable index alongside the v1 schema. Old releases can continue to write
// items. Reconcile from the actual live snapshot after a rollback or restore.
export function reconcileIndex(db: Db, rebuild: boolean) {
	db.exec(`CREATE TABLE IF NOT EXISTS published_text(
		item TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE, signature TEXT NOT NULL, body TEXT NOT NULL
	)`)
	if (rebuild) db.exec('DELETE FROM published_text')
	else
		db.exec(
			'DELETE FROM published_text WHERE NOT EXISTS (SELECT 1 FROM items WHERE items.id=published_text.item AND items.live IS NOT NULL)'
		)
	const batch = db.prepare(`SELECT i.id, json_extract(i.live,'$.body') AS body, t.signature
		FROM items i LEFT JOIN published_text t ON t.item=i.id
		WHERE i.live IS NOT NULL AND i.id>? ORDER BY i.id LIMIT 32`)
	let cursor = ''
	while (true) {
		const rows = batch.all(cursor)
		if (!rows.length) return
		for (const row of rows) {
			cursor = String(row.id)
			const body = String(row.body)
			const hash = signature(body)
			if (row.signature !== hash) indexBody(db, cursor, body, hash)
		}
	}
}
