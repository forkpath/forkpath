import { createFileRoute } from '@tanstack/react-router'
import { Console } from '../console/Console'
export const Route = createFileRoute('/console')({
	ssr: false,
	head: () => ({ meta: [{ title: 'Console · Forkpath' }, { name: 'robots', content: 'noindex,nofollow' }] }),
	component: Console
})
