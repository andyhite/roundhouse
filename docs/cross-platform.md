# Cross-platform plan

Part of the [Roundhouse README](../README.md). The plan for running Roundhouse on macOS, Linux and Windows, and the inventory it was drawn from. Line numbers are as of the commit that added this file.

## Rules

1. A feature works on every OS where it can.
2. A feature that needs a tool only some machines have is optional: it is on when the tool is found, off with a stated reason when it isn't, and `roundhouse doctor` says which.
3. A feature the loop can't run without (locks, running the check, stopping a process tree) gets one implementation per OS behind one function, chosen below.
4. Roundhouse doesn't copy or clone files itself. `omp worktree add` makes worktrees. Roundhouse decides which issue gets which folder and when it is removed.

## Decisions

| Question | Decision |
|---|---|
| Locks | Keep the design (a kernel lock the operating system drops when its holder dies; no heartbeat, no takeover by timeout). The tool is `lockf` on macOS and `flock` on Linux. On Windows it is a byte-range lock (`LockFileEx`, through .NET's `FileStream.Lock`) on one byte far past the lock file's contents, held by a `powershell` process the holder starts (Windows ships it, so nothing is installed); it ends, and Windows drops the lock, on `release` or when its owner dies (its stdin closes). For `roundhouse verify` that process is also the guard: if verify dies mid-check it stops every process descended from the check (by `Win32_Process` parent links, so they are found after the check's `sh` is gone) and holds the slot until none is left. |
| What runs `check`, `precheck` and `notify` on Windows | `sh`, which Git for Windows ships, so one command works on all three. `doctor` fails clearly when it is missing. |
| Worktrees | `omp worktree add` (copy-on-write clone where the disk supports it, plain copy otherwise). `caches` and `busy` are removed; `"clone": false` asks for plain checkouts. A config that still has the old keys stops at startup, naming the replacement. |
| Keep-awake | A per-project `keepAwake` setting (`off`, `idle`, `display`, `system`), passed to each session's omp as `power.sleepPrevention`, plus a loop-level inhibitor where a tool exists. The default keeps today's behaviour. |
| Proof | Linux: the precheck in a container on this machine. Windows: tests that pass the platform in, plus a GitHub Actions run. |

## What other tools already do

- **Tern** plugins run on macOS, Linux and Windows. Tern has no worktree feature.
- **omp** `worktree add [-b <branch> | --detach] <path> <commit>` makes a linked git worktree as a clone of the source checkout, carrying ignored files such as `node_modules` and leaving out `.git`, other worktrees, untracked `.env` files, Python venvs and CMake build trees. `isolation.backend` picks the mechanism (`apfs`, `btrfs`, `zfs`, `reflink`, `overlayfs`, `projfs`, `block-clone`, `rcopy`), with fallback. `worktree.clone: false` makes a plain checkout.
- **omp** `power.sleepPrevention` (`off`, `idle`, `display`, `system`) keeps the machine awake while a session's turn runs, on every OS.

## Inventory

### macOS only

| What | Where | Needed for | Today when missing |
|---|---|---|---|
| `lockf` | `src/runtime/file-lock.js`, used by `src/publish/merge.js`, `src/loop/loop.js:309`, `src/projects/init.js:111`; `TOOLS` in `src/runtime/platform.js` | Every check, merge, loop start and init | Nothing runs |
| `cp -c -R` | `src/loop/worktrees.js:52` | `caches` | The copy fails silently; the worktree builds from scratch |
| `caffeinate -i`/`-di`/`-dims -w <pid>` (`keepAwake`) | `src/loop/loop.js` (`inhibitorCommand` in `src/runtime/platform.js`) | Keeping the Mac awake while a loop runs; Linux uses `systemd-inhibit` | One feed line; the loop goes on, sessions keep their `power.sleepPrevention` |
| `ioreg` (`CGSSessionScreenIsLocked`) | `src/loop/loop.js` (`lockProbe`, `lockState` in `src/runtime/platform.js`) | `holdWhenLocked`, the screen-locked alert; Linux reads `loginctl` (`LockedHint`) | A probe that can't be read is unknown: no alert, launches go on, the feed says so once |
| `~/Library/Application Support/Tern/omp/bin`, Homebrew folders | `tern/host/main.luau`'s `buildPath` | The plugin's PATH on macOS only; Linux and Windows get their own folders | Skipped when absent |

### POSIX only (works on Linux, not on Windows)

| What | Where | Needed for |
|---|---|---|
| `sh -c` | `src/publish/verify.js` (check, precheck), `src/loop/loop.js` (notify) | Running the project's commands; on Windows the `sh` is PATH's, else the one in the Git for Windows install of PATH's `git` (`findShell` in `src/runtime/platform.js`); without one `doctor` fails, the loop refuses to start and `roundhouse verify` exits 1 |
| The verify guard, a `sh` script holding descriptor 3 | `src/publish/verify.js:91-95`, `:368` | Keeping a slot held, and stopping the check, when verify is killed; on Windows the powershell process holding the slot's lock is the guard |
| Process groups (`detached`, `kill(-pid)`) | `killTree` in `src/runtime/command.js`, used by `runCommand`, `src/publish/merge.js`'s push and `src/publish/verify.js`'s check | Deadlines and stopping a check with its children; on Windows `taskkill /T /F` instead, and nothing is detached |
| `SIGUSR1`, `SIGUSR2` | `src/loop/loop.js:237`, `:273`, `:280`, `src/issues/reply.js:112` | `--stop --now`, waking the loop for a reply |
| `ps -o command= -p`, `pgrep -f` | `src/loop/main-check.js` (on Windows PowerShell's `Win32_Process`; an unreadable command line is left alone, the feed says so), `src/loop/worktrees.js:35` | A killed loop's leftover verify; `busy` |
| `symlinkSync` | `src/integrations/links.js` (`place`), used by `src/projects/init.js` and `src/loop/worktrees.js` | Prompts, the kata extension, `shared`: on Windows a folder is a junction and a file a copy the tool records where symlinks are refused |
| `env K=V … omp` as a tab's program | `tabProgram` in `src/loop/sessions.js`, used by `src/loop/loop.js` and `src/issues/unblock.js` | Launching a session; on Windows the tab's program is `bun src/runtime/launch.js <env file> omp …` instead, which sets the variables from the run's `.env` file (unblock's: a file of its own in the temp folder) and runs omp as its child |
| `:` as the PATH separator | `sessionPath` in `src/loop/sessions.js` | Sessions' PATH; `;` on Windows |
| `/usr/bin/env` | `bin/roundhouse:1` | The tool's shebang (the plugin runs `bun <plugin dir>/bin/roundhouse` itself); cmd and PowerShell run `bin/roundhouse.cmd` beside it instead |
| Paths compared as text with `/` | `pathWithin` in `src/runtime/platform.js` and `guardedPath` in `src/publish/guarded.js`, used by `src/projects/supervise.js`, `src/tower/collect.js`, `src/projects/project.js`, `src/publish/approve.js` | Matching projects, guarded files; on Windows either separator; guarded files in any case on every platform |
| `mode & 0o111` | `src/projects/doctor.js` | Doctor's "lock isn't executable"; not checked on Windows, which has no execute bits |
| XDG folders as the only defaults | `userConfigFile` in `src/config/load.js`, `stateDir` in `src/runtime/platform.js` | User config, machine-scope state; `%APPDATA%` and `%LOCALAPPDATA%` on Windows |

## Unavailable on Linux

What Linux doesn't get, now that the Linux milestone has landed (`bun test/linux.js` runs the precheck there and passes):

- **Keeping the display on.** `systemd-inhibit` can't, so `keepAwake` `display` and `system` both inhibit idle and sleep; `idle` inhibits idle alone.
- **Keep-awake without systemd.** With no `systemd-inhibit` on PATH (a container, a non-systemd distribution) keep-awake is off; sessions still keep their own `power.sleepPrevention`.
- **Screen-lock detection outside a local login session.** It reads systemd-logind's `LockedHint` for the loop's session. A loop with no login session (a headless machine, a service) has none, so `holdWhenLocked: true` refuses to start there; in a remote one (ssh) the hint never changes, so the state is unknown: no alert, and launches go on.
- **The real-`caffeinate` test.** `test/integration/cli.test.js`'s test of a real `caffeinate` held by a real loop is macOS-only and says so in its name; `systemd-inhibit`'s command and the loop's handling of it are covered with fakes on every OS.

## Unavailable on Windows

What Windows doesn't get:

- **Keep-awake.** No loop-level inhibitor: `keepAwake` is only passed to each session's omp as `power.sleepPrevention`, so the machine stays awake only while a session's turn runs.
- **Screen-lock detection.** Nothing reads it, so `holdWhenLocked` can't be on and a locked screen isn't alerted.
- **Signals to a process.** Windows has no `SIGUSR1` or `SIGUSR2` and its `SIGTERM` ends a process without its handlers: `--stop`, `--stop --now` and reply wake-ups are files the loop reads once a second, and the launcher (`src/runtime/launch.js`) has no stop request to pass on to its omp.
- **The tests of those features.** `test/integration/cli.test.js`'s real-`caffeinate` test, `test/src/runtime/launch.test.js`'s SIGTERM test and `test/integration/cli.test.js`'s `env` launch test (Windows' launcher has its own in `test/src/runtime/launch.test.js`) are skipped on Windows, each saying so in its name.

## Still unverified on Windows

- **The CI Windows job.** It runs on every push as `windows (experimental)`, but it is informational (`continue-on-error`): its result can't fail the workflow or the badge until Windows is supported. No run of it has been seen green yet: the fixture's fakes on Windows (`test/support/fake-exe.js` compiled and hard-linked as `kata.exe`, `tern.exe`, `omp.exe`, running their scripts through Git for Windows' `sh`) have never run there. The macOS and Linux jobs must pass.
- **Does Tern on Windows list a session's tab as an agent?** There the tab's program is bun running `src/runtime/launch.js`, with omp as its child, not omp itself. On macOS and Linux `env` execs omp, so the tab's program is omp, which Tern lists as an agent; the block's rows, Tern's banner and the needs-you count depend on that.
- **The Tern plugin.** The smoke test (`test/integration/tern-plugin-smoke.test.js`) and the Luau cases run only on macOS and Linux: there is no pinned `luau` build for Windows.
- **A real session.** No loop has yet run a real omp session against a real kata and Tern on Windows.

## Issues, in order

1. The precheck runs on Linux in a container with one command.
2. Locks work on Linux.
3. `doctor` and loop startup say which OS-dependent features are on, off or unavailable.
4. Worktrees are made by `omp worktree add`; `caches`, `busy` and `cp -c` are gone.
5. `keepAwake` is a per-project setting on every OS.
6. Screen-lock detection works on Linux and is reported unavailable where it can't work.
7. The plugin finds bun and builds PATH on Linux and Windows.
8. Linux milestone: the whole precheck passes in the container; the docs say macOS and Linux.
9. GitHub Actions runs the precheck on macOS, Linux and Windows.
10. Sessions launch without `env`.
11. Commands and checks stop their whole process tree on Windows; checks run through a found `sh`.
12. Locks work on Windows.
13. `--stop --now` and reply wake-ups work without `SIGUSR1` and `SIGUSR2`.
14. Prompts, the kata extension and `shared` paths link on Windows without admin rights.
15. Paths, config folders and the `roundhouse` command are right on Windows.
16. Windows milestone: CI is green on all three; the docs say so.
