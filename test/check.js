#!/usr/bin/env bun
// The project's check (.roundhouse.json). A full check runs each Tern plugin test file (test/tern-plugin*.test.js)
// in a bun test process of its own, each with a Tern of its own (test/tern-harness.js; a real Tern shares the
// machine badly with others in one worker pool), the Luau plugin cases (test/luau/run.js: host.luau and window.luau on
// a fake Tern SDK, no Tern) as a group of their own, all beside one `bun test --parallel=N` of every other file: N
// workers, min(4, half the cores), each file in one; any group failing fails the check, and each group's own run
// time prints beside the total. ROUNDHOUSE_TEST_PARALLEL=N sets N; ROUNDHOUSE_TEST_PARALLEL=1 runs every bun test file
// serially in one bun test, as before, beside the Luau cases. Arguments (files, filters) pass through to a single bun
// test; one naming an existing path is resolved from the caller's directory. Every runner runs in this file's repo (the
// folder above it), whatever directory the check starts in; with more than one, each line a runner prints starts with
// its label ([tern-plugin.test.js], [luau], [workers]).
// It takes no lock of its own: every check of this repo queues through `roundhouse verify` (sessions,
// `roundhouse merge` and the loop's main check run it that way), so there is one queue. Tests without a
// timeout get 60 s (see patient() in test/loop-fixture.js).
import { existsSync, readdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";

const args = process.argv.slice(2).map((a) => (existsSync(a) ? resolve(a) : a));
const root = join(import.meta.dir, "..");
const setting = process.env.ROUNDHOUSE_TEST_PARALLEL;
const parallel = setting === undefined ? Math.min(4, Math.max(1, Math.floor(availableParallelism() / 2))) : Number(setting);
if (setting !== undefined && (!/^\d+$/.test(setting) || !Number.isSafeInteger(parallel) || parallel < 1)) {
	console.error("check: ROUNDHOUSE_TEST_PARALLEL must be a positive integer");
	process.exit(1);
}

// Let Bun own argument parsing, filtering and shared output files; only split an unfiltered full check.
const plugin = readdirSync(import.meta.dir).filter((f) => /^tern-plugin.*\.test\.js$/.test(f)).sort();
const luau = { name: "the Luau plugin cases", label: "luau", cmd: [process.execPath, join(import.meta.dir, "luau/run.js")] };
const groups = args.length ? [{ name: "one bun test", args }] : parallel === 1 ? [{ name: "one bun test", label: "bun test", args }, luau] : [
	...plugin.map((f) => ({ name: f, label: f, args: [join(import.meta.dir, f)] })),
	luau,
	{ name: `the other files on ${parallel} workers`, label: "workers", args: [`--parallel=${parallel}`, "--path-ignore-patterns", "**/tern-plugin*.test.js"] },
];

// core.fsmonitor off for every git the tests and what they start run, whatever the user's ~/.gitconfig says:
// on, a git status in a test's temp repo starts a `git fsmonitor--daemon` that outlives the repo by hours.
const n = Number(process.env.GIT_CONFIG_COUNT) || 0;
const env = { ...process.env, GIT_CONFIG_COUNT: String(n + 1), [`GIT_CONFIG_KEY_${n}`]: "core.fsmonitor", [`GIT_CONFIG_VALUE_${n}`]: "false" };
const runners = [];
// A Ctrl-C or kill of this process reaches every runner.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => {
	for (const runner of runners) runner.kill(signal);
});
const started = Date.now();
const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;
// Each runner's stdout and stderr (where bun test reports) pass through by whole lines, so runners' lines don't break
// into each other's, each with its runner's label when there are several. Each "(fail) <name>" line is kept with the
// error bun printed above it (its message, and the expected and received values of a failed expect) so the closing
// lines name both: a group that finishes early prints its failure summary far above the output's tail.
async function pass(stream, out, label, each = () => {}) {
	const decoder = new TextDecoder(), prefix = label ? `[${label}] ` : "";
	let rest = "";
	const write = (lines) => { for (const line of lines) each(line); out.write(lines.map((l) => `${prefix}${l}\n`).join("")); };
	for await (const chunk of stream) {
		const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
		rest = lines.pop();
		write(lines);
	}
	if (rest) write([rest]);
}
for (const group of groups) {
	const runner = Bun.spawn(group.cmd ?? [process.execPath, "test", "--no-orphans", "--timeout", "60000", ...group.args], { cwd: root, env, stdio: ["inherit", "pipe", "pipe"] });
	runners.push(runner);
	group.done = (async () => {
		const failed = new Map();
		let error = null;
		await Promise.all([pass(runner.stdout, process.stdout, group.label), pass(runner.stderr, process.stderr, group.label, (line) => {
			if (line.startsWith("(fail) ")) {
				const name = line.slice(7).replace(/ \[[\d.]+m?s\]$/, "");
				if (!failed.get(name)) failed.set(name, error?.join(" ") ?? "");
				error = null;
			} else if (line.startsWith("error: ")) error = [line.slice(7)];
			else if (error && /^\s+at /.test(line)) error.done = true;
			else if (error && !error.done && line.trim() && error.length < 4) error.push(line.trim());
		})]);
		return { code: await runner.exited, took: Date.now() - started, failed: [...failed].map(([name, why]) => (why ? `${name}: ${why}` : name)) };
	})();
}
const results = await Promise.all(groups.map((group) => group.done));
// Each group's own run time and the total, without any wait in roundhouse verify's queue: the total is what the
// check's speed is measured by, the groups' show which one bounds it.
const failed = (r) => (r.code ? ` (failed${r.failed.length ? `: ${r.failed.join("; ")}` : ""})` : "");
if (groups.length > 1) groups.forEach((group, i) => console.error(`check: ${secs(results[i].took)}, ${group.name}${failed(results[i])}`));
console.error(`check: ${secs(Date.now() - started)}, ${groups.length === 1 ? "one bun test" : parallel === 1 ? "one bun test beside the Luau cases" : `${plugin.length} plugin test files and the Luau cases beside ${parallel} workers`}`);
process.exit(results.find((r) => r.code !== 0)?.code ?? 0);
