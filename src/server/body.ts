import { Problem } from '../shared/models'

export async function readBounded(request: Request | Response, max: number) {
	if (Number(request.headers.get('content-length')) > max) {
		await request.body?.cancel()
		throw new Problem('File too large', 413)
	}
	const reader = request.body?.getReader()
	if (!reader) throw new Problem('Empty body')
	const chunks: Uint8Array[] = []
	let size = 0
	while (true) {
		const { value, done } = await reader.read()
		if (done) break
		size += value.byteLength
		if (size > max) {
			await reader.cancel()
			throw new Problem('File too large', 413)
		}
		chunks.push(value)
	}
	return Buffer.concat(chunks)
}
