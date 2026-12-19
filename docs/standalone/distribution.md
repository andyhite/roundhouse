# S05: install and update mechanism

Investigation for [S05](backlog.md#s05--choose-one-install-and-update-mechanism) (`roundhouse#m1m7`), for review in
`roundhouse#dwar`. Nothing here is implemented or activated: the installer below is a rehearsal prototype, run only in
disposable roots with a temp `HOME` and a temp Tern daemon.

**Recommendation: a versioned Bun distribution.** Immutable release trees under `$XDG_DATA_HOME/roundhouse/releases/<version>/`,
`current` and `previous` symlinks replaced only by `rename(2)`, and one version-independent launcher in `~/.local/bin` that runs
a pinned Bun on `current/bin/roundhouse`. Reject the compiled launcher for this release: OMP and Tern need the file tree anyway,
and the CLI's lazy dispatch, asset paths and loop spawn do not survive `bun build --compile` today.

## Reproduce

```sh
docs/standalone/rehearsal/run.sh                 # every section, about 40 s
docs/standalone/rehearsal/run.sh interrupt tern  # some sections
```

`run.sh` builds fake releases of `HEAD` (`build-release.sh`: versions 9.0.0, 9.0.1, 9.0.3 and a broken 9.0.2 whose own
`--version` fails, each with probe files) and drives `rhinstall`, the prototype installer, through each case. It prints a
`PASS`/`FAIL` line per check. Sections: `install interrupt gc pinned shell compile opentui windows tern`. The `tern` section
unsets every `TERN_*` variable, starts its own `tern daemon` on a temp socket and config dir, and aborts unless
`tern plugin dir` is under that temp dir. The `opentui` section fetches `@opentui/core` with `bun add` (network or Bun's cache).

Versions observed: Bun 1.4.5, omp 19.8.2, Tern 0.9.60, `@opentui/core` 0.9.19, macOS 27.0 arm64, roundhouse `aae66d78`.
Result: 61 passed, 0 failed; Windows not run (see [gaps](#gaps)).

## Results

| Case | Versioned Bun distribution | Compiled launcher |
| --- | --- | --- |
| Staged install: digest check, unpack to `.staging.<pid>`, smoke-test the release's own `--version`, promote, switch | Pass | Not rehearsed: fails before this point |
| Refuse a digest mismatch or a release whose `--version` fails; current unchanged | Pass | n/a |
| SIGKILL at each of 6 switch points: launcher still runs a complete release | Pass (6 of 6) | n/a |
| `recover` removes staging and half-made links; retrying the install completes it | Pass (6 of 6) | n/a |
| `recover` with a damaged current falls back to a healthy previous | Pass | n/a |
| `rollback` swaps current and previous | Pass | n/a |
| GC keeps current and previous, and any release a live process pins | Pass | n/a |
| Running Bun process loads a late `import()` from its own release after `current` moved twice | Pass | n/a |
| Running OMP (`omp --mode rpc -e …/current/omp/extensions/probe.ts`, no model) loads a late `import()` from its own release | Pass: omp resolves `-e` to the real path `releases/9.0.0/…` | n/a |
| A release removed under a running Bun process or OMP | Next lazy import fails `ENOENT` (both) | n/a |
| Non-login shell (`env -i PATH=/usr/bin:/bin`, also `sh -c` with no `HOME`) | Pass with the pinned-Bun launcher; today's `#!/usr/bin/env bun` symlink fails: `env: bun: No such file or directory` | Pass in principle (no runtime needed) |
| Real CLI: `bun build --compile bin/roundhouse` | n/a | Fail: `--version` prints nothing and exits 0 (the dynamic import of the checkout path finds nothing) |
| Real CLI: compile `src/cli/main.ts`, also with every `src`/`omp` module and `plugin.toml` embedded | n/a | Fail: `Cannot find module '../status/status.ts'`, `no version in /plugin.toml`; `run` re-enters the CLI (`unknown command "/src/loop/loop.ts"`) because the loop child is `process.execPath src/loop/loop.ts` |
| Lazy loading after a rewrite to literal `import("./x.ts")` | n/a | Pass: the chunk is evaluated only when called; `BUN_BE_BUN=1` makes the binary a plain Bun for a child |
| OpenTUI native library | Pass: loads from the release's `node_modules` | Pass: embedded, loads with no `node_modules` |
| Cross-platform build | Per-platform release tarballs (native packages differ) | Needs every platform's package installed (`bun install --os='*' --cpu='*'`), then windows-x64/arm64, linux-x64/arm64/x64-musl and darwin-x64 all build |
| Size | Tree of a few MB plus Bun | 85–97 MB per CLI binary, ad-hoc signed only (`codesign`: `Signature=adhoc`) |
| Tern: `tern plugin link <symlink>` | Tern stores the real path, so a link to `current` stays on the release it named | — |
| Tern: install links the current release; switch and rollback relink; Tern loads the new version (`tern plugin list --json`) | Pass | — |
| Tern: an install that changes nothing only reloads | Pass | — |
| Tern: a developer's linked checkout, or an installed copy we didn't make, is kept | Pass (both) | — |
| Tern: `tern plugin install --force` over a link | Tern refuses: `roundhouse is linked (…); use unlink first` | — |
| Windows launcher | Specified below; not run | CLI cross-compiles to a PE32+ x86-64; not run |

## Why not a compiled launcher

- OMP needs real files: the loop passes `-e <tool>/omp/extensions/roundhouse.ts` (`src/loop/runs.ts`) and links each
  `omp/prompts/*.md` into `~/.omp/agent/prompts` (`src/loop/loop.ts`, `src/integrations/links.ts`). Tern needs the package
  directory (`tern/host/base.luau` runs `tern.plugin.dir/bin/roundhouse`). A compiled CLI would ship beside the same tree, a
  second copy that can disagree with it.
- Making the CLI compile means rewriting the dispatch map to literal `import()`s, moving `plugin.toml` and prompt discovery off
  `TOOL` (S06 already moves version discovery), and spawning the loop as `BUN_BE_BUN=1 <exe> …`. The rewrite works (literal
  imports stay lazy), but it buys only "no Bun on the machine", which a Bun pinned inside the release gives too.
- Revisit for S19's TUI entries only if a release must run where no Bun can be placed.

## Recommended layout

```text
$XDG_DATA_HOME/roundhouse/            # %LOCALAPPDATA%\roundhouse on Windows
  releases/<version>/                 # immutable: bin, src, omp, tern, plugin.toml, node_modules (native), runtime/bun, RELEASE
  releases/.staging.<pid>/            # an install in progress; never run; removed by recover
  current -> releases/<version>       # replaced only by rename(2) of a fresh link
  previous -> releases/<version>      # the last known-good; never collected
~/.local/bin/roundhouse               # sh launcher: exec <current>/runtime/bun <current>/bin/roundhouse "$@"
```

- **Launcher.** Version-independent and never rewritten on update. It names an absolute Bun, so a non-login shell, cron, a
  daemon or Tern's host finds it without mise or `~/.bun` on PATH. The rehearsal pins the Bun found at install; the
  recommendation ships Bun inside each release (`runtime/bun`) so each release runs on the Bun it was tested with
  [INFERENCE: not rehearsed; same mechanism with the path inside the release].
- **Switch.** Point `previous` at the old current, then `current` at the new release, each by renaming a fresh link over the
  old one. `ln -sfn` unlinks then creates, leaving a moment with no link; BSD `mv` cannot rename onto a link to a directory.
  A kill between the two renames leaves `previous` equal to `current`: the older known-good is unpointed but still on disk,
  and current is itself healthy.
- **Pinning.** `bin/roundhouse` realpaths itself (`TOOL` in `src/runtime/tool-root.ts`), and omp resolves `-e` to the real path,
  so every process keeps loading from the release it started in. GC must keep every release a live loop or worker records
  (the loop's `owner.json` records a tool hash today; S24 adds the release). Removing it breaks the next lazy import.
- **Recovery** lives in the stable installer, not in a release: remove `.staging.*` and `.<link>.new`, then keep current if
  its own `--version` answers, else point it at a healthy previous.
- **Tern plugin.** Link the plugin to the current release's real path and relink on each switch or rollback (Tern reloads on
  every link change). A link whose path is outside our `releases/`, or an installed copy, is the user's: report it, never touch
  it. CLI versioning never needs Tern: the plugin step runs only when Tern is there and the plugin is ours.

## Release authenticity

- Each release publishes per-platform tarballs, a `SHA256SUMS` and a signature over it. Recommend minisign or Sigstore with
  GitHub artifact attestations (`gh attestation verify`); the verifying public key ships in the installed release, so an update
  is checked by the key of the release already trusted.
- The installer refuses any tarball whose digest isn't in the verified `SHA256SUMS` and any version already installed with
  other contents (releases are immutable).
- The rehearsal verifies a pinned digest only; the signature step is a gap.
- macOS: the installer unpacks with `tar`, so files carry no quarantine attribute. A shipped Bun binary keeps its own signature
  [INFERENCE: not checked]. A compiled Bun binary is only ad-hoc signed (observed).

## Version discovery

- `roundhouse --version`: the running release's version (from `plugin.toml` today; S06 moves it to one version independent of
  the plugin).
- Installed: `current`'s target and the list of `releases/`. Running: each loop records its release, so `status` can tell an
  installed update from a loop still on the old one (the tool digest does this today).
- `update --check` (S26): read the signed release index (latest version, `SHA256SUMS`, signature) over HTTPS; read-only.

## Supported platforms

| Platform | Bun target | OpenTUI native package | Status here |
| --- | --- | --- | --- |
| macOS arm64, x64 | yes | `core-darwin-arm64`, `-x64` | arm64 rehearsed; x64 built only |
| Linux x64, arm64 (glibc) | yes | `core-linux-x64`, `-arm64` | built only |
| Linux x64, arm64 (musl) | x64-musl built | `-musl` variants | built only |
| Windows x64, arm64 | yes | `core-win32-x64`, `-arm64` | built only; nothing run; unverified and blocked for release (roundhouse#xttr) |

## Windows launcher

Today's `bin\roundhouse.cmd` runs `bun "%~dp0roundhouse" %*`: it needs `bun` on PATH, the same weakness the non-login
shell case shows on macOS. The proposed launcher, `%LOCALAPPDATA%\roundhouse\bin\roundhouse.cmd`, runs the release's own Bun
and reads the version from a pointer file instead of a `current` link: a directory junction cannot be replaced atomically,
while a file can (`MoveFileEx` with `MOVEFILE_REPLACE_EXISTING`).

```bat
@echo off
set /p RH_V=<"%LOCALAPPDATA%\roundhouse\current.txt"
"%LOCALAPPDATA%\roundhouse\releases\%RH_V%\runtime\bun.exe" "%LOCALAPPDATA%\roundhouse\releases\%RH_V%\bin\roundhouse" %*
exit /b %ERRORLEVEL%
```

The prompt links already fall back to junctions or copies on Windows (`place` in `src/integrations/links.ts`).

## Downgrade limitations

- `rollback` goes to `previous` only. An older release must be installed again (still verified, still immutable).
- Releases are code; project state is not. `upgrade` migrations run forward only. A release must declare the state version it
  reads, and the installer must refuse to switch below the state a project was migrated to. Crossing the pre-XDG boundary
  still needs the [state rollback procedure](../files.md#upgrading) with writers stopped.
- Running loops and workers stay on the release they started in until they are restarted; a switch never changes them.
- The Tern plugin moves with the CLI (one relink). A developer link stays where it is in both directions.
- The prompt links in `~/.omp/agent/prompts` are shared by every loop, and each loop start relinks them to its own release
  (`linkTool`). Two loops on different releases make a worker start with the other release's prompt. S24 should link prompts
  through the stable `current` path or hand the prompt to the session directly.

## Gaps

- Windows: no Windows host or wine here; neither launcher was run. The `.cmd` launcher, pointer-file switch and junction
  fallbacks are specified, not demonstrated.
- Signature verification: specified, not rehearsed (digest pinning only).
- A Bun shipped inside the release (`runtime/bun`): not rehearsed; the rehearsal pins the installed Bun's path.
- GC pins in the rehearsal are pid files; the real record (each loop's and worker's release) belongs to S24.
- Linux and Intel macOS: build only, nothing run.

## S24: what is implemented

`roundhouse release` and `roundhouse install` ([CLI](../cli.md#roundhouse-install), `src/release/`) implement the layout
above with the release's own Bun inside it (`runtime/bun`) and an Ed25519-signed `release.json` index verified before any
digest in it is used. The trusted key list (`TRUSTED_KEYS` in `src/release/release.ts`) is empty until a release key
exists; until then an install names its key with `--trust-key`. Differences from the rehearsal:

- The launcher resolves `current` once with `pwd -P` and runs `<release>/runtime/bun <release>/bin/roundhouse`, so its Bun
  and its CLI can't come from two releases.
- Activation: the launcher is written (its mode set before its rename) before `previous` and `current` switch, so a
  failed write or switch leaves the old release current and runnable, and a retry rewrites an identical launcher that
  isn't executable. A root a `.cmd` launcher can't quote is refused before anything is made.
- The two renames run under `activation.json` (the release being activated and what `previous` named), written before
  `previous` switches and removed once `current` has. A failure between them puts `previous` back; a kill there is undone
  by the next `install` or `install gc` under the lock, before gc decides anything. Unlike the rehearsal's kill (above),
  `previous` never ends up equal to `current` with the older known-good left for gc to remove.
- Session prompts: an installed release's sessions run `/roundhouse-next@<version>`, linked by the omp harness under
  `~/.omp/agent/prompts/roundhouse/`, so two loops on two releases each run their own prompt. A checkout keeps
  `/roundhouse-next`. Sessions' PATH also carries the loop's Bun folder, so `bin/roundhouse` runs on the pinned Bun.
- Live releases are found from process command lines (every process a release starts names its real path), not pid
  files; `install gc` keeps them with current and previous, removes only releases `install` wrote (their `RELEASE.json`
  carries the tarball's digest) and their own prompt links, and refuses while `current` or `previous` isn't a pointer.
  Not on Windows.
- `test/integration/release.test.js` builds three releases, installs them under a HOME with spaces and runs the launcher
  and a symlink to it with `PATH=/usr/bin:/bin`, the daemon and CLI with the native OpenTUI package removed, a switch
  under a running daemon and gc. Linux and Intel macOS are not run. Tern plugin linking is S25; update, rollback and the
  remote index are S26.
- Windows is unverified, not passed: the `.cmd` launcher and pointer-file switch are tested in-process only and have never
  run on Windows. A native Windows run (roundhouse#xttr) gates any Windows release.
