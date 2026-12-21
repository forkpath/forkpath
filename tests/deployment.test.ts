import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it } from 'vitest'

// These integration cases launch Bash and multiple real Node processes, including rollback.
const deployment = { timeout: 15_000 }
const generated: string[] = []
afterEach(() => {
	for (const dir of generated.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function setup() {
	const root = realpathSync(mkdtempSync(join(tmpdir(), 'forkpath-release-')))
	generated.push(root)
	const releases = join(root, 'releases')
	const old = join(releases, `${'a'.repeat(40)}-1-1`)
	const next = join(releases, `${'b'.repeat(40)}-2-1`)
	const current = join(releases, 'current')
	const log = join(root, 'calls')
	const runtimes = join(root, 'runtimes')
	const script = (file: string, body: string) => writeFileSync(file, `#!/bin/bash\nset -eu\n${body}`, { mode: 0o700 })
	for (const target of [old, next]) {
		mkdirSync(join(target, 'dist'), { recursive: true })
		symlinkSync(resolve('scripts'), join(target, 'scripts'))
		writeFileSync(join(target, 'package.json'), readFileSync('package.json'))
	}
	const runtime = (name: string) => {
		const dir = join(runtimes, name)
		mkdirSync(join(dir, 'bin'), { recursive: true })
		mkdirSync(join(dir, 'lib/node_modules/pnpm/bin'), { recursive: true })
		// CI installs pnpm outside the Node prefix. Use an isolated distribution with a real Node here.
		symlinkSync(process.execPath, join(dir, 'bin/node'))
		writeFileSync(join(dir, 'lib/node_modules/pnpm/package.json'), '{"version":"10.34.5"}')
		script(join(dir, 'bin/pnpm'), 'echo 10.34.5')
		return dir
	}
	const older = runtime('older')
	const newer = runtime('newer')
	symlinkSync(older, join(old, '.runtime'))
	symlinkSync('newer', join(runtimes, 'default'))
	const run = (args: string[], vars: Record<string, string> = {}) => {
		const result = spawnSync('/bin/bash', args, {
			timeout: 10_000,
			cwd: next,
			env: { PATH: `${root}:/usr/bin:/bin:/sbin`, LOG: log, HOME: root, ...vars },
			encoding: 'utf8'
		})
		// An expected rejection must come from the script, never a failed launch or timeout.
		expect(result.error, result.stderr).toBeUndefined()
		expect(result.signal, result.stderr).toBeNull()
		expect(result.status, result.stderr).not.toBeNull()
		return result
	}
	script(join(root, 'node'), 'echo "Unexpected system Node" >&2; exit 66')
	script(join(root, 'pnpm'), 'echo "Unexpected system pnpm" >&2; exit 67')
	script(
		join(root, 'systemctl'),
		`case "$*" in
 *--property=LoadState*) echo loaded;;
 *--property=NeedDaemonReload*) echo "\${RELOAD:-no}";;
 *--property=DropInPaths*) echo "\${DROPIN:-}";;
 *--property=EnvironmentFiles*) echo '';;
 *--property=Environment*) echo "\${UNIT_ENV:-NODE_ENV=production}";;
 *--property=User*|*--property=Group*) echo forkpath;;
 *) exit 72;;
esac`
	)
	script(join(root, 'sudo'), '[[ "$*" == "-n -l systemctl "* ]] || exit 68')
	return { root, releases, script, run, log, next, old, current, newer, older, runtimes }
}

it('binds the verified runtime once, independent of the system PATH or a later default change', deployment, () => {
	const { run, next, newer, runtimes } = setup()
	const result = run(['scripts/runtime.sh', 'bind'])
	expect(result.status, result.stderr).toBe(0)
	expect(readlinkSync(join(next, '.runtime'))).toBe(newer)
	rmSync(join(runtimes, 'default'))
	symlinkSync('older', join(runtimes, 'default'))
	expect(run(['scripts/runtime.sh', 'bind']).status).not.toBe(0)
	expect(readlinkSync(join(next, '.runtime'))).toBe(newer)
})

for (const reason of ['node', 'pnpm', 'outside'])
	it(`refuses a mismatched ${reason} before binding or activating`, deployment, () => {
		const { run, next, newer, root, runtimes, script, current } = setup()
		if (reason === 'node') {
			rmSync(join(newer, 'bin/node'))
			script(join(newer, 'bin/node'), 'echo v22.23.2')
		} else if (reason === 'pnpm') {
			writeFileSync(join(newer, 'lib/node_modules/pnpm/package.json'), '{"version":"9.0.0"}')
		} else {
			rmSync(join(runtimes, 'default'))
			symlinkSync(root, join(runtimes, 'default'))
		}
		expect(run(['scripts/runtime.sh', 'bind']).status).not.toBe(0)
		expect(existsSync(join(next, '.runtime'))).toBe(false)
		expect(existsSync(current)).toBe(false)
	})

for (const scenario of ['failure', 'relative link failure', 'stale response', 'success'])
	it(`activates release with pinned runtime: ${scenario}`, deployment, () => {
		const { run, root, script, old, next, current, log, older, newer } = setup()
		const fail = scenario !== 'success'
		const fingerprint = (path: string) =>
			createHash('sha256')
				.update(path.split('/').pop() as string)
				.digest('hex')
		symlinkSync(scenario.startsWith('relative') ? (old.split('/').pop() as string) : old, current)
		symlinkSync(newer, join(next, '.runtime'))
		script(
			join(root, 'sudo'),
			'if [[ "$*" != "-n -l systemctl "* ]]; then echo "restart $(readlink ../current) $(readlink ../current/.runtime)" >> "$LOG"; fi'
		)
		script(
			join(root, 'curl'),
			`active=$(readlink ../current)
echo "probe $active" >> "$LOG"
if [[ "$*" == *healthz* ]]; then
  sha=${fingerprint(old)}
  if [[ "$active" == "${next}" ]]; then
    if [[ "$MODE" == *failure ]]; then exit 22; fi
    if [[ "$MODE" == success ]]; then sha=${fingerprint(next)}; fi
  fi
  printf 'HTTP/1.1 200 OK\\r\\nx-forkpath-release: %s\\r\\n\\r\\n' "$sha"
else
  echo "<html>noindex"
fi`
		)
		const result = run(['scripts/activate.sh'], { MODE: scenario })
		expect(result.status, result.stderr).toBe(fail ? 1 : 0)
		expect(readlinkSync(current)).toBe(fail ? old : next)
		const calls = readFileSync(log, 'utf8')
		expect(calls.match(/restart /g)).toHaveLength(fail ? 2 : 1)
		expect(calls.match(/probe /g)).toHaveLength(fail ? 4 : 3)
		expect(calls).toContain(`restart ${next} ${newer}`)
		if (fail) expect(calls).toContain(`restart ${old} ${older}`)
		expect(calls.trim().endsWith(fail ? old : next)).toBe(true)
	})

it('uses the bound runtime for systemd and leaves the certificate directory private', deployment, () => {
	const unit = readFileSync('docs/forkpath.service', 'utf8')
	expect(unit).toContain('WorkingDirectory=/srv/forkpath/releases/current\n')
	expect(unit).toContain('ExecStart=/srv/forkpath/releases/current/.runtime/bin/node ')
	expect(unit).toContain('ProtectHome=true')
	expect(unit).toContain('ReadWritePaths=/srv/forkpath/shared/data\n')
	expect(unit).not.toContain('/root/')
	const { root, run } = setup()
	const certs = join(root, 'shared/certs')
	mkdirSync(certs, { recursive: true, mode: 0o700 })
	const before = statSync(certs)
	expect(run(['scripts/runtime.sh', 'bind']).status).toBe(0)
	expect(statSync(certs)).toMatchObject({ mode: before.mode, uid: before.uid, gid: before.gid })
})

it(
	'rejects preview, conflicting ports, unloaded settings or missing rights before any release writes',
	deployment,
	() => {
		const { run, next, root, script, log, current } = setup()
		const failures: Record<string, string>[] = [
			{ DROPIN: '/etc/systemd/system/forkpath.service.d/10-loopback-preview.conf' },
			{ UNIT_ENV: 'NODE_ENV=production PORT=31873' },
			{ UNIT_ENV: 'HOST=0.0.0.0 SECRET=do-not-log' },
			{ RELOAD: 'yes' }
		]
		for (const vars of failures) {
			const result = run(['scripts/deploy.sh'], vars)
			expect(result.status).not.toBe(0)
			expect(result.stderr).toContain('Forkpath target')
			expect(result.stderr).not.toContain('do-not-log')
		}
		expect(run(['scripts/check-target.sh']).status).toBe(0)
		expect(
			run(['scripts/check-target.sh'], { UNIT_ENV: 'PORT=3000 HOST=127.0.0.1 MAIL_HOST=example.com' }).status
		).toBe(0)
		script(join(root, 'sudo'), 'exit 1')
		expect(run(['scripts/check-target.sh']).status).not.toBe(0)
		expect(existsSync(join(next, '.runtime'))).toBe(false)
		expect(existsSync(log)).toBe(false)
		expect(existsSync(current)).toBe(false)
	}
)

function activation(previous = true) {
	const plan = setup()
	const { root, old, current, newer, next, script } = plan
	if (previous) symlinkSync(old, current)
	symlinkSync(newer, join(next, '.runtime'))
	script(
		join(root, 'sudo'),
		`if [[ "$*" == "-n -l systemctl "* ]];then exit 0; fi
active=$(readlink ../current)
echo "$* $active" >> "$LOG"
if [[ "\${FAIL_AT:-}" == "$active" && "$*" == *restart* ]]; then exit 88; fi`
	)
	script(
		join(root, 'curl'),
		`active=$(readlink ../current)
if [[ "$*" == *healthz* ]]; then
  if [[ "\${FAIL_PROBE:-}" == "$active" ]]; then exit 22;fi
  sha=$(printf '%s' "\${active##*/}"|sha256sum|cut -d' ' -f1)
  printf 'HTTP/1.1 200 OK\\r\\nx-forkpath-release: %s\\r\\n\\r\\n' "$sha"
else
  echo '<html>noindex'
fi`
	)
	return { ...plan, pending: join(root, 'releases/.pending-activation') }
}
it('records the previous release until public confirmation and refuses overlapping transitions', deployment, () => {
	const { run, next, old, pending, current, root } = activation()
	const start = run(['scripts/activate.sh', 'begin'])
	expect(start.status, start.stderr).toBe(0)
	expect(readFileSync(pending, 'utf8')).toContain(old.split('/').pop())
	expect(run(['scripts/activate.sh', 'begin']).status).not.toBe(0)
	expect(run(['scripts/activate.sh', 'confirm']).status).toBe(0)
	expect(existsSync(pending)).toBe(false)
	expect(readlinkSync(current)).toBe(next)
	expect(run(['scripts/activate.sh', 'rollback']).status).not.toBe(0)
	mkdirSync(join(root, 'releases/.activation-lock'))
	expect(run(['scripts/activate.sh', 'begin']).status).not.toBe(0)
})
it('restores a previous version after failed public checks and refuses to touch a newer version', deployment, () => {
	const { run, next, old, pending, current, log } = activation()
	expect(run(['scripts/activate.sh', 'begin']).status).toBe(0)
	expect(run(['scripts/activate.sh', 'rollback']).status).toBe(0)
	expect(readlinkSync(current)).toBe(old)
	expect(existsSync(pending)).toBe(false)
	expect(run(['scripts/activate.sh', 'begin']).status).toBe(0)
	rmSync(current)
	symlinkSync(old, current)
	const before = readFileSync(log, 'utf8')
	expect(run(['scripts/activate.sh', 'rollback']).status).not.toBe(0)
	expect(readFileSync(log, 'utf8')).toBe(before)
	expect(readlinkSync(current)).toBe(old)
	expect(readFileSync(pending, 'utf8')).toContain(next.split('/').pop())
})
it('rolls back a failed service restart and leaves evidence when recovery itself fails', deployment, () => {
	const { run, next, old, pending, current } = activation()
	expect(run(['scripts/activate.sh', 'begin'], { FAIL_AT: next }).status).not.toBe(0)
	expect(readlinkSync(current)).toBe(old)
	expect(existsSync(pending)).toBe(false)
	expect(run(['scripts/activate.sh', 'begin']).status).toBe(0)
	const bad = run(['scripts/activate.sh', 'rollback'], { FAIL_AT: old })
	expect(bad.status).not.toBe(0)
	expect(bad.stderr).toContain('Recovery failed')
	expect(existsSync(pending)).toBe(true)
})
it('stops a failed first release without deleting the release or its build', deployment, () => {
	const { run, next, current, log, pending } = activation(false)
	const failed = run(['scripts/activate.sh', 'begin'], { FAIL_PROBE: next })
	expect(failed.status).not.toBe(0)
	expect(existsSync(current)).toBe(false)
	expect(existsSync(pending)).toBe(false)
	expect(existsSync(join(next, 'dist'))).toBe(true)
	expect(readFileSync(log, 'utf8')).toContain('stop forkpath.service')
})

it('reconciles lost activation acknowledgements without changing another release', deployment, () => {
	const { run, old, current, log, pending } = activation()
	expect(run(['scripts/activate.sh', 'begin']).status).toBe(0)
	expect(run(['scripts/activate.sh', 'abort']).status).toBe(0)
	expect(readlinkSync(current)).toBe(old)
	expect(existsSync(pending)).toBe(false)
	const previousCalls = readFileSync(log, 'utf8')
	expect(run(['scripts/activate.sh', 'abort']).status).toBe(0)
	expect(run(['scripts/activate.sh', 'begin']).status).not.toBe(0)
	expect(readFileSync(log, 'utf8')).toBe(previousCalls)
})
it('limits the production environment to verified main builds and separates regional probes', () => {
	const workflow = readFileSync('.github/workflows/ci.yml', 'utf8')
	const [verify, release] = workflow.split('\n  release:\n')
	expect(verify).toContain('branches: [main]')
	expect(verify).not.toContain('secrets.')
	expect(release).toContain("github.ref == 'refs/heads/main'")
	expect(release).toContain("github.event_name == 'push'")
	expect(release).toContain("vars.AUTO_DEPLOY == 'true'")
	expect(release).toContain("github.event_name == 'workflow_dispatch' && inputs.deploy")
	expect(release).toContain('needs: verify')
	expect(release).toContain('name: production')
	expect(release).toContain('cancel-in-progress: false')
	expect(readFileSync('.github/workflows/regions.yml', 'utf8')).not.toMatch(/environment:|secrets\./)
})

it('rejects non-deployment commands and malformed release IDs before any server operation', () => {
	for (const request of [
		'bash -se',
		'begin ../not-a-release',
		`prepare ${'b'.repeat(40)}-1-1 extra`,
		'check; id',
		''
	]) {
		const result = spawnSync('/bin/bash', ['scripts/deploy-gateway.sh'], {
			env: { SSH_ORIGINAL_COMMAND: request },
			encoding: 'utf8'
		})
		expect(result.status).toBe(64)
		expect(result.stderr).toContain('Invalid deployment request')
	}
})

it(
	'fetches the tested commit from main and rejects stale releases before preparation and activation',
	deployment,
	() => {
		const { root, releases, script } = setup()
		const repo = join(root, 'source')
		mkdirSync(join(repo, 'scripts'), { recursive: true })
		script(join(repo, 'scripts/deploy.sh'), 'mkdir dist')
		script(join(repo, 'scripts/activate.sh'), 'echo "$1"')
		const git = (...args: string[]) => {
			const result = spawnSync(
				'git',
				['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false', ...args],
				{
					cwd: repo,
					encoding: 'utf8'
				}
			)
			expect(result.status, result.stderr).toBe(0)
			return result.stdout.trim()
		}
		git('init', '-b', 'main')
		git('add', 'scripts')
		git('commit', '-m', 'seed')
		const sha = git('rev-parse', 'HEAD')
		const id = `${sha}-77-1`
		const gateway = join(root, 'gateway')
		writeFileSync(
			gateway,
			readFileSync('scripts/deploy-gateway.sh', 'utf8')
				.replace('/var/lib/forkpath-deploy/build', root)
				.replace('/srv/forkpath/releases', releases)
				.replace('https://github.com/forkpath/forkpath.git', repo)
				.replaceAll(/timeout (120|30) git/g, 'git')
		)
		const dispatch = (cmd: string) =>
			spawnSync('/bin/bash', [gateway], { env: { SSH_ORIGINAL_COMMAND: cmd }, encoding: 'utf8' })
		const prepare = dispatch(`prepare ${id}`)
		expect(prepare.status, prepare.stderr).toBe(0)
		expect(dispatch(`begin ${id}`).stdout.trim()).toBe('begin')
		git('commit', '--allow-empty', '-m', 'next')
		expect(dispatch(`prepare ${sha}-78-1`).status).not.toBe(0)
		expect(existsSync(join(releases, `${sha}-78-1`))).toBe(false)
		expect(dispatch(`begin ${id}`).stderr).toContain('no longer matches')
		expect(dispatch(`rollback ${id}`).stdout.trim()).toBe('rollback')
	}
)

for (const scenario of ['ok', 'preview', 'build', 'lost', 'health', 'sitemap', 'recovery'])
	it(`runner treats public verification as part of activation: ${scenario}`, deployment, () => {
		const { run, root, next, script, log, old } = setup()
		const release = next.split('/').pop() as string
		const fingerprint = (dir: string) =>
			createHash('sha256')
				.update(dir.split('/').pop() as string)
				.digest('hex')
		script(
			join(root, 'ssh'),
			`cmd="\${!#}"
case "$cmd" in
 "check") echo guard >> "$LOG"; if [[ "$MODE" == preview ]];then exit 62;fi;;
 "prepare ${release}") echo prepare >> "$LOG";if [[ "$MODE" == build ]];then exit 1;fi;;
 "begin ${release}") echo activate >> "$LOG";if [[ "$MODE" == lost ]];then exit 255;fi;;
 "abort ${release}") echo reconcile >> "$LOG";;
 "confirm ${release}") echo confirm >> "$LOG";;
 "rollback ${release}") echo rollback >> "$LOG"; if [[ "$MODE" == recovery ]]; then exit 44;fi
 echo "Restored and verified local release ${old.split('/').pop()}";;
 *) exit 81;;
esac`
		)
		script(
			join(root, 'curl'),
			`if [[ "$*" == *healthz* ]]; then
   sha=${fingerprint(next)}
   if [[ "$MODE" == health ]]; then sha=${fingerprint(old)};fi
   printf 'HTTP/1.1 200 OK\\r\\nX-Forkpath-Release: %s\\r\\n\\r\\n' "$sha"
 else
   while [[ "$1" != -o ]]; do shift; done
   case "$MODE" in
    sitemap|recovery) echo '<html>unavailable</html>' > "$2";;
    *) echo '<urlset xmlns="test"><url><loc>https://site.example/</loc></url></urlset>' > "$2";;
   esac
   printf 200
 fi`
		)
		const result = run(['scripts/publish.sh'], {
			MODE: scenario,
			RUNNER_TEMP: root,
			GITHUB_SHA: release.slice(0, 40),
			GITHUB_RUN_ID: '2',
			GITHUB_RUN_ATTEMPT: '1',
			SITE_URL: 'https://site.example',
			DEPLOY_HOST: 'test.invalid',
			DEPLOY_PORT: '22',
			DEPLOY_USER: 'deploy',
			SSH_KEY: 'fixture-deploy-key',
			HOST_KEYS: 'fixture-server-key'
		})
		expect(result.status === 0, result.stderr).toBe(scenario === 'ok')
		const expected = ['guard']
		if (scenario !== 'preview') expected.push('prepare')
		if (!['preview', 'build'].includes(scenario))
			expected.push('activate', scenario === 'ok' ? 'confirm' : scenario === 'lost' ? 'reconcile' : 'rollback')
		expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual(expected)
		expect(result.stderr + result.stdout).not.toContain('fixture-deploy-key')
		if (scenario === 'recovery') expect(result.stderr).toContain('Rollback did not complete')
		expect(readdirSync(root).filter((f) => f.startsWith('forkpath-ssh.'))).toEqual([])
	})
