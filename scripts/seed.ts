import { readdirSync, readFileSync } from 'node:fs'
import matter from 'gray-matter'
import sharp from 'sharp'
import { save } from '../src/server/content'
import type { Db } from '../src/server/db'
import { blankExif, empty, type Item, initialEdits } from '../src/shared/models'

export function migrate(db: Db) {
	const reports: string[] = []
	const imported = (source: string) => db.prepare('SELECT 1 FROM imports WHERE source=?').get(source)
	function add(source: string, item: Item, publish: boolean) {
		if (imported(source)) return
		const base = item.slug
		for (
			let suffix = 2;
			db.prepare('SELECT 1 FROM items WHERE kind=? AND locale=? AND slug=?').get(item.kind, item.locale, item.slug);
			suffix++
		)
			item.slug = `${base}-${suffix}`
		if (base !== item.slug) reports.push(`Conflict: ${base} → ${item.slug}`)
		save(db, item, publish ? 'publish' : 'draft', source)
		reports.push(`${source} → ${item.slug} ${publish ? 'published' : 'draft'}`)
	}
	for (const lang of ['zh', 'en'] as const) {
		for (const section of ['method', 'pattern', 'principle', 'tool']) {
			const dir = `content/${lang}/${section}`
			for (const filename of readdirSync(dir)
				.filter((p) => p.endsWith('.mdx'))
				.sort()) {
				const path = `${dir}/${filename}`
				if (imported(path)) continue
				// Some historical titles contain unescaped colons, invalid in YAML plain scalars.
				const { content, data } = matter(
					readFileSync(path, 'utf8').replace(/^title: (.+)$/m, (_, title) => `title: ${JSON.stringify(title)}`)
				)
				const isDemo = ['demo', '/demo'].includes(data.slug)
				const slug = isDemo ? `${section}-${filename.replace('.mdx', '').replaceAll('.', '-')}` : data.slug
				if (isDemo) reports.push(`Replaced demo slug: ${slug}`)
				const mismatch = lang === 'en' && /[\u4e00-\u9fff]/.test(content)
				if (mismatch) reports.push(`Needs translation: ${path}`)
				add(
					path,
					{
						...empty('posts', lang),
						slug,
						title: data.title,
						abstract: data.description,
						cover: data.image || '',
						body: content.trim().replace(/^# [^\n]+\n+/, ''),
						tags: data.tags.split(','),
						date: new Date(data.date).toISOString().slice(0, 10),
						pinned: !!data.pin
					},
					!isDemo && !mismatch && (data.visible ?? 'published') === 'published'
				)
			}
		}
		const path = `content/${lang}/vision/images.json`
		for (const [i, image] of JSON.parse(readFileSync(path, 'utf8')).list.entries()) {
			if (imported(`${path}#${i}`)) continue
			reports.push(`Re-upload legacy image before publishing: ${image.url}`)
			add(
				`${path}#${i}`,
				{
					...empty('visions', lang),
					slug: `room-${i + 1}`,
					title: image.title,
					date: image.date,
					tags: [image.tag],
					medium: 'design',
					abstract: image.description
				},
				false
			)
		}
	}
	return reports
}

const stories = [
	[
		'rebuilding-forkpath',
		'重建个人博客，从 Next.js 到 TanStack Start',
		'Rebuilding Forkpath with TanStack Start',
		'把写作、影像和造物放在一起，重新思考个人站点的数据与渲染边界。',
		'A personal site for writing, images and projects, with a closer look at rendering and data boundaries.',
		'layers',
		'开发',
		'Development',
		'先看一篇文章的旅程',
		'The journey of a post',
		'一篇文章从空白文档开始，经过多次预览，最后才出现在读者面前。把编辑中的内容与已发布的快照分开，写到一半就可以安心关掉浏览器。',
		'A post begins as a blank document and passes through many previews. A published snapshot lets the writer save unfinished work without changing the page a reader sees.',
		'让 HTML 自己说话',
		'Start with the HTML',
		'在浏览器里关闭 JavaScript，再打开一篇文章。标题、目录、正文和相关链接都应该读得到。只有引用和投票这样的交互需要等待页面加载。',
		'Turn off JavaScript and open a post. The title, table of contents, text and related links should still be readable. Interactions such as voting and quoting can wait for hydration.'
	],
	[
		'blue-hour',
		'蓝调时刻，山与湖之间',
		'Blue hour between the peaks',
		'太阳落下之后，山谷里的颜色才刚刚开始变化。',
		'Once the sun drops, the valley begins changing color.',
		'ridge',
		'摄影',
		'Photography',
		'等一等光线',
		'Wait for the light',
		'山顶还留着最后一小片暖光，水面已经变成蓝黑色。把相机放低，让岸边的树影遮住杂乱的碎石，远处的山峰就有了轮廓。',
		'A last trace of warmth rests on the summit while the lake turns blue-black. A low viewpoint lets shadows hide the stones and draws a clearer outline around the peaks.',
		'留下一个参照',
		'One point of reference',
		'画面里只留一处红色。视线先落在帐篷上，才慢慢沿着山脊往上走。能让人停留的照片，有时只需要这样一个小小的入口。',
		'Keep one touch of red. Your eyes find the tent first and then climb the ridge. A small point of entry can hold a viewer in a large landscape.'
	],
	[
		'small-tools',
		'给自己写一个趁手的命令行工具',
		'Small tools for the terminal',
		'从一个重复动作开始，把零散的命令变成日常工具。',
		'Turn a repeated task into a small command you can rely on.',
		'terminal',
		'工具',
		'Tools',
		'从重复开始',
		'Start with repetition',
		'先把一周里执行过三次的命令记下来。把每次变化的部分换成参数，保留最常用的默认值，然后试着在另一个目录里运行。',
		'Write down a command you used three times this week. Turn the parts that change into arguments, keep the common defaults and run it in another directory.',
		'为失败设计',
		'Design for failure',
		'空输入、文件不存在、输出路径冲突，这三个测试能提前发现不少问题。把错误提示写成下一步能做的具体动作。',
		'Test empty input, missing files and occupied paths. Write each error as a concrete next step.'
	],
	[
		'coastline',
		'画一条通往海边的支线',
		'Drawing a branch line to the sea',
		'从几根透视线开始，给一段旅途留白。',
		'Start with perspective lines and leave some space for the journey.',
		'coast',
		'设计',
		'Design',
		'消失点',
		'Vanishing point',
		'先确定海平线。铁轨和电线收束到同一个方向，云朵和屋檐便可以画得更松弛。',
		'Set the horizon first. When the tracks and wires converge, the clouds and rooftops have more freedom.',
		'只用一种颜色',
		'A single color',
		'只给车厢上色，远处的岛屿则留给几条细线。',
		'Use color on the train alone and draw the islands with a few fine lines.'
	],
	[
		'working-notes',
		'让笔记回到问题本身',
		'Notes that begin with questions',
		'一则关于如何整理技术笔记的短记。',
		'A short note on keeping technical notes useful.',
		'terminal',
		'随笔',
		'Journal',
		'用问句命名',
		'Name the question',
		'把“数据库笔记”换成“如何在线备份一个正在写入的数据库”。下一次搜索时，更容易想起原来的问题。',
		'Replace “database notes” with “how do I back up a database during writes?” The question is easier to recall.',
		'补一个例子',
		'Add one example',
		'保留最小的可复现例子，并写下适用的版本。',
		'Keep the smallest reproducible example and record its version.'
	],
	[
		'quiet-interface',
		'界面里的留白',
		'Space in an interface',
		'距离、对齐和视觉顺序之间的关系。',
		'How space, alignment and reading order fit together.',
		'layers',
		'设计',
		'Design',
		'分组',
		'Grouping',
		'先把界面上的线框全部隐藏。如果仍然能分辨哪些元素属于同一组，间距就在发挥作用了。',
		'Hide every border. If the groups remain legible, spacing is doing its job.',
		'缩小屏幕',
		'A smaller screen',
		'窄屏先保留内容之间的关系，再考虑压缩外边距。',
		'Preserve the relationships between elements before tightening the margins.'
	],
	[
		'one-lens',
		'只带一支镜头出门',
		'A walk with one lens',
		'给拍摄设一个小小的限制。',
		'A small constraint for a photo walk.',
		'ridge',
		'摄影',
		'Photography',
		'少一个选择',
		'One fewer choice',
		'固定焦距之后，取景的第一步变成了走动。',
		'A fixed focal length makes moving around the first step in framing a photograph.',
		'回看',
		'Looking back',
		'把照片按拍摄顺序排开，看一看脚步在哪里停得最久。',
		'Lay the images out in order and see where your feet lingered.'
	]
]
export async function demo(db: Db) {
	if (db.prepare('SELECT id FROM items LIMIT 1').get()) return
	const dimensions = new Map<string, { width: number; height: number }>()
	for (const story of stories.slice(0, 4)) {
		const path = `/art/${story[5]}.webp`
		const { width, height } = await sharp(`public${path}`).metadata()
		dimensions.set(path, { width, height })
	}
	for (const locale of ['zh', 'en'] as const) {
		const pick = (a: string, b: string) => (locale === 'zh' ? a : b)
		for (const [i, s] of stories.entries()) {
			const cover = `/art/${s[5]}.webp`
			const item = {
				...empty('posts', locale),
				title: pick(s[1], s[2]),
				abstract: pick(s[3], s[4]),
				cover,
				slug: s[0],
				tags: [pick(s[6], s[7]), ...(!i ? ['React', 'TypeScript'] : [])],
				pinned: i === 0,
				date: `2026-${String(12 - i).padStart(2, '0')}-0${8 - i}`,
				body:
					'## ' +
					pick(s[8], s[9]) +
					'\n\n' +
					pick(s[10], s[11]) +
					'\n\n## ' +
					pick(s[12], s[13]) +
					'\n\n' +
					pick(s[14], s[15])
			}
			save(db, item, 'publish')
			if (i < 4)
				save(
					db,
					{
						...item,
						kind: 'visions',
						title: [
							pick('蓝图', 'Blueprint'),
							pick('暮色', 'Dusk'),
							pick('终端', 'Terminal'),
							pick('海岸线', 'Coastline')
						][i],
						medium: i === 1 ? 'photo' : 'design',
						category: pick('习作', 'Studies'),
						media: [
							{
								original: '',
								...dimensions.get(cover),
								src: cover,
								type: 'image',
								alt: item.title,
								caption: pick('AI 生成示例', 'AI-generated example'),
								edit: initialEdits,
								exif: blankExif
							}
						]
					},
					'publish'
				)
			if (i === 0 || i === 2)
				save(
					db,
					{
						...item,
						kind: 'things',
						title: i ? 'Pocket CLI' : 'Forkpath',
						projectType: pick('软件', 'Software'),
						projectUrl: i ? '' : 'https://github.com/forkpath/forkpath'
					},
					'publish'
				)
		}
	}
}
