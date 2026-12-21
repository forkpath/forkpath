import { execFileSync } from 'node:child_process'
import { randomBytes, scryptSync } from 'node:crypto'
import { createInterface } from 'node:readline/promises'

const rl = createInterface({ input: process.stdin, terminal: false })
if (process.stdin.isTTY) {
	process.stderr.write('Console password (16+ characters): ')
	execFileSync('stty', ['-echo'], { stdio: 'inherit' })
}
try {
	const password = await rl.question('')
	if (password.length < 16) throw new Error('Minimum 16 characters')
	const salt = randomBytes(16).toString('hex')
	console.log(`${salt}:${scryptSync(password, salt, 64).toString('hex')}`)
} finally {
	if (process.stdin.isTTY) execFileSync('stty', ['echo'], { stdio: 'inherit' })
	rl.close()
}
