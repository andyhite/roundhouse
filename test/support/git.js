// The one helper for real git in a temp repo, used by every test that runs git itself: async, through runCommand, because
// Bun.spawnSync can return exit 0 with no output under load (an empty sha, roundhouse#3rn5). Resolves git's trimmed
// stdout and throws, naming the command and git's stderr, on a failure.
// git(cwd, ...args) runs with gitEnv(): the parent's env, git's own config shut out, a fixed identity, fsmonitor off.
// gitIn(fx, ...args) runs in a loop fixture's repo (test/support/loop-fixture.js) with the fixture's env, whose PATH holds its fakes.
import { runCommand } from "../../src/runtime/command.ts";

// core.fsmonitor off for every git a test runs, whatever the developer's or machine's git config says, added to
// (never replacing) any GIT_CONFIG_COUNT entries the env already has: on, a git status in a test's temp repo starts a
// `git fsmonitor--daemon` that outlives the repo by hours. test/check.js adds the same for a full check; this covers a
// focused `bun test <file>` too.
export function noFsmonitor(env) {
	const n = Number(env.GIT_CONFIG_COUNT) || 0;
	return { ...env, GIT_CONFIG_COUNT: String(n + 1), [`GIT_CONFIG_KEY_${n}`]: "core.fsmonitor", [`GIT_CONFIG_VALUE_${n}`]: "false" };
}
export const gitEnv = (extra = {}) => ({
	...noFsmonitor(process.env), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
	GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", ...extra,
});

async function run(cwd, args, env) {
	const r = await runCommand(["git", ...args], { cwd, env });
	if (r.code) throw new Error(`git ${args.join(" ")}: ${r.err}`);
	return r.out;
}
export const git = (cwd, ...args) => run(cwd, args, gitEnv());
export const gitIn = (fx, ...args) => run(fx.repo, args, fx.env);
