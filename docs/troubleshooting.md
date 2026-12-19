# Troubleshooting

Part of the [Roundhouse README](../README.md).

Start with `roundhouse doctor` in the project's checkout: it is read-only and prints failures first, each with one next step. If `roundhouse` isn't on your PATH yet, run it by its full path: `"$(tern plugin dir)/roundhouse/bin/roundhouse" doctor`.

## The loop won't start

The block shows the error. The usual ones:

- **`.roundhouse/config.json isn't committed on main`.** The loop refuses before it claims anything, and the supervisor doesn't retry. Commit `.roundhouse/config.json`, `.roundhouse/.gitignore`, `.kata.toml` and `.gitignore` and merge them to `main`, then Start. The Start preview and `roundhouse --dry-run` show the same refusal.
- **`… still keeps its state in …/roundhouse`, or `.roundhouse.json` … run roundhouse upgrade`.** The project is still in the layout before `.roundhouse/`. Stop its loops and sessions, run `roundhouse upgrade` in the main checkout, commit what it prints if it didn't, then Start ([Upgrading](files.md#upgrading)).
- **`has no roundhouse identity`, `is missing, and the state of a project names this path`, `is a copy`, `has no state in …`.** The checkout's `.roundhouse/state.json` and the user's state dir disagree: `roundhouse doctor` names which. `roundhouse init --reconnect <id>` takes a lost identity's state back (after `git clean -fdx`), `roundhouse init --new` gives a copy or a new clone its own, and an id from another account needs that account's `XDG_STATE_HOME` ([Identity and recovery](files.md#identity-and-recovery)).
- **A key isn't a setting** (`budjet is not a setting`). `.roundhouse/config.json` or the user config has a key the loop doesn't take. The message names the key and the file; fix it and Start again.
- **`Model … failed its startup probe`.** The loop sends each model it will use a one-line test prompt, the judge's `@smol` included, and one didn't answer. When every model failed, or the failure says there are no credentials, the error ends `If omp isn't signed in to a model provider yet, run omp login.`: run `omp login`, then `omp -p --no-session --model @smol 'Reply with OK.'` until it answers. When only some failed, that line is absent and the selector named in `model` or `route` is wrong.
- **`omp isn't on PATH`.** omp isn't installed (https://github.com/can1357/oh-my-pi), or your shell finds it and the block doesn't: link it into `~/.local/bin`. Sessions need omp whatever `clone` says.
- **`The installed omp has no omp worktree add`.** omp is too old. Update it, or set `"clone": false` to make plain checkouts without `omp worktree add`.
- **`bun … is older than 1.4.3`.** The loop refuses to start on a Bun older than 1.4.3, which has a subprocess-wait bug. Run `bun upgrade`.
- **`tern … is older than 0.9.55`.** The Roundhouse block is a native Tern UI, which needs Tern 0.9.55 in the window that shows it and in the host that runs the plugin (a remote host's too); on an older one the block fails to open with that reason. Update Tern, then reopen the block. `doctor` and Set up report it as a note, and the daemon refuses to start a loop on the Tern host with it; Tern itself doesn't.
- **`there's no main branch`** (from the loop, `--dry-run` and `doctor`). The trunk has another name: rename it to `main` (`git branch -m master main`, then make `main` the default branch on the remote). Don't create a second branch beside it.
- **`Another loop is running`.** One loop runs per repository. `roundhouse status` shows it; stop it there or in the block.
- **The block can't find `bun`, `kata` or `omp`, but `doctor` in your shell can.** A loop started from the block doesn't have your shell's PATH. It looks in `~/.bun/bin`, mise's bun, `~/.local/bin`, Tern's own PATH, `/opt/homebrew/bin` and `/usr/local/bin`. Link the tool into `~/.local/bin`.
- **A run left blocked by an interrupted claim.** Its clearing steps are in the block and in `roundhouse status`.

## Sessions run but nothing lands

- **The setup files aren't on `main`.** A session's check says `can't read .roundhouse/config.json at <sha>`. Commit `.roundhouse/config.json`, `.roundhouse/.gitignore`, `.kata.toml` and `.gitignore` and merge them to `main`.
- **The checkout with `main` checked out has uncommitted changes.** `roundhouse merge` says `<path> has main checked out with uncommitted changes; main untouched`, and the feed warned at startup. Only modified or staged tracked files count; untracked ones don't. Commit, stash or discard them there; the next publish goes through.
- **`UNPUSHED: <sha>`.** The landing is on local `main` but the push failed, most often because there is no remote, or an HTTPS remote has no credential helper (the loop never prompts for a password). Fix the remote and run `roundhouse push`, or set `"push": false` to stop pushing.

## The loop stopped by itself

- **`The loop is draining: this run spent $X of its $Y budget.`** The run reached `budget.run`. Running sessions finish; Start again for a new run, or raise the limit.
- **`The loop stopped: repeated infrastructure failures.`** `limits.infra` sessions in a row (3 by default) crashed or couldn't get a worktree or a tab. The feed's lines before it say which; `roundhouse doctor` checks the usual causes.

## Other symptoms

**Nothing launches.** Run `roundhouse --dry-run`: it lists what would launch and why every other open issue is skipped (for example `waiting for intake`, held back, `blocked`). Also check that the loop isn't paused (`roundhouse --resume`), that a Tern window is open, that `main`'s check isn't failing, and that the slot count isn't already full (`roundhouse --slots N`).

**An issue is blocked and waiting on you.** `roundhouse waiting` lists the issues waiting on you with their latest question. Answer in the block (Needs you) or run `roundhouse reply <id> -m "<answer>"` inside the project's repo; `roundhouse reply` puts the issue back in the queue (it returns to the status it was blocked from, with `work.attention` `ok`) and resets its retry counts; changing labels or `work.status` by hand doesn't. An issue whose `work.attention` is still `needs-human` or `stuck` is never picked, whatever its status: put back by hand, it also needs `kata meta set <id> work.attention ok`.

**`main`'s check fails.** The loop files a repair issue and holds other work until `main` passes. `roundhouse status` shows main's check; the full output is in `$XDG_STATE_HOME/roundhouse/projects/<uuid>/main-fail-<sha>.log` (the issue holds only its path and last 20 lines). Fix `main` through the repair issue, or close the issue once it passes: the loop reruns the check and releases the queue.

**A task failed.** The loop files an issue for it, `Task <name> failed: <reason>`, labelled `bug` with the metadata `task.failure` set to the task's name, and works it like any other: a session reads the run in the issue's body, finds the cause and fixes it when it is in the repo. A cause outside the repo (a credential, a remote, the task's own `command` in the guarded `.roundhouse/config.json`) comes back as an issue handed to you with the change or action proposed (`roundhouse waiting`). While it is open, each further failure comments on it with that run's exit and output instead of filing another. Details: [Tasks](tasks.md#when-a-task-fails).

**The block shows an Update notice.** The loop is running older code than the installed plugin. Press **Restart** on the notice (or Stop the loop, then Start it again); running sessions keep going across it. What a running loop picks up without a restart: [Updates](loop.md#updates).

**No Tern window, or Tern isn't running.** The loop launches nothing while Tern's daemon is down (its feed reads `Waiting for Tern`), or while no window has the key it targets when that isn't the first window's (`Waiting for Tern window <key>`). Start Tern or open that window; launches resume by themselves.

## The block is blank, says offline, or names a version

- **The pane is blank or the block fails to open.** Check Tern's version in the window and in the host (0.9.55 or newer in both; `roundhouse doctor` reports the local one), then that the plugin is loaded (`tern plugin list`). Reload the plugin or restart Tern, then open the block again from **Roundhouse: Open overview**.
- **`This Roundhouse host runs a different version`.** The block's window and its host run different roundhouse versions, usually because the plugin was updated while a block was open. It draws only that notice and sends nothing, so no press can act on stale data. Reload the plugin or restart Tern.
- **Offline.** Before the first answer the block shows an offline state with Retry. If it stays, the watcher didn't answer: press Retry, and check that `bun` is found (see above). The plugin restarts the watcher by itself.
- **A stale or failing banner.** The last answer is an outage snapshot, or none usable has arrived for 35 s: the rows shown are the last ones read, with how long ago. Retry reads again at once; the next successful read clears it.
