import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { loadPage } from '../server/pages'
import { kinds, querySchema } from './models'
export const pageInput = z.object({
	locale: z.enum(['zh', 'en']),
	section: z.enum([...kinds, 'home', 'about']),
	slug: z
		.string()
		.regex(/^[a-z0-9-]{1,120}$/)
		.optional(),
	filters: querySchema
})
export const readPage = createServerFn({ method: 'GET' })
	.validator(pageInput)
	.handler(({ data }) => loadPage(data))
export type Page = Awaited<ReturnType<typeof readPage>>
