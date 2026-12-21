async function bytes(response: Response, size: number) {
	const reader = response.body?.getReader()
	if (!reader) throw Error('Missing response body')
	const body = Buffer.alloc(size)
	let offset = 0
	try {
		while (true) {
			const { done, value } = await reader.read()
			if (done) break
			if (offset + value.byteLength > size) throw Error('Unexpected body size')
			body.set(value, offset)
			offset += value.byteLength
		}
	} finally {
		await reader.cancel()
	}
	if (offset !== size) throw Error('Incomplete body')
	return body
}

export async function validateAsset(response: Response, site: string, expected: Buffer, mime: string) {
	if (response.status !== 200 || response.headers.get('content-type')?.split(';')[0] !== mime) {
		await response.body?.cancel()
		throw Error('Unexpected CDN response type or status')
	}
	if (mime.startsWith('font/') && !['*', site].includes(response.headers.get('access-control-allow-origin') || '')) {
		await response.body?.cancel()
		throw Error('Font cross-origin access missing')
	}
	if (!(await bytes(response, expected.length)).equals(expected))
		throw Error('CDN bytes differ from the current release')
}

export async function validateVideo(response: Response) {
	const range = response.headers.get('content-range')?.match(/^bytes 0-15\/(\d+)$/)
	if (
		response.status !== 206 ||
		!range ||
		Number(range[1]) <= 16 ||
		response.headers.get('content-type')?.split(';')[0] !== 'video/mp4'
	) {
		await response.body?.cancel()
		throw Error('Expected a partial MP4 response')
	}
	if ((await bytes(response, 16)).toString('ascii', 4, 8) !== 'ftyp') throw Error('Invalid MP4 signature')
}
