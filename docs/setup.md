# Set up a project, step by step

Part of the [Roundhouse README](../README.md).

Two things must be true of the project before you start:

- **Its trunk is a branch named `main`.** The loop builds from `main` and lands on `main`; the name isn't configurable. On a repo whose trunk is `master`, rename it (`git branch -m master main`, then make `main` the default branch on the remote) rather than creating a second branch.
- **It is a whole repository.** Adding a subfolder adds the repository it is in: one loop per repository. In a monorepo, point the check at the package (`cd packages/api && bun test`).

In Tern, run **Roundhouse: Open overview** from its command palette, or press ⌃⌥⇧R (Ctrl+Alt+Shift+R; on GNOME that chord starts a screen recording, so use the palette). The block opens in a tab of its own and never splits the pane you were working in. A window has one Roundhouse block: every Roundhouse palette command goes to the open one (switching Tern session if needed) and opens one only when none is open. The loops don't depend on it: they keep running with the block closed. Without Tern, follow [From the CLI](#from-the-cli) instead.

1. **Add project.** Pick one of your kata projects' checkouts, or type a folder. The list has the folders kata knows for each project, and for a project kata knows by its git remote, the checkout with that remote next to them (one level under the same parent, such as `~/Code`). It opens over the block: type to filter it, ↑↓ and ↵ or a click to choose, Other folder… to type a path, Esc to close. Its field (and Set up's) edits at the caret, which ←→, Home, End and a click move. Its **Name** field (Tab moves to it) is optional: the project shows under it in the block, and under the folder's name when it's empty. You can [rename](block.md#settings) it later, in Settings.

   Adding a repo makes it ready for kata. With no `.kata.toml`, it runs `kata init --project <folder name in lower case>` in the main checkout, which writes `.kata.toml` and `.gitignore` (commit them with Set up's files). A `.kata.toml` naming a project this machine's kata doesn't have (a fresh clone of someone else's repo) gets it created with `kata projects create <name>`. The toast says which. When kata can't be set up (the name is another checkout's, or kata fails), the repo is still added and the toast says why: Set up binds it, asking for another name if needed.
2. **Set up.** Enter the project's check command: it exits 0 when the project builds and its tests pass. If `scripts/check` exists, it's filled in. Under it, **Project** is the kata project whose issues the loop builds, filled in with the folder's name in lower case; Tab moves between the two fields. Its name must be the project's own: in kata one name is one project and one issue queue, so `roundhouse init` refuses a name another checkout already uses, and the overlay opens again with the refusal and Project focused for another name. A checkout whose `.kata.toml` binds a project already shows that name read-only and keeps it; if this machine's kata doesn't have that project (a fresh clone of someone else's repo), Set up says so: create it with `kata projects create <name>`, then Set up again. ↵ or Set up runs `roundhouse init --project <Project>`, which writes `.roundhouse/config.json` and `.roundhouse/.gitignore`, gives the main checkout its identity (`.roundhouse/state.json`, ignored, and the project's state dir under `$XDG_STATE_HOME/roundhouse/projects/`: [identity](files.md#identity-and-recovery)) and removes the kata extension link an earlier roundhouse made in the checkout; when `.kata.toml` is missing it runs `kata init`, which writes `.kata.toml` and `.gitignore`. Esc or Cancel closes it. Commit those files (`.roundhouse/config.json` and `.roundhouse/.gitignore`, never `.roundhouse/state.json`) on a branch and merge it to `main` before you Start: sessions build from `main`, and nothing can land while they are missing from it or uncommitted in the checkout. The block lists them but commits nothing. The loop refuses to start until `.roundhouse/config.json` is committed on `main` (and while the repository has no `main` branch): its checks and merges read `main`'s copy, so sessions started earlier would do work that can't land. The Start preview shows the refusal in place of a launch list. Under the list it shows init's warnings (a missing omp or git, a Tern older than 0.9.55, an old Bun, a `gh` problem for `publish: "merge-request"`, a `lock` file that doesn't exist), each in the warning tone, then its Next steps. They stay until you Start the project or dismiss its card. The overlay says what Set up writes outside the repo (see below).

   Set up also writes outside the repo: slash commands linked into `~/.omp/agent/prompts/` and the project in kata. It adds no kata extension: [the contract](files.md#kata-contract-optional) is yours to install. [What `init` links](files.md#what-init-links) lists each; [Uninstall](#uninstall) removes them.
3. **File the work** as kata issues, each complete in one `kata create` (the loop picks an open issue up as soon as it exists). `/roundhouse-issue` and `/roundhouse-plan` in omp write them to this standard, see [omp commands](cli.md#omp-commands):
   - An `## Acceptance` list in the body (or child issues labelled `acceptance`) is what the evaluator checks.
   - `priority` orders the queue.
   - Put project specifics, such as how to build, test and verify, in the project's `AGENTS.md`.
4. **Start.** Choose how many sessions run at once (2 by default; the project's last count once it has run). Set up gave the project a [`budget`](configuration.md#budget) of $10 per issue and $50 per run, and the loop pushes `main` to its remote after every landing unless `"push": false` (which Set up writes in a repo with no remote). The panel previews what would launch and why every other open issue is skipped. **Start loop** runs the loop in the background, with no pane of its own. The plugin restarts it if it crashes and keeps it running until you stop it. A loop that exits within 10 s with no output 5 times in a row is shown as failed (`exited <status> after <seconds> s with no output, 5 times in a row`), not restarted again; a longer run or a new Start counts from 0.

   While a loop runs, keep the checkout that has `main` checked out free of uncommitted changes to tracked files: `roundhouse merge` fast-forwards that checkout and refuses to publish over them (untracked files don't stop it). Do your own work on a branch in another worktree.

## From the CLI

Every step above has a command, and none needs Tern; `roundhouse doctor` reports a missing `tern` as an optional note, never a failure. In the project's main checkout:

1. `roundhouse init --check '<command>' [--project <name>]` binds kata and writes the files Set up writes, then prints its next steps. Commit `.kata.toml`, `.gitignore`, `.roundhouse/config.json` and `.roundhouse/.gitignore` on a branch and merge it to `main`.
2. File the work with `kata create` (or `/roundhouse-issue` and `/roundhouse-plan` in omp).
3. `roundhouse projects add .` lists the project, then `roundhouse start` asks the per-user daemon to keep its loop running on the headless host (macOS; `--slots N` saves how many sessions run at once), or `roundhouse run` does the same and follows it in this terminal. `roundhouse --dry-run` previews what would launch.
4. Follow it with `roundhouse projects status` and `roundhouse status`; answer what waits on you with `roundhouse waiting`, `roundhouse reply` or `roundhouse unblock <id>` (an omp in this terminal); read and steer sessions with `roundhouse agent`; run one issue with `roundhouse run --issue <id>`; stop with `roundhouse stop`.

[The command reference](cli.md) has every form, and the [interface parity matrix](standalone/parity.md) maps each block action to its command.

## Requirements

- macOS or Linux. Windows is experimental: the code paths are there, but its CI job has not passed yet and no loop has run a real session end to end on it ([cross-platform.md](cross-platform.md) has the state of it). The checkout can be on any file system: worktrees are clones `omp worktree add` makes, copy-on-write where the disk supports it (see [`clone`](configuration.md#clone)). The loop also uses, per OS (`roundhouse doctor`'s `platform` area says which it found):

  | | macOS | Linux | Windows |
  |---|---|---|---|
  | Locks (required) | `lockf`, which macOS ships | util-linux's `flock` (or `lockf` where it's on PATH) | `powershell`, which Windows ships |
  | `sh` for `check`, `precheck` and `notify` (required) | ships with macOS | ships with Linux | [Git for Windows](https://gitforwindows.org), which ships `sh` (or any `sh` on PATH) |
  | Keep-awake (optional, [`keepAwake`](configuration.md#keepawake)) | `caffeinate`, which macOS ships | `systemd-inhibit` | unavailable |
  | Screen-lock detection (optional, [`holdWhenLocked`](configuration.md#holdwhenlocked)) | `ioreg`, which macOS ships | `loginctl`, in a login session | unavailable |

  Without an optional tool the loop runs and that feature is off; what stays unavailable on each OS: [cross-platform.md](cross-platform.md#unavailable-on-linux).
- [Tern](https://stencil.so/tern) 0.9.55 or newer, only for the Roundhouse block and the Tern host (sessions in Tern tabs); the CLI and the headless host run without it. In every Tern that shows the block, the window and the host must both meet it (a remote host's too). `roundhouse doctor` and Set up name an older one (a note, not a failure); the daemon refuses to start a loop on the Tern host with it. The block's UI declares no capability, so nothing needs granting in Preferences › Plugins. After you update roundhouse, reload the plugin or restart Tern: a block whose host runs another roundhouse version than its window says so and draws nothing else until you do. Tern is in closed beta: request access there. ([docs.stencil.so/tern](https://docs.stencil.so/tern/) is its manual.)
- [Bun](https://bun.sh) 1.4.3 or newer (older releases have a [subprocess-wait bug](https://github.com/oven-sh/bun/issues/34069))
- [kata](https://katatracker.com), the issue tracker; its site has the install command for each OS. Its daemon starts by itself.
- [omp](https://github.com/can1357/oh-my-pi) with `omp worktree add` (unless `"clone": false`), signed in to a model provider: `omp login`. The loop tests each model it will use when it starts, the judge's `@smol` among them, and refuses to start when one doesn't answer. To test by hand: `omp -p --no-session --model @smol 'Reply with OK.'`
- git

## `roundhouse` in your own shells

Sessions get `roundhouse` on their PATH: the tool's `bin` comes first. For your own shells, on macOS and Linux symlink it into a folder on your PATH:

```sh
mkdir -p ~/.local/bin && ln -sf "$(tern plugin dir)/roundhouse/bin/roundhouse" ~/.local/bin/roundhouse
```

Without the link, the full path works anywhere: `"$(tern plugin dir)/roundhouse/bin/roundhouse" doctor`. Without Tern, link `bin/roundhouse` from a clone of the repository the same way.

On Windows, put the tool's `bin` folder on your user PATH instead: `bin\roundhouse.cmd` beside `bin/roundhouse` runs it with bun, so `roundhouse …` works in cmd and PowerShell (Git Bash runs `bin/roundhouse` itself). In PowerShell, with `tern plugin dir` naming the plugins folder:

```powershell
$bin = Join-Path (tern plugin dir) 'roundhouse\bin'
[Environment]::SetEnvironmentVariable('Path', "$bin;" + [Environment]::GetEnvironmentVariable('Path', 'User'), 'User')
```

Open a new terminal for it to take effect; `roundhouse --version` prints the version.

### Standalone installation (staged, not yet published)

No release is published yet. A release directory that `roundhouse release build` made installs with `roundhouse install <dir> --trust-key <its public key>`: into `~/.local/share/roundhouse/`, with its own Bun, and a launcher at `~/.local/bin/roundhouse` that runs it with no checkout, Tern or Bun on PATH. Something already at that path that `install` didn't write, such as a development symlink to a checkout, is never replaced: the install refuses, changing nothing, until you move it aside or set `XDG_BIN_HOME` to another folder. `roundhouse install status` shows the running and installed releases. [`roundhouse install`](cli.md#roundhouse-install) has the details; to remove it, `rm -rf ~/.local/share/roundhouse ~/.local/bin/roundhouse` once nothing runs from it.

## Update

```sh
tern plugin install --force github.com/andyhite/roundhouse
```

Without `--force` Tern refuses, because a copy is already installed. The block then shows an Update notice on each running loop: press **Restart** there (running sessions keep going). `roundhouse --version` prints the installed version. A project set up by an older roundhouse (settings in `.roundhouse.json`, state in `.git/roundhouse`) is refused by every command that reads its state, with the step: run `roundhouse upgrade` in its main checkout once its loops and sessions are stopped ([Upgrading](files.md#upgrading)). After an update that adds a slash command, `roundhouse doctor` names the missing link: run `roundhouse init` in any project to add it.

## Uninstall

1. Stop each loop (**Stop** in the block, or `roundhouse --stop` in the checkout) and let its sessions finish.
2. Remove the plugin and what it linked for you:

   ```sh
   tern plugin remove roundhouse
   rm -f ~/.local/bin/roundhouse "${PI_CODING_AGENT_DIR:-$HOME/.omp/agent}"/prompts/roundhouse-*.md
   ```

3. In each project, as far as you want to go:
   - `rm -f .omp/extensions/kata.js`, if `init` hasn't already removed an earlier version's link there; and the user-level `kata.js` you made yourself, if any.
   - `rm -rf "$(roundhouse state-dir)"`, run before you remove the plugin: the loop's state, history and recorded costs, in the project's state dir under `$XDG_STATE_HOME/roundhouse/projects/`.
   - Delete the worktrees folder (`.worktrees` by default), then `git worktree prune`. A landed issue's worktree holds nothing `main` lacks; check the others for work you want first.
   - `.roundhouse/` (`config.json`, `.gitignore`, and the ignored `state.json`) and `.kata.toml` are yours to keep or delete.
4. Your settings and machine-wide state: `~/.config/roundhouse` and `~/.local/state/roundhouse` (or under `$XDG_CONFIG_HOME` and `$XDG_STATE_HOME`).

The kata project and its issues stay in kata, which doesn't refer to the tool.
