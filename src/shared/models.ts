import { z } from 'zod'
import { validExif } from './exif'

export const kinds = ['posts', 'visions', 'things'] as const
export type Kind = (typeof kinds)[number]
export type Locale = 'zh' | 'en'
export const networks = ['github', 'x', 'wechat', 'youtube', 'xiaohongshu'] as const
export type Social = Record<(typeof networks)[number], string>
export const pageSize = 6
export const address = z
	.string()
	.max(2048)
	.refine(
		(s) => !s || /^\/(?![/\\])[^\\\s]*$/.test(s) || (s.startsWith('https://') && URL.canParse(s)),
		'HTTPS or site path required'
	)
const label = z.string().trim().min(1).max(40)
// Old drafts can include display strings (e.g. "auto"). Keep those readable and
// validate newly entered EXIF when saving or encoding a file.
const storedExif = z.object({
	camera: z.string().max(120),
	lens: z.string().max(120),
	exposure: z.string().max(40),
	aperture: z.string().max(40),
	iso: z.string().max(20),
	taken: z.string().max(48),
	credit: z.string().max(120)
})
export const exifSchema = storedExif.extend({
	exposure: storedExif.shape.exposure.refine((value) => validExif('exposure', value), 'Positive seconds, e.g. 1/250'),
	aperture: storedExif.shape.aperture.refine((value) => validExif('aperture', value), 'Positive f-number, e.g. 2.8'),
	iso: storedExif.shape.iso.refine((value) => validExif('iso', value), 'ISO 1–65535'),
	taken: storedExif.shape.taken.refine((value) => validExif('taken', value), 'Local capture time YYYY-MM-DDTHH:mm:ss')
})
export const edits = z.object({
	rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
	filter: z.enum(['none', 'mono', 'warm', 'vivid']),
	crop: z.enum(['original', '1:1', '4:3', '16:9', '3:4']),
	x: z.number().min(0).max(100),
	y: z.number().min(0).max(100)
})
export const mediaSchema = z.object({
	original: z.string().max(120),
	width: z.number().int().positive().max(16384).optional(),
	height: z.number().int().positive().max(16384).optional(),
	src: address,
	type: z.enum(['image', 'video']),
	alt: z.string().max(260),
	caption: z.string().max(500),
	subtitles: z.string().max(40000).optional(),
	exif: exifSchema,
	edit: edits
})
export type Media = z.infer<typeof mediaSchema>
export const blankExif = { camera: '', lens: '', exposure: '', aperture: '', iso: '', taken: '', credit: '' }
export const initialEdits: Media['edit'] = { rotation: 0, filter: 'none', crop: 'original', x: 50, y: 50 }
export const slugSchema = z
	.string()
	.regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
	.max(120)
export const itemSchema = z.object({
	id: z.string().max(60),
	version: z.number().int().nonnegative(),
	kind: z.enum(kinds),
	locale: z.enum(['zh', 'en']),
	slug: slugSchema,
	title: z.string().trim().min(1).max(180),
	abstract: z.string().max(800),
	keywords: z.string().max(500),
	body: z.string().max(250000),
	tags: z.array(label).max(30),
	cover: address,
	pinned: z.boolean(),
	date: z.iso.date(),
	category: z.string().max(60),
	medium: z.enum(['photo', 'video', 'design']),
	media: z.array(mediaSchema.extend({ exif: storedExif })).max(100),
	projectUrl: address,
	projectType: z.string().max(60)
})
export type Item = z.infer<typeof itemSchema>
export const revision = z.object({ id: z.string().min(1).max(60), version: z.number().int().positive() })
export const translationRequest = z.object({ source: revision, target: revision.nullable() })
export type TranslationRequest = z.infer<typeof translationRequest>
export type Entry = Item & { live: boolean; changed: boolean }
export type Action = 'draft' | 'publish' | 'withdraw'
export function empty(kind: Kind, locale: Locale = 'zh'): Item {
	return {
		id: '',
		version: 0,
		kind,
		locale,
		slug: '',
		title: '',
		abstract: '',
		keywords: '',
		body: '',
		tags: [],
		cover: '',
		pinned: false,
		date: new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10),
		category: '',
		medium: 'photo',
		media: [],
		projectUrl: '',
		projectType: ''
	}
}
export const querySchema = z.object({
	page: z.coerce.number().int().min(1).max(100000).catch(1),
	q: z.string().trim().max(100).catch(''),
	tag: z.string().max(40).catch(''),
	category: z.string().max(60).catch(''),
	year: z.string().max(4).catch(''),
	medium: z.string().max(10).catch('')
})
export type Filters = Partial<z.infer<typeof querySchema>>
export function url(lang: Locale, path = '') {
	return (lang === 'en' ? '/en' : '') + path || '/'
}
export function href(item: Pick<Item, 'locale' | 'kind' | 'slug'>) {
	return url(item.locale, `/${item.kind}/${item.slug}`)
}
declare const __FORKPATH_STATIC__: Record<string, string>
const staticFiles = typeof __FORKPATH_STATIC__ === 'undefined' ? {} : __FORKPATH_STATIC__
export function asset(path: string, cdn: string) {
	if (!cdn || !path.startsWith('/')) return path
	const [file] = path.split(/[?#]/, 1)
	if (staticFiles[file]) return `${cdn}/${staticFiles[file]}${path.slice(file.length)}`
	// Keep links from older articles that refer to objects outside the current build.
	return /^\/(art|images|icons)\//.test(path) || path === '/avatar.webp' ? `${cdn}/static${path}` : path
}
export class Problem extends Error {
	constructor(
		message: string,
		public status = 400
	) {
		super(message)
	}
}
