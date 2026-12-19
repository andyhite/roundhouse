#!/usr/bin/env bun
// The project's check (.roundhouse/config.json). A full check runs the Tern plugin's smoke test (test/integration/tern-plugin-smoke.test.js,
// the check's one real Tern: test/integration/tern-harness.js) in a bun test process of its own (a real Tern shares the machine
// badly with others in one worker pool), the Luau plugin cases (test/tern/run.js: tern/host/main.luau and tern/window/main.luau on a fake
// Tern SDK, no Tern) as a group of their own, both beside one `bun test --parallel=N` of every other file: N workers,
// min(4, half the cores), each file in one; any group failing fails the check, and each group's own run time prints
// beside the total. ROUNDHOUSE_TEST_PARALLEL=N sets N; ROUNDHOUSE_TEST_PARALLEL=1 runs every bun test file serially in
// one bun test, as before, beside the Luau cases. The precheck uses the same worker count without the other groups.
// The typecheck (test/typecheck.js: the pinned tsc on every shipped module) is a group of its own beside both the full
// check (serial or not) and the precheck.
// Arguments (files, filters) pass through to a single bun test; one
// naming an existing path is resolved from the caller's directory. Every runner runs in this file's repo (the folder
// above it), whatever directory the check starts in; with more than one, each line a runner prints starts with its
// label ([smoke], [luau], [workers]).
// It takes no lock of its own: every check of this repo queues through `roundhouse verify` (sessions,
// `roundhouse merge` and the loop's main check run it that way), so there is one queue. Tests without a
// timeout get 60 s (see patient() in test/support/loop-fixture.js).
import { existsSync } from "node:fs";
import { availableParallelism, constants } from "node:os";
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
// A suite with just path exclusions and optional retries (the precheck) can use the same workers.
// The typecheck (test/typecheck.js) runs beside the full check and the precheck, never beside a run of chosen files or tests.
const filters = args.filter((a) => !a.startsWith("--retry="));
const precheck = filters.length === 2 && filters[0] === "--path-ignore-patterns";
if (parallel > 1 && precheck) args.unshift(`--parallel=${parallel}`);
const smoke = { name: "the Tern smoke test", label: "smoke", args: [join(import.meta.dir, "integration/tern-plugin-smoke.test.js")] };
const luau = { name: "the Luau plugin cases", label: "luau", cmd: [process.execPath, join(import.meta.dir, "tern/run.js")] };
const typecheck = { name: "the typecheck", label: "tsc", cmd: [process.execPath, join(import.meta.dir, "typecheck.js")] };
const groups = precheck ? [{ name: "one bun test", label: "bun test", args }, typecheck] : args.length ? [{ name: "one bun test", args }] : parallel === 1 ? [{ name: "one bun test", label: "bun test", args }, luau, typecheck] : [
	smoke,
	luau,
	typecheck,
	{ name: `the other files on ${parallel} workers`, label: "workers", args: [`--parallel=${parallel}`, "--path-ignore-patterns", "**/tern-plugin-smoke.test.js"] },
];
// The locked packages first (bun.lock: the typecheck's TypeScript, the terminal views' OpenTUI and the PTY tests'
// terminal emulator), before any runner starts: the typecheck installs them too, but beside tests that already need them.
// A no-op once installed. Skipped where there is no lockfile (check.test.js's scratch suites).
if (existsSync(join(root, "bun.lock"))) {
	const install = Bun.spawnSync([process.execPath, "install", "--frozen-lockfile"], { cwd: root, stdout: "ignore", stderr: "pipe" });
	if (install.exitCode) { console.error(`check: bun install --frozen-lockfile failed\n${install.stderr.toString()}`); process.exit(1); }
}
// core.fsmonitor off for every git the tests and what they start run, whatever the user's ~/.gitconfig says:
// on, a git status in a test's temp repo starts a `git fsmonitor--daemon` that outlives the repo by hours.
// AGENT, CLAUDECODE and REPL_ID off for bun test: when it sees one it hides every "(pass)" line, the only place it
// names a test that passed on a retry ("(pass) <name> (attempt 2)").
const n = Number(process.env.GIT_CONFIG_COUNT) || 0;
const env = { ...process.env, GIT_CONFIG_COUNT: String(n + 1), [`GIT_CONFIG_KEY_${n}`]: "core.fsmonitor", [`GIT_CONFIG_VALUE_${n}`]: "false" };
for (const name of ["AGENT", "CLAUDECODE", "REPL_ID"]) delete env[name];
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
// A runner's exit code (128 + n for signal n): on runner.exited, or, since under load bun sometimes never reports a
// child's exit, once the runner shows a status (exitOf in test/support/loop-fixture.js; this file can't import the fixture, it
// runs alone in check.test.js's scratch suites).
const exitOf = (p) => new Promise((resolve) => {
	const end = (code) => { clearInterval(watch); resolve(code); };
	const watch = setInterval(() => {
		if (p.exitCode != null) end(p.exitCode);
		else if (p.signalCode != null) end(128 + (constants.signals[p.signalCode] ?? 0));
	}, 250);
	p.exited.then(end);
});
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
		const failed = new Map(), retried = [];
		let error = null, file = "";
		await Promise.all([pass(runner.stdout, process.stdout, group.label), pass(runner.stderr, process.stderr, group.label, (line) => {
			// Under GitHub Actions (GITHUB_ACTIONS set) bun prints a file's header as a log group, "::group::<file>:".
			const header = /^(?:::group::)?([^\s:()]+\.[jt]sx?):$/.exec(line);
			if (header) file = header[1];
			else if (line.startsWith("(pass) ")) {
				const name = line.slice(7).replace(/ \[[\d.]+m?s\]$/, "");
				error = null; // the error above a retried pass is that test's, not the next failure's
				if (/ \(attempt \d+\)$/.test(name)) retried.push(`${file} > ${name.replace(/ \(attempt \d+\)$/, "")}`);
			} else if (line.startsWith("(fail) ")) {
				const name = line.slice(7).replace(/ \[[\d.]+m?s\]$/, "");
				if (!failed.get(name)) failed.set(name, error?.join(" ") ?? "");
				error = null;
			} else if (line.startsWith("error: ")) error = [line.slice(7)];
			else if (error && /^\s+at /.test(line)) error.done = true;
			else if (error && !error.done && line.trim() && error.length < 4) error.push(line.trim());
		})]);
		return { code: await exitOf(runner), took: Date.now() - started, retried, failed: [...failed].map(([name, why]) => (why ? `${name}: ${why}` : name)) };
	})();
}
const results = await Promise.all(groups.map((group) => group.done));
// Each group's own run time and the total, without any wait in roundhouse verify's queue: the total is what the
// check's speed is measured by, the groups' show which one bounds it.
const failed = (r) => (r.code ? ` (failed${r.failed.length ? `: ${r.failed.join("; ")}` : ""})` : "");
if (groups.length > 1) groups.forEach((group, i) => console.error(`check: ${secs(results[i].took)}, ${group.name}${failed(results[i])}`));
// A test that failed and then passed on a retry (bun's --retry) is a pass to the exit status; counting and naming them here is how a flaky one gets noticed.
const retried = results.flatMap((r) => r.retried);
if (retried.length) console.error(`check: retried: ${retried.length} test${retried.length === 1 ? "" : "s"}`);
for (const name of retried) console.error(`check: retried: ${name}`);
const beside = groups.length === 1 ? "one bun test" : precheck ? "one bun test beside the typecheck" : parallel === 1 ? "one bun test beside the Luau cases and the typecheck" : `the Tern smoke test, the Luau cases and the typecheck beside ${parallel} workers`;
console.error(`check: ${secs(Date.now() - started)}, ${beside}`);
process.exit(results.find((r) => r.code !== 0)?.code ?? 0);
