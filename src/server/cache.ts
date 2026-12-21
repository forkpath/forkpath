type Snapshot = { bytes: ArrayBuffer; headers: Headers; at: number; busy: boolean }
const cache = new Map<string, Snapshot>()
let generation = 0
export function invalidate() {
	generation++
	cache.clear()
}
// The key contains only a public URL. Never share a response that depends on
// request headers or a session. Compression is applied outside this cache.
function shareable(response: Response) {
	const { headers } = response
	return (
		response.status === 200 &&
		headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'text/html' &&
		!headers.has('set-cookie') &&
		!headers.has('vary') &&
		!headers.has('content-encoding') &&
		(!headers.has('cache-control') || headers.get('cache-control')?.trim().toLowerCase() === 'public')
	)
}

// Process-local ISR for one persistent node. A withdrawn page cannot re-enter via an in-flight refresh.
export async function cached(key: string, render: () => Promise<Response>) {
	const previous = cache.get(key)
	const epoch = generation
	async function refresh() {
		const response = await render()
		if (!shareable(response)) {
			// A missing or newly private page retires the snapshot. A transient server
			// error leaves it available until the hard deadline.
			if (response.status < 500 && previous && generation === epoch && cache.get(key) === previous) cache.delete(key)
			return response
		}
		const bytes = await response.arrayBuffer()
		const headers = new Headers(response.headers)
		headers.set('Cache-Control', 'public, max-age=0, must-revalidate')
		const snapshot = { headers, bytes, at: Date.now(), busy: false }
		if (epoch === generation && cache.get(key) === previous) {
			if (bytes.byteLength >= 1024 * 1024) {
				cache.delete(key)
				return from(snapshot, 'BYPASS')
			}
			if (!previous && cache.size >= 100) cache.delete(cache.keys().next().value!)
			cache.set(key, snapshot)
		}
		return from(snapshot, 'MISS')
	}
	function from(item: Snapshot, result: string) {
		const headers = new Headers(item.headers)
		headers.set('X-Page-Cache', result)
		return new Response(item.bytes.slice(0), { headers })
	}
	if (!previous || Date.now() - previous.at > 300000) return refresh()
	const stale = Date.now() - previous.at > 60000
	if (stale && !previous.busy) {
		previous.busy = true
		void refresh()
			.catch(() => console.warn('Page refresh failed'))
			.finally(() => {
				previous.busy = false
			})
	}
	return from(previous, stale ? 'STALE' : 'HIT')
}
