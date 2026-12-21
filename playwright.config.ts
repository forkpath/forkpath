import { randomUUID, scryptSync } from 'node:crypto'
import { defineConfig } from '@playwright/test'

const baseURL = 'http://127.0.0.1:3187'
const salt = '2b1c30d09c8ab789f6fd30007d2bdf1c'
const hash = `${salt}:${scryptSync('local-e2e-password', salt, 64).toString('hex')}`
export default defineConfig({
	testDir: 'tests/e2e',
	workers: 1,
	timeout: 45000,
	expect: { timeout: 7500 },
	reporter: 'list',
	use: { baseURL, channel: process.env.PW_CHANNEL, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
	webServer: [
		{
			command:
				'pnpm db demo && NODE_ENV=production node --env-file-if-exists=.env --import ./tests/e2e/provider.mjs scripts/serve.mjs',
			url: `${baseURL}/healthz`,
			timeout: 90000,
			env: {
				DATA_DIR: `.data/e2e-${randomUUID()}`,
				PORT: '3187',
				HOST: '127.0.0.1',
				SITE_URL: baseURL,
				FORKPATH_RELEASE: `${'b'.repeat(40)}-2-1`,
				ADMIN_PASSWORD_HASH: hash,
				STORAGE: 'local',
				CDN_URL: '',
				GA_MEASUREMENT_ID: '',
				BAIDU_SITE_ID: '',
				AI_BASE_URL: 'https://translation.example.test/v1',
				AI_API_KEY: 'synthetic-e2e',
				AI_MODEL: 'isolated'
			}
		},
		{
			command: 'NODE_ENV=production node scripts/serve.mjs',
			url: 'http://127.0.0.1:3188/healthz',
			timeout: 90000,
			env: {
				DATA_DIR: `.data/e2e-stats-${randomUUID()}`,
				PORT: '3188',
				HOST: '127.0.0.1',
				SITE_URL: 'http://127.0.0.1:3188',
				ADMIN_PASSWORD_HASH: hash,
				STORAGE: 'local',
				CDN_URL: 'https://assets.example.test',
				GA_MEASUREMENT_ID: 'G-QA12345678',
				BAIDU_SITE_ID: '0123456789abcdef0123456789abcdef',
				AI_API_KEY: 'synthetic-incomplete',
				AI_BASE_URL: '',
				AI_MODEL: ''
			}
		}
	]
})
