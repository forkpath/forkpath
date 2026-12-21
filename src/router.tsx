import { createRouter } from '@tanstack/react-router'
import { routeTree } from './routeTree.gen'
export function getRouter() {
	return createRouter({
		routeTree,
		scrollRestoration: true,
		defaultPreload: false,
		defaultErrorComponent: () => (
			<main className='wrap py-20'>
				<p>载入失败 / Unable to load</p>
				<a href='/'>返回首页 / Home</a>
			</main>
		)
	})
}
declare module '@tanstack/react-router' {
	interface Register {
		router: ReturnType<typeof getRouter>
	}
}
