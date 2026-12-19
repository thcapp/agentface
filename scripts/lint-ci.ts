// Gate new Biome findings without requiring a repository-wide rewrite.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";

type Finding = {
	check_name: string;
	description: string;
	location: { path: string; lines: { begin: number } };
};

const baseline = ".github/biome-baseline.txt";
const roots = readdirSync("packages")
	.flatMap((name) => [`packages/${name}/src`, `packages/${name}/test`])
	.filter(existsSync);
const report = spawnSync(
	"biome",
	["lint", "--reporter=gitlab", "--max-diagnostics=none", "scripts", "examples", ...roots],
	{
		encoding: "utf8",
	},
);
if (report.error) throw report.error;
const findings: Finding[] = JSON.parse(report.stdout);
if (report.status !== 0 && (report.status !== 1 || !findings.length)) {
	throw new Error(report.stderr || "Biome did not finish");
}

const sources = new Map<string, string[]>();
const keys = findings.map(({ check_name, location, description }) => {
	const file = location.path;
	const line = location.lines.begin;
	if (!check_name.startsWith("lint/"))
		throw new Error(`${file}:${line} ${check_name}: ${description}`);
	const lines = sources.get(file) ?? readFileSync(file, "utf8").split("\n");
	sources.set(file, lines);
	// A line number would break on unrelated insertions. A count per rule would
	// let a new violation replace an old one in the same file.
	const hash = createHash("sha256")
		.update(lines[line - 1].trim())
		.digest("hex")
		.slice(0, 16);
	return `${file} ${check_name} ${hash}`;
});

if (process.argv.includes("--update")) {
	writeFileSync(baseline, `${keys.sort().join("\n")}\n`);
	console.log(`Recorded ${keys.length} findings. Review the diff before committing.`);
} else {
	const counts = new Map<string, number>();
	for (const key of readFileSync(baseline, "utf8").split("\n").filter(Boolean)) {
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	let added = 0;
	for (const [index, key] of keys.entries()) {
		const remaining = counts.get(key) ?? 0;
		if (remaining > 0) {
			counts.set(key, remaining - 1);
			continue;
		}
		const { location, check_name, description } = findings[index];
		console.error(`${location.path}:${location.lines.begin} ${check_name}: ${description}`);
		added++;
	}
	console.log(`Biome: ${keys.length} findings, ${added} new.`);
	if (added) process.exitCode = 1;
}
