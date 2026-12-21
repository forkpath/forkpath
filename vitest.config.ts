import { defineConfig } from 'vitest/config'
import { publicManifest } from './scripts/static-assets.ts'
export default defineConfig({
	define: { __FORKPATH_STATIC__: publicManifest() },
	test: { include: ['tests/**/*.test.ts'] }
})
