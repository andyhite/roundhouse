# Set up a project, step by step

Part of the [Roundhouse README](../README.md).

Run **Roundhouse: Open overview** from Tern's command palette, or press ⌃⌥⇧R. The block opens in a tab of its own and never splits the pane you were working in. A window has one Roundhouse block: every Roundhouse palette command goes to the open one (switching Tern session if needed) and opens one only when none is open. The loops don't depend on it: they keep running with the block closed.

1. **Add project.** Pick one of your kata projects' checkouts, or type a folder. The list has the folders kata knows for each project, and for a project kata knows by its git remote, the checkout with that remote next to them (one level under the same parent, such as `~/Code`). It opens over the block: type to filter it, ↑↓ and ↵ or a click to choose, Other folder… to type a path, Esc to close. Its field (and Set up's) edits at the caret, which ←→, Home, End and a click move.
2. **Set up.** Enter the project's check command: it exits 0 when the project builds and its tests pass. If `scripts/check` exists, it's filled in. ↵ or Set up runs `roundhouse init`, which writes `.roundhouse.json`, adds the loop's board lanes and keeps the kata link out of git through `.git/info/exclude`; it runs `kata init` for `.kata.toml` and `.gitignore` when they are missing. Esc or Cancel closes it. Commit those files on a branch and merge it to `main`. The block lists them but commits nothing.
3. **File the work** as kata issues (`/roundhouse-issue` and `/roundhouse-plan` in omp write them to this standard, see [omp commands](cli.md#omp-commands)):
   - Children labelled `acceptance` are what the evaluator checks.
   - `priority` orders the queue.
   - Put project specifics, such as how to build, test and verify, in the project's `AGENTS.md`.
4. **Start.** Choose how many sessions run at once (8 by default). The panel previews what would launch and why every other open issue is skipped. **Start loop** runs the loop in the background, with no pane of its own. The plugin restarts it if it crashes and keeps it running until you stop it. A loop that exits within 10 s with no output 5 times in a row is shown as failed (`exited <status> after <seconds> s with no output, 5 times in a row`), not restarted again; a longer run or a new Start counts from 0.

## Requirements

- macOS, Linux or Windows. The checkout can be on any file system: worktrees are clones `omp worktree add` makes, copy-on-write where the disk supports it (see [`clone`](configuration.md#clone)). The loop also uses, per OS (`roundhouse doctor`'s `platform` area says which it found):

  | | macOS | Linux | Windows |
  |---|---|---|---|
  | Locks (required) | `lockf`, which macOS ships | util-linux's `flock` (or `lockf` where it's on PATH) | `powershell`, which Windows ships |
  | `sh` for `check`, `precheck` and `notify` (required) | ships with macOS | ships with Linux | [Git for Windows](https://gitforwindows.org), which ships `sh` (or any `sh` on PATH) |
  | Keep-awake (optional, [`keepAwake`](configuration.md#keepawake)) | `caffeinate`, which macOS ships | `systemd-inhibit` | unavailable |
  | Screen-lock detection (optional, [`holdWhenLocked`](configuration.md#holdwhenlocked)) | `ioreg`, which macOS ships | `loginctl`, in a login session | unavailable |

  Without an optional tool the loop runs and that feature is off; what stays unavailable on each OS: [cross-platform.md](cross-platform.md#unavailable-on-linux).
- [Tern](https://docs.stencil.so/tern/) 0.9.40 or newer
- [Bun](https://bun.sh) 1.4.3 or newer (older releases have a [subprocess-wait bug](https://github.com/oven-sh/bun/issues/34069))
- [kata](https://katatracker.com), [omp](https://github.com/can1357/oh-my-pi) with `omp worktree add` (unless `"clone": false`), and git

## `roundhouse` in your own shells

Sessions get `roundhouse` on their PATH: the tool's `bin` comes first. For your own shells, on macOS and Linux symlink it:

```sh
ln -s "$(tern plugin dir)/roundhouse/bin/roundhouse" ~/.local/bin/roundhouse
```

On Windows, put the tool's `bin` folder on your user PATH instead: `bin\roundhouse.cmd` beside `bin/roundhouse` runs it with bun, so `roundhouse …` works in cmd and PowerShell (Git Bash runs `bin/roundhouse` itself). In PowerShell, with `tern plugin dir` naming the plugins folder:

```powershell
$bin = Join-Path (tern plugin dir) 'roundhouse\bin'
[Environment]::SetEnvironmentVariable('Path', "$bin;" + [Environment]::GetEnvironmentVariable('Path', 'User'), 'User')
```

Open a new terminal for it to take effect; `roundhouse --version` prints the version.
