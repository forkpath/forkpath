import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { Problem } from '../shared/models'
import { origin } from './content'
import type { Db } from './db'

const limits = new Map<string, { expires: number; count: number }>()
export function throttle(request: Request, group: string, maximum: number, period = 60000) {
	const now = Date.now()
	const key = `${group}:${request.headers.get('x-real-ip') || 'local'}`
	if (limits.size > 1000) for (const [k, v] of limits) if (v.expires < now) limits.delete(k)
	let state = limits.get(key)
	if (!state || state.expires < now) {
		state = { count: 0, expires: now + period }
		limits.set(key, state)
	}
	if (++state.count > maximum) throw new Problem('Try again later', 429)
}
export function sameOrigin(request: Request) {
	const source = request.headers.get('origin')
	if (source !== origin() || request.headers.get('sec-fetch-site') === 'cross-site')
		throw new Problem('Origin mismatch', 403)
}
export function cookie(request: Request, name: string) {
	return (
		request.headers
			.get('cookie')
			?.split(';')
			.map((s) => s.trim())
			.find((s) => s.startsWith(`${name}=`))
			?.slice(name.length + 1) || ''
	)
}
const digest = (text: string) => createHash('sha256').update(text).digest('hex')
function setCookie(headers: Headers, name: string, value: string, seconds: number) {
	headers.append(
		'Set-Cookie',
		name +
			'=' +
			value +
			'; HttpOnly; SameSite=Lax; Path=/; Max-Age=' +
			seconds +
			(origin().startsWith('https:') ? '; Secure' : '')
	)
}
export function visitor(request: Request, headers?: Headers) {
	let token = cookie(request, 'visitor')
	if (!/^[a-f0-9]{48}$/.test(token)) {
		// Read-only discussion requests may look up a prior vote without creating an identifier.
		if (!headers) return ''
		token = randomBytes(24).toString('hex')
		setCookie(headers, 'visitor', token, 31536000)
	}
	return digest(token)
}
const adminId = (request: Request) => digest(cookie(request, 'session') + (process.env.ADMIN_PASSWORD_HASH || ''))
export function authenticated(db: Db, request: Request) {
	return !!db.prepare('SELECT 1 FROM sessions WHERE token=? AND expires>?').get(adminId(request), Date.now())
}
export async function login(db: Db, request: Request, headers: Headers, password: string) {
	throttle(request, 'login', 8, 300000)
	const hash = process.env.ADMIN_PASSWORD_HASH || ''
	if (!/^[\da-f]{32}:[\da-f]{128}$/.test(hash)) throw new Problem('Set ADMIN_PASSWORD_HASH first', 503)
	const [salt, stored] = hash.split(':')
	const result = (await promisify(scrypt)(password, salt, 64)) as Buffer
	if (!timingSafeEqual(result, Buffer.from(stored, 'hex'))) throw new Problem('Invalid password', 401)
	// Successful logins should not consume the failed-password quota.
	limits.delete(`login:${request.headers.get('x-real-ip') || 'local'}`)
	const token = randomBytes(32).toString('hex')
	db.prepare('DELETE FROM sessions WHERE expires<=? OR token=?').run(Date.now(), adminId(request))
	db.prepare('INSERT INTO sessions VALUES(?,?)').run(digest(token + hash), Date.now() + 28800000)
	setCookie(headers, 'session', token, 28800)
}
export function logout(db: Db, request: Request, headers: Headers) {
	db.prepare('DELETE FROM sessions WHERE token=?').run(adminId(request))
	setCookie(headers, 'session', '', 0)
}
