# Development

Part of the [Roundhouse README](../README.md).

```sh
roundhouse verify
```

A full check runs each Tern plugin test file (`test/tern-plugin*.test.js`, a real Tern each) in a `bun test` process of its own, all beside one `bun test --parallel=N` of every other file: N workers, half the cores up to 4, each file in one. Any of them failing fails the check; its closing `check:` lines give each group's own run time (a failed group's with its failing tests and their errors), then the total. `ROUNDHOUSE_TEST_PARALLEL=N` sets N; `ROUNDHOUSE_TEST_PARALLEL=1 bun test/check.js` runs every file serially in one `bun test`, as before. Arguments pass through to a single `bun test --no-orphans --timeout 60000`, so `bun test/check.js test/cli.test.js` checks one file under the same guard.

The check takes no lock of its own: `roundhouse verify` queues it behind this repo's other checks, so run the full check that way; one file with `bun test/check.js test/cli.test.js` doesn't queue. Signals reach every runner. Bun's `--no-orphans` guard makes sure an early exit (including `--bail`) cannot leave temporary Tern or CLI processes running. Every git the tests start runs with `core.fsmonitor=false`, so no `git fsmonitor--daemon` outlives a test's temp repo.

Tests that show something didn't happen wait on a positive signal, not a fixed sleep: `fx.rounds(name, n)` waits for n of the loop's rounds (an admission, a status read, a pause or window check; the loop logs them to `$ROUNDHOUSE_ROUNDS`), and the plugin test's `polls(n)` for n of the host half's polls (each rewrites `tower.json` in the plugin's data dir).

Test waits are harness deadlines, not latency contracts: `patient()` in `test/loop-fixture.js` gives each 3x what it names, times `slack()`, the machine's 1-minute load per core; a test's own timeout (`backstop()`) is 4x what it names. The block's update bounds (1 s for a change Tern reports, the 10 s backstop plus the tower's run for one it can't see, 2 s for a newly opened block) are contracts: they stretch by `slack()` alone, and the plugin test checks them at its `ROUNDHOUSE_TIME_SCALE`. `roundhouse tower`'s own deadlines on each repo's reads (2 s for git, 3 s for `status --json`) are multiplied by `ROUNDHOUSE_DEADLINE_SCALE`, which `test/tower.test.js` sets to 10: it checks what the tower shows, and a parallel check can make a healthy read late. `roundhouse project` (the picker's kata and git reads) takes the same scale, which `test/project.test.js` sets to `patient(1)`. `ROUNDHOUSE_NOW` (ms) pins the clock `roundhouse tower` draws ages against, so a test's expected ages hold however long it ran.

CLI integration tests reuse `test/loop-fixture.js`'s `cli` helper for completed commands and `spawn` for live processes. The loop's decisions are tested in-process (`test/loop.test.js`, through `test/loop-harness.js`: `startLoop` with the fixture's fake commands answered in-process and a fake clock; its `cli` runs `status`, `history`, `tower`, `waiting`, `reply`, `--dry-run` and the loop's controls in the same process through each script's `main(deps)`); `test/cli.test.js` keeps the process contracts. `roundhouse verify`'s decisions are tested the same way (`test/verify.test.js`, through `test/verify-harness.js`: `startVerify` with a fake git, lock, check and clock), with real `roundhouse verify` processes only for what the kernel, the guard and signals do. Tern tests share scoped tree selectors; add assertions without copying subprocess or tree-walking plumbing.

See [AGENTS.md](../AGENTS.md) for how to exercise changes without touching a real loop, including a throwaway Tern instance for the plugin.
