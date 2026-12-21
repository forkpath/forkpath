import { execFileSync } from 'node:child_process'

const env = process.env
const host = /^https:\/\/[a-z0-9.-]+$/i
if (!host.test(env.SITE_URL || '') || !host.test(env.CDN_URL || ''))
	throw Error('Set HTTPS origins for SITE_URL and CDN_URL')
if (
	env.STORAGE !== 'oss' ||
	!['OSS_REGION', 'OSS_BUCKET', 'OSS_ACCESS_KEY_ID', 'OSS_ACCESS_KEY_SECRET'].every((k) => env[k])
)
	throw Error('Configure OSS first')
if (!/^[a-f0-9]{32}:[a-f0-9]{128}$/.test(env.ADMIN_PASSWORD_HASH || '')) throw Error('Invalid admin hash')
if (env.DATA_DIR !== '/srv/forkpath/shared/data' || env.PORT !== '3000' || env.HOST !== '127.0.0.1')
	throw Error('Use the paths and loopback address in docs/resources.md')
if (!execFileSync(env.FFMPEG_PATH || 'ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }).includes('libx264'))
	throw Error('FFmpeg needs libx264')
