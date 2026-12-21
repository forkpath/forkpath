import tailwindcss from '@tailwindcss/vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { publicManifest } from './scripts/static-assets.ts'
export default defineConfig({
	define: { __FORKPATH_STATIC__: publicManifest() },
	plugins: [tailwindcss(), tanstackStart(), react()],
	experimental: {
		renderBuiltUrl: (filename) =>
			process.env.CDN_URL && /\.woff2?$/.test(filename) ? `${process.env.CDN_URL}/static/${filename}` : undefined
	},
	server: {
		strictPort: true,
		fs: { deny: ['**/.env*', '**/.data/**', '**/.git/**', '**/*.{sqlite,sqlite-*,pem,key}'] }
	},
	ssr: { external: ['sharp', 'ali-oss', 'exifr'] }
})
