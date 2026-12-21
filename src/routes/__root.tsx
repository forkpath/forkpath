import { createRootRoute, HeadContent, Outlet, Scripts, useRouterState } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import css from '../styles.css?url'
export const Route = createRootRoute({
	head: () => ({
		meta: [{ charSet: 'utf-8' }, { name: 'viewport', content: 'width=device-width, initial-scale=1' }],
		links: [
			{ rel: 'stylesheet', href: css },
			{ rel: 'icon', href: '/mark.svg', type: 'image/svg+xml' }
		]
	}),
	component: Outlet,
	shellComponent: Shell,
	notFoundComponent: () => (
		<main className='wrap py-32'>
			<h1 className='text-5xl'>404</h1>
			<p className='my-5'>找不到这一页 / Page not found</p>
			<a href='/'>← 支线 Forkpath</a>
		</main>
	)
})
const bootstrap = "try{document.documentElement.dataset.theme=localStorage.getItem('theme')||'system'}catch{}"
function Shell({ children }: { children: ReactNode }) {
	const path = useRouterState({ select: (s) => s.location.pathname })
	return (
		<html lang={/^\/en(\/|$)/.test(path) ? 'en' : 'zh-CN'} suppressHydrationWarning>
			<head>
				<script>{bootstrap}</script>
				<HeadContent />
			</head>
			<body>
				{children}
				<Scripts />
			</body>
		</html>
	)
}
