# Parked Tern execution: S03 findings

S03 (`roundhouse#g0rq`) reran R12's parking cases (`roundhouse#mq3e`, Tern 0.9.58) and added the cases a daemon-driven
host needs. Read this before S09 builds a Tern host. For review in `roundhouse#dwar`.

**Verdict: native parking still fails on Tern 0.9.60.** Workers keep visible tabs. A worker can be parked only by a
window's plugin, and only after its tab exists. With no window open, nothing can park or reveal it, and the CLI can't
name a parked block's session. Everything else in a parked worker's life works from the CLI alone: steering, exit,
diagnostics and restart recovery. That includes tying every transition to its attempt. The upstream blockers are listed
under [What Tern must add](#what-tern-must-add).

## Reproduce

```sh
bun test/integration/park-probe.js [--keep]   # about 100 s; opens real windows on a temp daemon
```

The probe starts its own `tern daemon`, with config, socket, logs and blobs in a temp dir and every inherited `TERN_*`
dropped. It links `test/tern/park-probe` into that daemon only and opens real `tern --control` windows on it. The
user's Tern, its plugins and its daemon are never touched. Workers are a stand-in omp: no model and no network. Like
omp, it reports its transcript file through the `omp_session_file` user variable. It appends every line it reads to
that file and raises an OSC 9 question with `--ask`. Workers are launched the way `src/loop/runs.ts` launches them:
`tern new tab loop --cwd <worktree> --keep-open --json -- env … omp --config <attempt>.config.yml --session-id <uuid> <prompt>`,
from a process with no `TERN_PANE` or `TERN_WINDOW_KEY`. The probe prints one `PASS`/`GAP`/`N/A` line per case,
then the JSON report.

Tested: `tern 0.9.60 (ce4a63c)`, sha256 `900bdb1c…99e6d6`, macOS arm64, omp stand-in. The final run gave 37 PASS
and 9 GAP.

## Results

| Case | R12 (0.9.58) | S03 (0.9.60) | What Tern did |
| --- | --- | --- | --- |
| Launch parked (CLI, daemon, host) | GAP | GAP | `tern new` has no parked option, and the host SDK has no layout API. Only `tern browser open` with `show = false` opens a block parked. |
| Park a daemon-launched worker | works | works | `cx.layout:park` from a window half, after the tab appeared in the loop's session. |
| Window half acts while its window doesn't draw | intermittent | works | It answered within 3 s without a frame in all five runs. Too few runs to call it reliable. |
| `tern inspect` names a parked block's session | GAP | GAP | The block is listed under `detached`, with no session or window key. |
| Question from a parked worker | works | works | An OSC 9 lands in the window's inbox (`waiting`). Answering clears it. |
| Steer a parked worker (`tern send`) | not tried | works | Works with or without a window. The line reaches the worker's transcript. |
| Answer natively | not tried | works | `move_to_new_tab` (focused) deals the worker into a new tab of its own session, and the window's own input reaches it. It needs a window. |
| History (`tern capture --scrollback`, transcript) | works | works | Works with no window. `tern inspect` doesn't name the transcript file; the attempt's omp session id does. |
| Re-park after the answer | works | works | The window stays on the loop's session, and the Dojo is unchanged. |
| Reveal from the CLI (`tern focus`/`move`) | GAP | GAP | "block … is in no tab", with or without a window. |
| `unpark` | GAP | GAP | It deals the worker into the *shown* tab, such as the Dojo's, and re-parks it into that session's deck. The fix is `move_to_new_tab`. |
| Rename a parked worker | GAP (mgrq) | GAP | `tern rename`: "block … is in no tab". A tab renames fine. |
| CLI close of a parked worker reaches an open window | GAP | GAP | The block closes in the daemon but stays in the window's deck, `cx.session:panes()` and `cx.agents:list()`. |
| Launch with no window open | not tried | works | `tern new` makes a tab in the first window's session (key `""`). Nothing can park it. |
| Exit observed with no window | not tried | works | `tern wait --until exit` gives the parked worker's status (5). |
| A reopened window shows what was parked while it was closed | not tried | works | A new window process reopens every window key the daemon keeps. Window `""` lists the parked worker. Its first `switch` raced the restore with "Unknown session". |
| Another window key reveals the loop's worker | GAP | GAP | Sessions belong to a window key, so window `"2"` has no `loop` session. |
| Parked worker across a daemon restart | GAP | works | It is still parked and reopened as itself (`--resume <transcript>`). The loop's recovery adopts it once with its real status. |
| `tern events` reports each worker's spawn, exit and close | not tried | works | Events carry the block id, not the attempt. |

## Which calls need a window

| Call | Without a window |
| --- | --- |
| `tern new` (launch), `inspect`, `wait`, `capture`, `send`, `close`, `events`, `rename` (tab) | Work. The CLI targets the first window key's sessions. |
| Park, unpark, `move_to_new_tab`, `cx.agents:list()`, inbox/needs-you, native keyboard answer | Need a window half or a window. There is no CLI or host equivalent. |
| `tern focus`/`move`/`rename` on a parked block | Fail with or without a window ("in no tab"). |
| Restart reopen (`reopen` filter) | Works. It is a host event and needs no window. |

## Telling the states apart

| State | What the CLI shows |
| --- | --- |
| Missing window | `tern inspect --json` exits 0. `clients` has no `kind: "window"`, and the session and its blocks are still listed. |
| Unavailable daemon | Every call exits 1 with `no Tern is running (no session daemon on <socket>…)`. No CLI call starts a daemon. |
| Dead pane, closed | `tern wait` exits 1 with ``no block is called `<id>` ``. |
| Dead pane, exited and kept open | `tern wait` exits with the program's status and prints `{block, status}`. |

## Attempt and session correlation

Every transition was tied to its attempt from `tern inspect` alone: its args name `--config <attempt>.config.yml`,
and its omp session comes from `--session-id <uuid>`, or after a restart from the `<uuid>.jsonl` Tern resumes. That
held 13 of 13 times: created, parked, asked, steered, revealed, re-parked, parked with no window, exited, a timed-out
launch, a launch with no window, and a restore after a restart. A parked block's attempt is readable even though its
session isn't.

- **Launch timeout after creation:** `tern new` was killed after Tern had started the worker, so the caller never read
  the handle. The worker was found exactly once, both by its attempt and by its worktree cwd (what `made()` in
  `src/loop/runs.ts` uses). It was closed once and never started again. Today the loop blocks such a run for a human.
  Matching by attempt would let a host settle it alone.
- **Restart between creation and handle persistence:** the worker was launched and parked, and its handle was never
  saved. After a daemon restart it was found once by its attempt, with the same block id, still parked, and restored
  once with `--resume <its transcript>`. It exited with its real status.
- On 0.9.60, Tern's reopen command keeps the `env …` prefix and the prompt. Only `--session-id` is dropped, by
  roundhouse's filter. `roundhouse#cqgz` tracks the prompt reaching a restored session again.

## Version floor

- **Parked launch:** no released Tern has one. 0.9.40 (`roundhouse#mgrq`), 0.9.58 (R12) and 0.9.60 (here) all lack it.
- **What works:** the window SDK's park, unpark, `move_to_new_tab` and `window_key` are the same in the plugin's
  pinned 0.9.55 snapshot and in 0.9.60 (`tern plugin types`). The diff adds only `clear_alert` and `notify`. So 0.9.55,
  the plugin's existing floor, is the floor for the visible-tab path and the window-assisted pieces above. Only 0.9.60
  was run live. Installing an older Tern would replace the user's.

## What Tern must add

These are the upstream blockers, in the order a daemon-owned host needs them:

1. **A parked launch:** `tern new tab SESSION --parked`, or the host SDK equivalent. It puts the block straight into
   SESSION's deck, with no tab flash and no window required, as `tern browser open` with `show = false` already does
   for browser blocks.
2. **Parked blocks in `tern inspect`:** each `detached` block names its session and window key.
3. **CLI reveal and re-park:** `tern move BLOCK new-tab` and `tern focus BLOCK` accept a parked block and deal it into
   a tab of its own session. A `tern park BLOCK` re-parks it. Each answers "no window shows key K", distinct from
   "in no tab", when no window can show it.
4. **`tern rename` for a parked block:** the name shows on its card and in its tab when revealed.
5. **Window sync:** a block closed through the CLI leaves every open window's deck and agent list.

Agent state and the needs-you signal could stay window-only if 1 to 5 land. The host can read exits and output from
the CLI.

## Recommendation for `roundhouse#dwar`

- Keep visible tabs. Don't build a parked launch in S09, and don't use a window-side sweep as a substitute. It needs a
  window, flashes a tab, and fails when no window shows the first key.
- S09 can rely on what works from outside a window: CLI launch, wait, capture, send, close and events, and finding a
  worker by attempt through its `--config`/`--session-id` args. The restart and timeout cases above show it finds a
  worker once and never launches it twice. The host can tell a missing window, a stopped daemon and a dead pane apart,
  as shown above.
- Ask Tern for items 1 to 5. Then rerun `test/integration/park-probe.js`, and gate parked workers on every `GAP` line
  turning `PASS`.

## S09: the Tern host on a real Tern

`bun test/integration/host-probe.js [--keep]` (about 30 s) drives `src/integrations/tern-host.ts` itself on an isolated
daemon, as the loop does: launch, label, peek, transcript, steer, a question and its native answer, a park by hand and
the `roundhouse://focus` reveal, a closed window, a missing window key, a dead pane, a stopped daemon and a restart
through this checkout's reopen filter. It links this checkout and `test/tern/park-probe` into that daemon only.

- `TERN_WINDOW_KEY` and `TERN_PANE` only pick a default window: a key no window has falls back to the first window's
  sessions. Only `--window KEY` refuses ("no window has key K"), so the host names its key on every call.
- What only a window does needs a window that draws. With the screen locked, a window takes in none of the daemon's
  sessions, and the probe reports those cases N/A.
