import { DatabaseSync } from 'node:sqlite'
import { parentPort, workerData } from 'node:worker_threads'
import { analytics } from './analytics.ts'

// Never initialize or repair a database from the reporting thread. A normal
// read-only connection sees the main process's committed WAL transactions.
const { file, days, host } = workerData as { file: string; days: number; host: string }
const db = new DatabaseSync(file, { readOnly: true })
try {
	db.exec('PRAGMA busy_timeout=3000')
	parentPort!.postMessage(analytics(db, days, host))
} finally {
	db.close()
}
