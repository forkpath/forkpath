import { resolve } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import { connect, dataDir } from '../src/server/db'
import { demo, migrate } from './seed'

const db =
	process.argv[2] === 'backup'
		? new DatabaseSync(resolve(dataDir(), 'site.sqlite'), { readOnly: true })
		: connect(undefined, process.argv[2] === 'reindex')
try {
	switch (process.argv[2]) {
		case 'init':
			break
		case 'reindex':
			console.log('Published documents indexed:', db.prepare('SELECT count(*) AS n FROM published_text').get()?.n)
			break
		case 'import':
			console.log(migrate(db).join('\n') || 'No changes')
			break
		case 'demo':
			if (process.env.NODE_ENV === 'production') throw Error('Demo content disabled in production')
			await demo(db)
			break
		case 'backup': {
			const path = resolve(dataDir(), `backup-${Date.now()}.sqlite`)
			await backup(db, path)
			const copy = new DatabaseSync(path, { readOnly: true })
			try {
				if (copy.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok')
					throw Error('Integrity check failed')
			} finally {
				copy.close()
			}
			console.log(path)
			break
		}
		default:
			throw Error('Use init | import | demo | backup | reindex')
	}
} finally {
	db.close()
}
