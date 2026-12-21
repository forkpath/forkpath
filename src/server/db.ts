import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { reconcileIndex } from './search'
export type Db = DatabaseSync
export const dataDir = () => resolve(process.env.DATA_DIR || '.data')
export function connect(file = resolve(dataDir(), 'site.sqlite'), rebuildSearch = false) {
	if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
	const db = new DatabaseSync(file)
	db.exec(`PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;`)
	const version = db.prepare('PRAGMA user_version').get()?.user_version
	if (version === 0)
		db.exec(`BEGIN IMMEDIATE;
 CREATE TABLE items(id TEXT PRIMARY KEY,kind TEXT NOT NULL,locale TEXT NOT NULL,slug TEXT NOT NULL,
  draft TEXT NOT NULL CHECK(json_valid(draft)),live TEXT CHECK(live IS NULL OR json_valid(live)),version INTEGER NOT NULL,
  updated INTEGER NOT NULL,published INTEGER,UNIQUE(kind,locale,slug));
 CREATE INDEX catalog ON items(kind,locale,published) WHERE live IS NOT NULL;
 CREATE TABLE revisions(item TEXT REFERENCES items(id),version INTEGER,data TEXT NOT NULL,action TEXT,at INTEGER,PRIMARY KEY(item,version));
 CREATE TABLE taxonomy(type TEXT,name TEXT,PRIMARY KEY(type,name));
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
 CREATE TABLE sessions(token TEXT PRIMARY KEY,expires INTEGER NOT NULL);
 CREATE TABLE comments(id INTEGER PRIMARY KEY,item TEXT REFERENCES items(id),name TEXT,quote TEXT,body TEXT,status TEXT DEFAULT 'pending',at INTEGER);
 CREATE INDEX discussion ON comments(item,status,at);
 CREATE TABLE votes(item TEXT REFERENCES items(id),visitor TEXT,value INTEGER CHECK(value IN (-1,1)),PRIMARY KEY(item,visitor));
 CREATE TABLE events(id INTEGER PRIMARY KEY,at INTEGER,path TEXT,visitor TEXT,referrer TEXT,device TEXT,locale TEXT,action TEXT);
 CREATE INDEX events_at ON events(at);
 CREATE TABLE uploads(original TEXT PRIMARY KEY,type TEXT NOT NULL);
 CREATE TABLE imports(source TEXT PRIMARY KEY,item TEXT REFERENCES items(id));
 PRAGMA user_version=1; COMMIT;`)
	else if (version !== 1) throw new Error('Unsupported database version')
	try {
		transaction(db, () => reconcileIndex(db, rebuildSearch))
	} catch (error) {
		db.close()
		throw error
	}
	return db
}
let instance: Db | undefined
export function database() {
	instance ??= connect()
	return instance
}
export function transaction<T>(db: Db, work: () => T) {
	db.exec('BEGIN IMMEDIATE')
	try {
		const value = work()
		db.exec('COMMIT')
		return value
	} catch (error) {
		db.exec('ROLLBACK')
		throw error
	}
}
