# S04 · OpenTUI fidelity and terminal support

Investigation for `roundhouse#wh5p`, for human review in `roundhouse#dwar`. Nothing here is wired into Roundhouse: the
spike lives in [opentui-spike/](opentui-spike/) with its own pinned `package.json`, and the shipped CLI neither depends on
nor loads OpenTUI.

## Recommendation

Use **`@opentui/core` alone**, pinned to an exact version (tested: 0.9.19), imported lazily by the two TUI entry points.
Do not add `@opentui/react` or `@opentui/solid`.

- Core rendered all five reference states with its own renderables: `Box` (flex layout, borders, titles, absolute
  overlays), `Text` with styled spans, `ScrollBox`, `Input` and `Markdown`. No state needed a reconciler.
- Rebuilding a whole view on every change took a median of 2–9 ms and at most 20 ms, measured on the largest view (the
  inspector with its Markdown and evidence, at 140×42). That leaves room for live updates. S19 can add keyed updates
  later if subscriptions arrive often.
- Solid needs a Babel transform (`@babel/core`, `babel-preset-solid`) that runs as a Bun plugin, which breaks the repo's
  rule that Bun runs the sources directly with no build step. React adds `react` and `react-reconciler` (about 2 MB) and
  a second state model beside the shared view models from S14.
- **No blocking fidelity gap found.** The gaps below all have an app-side fix, and the spike applies each one.

## Reproduce

```sh
cd docs/standalone/opentui-spike
bun install --frozen-lockfile
bun scenarios.ts      # 86 PTY checks; writes out/<scenario>/*.txt|.ans captures, out/results.json
bun matrix.ts         # runtime matrix: out/matrix/matrix.md (expects mise-installed runtimes; edit the paths)
bun cli-only.ts       # binding removed: out/cli-only/transcript.txt
bun peek.ts inspector 80 24 DOWN ENTER   # print one capture
```

Each screen runs in a real kernel PTY (`Bun.Terminal`). `@xterm/headless` 6.0.0, with the Unicode 11 width tables,
reads the output as a terminal would: it answers OpenTUI's startup queries, keeps the screen, cursor and modes, and
supplies the captures. The kernel sets the PTY size on a resize, but Bun's PTY child is not in the terminal's foreground
process group, so the driver also sends the `SIGWINCH` a terminal would.

Versions: macOS 27.0 on arm64, Bun 1.4.5, `@opentui/core` 0.9.19 with `@opentui/core-darwin-arm64` 0.9.19.

## Results: 86 of 86 checks pass

| Area | 80×24 | 140×42 | What was checked |
| --- | --- | --- | --- |
| Expanded Dashboard, two rails | 8/8 | 8/8 | Frame aligned; ↓ in the table; Tab to Needs you then Activity and back to the table, with its row still selected; Enter folds a project; `q` exits 0 and restores the terminal |
| Project inspector | 7/7 | 7/7 | Long-titled issue selected; inspector opens (Tab at wide widths, Enter at narrow); PageDown reaches the expanded stale Criterion evidence; Markdown headings, code block and table render; evidence wraps inside the pane; Esc or Tab returns to the same row |
| Dependency graph | 3/3 | 4/4 | Layered drawing with direct and indirect edges (wide); outline (narrow); arrow keys move between nodes; frame aligned |
| Board | 2/2 | 2/2 | Columns (wide) or stacked groups (narrow); keyboard moves across groups and scrolls; frame aligned |
| Decision form | 7/7 | 7/7 | Esc returns focus to the request that opened the form; “Something else” shows the field; typing plus a bracketed paste arrives as one paste event; CJK and emoji in the field; submit; focus returns after submit |
| Resize | 5/5 | | 140×42 → 80×24 → 140×42 keeps the selection and switches layout; below 80×24 the app says so; 100×30 uses the mid layout; a rapid run of five sizes settles on the last |
| Unicode widths | | 10/10 | CJK, emoji with VS16 (☁️), a ZWJ sequence (👩‍💻) and combining marks, under both OpenTUI width methods (`unicode`, auto-detected, and `OPENTUI_FORCE_WCWIDTH`): no column drift, every border in place |
| Cleanup on error | 13/13 | | A throw in a key handler, a throw during startup, SIGTERM and Ctrl-C: alt screen, cursor, mouse, bracketed paste and cooked mode come back; see the default policy under gaps |
| First key after start | 1/1 | | A key sent as soon as the first frame appears is handled (0 lost in 8 cold starts) |
| Node runtime | 2/2 | | Dashboard renders and quits cleanly under Node 26.10 with `--experimental-ffi` |

Each scenario saves plain-text (`.txt`) and ANSI (`.ans`) captures under `out/`. The inspector captures at both sizes
include the long Markdown description and Criterion evidence for two rounds, one of them marked stale. Every capture
marks the focused row with `▌` and a selected row in an unfocused region with `▏`, so focus shows in plain text.

One early cold run dropped the first of four ↓ keys sent within 500 ms of the first frame. A targeted retest of eight
cold starts dropped none. If S19 sees this again, buffer early input until setup has finished.

## Runtime and platform matrix

| Runtime | First frame | Key | Clean quit |
| --- | --- | --- | --- |
| Bun 1.3.14 (OpenTUI's floor) | pass | pass | pass |
| Bun 1.4.4 | pass | pass | pass |
| Bun 1.4.5 | pass | pass | pass |
| Node 26.10.0 `--experimental-ffi` | pass | pass | pass |
| Node 26.15.0, with and without `--experimental-ffi` | pass | pass | pass |
| Node 24.22.0 | fail: `bad option: --experimental-ffi` | — | — |

| Platform (`@opentui/core-<platform>` 0.9.19) | Status |
| --- | --- |
| darwin-arm64 | **Tested** (all of the above) |
| darwin-x64, linux-x64, linux-arm64, linux-x64-musl, linux-arm64-musl, win32-x64 | Binary published; **not run** (no VM or container was available) |
| win32-arm64 | Binary published; needs Bun ≥ 1.4.0 per OpenTUI's README; **not run** |

Supported floor to state for S24: Bun ≥ 1.3.14 (Roundhouse runs on Bun; Node is not a target). The untested rows are
open, not passes: S24 must run `matrix.ts` on Linux and Windows before claiming them. The terminal was xterm.js
(headless) only. Real Ghostty, iTerm2, Terminal.app, VS Code and tmux were not exercised, so glyph rendering there is
unverified, though layout is not at risk (see Unicode below).

## Narrow-layout rules

The spike implements these rules, and the 80×24, 100×30 and 140×42 captures show them. S20–S22 should take them as written.

1. **Floor 80×24.** Below it, show `Roundhouse needs at least 80×24 (now W×H).` and nothing else, and recover on the next
   resize. Never clip a layout below its floor.
2. **Width classes:** wide ≥ 120 columns, mid 100–119, narrow < 100. Recompute on every resize. Keep selection, focus
   region, open page and dialog in state outside the tree, so a relayout restores them.
3. **Dashboard.** Wide: the table plus a 40-column right rail holding Needs you above Activity. Below 120: the rails
   become one 10-row strip under the table, showing whichever rail Tab focused (Needs you first) with a `Tab → Activity`
   hint. Below 100: drop the Main column and show a failing main as ` ✗` after the project name. Session rows drop
   their activity text below 120.
4. **Project inspector.** At 100 columns or more: the issue list takes 42% beside the inspector, and Tab moves between
   them. Below 100: the list fills the pane, Enter pushes the inspector as a page, and Esc returns with the same issue
   selected. The inspector body is one `ScrollBox` that scrolls by page. Titles, notices, Markdown and evidence wrap by
   word and never truncate.
5. **Graph.** The layered drawing needs at least 100×35 (4 layers × 8 rows plus chrome). Otherwise show an outline: one
   row per node, each edge on an indented `└──▶` (direct) or `└╌╌▶` (indirect) line under its prerequisite. Arrow keys
   move by layer in the drawing and by row in the outline.
6. **Board.** At 100 columns or more: equal columns, with titles wrapping inside cards. Below 100: stacked groups in one
   scroll, one card per two rows (title with status on the right, epic below), and ↓ crosses group boundaries.
7. **Dialogs.** Width `min(64, cols − 4)`, height capped at `rows − 2`, centred. Focus order: options, then the field,
   then the buttons. Esc and submit both return focus to the row that opened the dialog. The row stays marked (`▏`)
   while the dialog is open.
8. **Rows never wrap.** Fixed-width status columns stay; only the title column shrinks. Truncate titles at the end with
   `…`, using the app's own truncation (see gaps).

## CLI-only use with the native binding unavailable

`cli-only.ts` copies the spike, deletes `@opentui/core-darwin-arm64`, and shows the following.

- `import "@opentui/core"` **succeeds** without the binding. The native library loads in `createCliRenderer`, before any
  terminal mode changes. That call is the probe: an entry point must guard the renderer creation, not only the import.
- With that guard (`lazy-cli.ts`), `status` exits 0 and never loads OpenTUI. `dashboard` exits 2 with
  `roundhouse dashboard: the terminal UI is unavailable on darwin-arm64 (Failed to initialize OpenTUI render library: Cannot find package '@opentui/core-darwin-arm64' …)`,
  and the PTY stays in its normal state (main screen, cooked mode, cursor visible).
- Loading OpenTUI costs about 56 ms per process, against 5 ms for an empty Bun process (median of 7). This is why
  non-TUI commands must not import it, even though the import alone would not fail.
- The shipped CLI runs `roundhouse --version` and `--help` with a temporary `HOME` and no Tern on `PATH`, and
  `bun.lock` has no `@opentui` entry.

## Gaps and the rules that close them

| Gap | Blocking | Rule for S19+ |
| --- | --- | --- |
| `Text` `truncate` puts `...` in the middle (`Restore windows a...tive window twice`); the references end with `…` | No | Truncate in app code by display width (grapheme segments plus `Bun.stringWidth`) before handing text to `Text` |
| OpenTUI catches a throwing key handler and only logs it, so the app keeps running in whatever state the throw left. By default an uncaught error opens OpenTUI's console overlay and keeps the process alive | No | Create the renderer with `openConsoleOnError: false`. Wrap every handler; on an error, call `destroy()`, await `closed`, print the error on the restored screen and exit 1. The spike's `--safe` mode does this and passes the cleanup checks |
| A single-line `Input` drops newlines from a paste (`🚀second line`) | No | Handle `onPaste` on single-line fields and replace each newline with a space. Use `Textarea` where newlines matter |
| No graph widget | No | Lay out and route edges in app code. The spike's layout and router take about 25 lines: one lane per edge leaving a layer, `┼` at crossings |
| Terminal cells cannot show proportional type, pill badges, shadows or icon fonts | No | Bold, colour, box drawing and Unicode glyphs stand in. Captures use only ordinary Unicode symbols, so no Nerd Font is assumed |
| Terminals disagree on the width of ZWJ sequences | No | OpenTUI moves the cursor explicitly after each wide cluster (`ESC[row;colH` in the raw output), so a disagreement clips that one glyph and never shifts the columns after it. Both width methods passed |
| `SyntaxStyle` needs `renderer.nativeScene` as its owner | No | Pass it; the error is clear |

## Not covered

- GUI terminals (Ghostty, iTerm2, Terminal.app, VS Code), tmux, and Tern's own terminal: not run. These need a person
  at the computer or an isolated window harness.
- Linux and Windows: see the matrix.
- Mouse input: the spike leaves OpenTUI's default mouse tracking on but drives only the keyboard.
- Compared with the reference PNGs for structure (regions, order, labels, states), not pixel by pixel. The references
  are 1280×800 web layouts.
