// Only Playwright loads this module. Intercept at the model boundary, never at the app API.
if (process.env.AI_API_KEY !== 'synthetic-e2e' || process.env.AI_BASE_URL !== 'https://translation.example.test/v1')
	throw Error('The isolated provider needs test credentials')
globalThis.fetch = async (target, options) => {
	if (
		target !== 'https://translation.example.test/v1/chat/completions' ||
		options.method !== 'POST' ||
		options.redirect !== 'error' ||
		options.headers.Authorization !== 'Bearer synthetic-e2e'
	)
		throw Error('Unexpected external request from E2E server')
	const payload = JSON.parse(options.body)
	const source = JSON.parse(payload.messages[1].content)
	if (
		payload.model !== 'isolated' ||
		payload.response_format.type !== 'json_object' ||
		Object.keys(source).sort().join() !== 'abstract,body,keywords,tags,title'
	)
		return new Response(null, { status: 400 })
	const content = JSON.stringify({
		...source,
		title: 'My article',
		body: source.body
			.replaceAll('原稿内容', 'Original text')
			.replaceAll('修改代码', 'Changed code')
			.replaceAll('keep()', 'modified()')
	})
	return Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] })
}
