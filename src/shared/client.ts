export class RequestError extends Error {
	constructor(
		message: string,
		public status: number
	) {
		super(message)
	}
}
// A first view and an immediate first vote must not issue competing visitor cookies.
let pendingView: Promise<unknown> | undefined
export function recordView() {
	pendingView = call(
		'track',
		{ path: location.pathname, referrer: URL.canParse(document.referrer) ? new URL(document.referrer).origin : '' },
		AbortSignal.timeout(3000)
	).catch(() => {})
}
export async function call<T = boolean>(action: string, input: unknown = {}, signal?: AbortSignal): Promise<T> {
	if (action === 'vote' || action === 'comment') await pendingView
	const file = input instanceof File
	const response = await fetch(`/api/${action}`, {
		method: 'POST',
		headers: file ? {} : { 'Content-Type': 'application/json' },
		body: file ? input : JSON.stringify(input),
		signal
	})
	const data = await response.json()
	if (!response.ok) throw new RequestError(data.error || response.statusText, response.status)
	return data
}
