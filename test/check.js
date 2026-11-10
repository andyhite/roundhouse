#!/usr/bin/env bun
// The project's check (.roundhouse.json): `bun test --no-orphans --timeout 60000` plus any arguments, one run
// at a time across this repo's checkouts. Every session's generator, evaluator, `roundhouse merge` and the
// loop's main check run it, each with its own Tern and fake loops; several at once slowed each other past the
// tests' waits. The lock lives in the git common dir every worktree shares; a killed holder's lock is
// taken over (acquireLock). Tests that name no timeout get 60 s: bun's 5 s is a harness deadline too tight
// for a busy machine (see patient() in test/loop-fixture.js).
import { isAbsolute, join } from "node:path";
import { runCommand } from "../src/command.js";
import { acquireLock, releaseLock } from "../src/core.js";

// Not Bun.spawnSync: under load it can return git's exit 0 with no output.
const git = await runCommand(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"]);
if (git.code || !isAbsolute(git.out)) { console.error(`check: no git common dir: ${git.err || git.out}`); process.exit(1); }
const lock = join(git.out, "roundhouse-check.lock");
let got, said = "";
while (!(got = acquireLock(lock, { info: { cwd: process.cwd() } })).ok) {
	const why = `check: waiting for the check running as pid ${got.pid ?? "?"}${got.why ? ` (${got.why}; if no check runs, rm -r ${lock})` : ""}`;
	if (why !== said) console.error((said = why));
	await Bun.sleep(1000);
}
const p = Bun.spawn([process.execPath, "test", "--no-orphans", "--timeout", "60000", ...process.argv.slice(2)], { stdio: ["inherit", "inherit", "inherit"] });
// A Ctrl-C or kill of this process reaches bun test too, so the lock never outlives the run it guards.
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => p.kill(s));
const code = await p.exited;
releaseLock(lock, got.token);
process.exit(code);
