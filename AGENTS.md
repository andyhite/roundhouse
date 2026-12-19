# roundhouse

Bun scripts in strict TypeScript (`src/`, `omp/extensions/`, `omp/internal/`), which Bun runs directly: no build step. The dependencies are
development ones (TypeScript, Bun's types and the PTY tests' `@xterm/headless`) plus `@opentui/core`, which only `apps/tui` (the terminal
views, `roundhouse dashboard` and `project`) depends on and loads, lazily; all pinned in `package.json`/`bun.lock` and installed by `test/check.js` and the typecheck (`bun test/typecheck.js`:
`tsc --noEmit` on `tsconfig.json`, part of the check and the precheck). Shipped code adds no `.js`, no explicit `any` and no `@ts-` suppression;
outside data (JSON files, command output) is `unknown` until narrowed. Tests stay JavaScript.

- `bin/roundhouse`: entry; follows its symlink and runs `apps/cli/main.ts` (the `@roundhouse/cli` Bun workspace; `package.json` holds the workspaces and the one release version), which dispatches to each command's domain folder under `src/` (`cli`, `loop`, `issues`, `publish`, `projects`, `config`, `integrations`, `status`, `tower`, `daemon`, `release`, `runtime`; `docs/development.md` says what each holds). `src/runtime/tool-root.ts` is the one place that knows where the checkout is.
- `src/loop/loop.ts`: the loop, as the Tern plugin runs it (`roundhouse run --session <name>`, no pane): `startLoop(deps)` runs it in-process with every effect (commands, spawns, clock, exit) passed in; run as a script (bin/roundhouse's child) it passes the real ones and wires the process's signals. It composes its parts, modules of their own, each a `make…(deps)` the loop calls once with the state and effects that part uses: `src/loop/runs.ts` (claim, launch, finalization, recovery, through the host and harness contracts of `src/loop/host.ts`; the Tern host `src/integrations/tern-host.ts` and the omp harness `src/integrations/omp-harness.ts` are the adapters the loop composes, and `test/support/host-lifecycle.js` is the lifecycle suite every host passes), `src/loop/admission.ts`, `src/loop/intake.ts`, `src/loop/landings.ts` (after a landing), `src/loop/main-check.ts` (the main check and its repair issue), `src/publish/pulls.ts` (publish "pr"), `src/loop/waiting.ts` (waiting on you) and `src/loop/worktrees.ts`. The rules the tests cover directly live with the domain that owns them (`src/issues/status.ts`, `src/config/load.ts`, `src/publish/checks.ts`, …); shared mechanisms (files, processes, platform, time, retry, the owner lock and `src/runtime/file-lock.ts`) in `src/runtime/`. `src/runtime/command.ts`: `runCommand`, the one way `src/` runs an outside command (deadline, owned process group, abort signal).
- `src/publish/verify.ts`: `roundhouse verify`, the same way: `startVerify(deps)` takes its git, lock, spawns, clock, pid and signals. `src/status/status.ts`, `src/tower/tower.ts`, `src/issues/reply.ts` and `src/loop/dry-run.ts` each export `main(deps)`, which returns the exit code; `bin/roundhouse` passes the real ones.
- `src/publish/merge.ts`: `roundhouse merge`, the same way: `startMerge(deps)` takes its git and kata, the publish lock, verify, the push, clock, pid and signals. `src/loop/next.ts`: `roundhouse next` (`main(deps)`); its pick order is what the loop and `--dry-run` call in-process.
- `src/projects/init.ts`, `src/projects/doctor.ts`, `src/publish/approve.ts`, `src/projects/project.ts` and `src/projects/supervise.ts`: `roundhouse init` (binds kata, writes `.roundhouse/config.json` and the checkout's identity; `--reconnect`/`--new` recover it), `upgrade` (moves a project from `.roundhouse.json` and `.git/roundhouse/` to the current layout), `doctor` (read-only setup report), `approve` (applies a session's proposed change to the guarded files), `project` (what the Tern block runs to list and set up projects) and `supervise` (what the plugin does about each project it keeps running). Each runs as a script from `bin/roundhouse`.
- `omp/prompts/roundhouse-next.md`: the session prompt. `omp/extensions/roundhouse.ts` restores the managed environment before registering tools, guards and lifecycle hooks from `omp/internal/`. The native `handoff` tool and `src/issues/handoff-command.ts` share `src/issues/record-handoff.ts`; managed sessions MUST use the tool, not shell `handoff`. The optional global `omp/extensions/kata.ts` is independent. NEVER install it into projects or worktrees. The root `.omp/` is guarded development setup, not shipped code.
- `tern/` and `plugin.toml`: the Tern plugin, one package (id `roundhouse`) whose root is the whole repo so an installed copy carries its tool
  (`roundhouse.loops` block, Roundhouse palette command, status-line segment, toasts for the loops' notices). The host half is
  `tern/host/main.luau` and its modules (`tern/host/`); the window half is `tern/window/main.luau` (+ `block.luau`, `surfaces.luau`).
  The block mounts the `[ui.dashboard]` entry (`tern/ui/dashboard/main.luau`, drawn with `tern.kit`, styled by
  `tern/ui/dashboard/dashboard.css`); `tern/host/dashboard.luau` serves its model and events. The sidebar, the status bar indicator
  and the overview are UI entries of the same package (`tern/ui/sidebar/`, `tern/ui/indicator/`; shared rows in `tern/ui/shared/`)
  that the window half mounts, drawing the summary the host sets in kv `summary`. Keep its Luau thin; logic with branches belongs in
  `src/`, where `bun test` covers it: the plugin draws what `roundhouse tower` (`src/tower/tower.ts`,
  `towerView` in `src/tower/tower-view.ts`) returns. The sidebar's Luau cases are `test/tern/ui/sidebar/sidebar.cases.luau`, which run in
  roundhouse's own world.

## Standalone architecture rules

Apply these boundaries as each part moves. The map above describes today's implementation, not the target.
See [the cutover baseline](docs/standalone/README.md#cutover-baseline) and [interface parity](docs/standalone/parity.md).

- Every Roundhouse operation MUST have a CLI path. Standalone CLI use MUST require neither Tern nor a loaded TUI. Keep Kata authoritative for issues.
- The daemon MUST own registration and supervision after cutover. Clients NEVER independently claim, restart or recover work. NEVER run both supervisors against one checkout.
- Resolve checkout identity and private state through `src/runtime/project-state.ts`. Preserve checkout exclusion, one loop per checkout and one owner per attempt. NEVER relaunch on uncertain liveness or silently switch hosts.
- Core owns workflow decisions and validation. Hosts own process lifetime; harnesses own agent protocols. Keep concrete hosts, harnesses and UI libraries out of core. Extensions MUST contain only behavior requiring the agent runtime.
- Share action eligibility and view semantics. Keep Dashboard and Project independently launchable. Preserve native Tern interactions and Dojo without requiring them elsewhere.
- Test CLI-only operation without Tern, host lifecycle and recovery, concurrent clients and interrupted updates in isolation. NEVER use the live development project, personal daemon or installed plugin as a fixture.

## Check

`bun test/check.js` (the full check: the Tern smoke test, `test/integration/tern-plugin-smoke.test.js`, in a `bun test` of its own with
the check's one Tern (one `tern daemon`, one `tern serve`), and the Luau plugin cases (`test/tern/run.js`, no Tern) and the typecheck (`test/typecheck.js`) as groups of
their own, all at once beside one `--parallel` run of the other files, so its run time is the slowest group's;
`ROUNDHOUSE_TEST_PARALLEL=1` runs every `bun test` file serially in one `bun test`, beside the Luau cases). Its closing `check:`
lines give each group's own run time (the smoke test's, the Luau cases', the other files'), a failed group's with its failing
tests and their errors, then the total. A check runs through `roundhouse verify`, which queues it behind this repo's other checks
(plus any wait for them). It must pass before handoff and is what `roundhouse merge` reruns.

The configured `precheck` in `.roundhouse/config.json` is `bun test/check.js --retry=1 --path-ignore-patterns '**/tern-plugin*.test.js'`:
one `bun test` of every test file except the Tern smoke test, so it starts no Tern (recorded runs: about 1 to 2 minutes, longer
under load or when queued), with a failed test tried once more, because under load bun sometimes never reports a child's exit
and the test waiting on it sits out its timeout. A generator's verify tool runs it (`roundhouse verify --pre`, in a line of its
own) and hands off on a pass; the full check (`bun test/check.js`, the smoke test included) runs at merge. A change to
`tern/ui/**/*.css`, `plugin.toml` or the layout of the dashboard (`tern/ui/dashboard/*.luau`: its rails, rows, buttons, sheets and confirm
strips) MUST still run the smoke test itself before handoff (`bun test/check.js test/integration/tern-plugin-smoke.test.js`, about a minute); any
other change to the plugin (`tern/host/`, `tern/window/`, `tern/ui/`, `src/tower/tower.ts`, `towerView`) runs the Luau cases that cover it
(`bun test/tern/run.js [filter]`).

## Verifying behaviour

This repo is built by the loop it contains. NEVER run the real loop, `roundhouse next --claim` or
`init` against this repo's kata project to try a change: that claims real issues and touches the
running loop's state in its state dir (`roundhouse state-dir`) (`status`, `history` and `doctor` are read-only and fine).
Only `roundhouse merge <branch> --verified <sha>` (the evaluator's publish step) runs for real.

Exercise changes the way `test/integration/cli.test.js` does: a temp git repo, a temp `HOME`, and fake `kata`,
`tern` and `omp` on `PATH` (`test/support/loop-fixture.js`), driving the headless loop from your worktree:
`bin/roundhouse run --session <name> [--slots N]`, as the plugin's Start does (`fx.loop()` in the
fixture). It prints nothing: read what it reports in the temp repo's state dir (`fx.state`, under the temp `HOME`), `feed.jsonl` and
`roundhouse status --json`, and stop it with `roundhouse --stop` (drain) or `--stop --now` (detach). Keep
the transcript or output of that run in `.evidence/<id>/`. `roundhouse next` (`src/loop/next.ts`) runs in-process in
`test/src/loop/next.test.js`, on an in-memory fake kata.

What the loop decides (admission, budget, limits, waiting and replies, main checks, config, models, notify,
dry run) is tested in-process in `test/src/loop/loop-*.test.js` (one file per decision area: `docs/development.md` says which): `test/support/loop-harness.js` runs `startLoop` on a
`test/support/loop-fixture.js` fixture with its fake commands answered in-process and a fake clock, which `waitFor` and
`exited` move only while the loop waits on no command. Its `cli` runs `status`, `history`, `tower`, `waiting`, `reply`,
`--dry-run` and the loop's controls in the same process. A new decision test goes there; `test/integration/cli.test.js` keeps
what only a process shows (signals, drains, `--stop --now`, a change to the tool's own files under a running loop,
supervise, a loop killed mid-claim, lock takeover, relaunched tabs across restarts).

What `roundhouse verify` decides (who is next in line, what a waiter is told, when a wait gives up, what a signal
and `checks.timeout` do, what a queued check reuses) is tested the same way in `test/src/publish/verify.test.js`:
`verifyWorld()` in `test/support/verify-harness.js` runs `startVerify` with a fake git, lock, check and clock, so those
tests start no process and wait on no real time. A new decision test goes there. What it signs and reuses runs
in-process on the real git, `lockf` and `sh` (`verifyHere`); real `roundhouse verify` processes are kept for what
only a process shows (the kernel dropping a dead holder's lock, the guard, signals reaching the check's process
group, the sessions' verify tool).

What `roundhouse merge` decides (each refusal, already published, the publish lock's wait and its timeout, the check's
outcome, each push outcome and its record, the managed-session rule) is tested the same way in `test/src/publish/merge.test.js`:
`mergeWorld()` in `test/support/merge-harness.js` runs `startMerge` with a fake git, lock, verify, push and clock. Real processes are
kept for what only a process shows (a signal during the check, the kernel freeing a dead merge's lock, a hook's background
process, the push's process group, one real publish and push). A new decision test goes there.

A test of a decision MUST NOT start a process or wait on real time when a fake can stand in: mock the command and
the clock. Real git in a temp repo is fine where git's own behaviour is the point.

### The Tern plugin

The Luau plugin cases (`test/tern/`) run the real `tern/host/main.luau` and `tern/window/main.luau`, unchanged, on a fake Tern SDK
(`fake-tern.luau`: a virtual clock only the case moves, in-memory kv, process runs and spawns the case answers) under a
standalone `luau`, with no Tern: a new case of what the plugin decides on a known tower answer (a view, a control, a
poll, a window formatter) goes in the `<feature>.cases.luau` file in the folder of what it covers (`test/tern/host/`, `window/`, `ui/<entry>/`; the
runner loads every `test/tern/**/*.cases.luau`), its tower answer real `towerView` output (`fixtures()` in the file's sibling
`<feature>.fixtures.js`, or in `test/tern/run.js`). Run them with `bun test/tern/run.js [path…] [filter]` (a path picks case
files, the filter case names); the pinned `luau` comes once from
`bun test/tern/run.js --install` (a cache outside the repo, sha256-checked), and a missing one fails them. Every `tern.*`
call the plugin makes must exist in the pinned SDK snapshot `test/tern/tern-0.9.55.d.luau` (Tern 0.9.55 is the plugin's
floor); a fake member the plugin reaches and `fake-tern.luau` lacks raises, named: add it there, as the SDK documents it.
A named UI entry (`[ui.<name>]`) is exercised on the test package `test/tern/ui-probe` (`test/tern/ui-probe.cases.luau` on the fake,
the smoke test in a real Tern); the `loops` block's dashboard runs on the fake in the `test/tern/ui/dashboard/*.cases.luau` and
`test/tern/host/service.cases.luau` cases.

NEVER `tern plugin link`, `install`, `reload` or `remove` in the user's Tern: its daemon reloads every
plugin the user's own sessions run on. The smoke test (its host half polls 10x faster, `ROUNDHOUSE_TIME_SCALE`) is the one
real-Tern file: what a fake SDK can't show, that the installed copy loads and finds its tool, that the block's pane mounts the
dashboard on a fresh open and again after a plugin reload, and that it draws each page at an ordinary and a narrow width, a
shot each, with no button clipped. It starts its Tern through
`test/integration/tern-harness.js` (its helpers too) and exercises a copy of the package (as `tern plugin install` leaves one) in it, with
fake loop state in temp repos listed as its projects; `TERN_SHOTS=.evidence/<id>` keeps its shots. Everything else about the
plugin is a Luau case. Keep it to one daemon and one serve: no test in it restarts either, and no other
`test/tern-plugin*.test.js` file is added. Run it with `bun test/check.js test/integration/tern-plugin-smoke.test.js`, not bare `bun test`
(it sets the tests' timeout). By hand, from the checkout, in a shell with no `TERN_*`
variables of the user's:

```sh
T=$(mktemp -d); W=$T/ws/crates/tern; mkdir -p $W $T/ws/crates/plugins/fixtures
ln -s "$PWD" $T/ws/crates/plugins/fixtures/roundhouse
for v in $(env | sed -n 's/^\(TERN_[A-Z_]*\)=.*/\1/p'); do unset $v; done
export TERN_CONFIG_DIR=$T/config TERN_DAEMON_SOCKET=$T/daemon.sock TERN_BLOB_DIR=$T/blobs \
  STENCIL_LOG_DIR=$T/logs STENCIL_FIXTURE_ROOT=$W
tern daemon --socket $TERN_DAEMON_SOCKET &        # the temp daemon `tern plugin` talks to
D=$!; trap 'kill $D' EXIT                          # by pid: no other job of this shell is touched
until [ -S $TERN_DAEMON_SOCKET ]; do sleep 0.2; done
[ "$(tern plugin dir)" = "$T/config/plugins" ] && kill -0 $D || { echo "tern is not on the temp daemon"; exit 1; }  # before `link`: it must write only under $T
tern plugin link "$PWD" && tern plugin list         # roundhouse … 1 blocks … ready
(cd $W && tern serve --control $T/ctl.sock --out $T/shots &)
C="tern ctl --control $T/ctl.sock"
until $C state >/dev/null 2>&1; do sleep 0.2; done
$C plugins fixtures                                # serve's own session loads the plugin (see below)
$C plugins run plugin.roundhouse.loops             # the Roundhouse command
$C plugins expect '"No projects yet"'              # waits for the block's text
$C shot loops                                      # $T/shots/serve/loops.png
$C quit
```

`tern serve` always runs an ephemeral in-process session that attaches to no daemon and loads no linked
plugin, so it gets the checkout through `plugins fixtures` (`$STENCIL_FIXTURE_ROOT/../plugins/fixtures`).
`$C tree` and `$C state` read what it shows. `tern plugin list` in the user's Tern stays as it was.
In `serve`, both halves' timers (the host's polls and supervise rounds too) run on its app clock, which passes only
while something draws or a command lets it (`$C wait MS`, at once): by hand, the block follows nothing while it sits
idle. The smoke test keeps that clock up with real time (`keepTime`), as a real Tern's daemon clock always is.
`$C widgets classic` shows the status line (`$C state` `.widgets.shown`); its plugin segments are the `.wg-status-text` elements.
A loop's session tab runs omp as its program (`tern new tab … --keep-open -- env … omp …`); Tern lists it as an agent
under that tab's pane, so the block's rows, Tern's own banner and the needs-you count follow it. `tern serve`'s in-process
session can't make such a tab (its `tern` CLI reaches no daemon) and lists only a typed `omp` as an agent. To watch the real
thing, start a window on the temp
daemon instead of `serve` (`tern --control $T/win.sock` with the env above, after `tern plugin link`) and make the tab
with `tern new tab <session> --keep-open -- omp …`: the window's kv `agents` lists its pane.

## Conventions

- Keep the command and `.roundhouse/config.json` tables (`docs/cli.md`, `docs/configuration.md`) in step with behaviour changes. The README stays short: detail goes in `docs/`.
- Comments explain why; the file header comments describe each file's contract.
- A session's branch never changes `AGENTS.md`, `.roundhouse/` or `.omp`: the generator's handoff refuses it and the loop launches no evaluator for it. Put the wording you want in the handoff's comment for a human to merge.
