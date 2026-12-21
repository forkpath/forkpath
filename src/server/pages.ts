import type { z } from 'zod'
import type { pageInput } from '../shared/page'
import { cdn, detail, facets, list, origin, social } from './content'
import { database } from './db'
import { trackingIds } from './integrations'

export function loadPage(input: z.infer<typeof pageInput>) {
	const db = database()
	const { locale, section, slug, filters } = input
	const kind = section === 'about' || section === 'home' ? 'posts' : section
	const item = slug ? detail(db, kind, locale, slug) : null
	const stats = trackingIds()
	return {
		...input,
		kind,
		item,
		stats,
		base: origin(),
		cdn: cdn(),
		social: social(db),
		catalog: slug || section === 'about' ? { items: [], page: 1, total: 0 } : list(db, kind, locale, filters),
		facets: !slug && section !== 'about' ? facets(db, kind, locale) : { tags: [], years: [], categories: [] }
	}
}
