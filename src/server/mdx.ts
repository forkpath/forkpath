import { toString as plainText } from 'mdast-util-to-string'
import sanitize, { defaultSchema } from 'rehype-sanitize'
import stringify from 'rehype-stringify'
import gfm from 'remark-gfm'
import mdx from 'remark-mdx'
import parse from 'remark-parse'
import rehype from 'remark-rehype'
import { unified } from 'unified'
import { visit } from 'unist-util-visit'
import { asset, Problem } from '../shared/models'

const parser = unified().use(parse).use(gfm).use(mdx)

// Inline formatting should not split a phrase. Adjacent blocks and table cells
// need separators so their last and first words do not form a new search term.
export function visibleBody(body: string) {
	const text: string[] = []
	visit(parser.parse(body), (node) => {
		switch (node.type) {
			case 'heading':
			case 'paragraph':
			case 'tableCell':
			case 'break':
			case 'mdxJsxFlowElement':
				text.push(' ')
				break
			case 'mdxJsxTextElement':
				if (node.name === 'br') text.push(' ')
				break
			case 'code':
				text.push(' ', node.value, ' ')
				break
			case 'inlineCode':
			case 'text':
				text.push(node.value)
				break
			case 'image':
			case 'imageReference':
				text.push(node.alt || '')
		}
	})
	return text.join('')
}

// Compare the parsed document, not its Markdown spelling. Only human-readable text,
// alt text and link titles can change. Preserve nesting, code, URLs and component names.
export function translationStructure(body: string) {
	return JSON.stringify(parser.parse(body), function (key, value) {
		if (key === 'position' || key === 'data') return undefined
		if ((key === 'value' && this.type === 'text') || key === 'alt' || key === 'title') return !!value?.trim()
		return value
	})
}
const toHtml = unified().use(rehype)
const compiler = unified()
	.use(sanitize, {
		...defaultSchema,
		tagNames: [...(defaultSchema.tagNames ?? []), 'aside', 'mark'],
		attributes: {
			...defaultSchema.attributes,
			img: ['src', 'alt', 'title', 'loading'],
			span: [...(defaultSchema.attributes?.span ?? []), ['className', 'mdx-callout']],
			div: [...(defaultSchema.attributes?.div ?? []), ['className', 'mdx-marker']]
		}
	})
	.use(stringify)
// Never evaluate MDX. Lower a small set of static components into the sanitized HTML tree.
export function render(body: string, cdn = '') {
	const toc: { id: string; title: string; level: number }[] = []
	try {
		const tree = parser.parse(body)
		visit(tree, (node, _index, parent) => {
			if (node.type.startsWith('mdx')) {
				if (
					(node.type !== 'mdxJsxFlowElement' && node.type !== 'mdxJsxTextElement') ||
					!['Callout', 'Marker', 'br'].includes(node.name ?? '') ||
					node.attributes.length
				)
					throw new Problem('MDX only supports <Callout>, <Marker> and <br /> without attributes')
				const inline = node.type === 'mdxJsxTextElement'
				if (node.name === 'Callout' && inline && (parent?.type !== 'paragraph' || parent.children.length !== 1)) {
					node.data = { hName: 'span', hProperties: { className: ['mdx-callout'] } }
				} else if (node.name === 'Marker' && !inline) {
					node.data = { hName: 'div', hProperties: { className: ['mdx-marker'] } }
				} else {
					node.data = { hName: node.name === 'Callout' ? 'aside' : node.name === 'Marker' ? 'mark' : 'br' }
				}
			}
			if (node.type === 'heading') {
				const id = `section-${toc.length + 1}`
				toc.push({ id: `user-content-${id}`, title: plainText(node), level: node.depth })
				node.data = { hProperties: { id } }
			}
		})
		const markup = toHtml.runSync(tree)
		// Resolve references first. A definition can be shared by an image and a normal link.
		visit(markup, 'element', (node) => {
			if (node.tagName === 'img' && typeof node.properties.src === 'string') {
				node.properties.src = asset(node.properties.src, cdn)
				node.properties.loading = 'lazy'
			}
			// A one-line JSX block is parsed as the only inline child of a paragraph.
			const first = node.children[0]
			if (
				node.tagName === 'p' &&
				node.children.length === 1 &&
				first?.type === 'element' &&
				first.tagName === 'aside'
			) {
				node.tagName = 'aside'
				node.children = first.children
			}
		})
		const html = compiler.stringify(compiler.runSync(markup))
		return { html, toc, plain: plainText(tree) }
	} catch (e) {
		throw e instanceof Problem ? e : new Problem(`Invalid MDX: ${(e as Error).message.slice(0, 180)}`)
	}
}
