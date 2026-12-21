import {
	BlockTypeSelect,
	BoldItalicUnderlineToggles,
	CreateLink,
	codeBlockPlugin,
	codeMirrorPlugin,
	DiffSourceToggleWrapper,
	diffSourcePlugin,
	GenericJsxEditor,
	headingsPlugin,
	InsertCodeBlock,
	InsertImage,
	InsertTable,
	imagePlugin,
	initialMarkdownNormalize$,
	jsxPlugin,
	ListsToggle,
	linkDialogPlugin,
	linkPlugin,
	listsPlugin,
	MDXEditor,
	markdownProcessingError$,
	markdownShortcutPlugin,
	quotePlugin,
	realmPlugin,
	setMarkdown$,
	tablePlugin,
	thematicBreakPlugin,
	toolbarPlugin,
	UndoRedo,
	useCellValues,
	usePublisher,
	viewMode$
} from '@mdxeditor/editor'
import '@mdxeditor/editor/style.css'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { call } from '../shared/client'
import type { Media } from '../shared/models'

// The visual editor serializes its normalized document on mount. Preserve the
// original source in code and diff views until the author makes an actual edit.
const originalSource = realmPlugin<{ current: string }>({
	init(realm, source) {
		realm.sub(viewMode$, (mode) => {
			if (mode === 'rich-text' || !source) return
			// When the initial import fails, Lexical skips the export that normally
			// clears this flag. CodeMirror changes are author edits even in that case.
			realm.pub(initialMarkdownNormalize$, false)
			realm.pub(setMarkdown$, source.current)
		})
	}
})

function RecoverSource() {
	const [error, mode] = useCellValues(markdownProcessingError$, viewMode$)
	const select = usePublisher(viewMode$)
	useEffect(() => {
		if (error && mode === 'rich-text') select('source')
	}, [error, mode, select])
	return null
}

export default function Writer({
	saved,
	value,
	change,
	readOnly
}: {
	readOnly: boolean
	value: string
	saved: string
	change: (body: string) => void
}) {
	const source = useRef(value)
	useLayoutEffect(() => {
		source.current = value
	}, [value])
	return (
		<MDXEditor
			markdown={value}
			readOnly={readOnly}
			trim={false}
			onChange={(text, initial) => {
				if (!initial) change(text)
			}}
			placeholder='Markdown / MDX'
			contentEditableClassName='prose editor-body'
			plugins={[
				headingsPlugin(),
				listsPlugin(),
				quotePlugin(),
				linkPlugin(),
				linkDialogPlugin(),
				tablePlugin(),
				thematicBreakPlugin(),
				imagePlugin({ imageUploadHandler: async (file) => (await call<Media>('upload', file)).src }),
				codeBlockPlugin({ defaultCodeBlockLanguage: 'ts' }),
				codeMirrorPlugin({
					codeBlockLanguages: {
						js: 'JavaScript',
						ts: 'TypeScript',
						css: 'CSS',
						shell: 'Shell',
						bash: 'Bash',
						html: 'HTML',
						python: 'Python',
						json: 'JSON',
						sql: 'SQL',
						'': 'Text'
					}
				}),
				jsxPlugin({
					jsxComponentDescriptors: [
						{ name: 'Callout', kind: 'flow', props: [], hasChildren: true, Editor: GenericJsxEditor },
						{ name: 'Marker', kind: 'text', props: [], hasChildren: true, Editor: GenericJsxEditor }
					]
				}),
				markdownShortcutPlugin(),
				diffSourcePlugin({ viewMode: 'rich-text', diffMarkdown: saved }),
				originalSource(source),
				toolbarPlugin({
					toolbarContents: () => (
						<>
							<RecoverSource />
							<DiffSourceToggleWrapper>
								<UndoRedo />
								<BlockTypeSelect />
								<BoldItalicUnderlineToggles options={['Bold', 'Italic']} />
								<ListsToggle />
								<CreateLink />
								<InsertImage />
								<InsertTable />
								<InsertCodeBlock />
							</DiffSourceToggleWrapper>
						</>
					)
				})
			]}
		/>
	)
}
