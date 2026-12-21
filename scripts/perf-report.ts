import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { compare, isReport, type Report, regions } from './perf-data.ts'

const reports: Report[] = []
for (const region of regions) {
	try {
		const report = JSON.parse(await readFile(`artifacts/perf-${region}.json`, 'utf8'))
		if (isReport(report) && report.region === region) reports.push(report)
		else console.error(`Malformed report for ${region}`)
	} catch {
		console.error(`Missing or unreadable report for ${region}`)
	}
}
const { ok, markdown } = compare(reports, process.env.PROBE_BATCH)
await mkdir('artifacts', { recursive: true })
await writeFile('artifacts/regional.md', markdown)
if (!ok) process.exitCode = 1
