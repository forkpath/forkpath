type Environment = Record<string, string | undefined>

// Only these public identifiers may be serialized into the SSR document.
export function trackingIds(env: Environment = process.env) {
	return {
		ga: env.GA_MEASUREMENT_ID?.match(/^G-[A-Z0-9]+$/)?.[0] || '',
		baidu: env.BAIDU_SITE_ID?.match(/^[\da-f]{32}$/i)?.[0] || ''
	}
}
export function translationTarget(env: Environment = process.env) {
	const base = env.AI_BASE_URL?.trim()
	const model = env.AI_MODEL?.trim()
	const key = env.AI_API_KEY?.trim()
	if (!base || !model || !key || !/^https:\/\/[^/\s]/.test(base) || !URL.canParse(base)) return null
	const address = new URL(base)
	if (address.username || address.password || base.includes('?') || base.includes('#')) return null
	const path = address.pathname.replace(/\/+$/, '')
	if (path.endsWith('/chat/completions')) return null
	return { endpoint: `${address.origin + path}/chat/completions`, model, key }
}
export function serviceStatus(env: Environment = process.env) {
	const ids = trackingIds(env)
	function status(configured: unknown, ...inputs: (string | undefined)[]) {
		return configured
			? ('configured' as const)
			: inputs.some((input) => input?.trim())
				? ('incomplete' as const)
				: ('off' as const)
	}
	return {
		google: status(ids.ga, env.GA_MEASUREMENT_ID),
		baidu: status(ids.baidu, env.BAIDU_SITE_ID),
		ai: status(translationTarget(env), env.AI_MODEL, env.AI_BASE_URL, env.AI_API_KEY)
	}
}
