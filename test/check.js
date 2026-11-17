#!/usr/bin/env bun
// The project's check (.roundhouse.json). A full check runs each Tern plugin test file (test/tern-plugin*.test.js)
// in a bun test process of its own, each with a Tern of its own (test/tern-harness.js; a real Tern shares the
// machine badly with others in one worker pool), all beside one `bun test --parallel=N` of every other file: N
// workers, min(4, half the cores), each file in one; any group failing fails the check, and each group's own run
// time prints beside the total. ROUNDHOUSE_TEST_PARALLEL=N sets N; ROUNDHOUSE_TEST_PARALLEL=1 runs every file
// serially in one bun test, as before. Arguments (files, filters) pass through to a single bun test.
// It takes no lock of its own: every check of this repo queues through `roundhouse verify` (sessions,
// `roundhouse merge` and the loop's main check run it that way), so there is one queue. Tests without a
// timeout get 60 s (see patient() in test/loop-fixture.js).
import { readdirSync } from "node:fs";
import { availableParallelism } from "node:os";

const args = process.argv.slice(2);
const setting = process.env.ROUNDHOUSE_TEST_PARALLEL;
const parallel = setting === undefined ? Math.min(4, Math.max(1, Math.floor(availableParallelism() / 2))) : Number(setting);
if (setting !== undefined && (!/^\d+$/.test(setting) || !Number.isSafeInteger(parallel) || parallel < 1)) {
	console.error("check: ROUNDHOUSE_TEST_PARALLEL must be a positive integer");
	process.exit(1);
}

// Let Bun own argument parsing, filtering and shared output files; only split an unfiltered full check.
const plugin = readdirSync("test").filter((f) => /^tern-plugin.*\.test\.js$/.test(f)).sort();
const groups = parallel === 1 || args.length ? [{ name: "one bun test", args }] : [
	...plugin.map((f) => ({ name: f, args: [`./test/${f}`] })),
	{ name: `the other files on ${parallel} workers`, args: [`--parallel=${parallel}`, "--path-ignore-patterns", "**/tern-plugin*.test.js"] },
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
// Each runner's stderr (where bun test reports) passes through by whole lines, so runners' lines don't break into each
// other's. Each "(fail) <name>" line is kept with the error bun printed above it (its message, and the expected and
// received values of a failed expect) so the closing lines name both: a group that finishes early prints its failure
// summary far above the output's tail.
for (const group of groups) {
	const runner = Bun.spawn([process.execPath, "test", "--no-orphans", "--timeout", "60000", ...group.args], { env, stdio: ["inherit", "inherit", "pipe"] });
	runners.push(runner);
	group.done = (async () => {
		const failed = new Map(), decoder = new TextDecoder();
		let rest = "", error = null;
		for await (const chunk of runner.stderr) {
			const text = rest + decoder.decode(chunk, { stream: true }), end = text.lastIndexOf("\n") + 1;
			process.stderr.write(text.slice(0, end));
			rest = text.slice(end);
			for (const line of text.slice(0, end).split("\n")) {
				if (line.startsWith("(fail) ")) {
					const name = line.slice(7).replace(/ \[[\d.]+m?s\]$/, "");
					if (!failed.get(name)) failed.set(name, error?.join(" ") ?? "");
					error = null;
				} else if (line.startsWith("error: ")) error = [line.slice(7)];
				else if (error && /^\s+at /.test(line)) error.done = true;
				else if (error && !error.done && line.trim() && error.length < 4) error.push(line.trim());
			}
		}
		process.stderr.write(rest);
		return { code: await runner.exited, took: Date.now() - started, failed: [...failed].map(([name, why]) => (why ? `${name}: ${why}` : name)) };
	})();
}
const results = await Promise.all(groups.map((group) => group.done));
// Each group's own run time and the total, without any wait in roundhouse verify's queue: the total is what the
// check's speed is measured by, the groups' show which one bounds it.
const failed = (r) => (r.code ? ` (failed${r.failed.length ? `: ${r.failed.join("; ")}` : ""})` : "");
if (groups.length > 1) groups.forEach((group, i) => console.error(`check: ${secs(results[i].took)}, ${group.name}${failed(results[i])}`));
console.error(`check: ${secs(Date.now() - started)}, ${groups.length > 1 ? `${plugin.length} plugin test files beside ${parallel} workers` : "one bun test"}`);
process.exit(results.find((r) => r.code !== 0)?.code ?? 0);
