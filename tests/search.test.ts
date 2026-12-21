import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { adminList, detail, list, rename, save } from '../src/server/content'
import { connect } from '../src/server/db'
import { empty } from '../src/shared/models'

let db: DatabaseSync
let directory: string
let file: string
beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), 'forkpath-search-'))
	file = join(directory, 'test.sqlite')
	db = connect(file)
})
afterEach(() => {
	if (db.isOpen) db.close()
	rmSync(directory, { recursive: true, force: true })
})
const sample = {
	...empty('posts'),
	slug: 'article',
	title: '笔记',
	tags: ['C++', '排版'],
	body: '## 小标题\n\nHello, **world**\n\n[资料](https://hidden.example.test/secret)与<Marker>代码</Marker>示例\n\n- 一行\n- 两行\n\n| A | B |\n|---|---|\n| Cat | Dog |'
}
const count = (q: string) => list(db, 'posts', 'zh', { q }).total

it('matches the visible words across inline and block formatting without indexing source-only markup', () => {
	save(db, sample, 'publish')
	for (const q of ['笔记', 'c++', '排版', 'hello, WORLD', '小标题   Hello', '资料与代码示例', '一行 两行', 'Cat Dog'])
		expect(count(q), q).toBe(1)
	for (const q of ['**', '<Marker>', 'hidden.example', '资料与代码示例一行', 'CatDog', '["C++"'])
		expect(count(q), q).toBe(0)
	expect(list(db, 'posts', 'en', { q: 'hello' }).total).toBe(0)
})
it('tracks only the published snapshot across drafts, taxonomy changes, publication and withdrawal', () => {
	const original = save(db, sample, 'publish')
	save(db, { ...original, body: '未发布**正文**' }, 'draft')
	expect(count('Hello, world')).toBe(1)
	expect(count('未发布正文')).toBe(0)
	rename(db, 'tag', '排版', '文字设计')
	expect(count('排版')).toBe(0)
	expect(count('文字设计')).toBe(1)
	expect(count('Hello, world')).toBe(1)
	const next = save(db, adminList(db)[0], 'publish')
	expect(count('Hello, world')).toBe(0)
	expect(count('未发布正文')).toBe(1)
	save(db, next, 'withdraw')
	expect(count('未发布正文')).toBe(0)
	expect(db.prepare('SELECT count(*) n FROM published_text').get()?.n).toBe(0)
})
it('repopulates a legacy database and repairs changes made by an older release without exposing drafts', () => {
	const original = save(db, sample, 'publish')
	save(db, { ...original, body: '秘密草稿' }, 'draft')
	const removed = save(db, { ...sample, slug: 'withdrawn', body: '撤下页面' }, 'publish')
	db.exec('DROP TABLE IF EXISTS published_text')
	db.close()
	db = connect(file)
	expect(count('Hello, world')).toBe(1)
	expect(count('秘密草稿')).toBe(0)
	db.close()
	const old = new DatabaseSync(file)
	old.prepare("UPDATE items SET live=json_set(live,'$.body',?) WHERE id=?").run('新版**正文**', original.id)
	old.prepare('UPDATE items SET live=NULL WHERE id=?').run(removed.id)
	old.close()
	db = connect(file)
	expect(count('新版正文')).toBe(1)
	expect(count('Hello, world')).toBe(0)
	expect(count('撤下页面')).toBe(0)
	expect(db.prepare('SELECT count(*) n FROM published_text').get()?.n).toBe(1)
	expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(1)
})
it('rolls back publication and revision history if the text index fails', () => {
	const original = save(db, sample, 'publish')
	db.exec("CREATE TRIGGER fail_index BEFORE INSERT ON published_text BEGIN SELECT RAISE(ABORT,'index failed');END;")
	expect(() => save(db, { ...original, title: 'changed', body: 'another' }, 'publish')).toThrow('index failed')
	expect(detail(db, 'posts', 'zh', sample.slug)?.title).toBe(sample.title)
	expect(count('Hello, world')).toBe(1)
	expect(db.prepare('SELECT count(*) n FROM revisions').get()?.n).toBe(1)
})
