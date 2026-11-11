# Roundhouse

A Tern plugin that works through a project's kata issues unattended. An omp generator session builds each issue, then an omp evaluator session checks it. Each session gets its own git worktree and Tern tab. Only commits that pass verification reach `main`, and only by fast-forward.

The **Roundhouse** block is the control tower for every loop on this Mac. From it you add projects, start, pause and stop loops, watch sessions, answer agents that are waiting on you, and reply to issues that need a human.

## Requirements

- macOS
- Tern
- [Bun](https://bun.sh) 1.4.3 or newer (older releases have a [subprocess-wait bug](https://github.com/oven-sh/bun/issues/34069))
- git and jq
- kata
- omp

The loop also uses a small judge model, omp's `pi/smol` by default, with one `omp -p` call per question. The judge sends technical questions back to the agent, flags parallel work that would collide, and spots stuck sessions. Terminal screens and agent questions go to that model's provider. When a judge call fails, fixed rules decide instead.

## Install

```sh
tern plugin install github.com/andyhite/roundhouse
```

Sessions the loop starts get the plugin's `bin/` first on PATH. To use `roundhouse` in your own shells, for `status`, `reply` or a manual `/roundhouse-next`, symlink it. `tern plugin dir` prints the plugin directory:

```sh
ln -s "$(tern plugin dir)/roundhouse/bin/roundhouse" ~/.local/bin/roundhouse
```

## Set up a project

Open **Roundhouse** from Tern's command palette, or press ⌃⌥⇧R.

1. **Add project.** Pick one of your kata projects' checkouts, or type a folder. The list has the folders kata knows for each project, and for a project kata knows by its git remote, the checkout with that remote next to them (one level under the same parent, such as `~/Code`). It opens over the block: type to filter it, ↑↓ and ↵ or a click to choose, Other folder… to type a path, Esc to close.
2. **Set up.** Enter the project's check command: it exits 0 when the project builds and its tests pass. If `scripts/check` exists, it's filled in. ↵ or Set up runs `roundhouse init`, which writes `.kata.toml`, `.gitignore` and `.roundhouse.json`; Esc or Cancel closes it. Commit those files on a branch and merge it to `main`. The block lists them but commits nothing.
3. **File the work** as kata issues:
   - Children labelled `acceptance` are what the evaluator checks.
   - `priority` orders the queue.
   - Put project specifics, such as how to build, test and verify, in the project's `AGENTS.md`.
4. **Start.** Choose how many sessions run at once (8 by default). The panel previews what would launch and why every other open issue is skipped. **Start loop** runs the loop in the background, with no pane of its own. The plugin restarts it if it crashes and keeps it running until you stop it.

## How a loop works

```mermaid
flowchart LR
  Q[kata queue] --> I[intake]
  I --> G[generator session]
  I -->|not buildable as written| H
  G --> E[evaluator session]
  E -->|verified| M[merge: check on main, fast-forward]
  E -->|sent back| G
  G & E -->|stuck, over limit, question| H[needs-human]
  H -->|your reply| Q
```

- **Intake.** Before each admission pass, every open issue the loop hasn't seen goes through intake once, and `roundhouse next` skips an issue until it has (its `intake.done` meta: `done`, `asked` or `exempt`; `--dry-run` says `waiting for intake`). Acceptance children, the main-check repair issue and issues already in flight (owned, or labelled `generating`, `evaluating`, `needs-review` or `needs-work`) are marked `exempt` with no change; a `needs-human` issue waits until it leaves `needs-human`. An issue with no priority gets one: with `route.judge` set, the judge's rating (0–4, `priority.source` `judge`); without it, `intake.defaultPriority` (`priority.source` `default`). A priority already set is never changed. With `route.judge`, one SystemOne request per issue also asks whether it states criteria a generator can build to and an evaluator can check (below 0.5: a comment says what is missing, `needs-human` is added and `intake.done` is `asked`, so your reply puts it in the queue without asking again), whether it is several issues' worth of work (0.7 or more: a comment suggests splitting it; it is still admitted), and which of up to 5 open, non-acceptance issues `kata search` finds by its title is the same work (0.8 or more: the two are linked `related` with a comment; neither is closed). A failed request leaves the issue for the next pass, and the feed warns once until one succeeds. Intake never edits a title or body and never closes an issue. Each result is one feed line: `intake 7xq2: priority 2 (judge 0.81) · related to ab12`.
- **Sessions.** Every session runs `/roundhouse-next <role> <issue>` in omp, in its own worktree, in a tab of the project's Tern session. Without arguments, `/roundhouse-next` claims the next issue itself, so you can also run one session by hand. The generator runs only the tests covering its change while it works and the full check once, on the commit it hands off. The evaluator rebases onto `main` and verifies every acceptance criterion on that commit, running only the tests that cover what it exercises; it never runs the full check itself: `roundhouse merge` runs it. A merge refused because `main` moved is answered by rebasing and merging again, verifying the criteria again only if the rebase had conflicts or `main`'s new commits touch the branch's files. A merge whose check fails closes nothing: a flaky failure is reported as flaky, any other sends the issue back as `needs-work`. The acceptance children and the issue are closed only after the merge publishes.
- **Publishing.** The evaluator verifies the acceptance criteria and publishes with `roundhouse merge`, which runs the check under the publish lock: that check is the gate, and the evaluator runs no full check of its own before it. Merges publish one at a time: each takes the repo's publish lock before its check and holds it until `main` is fast-forwarded and pushed, so no landing throws away another merge's check in flight. A merge that has to wait says which merge holds the lock and gives up after `ROUNDHOUSE_MERGE_LOCK_TIMEOUT` seconds (3600 by default) without touching `main`; if the merge that held it landed something the waiting branch doesn't contain, it stops at once, before any check, and asks for the branch to be rebased onto `main`. Sessions rebase rather than merge `main` in, so `main` stays linear: no merge commits. The lock is the kernel's, so a killed merge frees it. Under the lock the merge runs the check committed on `main` against exactly the verified commit (or reuses a recorded pass as below), refuses if `main` moved during the check, and then fast-forwards. Your own checkout's branch is never switched. It then pushes `main` (unless `push` is `false`) and records the outcome for that commit in `.git/roundhouse/published/<sha>.json`: pushed, push failed (with the error and the `git push <remote> main` that retries it), push disabled, or pending while the push runs (a push that was interrupted stays pending, never counted as pushed). A failed push never undoes the merge: the work stays on `main` and its issue stays done. The failure stays listed until a later push to the same remote carries that commit, whether the next publication's or your own retry.
- **A fixed number of checks at a time.** Every check in a repo runs through `roundhouse verify`: sessions run their check with it, `roundhouse merge` runs main's check with it (`--main`), and so does the loop's main check. A generator session calls it through its `verify` tool (`omp/verify.js`, which the loop loads into every session but the evaluator's; one parameter, `fresh`): the call has no deadline of its own, never moves to the background, shows its place in line as progress, and returns the check's exit status and the tail of its output, a failure as a tool error. Interrupting the call (Esc) ends `roundhouse verify` and the check's process group, so its ticket or slot goes to the next waiter. It runs only the configured check (`check` in the committed `.roundhouse.json`), once, at the checkout root; it takes no other command (`roundhouse verify -- <command>` exits 2 naming the check and runs nothing). It holds one verification slot for exactly that run: the hold starts as the check starts and ends as it exits, pass or fail, so expensive checks don't compete for the machine; everything else (sessions' other work) goes on. How many slots there are and who shares them is `checks` (read from `main`'s committed `.roundhouse.json`, so a branch can't widen its own gate): by default one per repo, so a repo runs one check at a time and another repo's checks go on beside it. `"concurrent": 2` lets two run at once; `"scope": "machine"` shares the slots with every repo on this machine whose `checks` also says `machine` (each uses its own first `concurrent` of them), so three loops for three projects still run only that many checks together. Another run (a retry, a benchmark's next sample, with `--fresh`) is another `roundhouse verify` call, which queues again. Checks get a slot in the order they asked for one, except that merges go first: a waiting `roundhouse merge` check (`--main`, or `--for "merge <branch>"`) goes ahead of every waiting session check, since landing is what finishes work, and merges keep their arrival order among themselves; the loop's main check keeps its arrival place, and a running check is never interrupted. Each check takes a ticket (`wait-<arrival ms>-<pid>.json` beside the slots) and asks for a slot only while fewer waiters are ahead of it than slots are free; a waiter that dies leaves the line without holding it up. A check that has to wait says its place in line and who holds its slots, another repo's named by its repo (`waiting for verification: 2nd in line, held by z9x8 (pid 4242)`; with more slots, `waiting for verification: 1st in line, 2 of 2 slots held: widgets ab12 (pid 4242), acme cd34 (pid 4343)`), in its output, the feed, `roundhouse status` (`--json`: `verify.holders`, one per held slot with its `repo` and `slot`, and `verify.waiting`) and the block, merges first; when its place changes (a merge got ahead of it) it says so again in its output and the feed. Each slot is the kernel's lock (`flock` on `lock.<n>` in `.git/roundhouse/verify/`, or `$XDG_STATE_HOME/roundhouse/verify/`, else `~/.local/state/roundhouse/verify/`, in machine scope); a ticket never grants one. It's released when its check exits or its holder dies however it dies, nothing ever deletes a lock file, and no other process can take it from a live holder. The check itself holds it too, through a guard: if `roundhouse verify` is killed outright while its check runs, the guard stops the check (SIGTERM to its process group, SIGKILL after 10 s) and keeps the slot until it has exited, so no extra check starts beside it. A wait gives up after `ROUNDHOUSE_VERIFY_TIMEOUT` seconds (1800 by default) and runs nothing; Ctrl-C or SIGTERM cancel it. A merge whose check gave up publishes nothing, and a main check that gave up records nothing and runs again. A bad `checks` runs nothing and stops the loop at startup, naming what's wrong.
- **Reuse a passing check.** `roundhouse verify` reuses its own recorded pass only for the same HEAD SHA and the same check committed in `.roundhouse.json` there, with no tracked or nonignored untracked changes before or after the recorded run, and a clean checkout now. Worktrees share results. Failures, dirty runs and different commits always run again. `roundhouse verify --fresh` forces execution. Merge runs main's committed check (`--main`) and reuses a pass only when that equals the commit's own check; incorporating advanced main creates a new SHA that needs its own run. Reuse prints `check passed at <sha> (run <when>, by <who>); not rerun`.
- **Recorded evidence.** Only `roundhouse verify`'s observed command exit writes `verify/results/<sha>.json`, including SHA, clean state, command, exit, timestamp, caller, PID and unique run ID. A signature from the repo-local `verify/key` (mode 0600) rejects handwritten or altered records; prompt handoffs are not evidence for reuse. The local same-user filesystem is trusted: this is not protection against malicious code that can read the signing key.
- **Main's check.** When `main` fails its check, the loop files a repair issue and holds other work until `main` passes again. If the repair issue is closed while `main` hasn't moved, the loop reruns the check there: a pass releases the queue, a failure reopens the issue. A rerun that can't decide (killed, the checkout drifted, or it didn't get to run) raises an alert and is tried again after 5 minutes; work stays held until then. A check (or its wait for the verification lock) on a commit `main` has moved past is stopped on the loop's next tick or finalize, records nothing, and the check runs at the new tip (skipped when `roundhouse merge` already verified it); a result that still arrives for a commit `main` has left files no repair issue and holds nothing. When `main` passes at a later commit than the one a still-open repair issue was filed for, the loop closes that issue, naming the passing commit, unless a session is on it (a saved run or an owner): then it stays open with a comment that `main` now passes.
- **Published work.** `roundhouse merge` on a commit `main` already contains says `Already published` and exits 0 at once: no check, no wait for the verification lock. An evaluator that publishes closes its issue in the same session. An issue for review whose branch `main` already contains, with a `published/<sha>.json` naming that branch, gets no further evaluator: the loop closes it with that commit when every acceptance entry is closed, otherwise gives it `needs-human` naming the open entries.
- **Questions.** A session with a question only you can answer (product behavior, copy or scope, money, accounts or credentials, a wrong acceptance entry, a step at the computer) asks it first with omp's `ask`, in its own tab, for `ask.timeoutSeconds` (10 minutes by default). Needs you lists it as `agent asks` and the issue gets no label or comment meanwhile. Answer in its tab or from the block and the same session carries on with your answer. If nobody answers in time (or you cancel the form), the session comments the question on the issue, adds `needs-human` and finishes. With `ask.timeoutSeconds` `0` it skips the ask and does that straight away.
- **needs-human.** An issue gets `needs-human` when it stops making progress, is sent back too many times, goes over budget, or asks a question only you can answer that nobody answered in time. It leaves the queue until you reply, or take `needs-human` off any other way (the kata board, `kata label rm`): either one starts its retry counts again. A `needs-human` you add yourself (by hand or the board's lane) is a hold: the judge never sends it back to an agent.
- **Approvals and stuck sessions.** Each session's omp reports its state (`omp/one-shot.js`), and the loop raises an alert when a tool waits for your approval, or when the session shows no activity for 15 minutes (45 while a tool such as a test run is running, and the alert names it). A session waiting for your answer to its question is not stuck: no alert. A session started by an older loop reports nothing and gets neither alert.
- **The session contract, enforced.** The same extension holds every session the loop starts to the prompt's rules: a generator's `roundhouse merge`, an evaluator's `roundhouse verify`, either role's `roundhouse next --claim`, and the project's `check` typed as configured (with test files appended it runs) are refused before they run, in subagents too, each refusal saying what to do instead. A session that tries to end before it has written its issue's `work.handoff` is sent back to write it, up to three times; when kata can't be read it is let go, and finalize records the missing handoff as before. A manual `/roundhouse-next` session is untouched.
- **The handoff tool.** Managed sessions finish by calling the `handoff` tool the same extension registers: the commit, the acceptance ids covered, the evidence, a blocker (or none), a one-line message and, for an evaluator, the verdict. It refuses, writing nothing, when the commit is not the head of `work.branch`, an evidence entry that is a path under `.evidence/` does not exist, or an acceptance id is not a child of the issue; otherwise it writes `work.handoff`, `work.attention`, `work.attention_msg` and the role's label flip (generator: `needs-review` on, `needs-work` off; a failing evaluator: the reverse). Manual sessions run without it and keep the `kata` commands.
- **Relaunched tabs.** When Tern relaunches a session's tab without the loop's command (as it restores agents after a restart, `omp --restore …` in a plain shell), that agent has none of the session's env and no exit status comes from it. The loop stops it by closing the tab, logs the run as interrupted, releases the claim and launches the issue again, managed, in the same worktree; uncommitted changes stay there for that session. The feed says what it did for each one.
- **Compaction.** When a session's context is compacted, its summary keeps the issue id and role, the branch, each acceptance criterion as kata has it at that moment (the issue's own text when it has none), and the rule to record `work.handoff` before the session ends (`omp/one-shot.js`; the loop passes the issue as `ROUNDHOUSE_ISSUE`). If kata can't be read then, the summary names the criteria's ids only. The summary has to be written by a model to carry this, so the `--config` overlay sets `compaction.methodOrder` to `["soft"]` for each session (omp's default order would archive the history with no model).
- **Updates.** When the plugin's code changes, for example after `tern plugin install --force`, the running loop waits for in-flight work to settle and restarts itself onto the new code. Running sessions keep running.

## The block

The block opens with a head row: its name, how many projects are listed and loops running, how fresh that is, and Add project at the right. Under it, while a project is listed, a strip of four numbers: Busy (busy slots of running loops), Needs you (issues waiting on you plus agents waiting for input), Blocked (blocked runs) and Main (running loops whose main fails, named, else all ok). Under the strip, tabs switch between five views, each with its count: Sessions, Needs you, Projects, Recent and Feed. Only the active view is drawn; each keeps its own selection.

Sessions, Needs you, Recent and Feed carry one **Project** filter: a select in the toolbar over the table (at the right of the Feed's entry count), listing All and each listed project, with the rows each choice leaves in that view beside it. It is the same menu whatever the number of projects. The choice is shared by the four views, not kept per view: pick a project in one and the others show only its rows too. Their tab counts follow it (Projects' count and the stats strip stay global), a selection the choice hides is dropped, and Recent and Feed go back to their first page. Projects has no filter.

The head row, strip, tabs and the key bar at the bottom stay put: the block itself never scrolls. The active view fills the height between the tabs and the bar. In Sessions, Needs you, Projects and Recent, selecting a row shows its card (the inspector) beside the table, as tall as the view whatever its content (the Project filter's toolbar sits over the table, not the card); with nothing selected there's no card and the table takes the full width. The table and the card each scroll on their own; so do the Feed's entries under its toolbar.

The head row's meta ends `updated just now` after each refresh (every 2 s). When a project's state can't be read, its section keeps the last rows it read (and its worktrees' status line), with the error, marked `stale · updated 4m ago`, their state dots muted; the head row names the oldest stale project with its age, and the status line shows the same age. A partly unreadable state is drawn but never called fresh (`partial · … not fully read`). The last clean read of each project is kept in the plugin's data dir (`tower.json`), so when the whole refresh fails the plugin runs `roundhouse tower --outage WHY`, which draws that snapshot stale with the error; with no snapshot the head says `unavailable · no data read yet`. The next refresh that succeeds clears all of it. The status line shows `updated just now` beside a fresh loop.

**Sessions** is one table of every project's sessions, with a Project column:

- running sessions: role, model, issue, state, activity, elapsed time and cost (`?` while omp hasn't reported it). Activity is what the session's omp reports (`running bun test · 4 min`, `waiting for approval`, `waiting for an answer`, `working`, `idle`), or for a session that reports nothing the last event the loop's feed recorded for it with its age (`no recorded activity` when there's none: unknown, not stuck); a session holding the check lock shows `checking` and `runs the check · 4 min`; one waiting shows its place in line, `waits for the check, 2nd in line · 12 min · held by a2 (4 min)`, separate from its total session time. The model is the selector without its provider prefix (`claude-opus-5-5:high`), or `omp default` (the routing tier isn't shown; `status --json` and `log.jsonl` keep it)
- a loop's free slots, as one row: `2 idle` with the reason they're idle (`free` when there's none)
- sessions held back so they don't collide with work in flight
- other checks holding or waiting for a verification slot, each with its hold or wait duration and a waiter's place in line (in machine scope, another repo's too, named by its repo); the loop's main check shows on main (with its place) instead of a separate row
- blocked runs

Idle slots and held-back sessions are placeholders: dimmed, not selectable, their reason in their tooltip. A session's dot is muted while its agent is idle, amber while it wants approval or input, and red when it looks stuck. Hover a cut-off title or reason to read all of it.

Beside the table, the selected session's card has one action row under its head, the same in every card: Show tab (for a running session) and Evidence. Below it are its facts as two aligned columns, keys and values (state, project, when it started, cost, worktree, and its issue's [budget](#budget): Issue spend, its completed and active cost, and, when `budget.issue` is set, Issue limit, the limit and what's left) and its agent with a timer that counts while it runs. A blocked run's card adds the steps to clear it; a session whose agent waits for input adds its question and an answer field. Paths under your home folder (worktrees, evidence, a project's checkout) show as `~/…`; Evidence still opens the real folder.

Under its action row and facts, the card has the issue's history in that project, read from its `log.jsonl`: the latest handoff (commit, blocker, the criteria it claims), an Attempts table of every attempt oldest first (#, role, when it started, how long it ran, outcome, cost; a running session's own attempt last, its run time `—`) with a Total row of their cost, each acceptance criterion's result (passed when closed, failed when reopened, open after an evaluator ran, else not evaluated) and the handoff's evidence. What the log doesn't hold reads "unknown"; a total whose attempts' costs aren't all known names how many are missing. In a wide block the card widens to fit the table; in a narrow one the table drops #, then Ran, Started and Role, keeping Outcome and Cost.

**Needs you** is one table of everything waiting on you, across projects: Kind (`question`, `agent asks`, `alert`, `blocked`, `unknown`), Project, Issue, Reason and Age. Questions are the issues with `needs-human` (their latest question as the reason); agent asks are sessions whose agent waits for input; alerts are sessions the loop's watch says want approval or look stuck; blocked runs are runs the loop stopped for you to clear. Each condition is listed once, and leaves the list on the refresh after it's resolved. A project whose state or waiting list can't be read shows as one `unknown` row with the error, never as an empty list. The selected row's card acts on it: a question shows its text and a reply field, an agent's question its answer field, a blocked run the steps that clear it, an alert what it says.

**Projects** is one table of the listed projects (and loops running in projects the block doesn't list): Project, State (running, paused, draining, stopped, not set up, starting or error, with a dot), Busy (busy/slots while its loop runs; `6/4 shrinking` while it runs more sessions than a lowered slot count), Main (ok, failing, checking or not verified, in its tone) and Needs you (sessions needing you plus issues waiting on you). Beside it is the selected project's card: its name and path, and under them its action row, placed as in every card: Start (when it's set up and stopped) or Set up (when it isn't), the one primary button; Pause or Resume while its loop runs; Cancel start while it's starting, or Add for a loop the block doesn't list; then the danger buttons, Stop while its loop runs and Remove for a listed project. Under them are its slots, main's check in full, the check slots' holders and waits (`a2 4 min · 3 waiting, longest 12 min`, each holder comma-separated when several slots are held; a hold or wait over 15 minutes uses the warning tone there and in its row), its unpushed publications, the project lock (if any), infrastructure failures, sessions done this run and a running loop's run [budget](#budget): completed and active cost, the run limit and what's left. Then its errors; for a running loop that isn't draining, a Slots field (its stepper only changes the field; Apply runs `roundhouse --slots N` once and is disabled while the field shows the count the loop runs; Revert or Esc puts the field back; a restart keeps the new count) and a read-only preview of what the loop would launch now with its own slots and why every other open issue is skipped (`--dry-run`, rerun after a slot change, Pause or Resume and as sessions start and end); then the Start panel and Set up's notes. `roundhouse status` lists the same check durations; `--json` includes `since` and `elapsedMs` for every holder and waiter.

**Recent** lists the latest 100 finished sessions, 20 a page, with a pager under them (its arrows, or ←/→): the issue's title (its id when the log has none), which takes the spare width, the model it ran with (as on the running rows; empty for a session logged before roundhouse logged models), outcome, acceptance criteria met, the commit that reached `main` with its push outcome (pushed, push failed, push disabled, or push unknown for work published before roundhouse recorded pushes or by hand), and cost. In a narrow block the criteria and commit columns hide before the title; Project keeps only the width its names need. The selected one's card beside it has its Evidence button under its head, then its facts, and its issue's history as in Sessions. Its Worktree is the path the session ran in (`~` for your home folder), followed by `· removed` once that folder is gone (as cleanup removes it after the work reaches `main`), or `not recorded` for a session logged before roundhouse logged worktrees.

**Feed** is one table of every project's loop events (the latest 200 of each loop's `feed.jsonl`), newest first: time, project, level, issue and text, 50 a page with a pager under them. Times are muted; each level is a badge in its theme tone (alert and error red, warn amber, ok green, info blue), and warn, alert and error text is tinted the same. A project is a badge in a theme tone picked from its name, the same in Sessions, Needs you and Recent (the Projects table names it plainly). Its toolbar holds the Project filter above.

A bar pinned to the block's bottom holds hints for the keys that act on what's selected: ↑↓ select while nothing is, ↵ only on a running session with a tab, `e` on a session or blocked run, ⌘↵ send and Esc while a reply or answer field is open, `p`, `s` and ⇧S only while they would act on a loop, ⇥ views, and ←→ pages while Recent or Feed has more than one page. Until the first refresh answers, the view's place shows a loading skeleton. With no project listed, it shows `No projects yet` with an Add project button. A refresh that fails with nothing read before shows an error card with the error and Retry. A view's table with no rows says what's missing: `Nothing is running`, `Nothing needs you`, `No finished sessions yet`, `No loop events yet`.

| Key or button | Does |
|---|---|
| ⇥ / ⇧⇥, `[` / `]`, click a tab | Switch between Sessions, Needs you, Projects, Recent and Feed |
| ← / →, the pager's arrows | Previous or next page of Recent or Feed |
| ↑ / ↓, click | Select a row in the view (placeholders are skipped) |
| ↵, double-click, Show tab | Show a running session's Tern tab |
| `e`, Evidence | Open the issue's `.evidence/<id>/` |
| `p` / Pause, Resume | Pause the loop: no new sessions, running ones finish. `p`, `s` and ⇧S act on the selected project's loop in Projects, else the selected row's loop, else the only running one |
| Start, Set up, Cancel start, Add | In the selected project's action row, under its head: open the Start panel, set the project up, stop a starting loop from starting, or list a loop the block doesn't |
| Stop | Ask in a confirm strip at the block's bottom: Let them finish, Stop now or Cancel (Esc). While the loop drains it offers only Stop now |
| `s` | Open Stop's strip with Let them finish on ↵: running sessions finish, then the loop exits |
| ⇧S | Open Stop's strip with Stop now on ↵: the loop exits at once; running sessions keep going and the next loop picks them up |
| Right-click a row | Its actions that can run there, each doing what its key does: a session's Show tab (↵), Open evidence (`e`), Pause or Resume loop (`p`), Stop loop (`s`, opens the strip); Recent's Open evidence; Needs you's Reply (selects it) and Show tab. One that can't run (no tab, no evidence folder, no running loop) is left out |
| Remove | In the project's action row, last: drop the project from the block; nothing else changes |
| `r`, Retry | While a refresh has failed: refresh again at once |

Select an issue waiting on you in Needs you to open a reply field in its card, focused and ready to type. A click places the caret, and with Tern's Native composer editing on (Settings › Terminal), selecting part of the draft and typing replaces just that part. Send it with ⌘↵ or the Send button; Esc closes it. The reply is posted as your kata comment, `needs-human` is removed, and the issue goes back into the queue and off the list. Select a session whose agent is waiting for input (in Sessions or Needs you) to see its question and an answer field that edits the same way; your answer goes to the agent as its next message.

A plugin reload or Tern restart keeps the block's unsent drafts with their cursors, its view and selected row, and the Project filter. A selection whose row is gone by then is dropped, and a filter whose project is gone shows All.

The plugin also adds the following, which work whether or not the block is open:

- a status-line segment, such as `myapp 3/8 busy`, in panes inside a loop's repo or worktrees
- a toast when a session's agent starts waiting for input, and an error toast when it reports its turn failed
- `· needs you` at the end of a session's tab title while its agent waits for input (a tab you renamed keeps your name)
- a toast when work reaches `main` (with its push outcome), a push fails, an issue needs you, or the loop raises an alert
- Carly's context, a line such as `2 loops running; 1 needs you: myapp a2`, and her `loops` export: each listed project's loop state, busy and slots, and what needs you
- the palette commands and keys below

### Palette commands

| Command | Key | Does |
|---|---|---|
| Roundhouse | ⌃⌥⇧R | Open the block |
| Roundhouse: Add project… | | Open the block with Add project's picker |
| Roundhouse: Answer waiting agent… | | Pick a loop session whose agent waits for input (project, issue, role, and what it asked), type the answer, and it goes to the agent as its next message. Listed only while one waits |
| Roundhouse: Next waiting agent | ⌃⌥⇧N | Show the next waiting loop session's tab, switching Tern session if needed; each press moves to the next. Listed only while one waits |

If your keymap preset already binds ⌃⌥⇧R or ⌃⌥⇧N, Tern leaves the plugin's key out (`plugin bind left out` in its log) and the command stays in the palette. Bind it yourself in `settings.json` `keybinds`, for example `"cmd+shift+r": "plugin.roundhouse.loops"` or `"plugin.roundhouse.next"`.

## `.roundhouse.json`

Every key except `check` is optional. The loop reads this file, over the [user config](#user-config), when it starts, so restart the loop to apply changes. The User config column marks the keys the user config also takes.

| Key | User config | Default | Meaning |
|---|---|---|---|
| `check` | | required | Command run with `sh -c` at the checkout root; exit 0 means pass. Verify uses the version committed at HEAD; the loop and merge use the version committed on the `main` commit being checked, never your working copy. |
| `worktrees` | | `.worktrees` | Where session worktrees go, relative to the repo root. A folder inside the repo is kept out of `git status`. |
| `shared` | | `[]` (`init`: `[".evidence"]`, and creates that folder) | Paths in the main checkout, files or folders, globs allowed, that are symlinked into every worktree. A missing path is left for whoever creates it; until then its links dangle. The exception is `.evidence`, which the loop creates as a folder when missing, since a worktree can't `mkdir -p` through a dangling link. |
| `caches` | | `[]` | Paths cloned with APFS `cp -c` into each new worktree, such as build folders. |
| `busy` | | `null` | `pgrep -f` pattern that means the main checkout is building, so `caches` aren't copied mid-build. |
| `lock` | | `null` | Executable guarding a resource only one session may use at a time, such as an app and its settings. It's called with `acquire`, `release`, `recover` or `holder`, with `ROUNDHOUSE_SESSION` set. |
| `push` | ✓ | `true` | Push `main` to `main`'s upstream remote (`origin` without one) after publishing. `false` records the push as disabled, never as failed. |
| `model` | ✓ | `null` | omp model selector. A string applies to generator and evaluator sessions; an object `{ "default", "generator", "evaluator", "judge" }` sets them per role. See [Models](#models). |
| `budget` | ✓ | `null` | Cost limits in USD: `{ "issue": 20, "run": 100 }`. See [Budget](#budget). |
| `limits` | ✓ | `{ "noProgress": 3, "rounds": 3, "infra": 3 }` | `noProgress`: how many sessions in a row may leave an issue unchanged. `rounds`: how many evaluations in a row may send it back. An issue that reaches either limit gets `needs-human`. `infra`: how many crashed sessions or Tern failures in a row drain the loop. |
| `notify` | ✓ | `null` | Command run with `sh -c` for every notification, alongside the macOS one. The message is passed as `$1`, so quote it: `"curl -d \"$1\" ntfy.sh/my-loop"`. |
| `route` | ✓ | `null` | Pick each session's model from its issue with a hosted SystemOne judge: `{ "judge": "typesafe/jev-1.14.0", "tiers": { "light": "…", "standard": "…", "heavy": "…" }, "roles": "auto" }`. `judge` is any omp selector for a judge model, sent through omp's gateway (`omp auth-gateway stdio`, omp 18.18.8 or newer): `typesafe/jev-1.14.0`, `openrouter/typesafe/jev-1.14`, `@judge`, or a comma list to fall back through; `tiers` needs all three, each an omp selector (`:effort` allowed). `roles` (default `"auto"`) is a string for both roles or `{ "generator": …, "evaluator": … }` (a missing role is `"auto"`), each `"auto"` (the judge picks) or `"light"`, `"standard"` or `"heavy"`, which pins the role to that tier's selector: no judgment and no raise for send-backs. `subagents` (optional) is a tier name: every subagent a routed session spawns (`task`, eval `agent()`) runs on that tier's selector, whatever tier the session itself runs on; left out, subagents resolve their models from omp's roles as before. A value that is no tier stops the loop at startup naming the key and file. When `judge` is set it also answers the clash and question checks, in place of `pi/smol`. With both roles pinned, `judge` may be left out: no judge is asked for tiers, and those checks stay on `pi/smol`. A set `judge` also answers [intake](#how-a-loop-works)'s questions, so the loop starts the gateway and checks the judge at startup even with both roles pinned. `null` routes nothing. See [Models](#models). |
| `intake` | | `{ "defaultPriority": 2 }` | `defaultPriority` (an integer from 0 to 4, 0 highest): the priority intake gives an issue that has none when `route.judge` isn't set. Other keys, or a value outside 0–4, stop the loop at startup naming them. |
| `ask` | | `{ "timeoutSeconds": 600 }` | How long a session's question to you (omp's `ask`) waits for your answer, in whole seconds, before the session puts it on the issue with `needs-human` and finishes. `0` skips the ask: straight to `needs-human`. The loop passes it to each session's omp as `ask.timeout` (a `--config` overlay, `.git/roundhouse/omp-ask.yml`) and as `ROUNDHOUSE_ASK_TIMEOUT`. Other keys, or a value that isn't a whole number 0 or more, stop the loop at startup naming them. See [Questions](#how-a-loop-works). |
| `checks` | | `{ "concurrent": 1, "scope": "repo" }` | How many checks `roundhouse verify` runs at once (`concurrent`, a positive integer) and over what (`scope`): `"repo"` shares the slots among this repo's checks, `"machine"` among every repo on this machine whose `checks` says `machine`. Read from `main`'s committed copy. See [A fixed number of checks at a time](#how-a-loop-works). |

### User config

Settings that belong to you rather than the repo go in `$XDG_CONFIG_HOME/roundhouse/config.json`, or `~/.config/roundhouse/config.json` when `XDG_CONFIG_HOME` isn't set. Every project inherits it; without the file nothing changes.

- It takes `model`, `route`, `budget`, `limits`, `notify` and `push`. Any other key, such as `check`, `worktrees`, `shared`, `caches`, `busy`, `lock`, `intake`, `ask` or `checks`, which describe one repo, stops the loop at startup, naming the key and the file.
- A project's `.roundhouse.json` wins key by key. `limits`, `budget` and `model` (when both are objects) merge one level, the project's entries winning. `route` merges `tiers` and `roles` (when both are objects) entry by entry; the project's `judge` and `subagents` replace the user's.
- A project's `null` turns a user setting off, back to the default above: `"route": null` routes nothing in that project.
- The loop validates the merged result; each error names the file the bad value came from (`<project file> merged over <user file>` for a merged object).
- `roundhouse status --json` shows the effective config as `config.effective` and where each top-level key came from as `config.sources`: `user`, `project` (a key both files set, merged or not) or `default`. `roundhouse init` writes only project keys.

## Models

The loop resolves each role's model in order; the first match wins.

| Role | Order |
|---|---|
| generator, evaluator | `--generator-model` / `--evaluator-model` > `--model` > pinned tier (`route.roles`) > routed tier > `model.generator` / `model.evaluator` > `model.default` or a `model` string > omp's default |
| judge (clash and question checks) | `route.judge` when it is set; otherwise `--judge-model` > `model.judge` > `pi/smol` |

The block's Start uses `.roundhouse.json`; the flags apply only to `roundhouse run`. At startup the loop sends one test prompt to each selected model and refuses to start if one fails. The error appears in the block.

With `route` set, each launch of a role no flag pins and `route.roles` leaves `auto` asks the judge one question about the issue (its role, title, body, labels, priority, how many evaluations sent it back, and for an evaluator `git diff --stat main...<branch>`): is it `light` (mechanical, the fix given, one file), `standard` (an ordinary feature or bug fix) or `heavy` (cause or design open, spans subsystems)? Each evaluation that sent the issue back raises the answer one tier, up to `heavy`, and the session runs that tier's selector. Judgments go through one `omp auth-gateway stdio` child the loop keeps for its life, so omp resolves `route.judge` (any selector it serves a judge model for: `typesafe/…`, `openrouter/…`, `@judge`, a comma list) and holds the credentials; roundhouse never reads a key. That needs omp 18.18.8 or newer: at startup the loop refuses to start, naming that version, when omp's gateway lists no judge models. It also sends the judge one tiny judgment and probes every tier's selector, and refuses to start if either fails. A judgment that fails later (an error status, no answer within 30 s, an answer out of shape, a gateway that exited, which the loop starts again after a backoff of 1 s doubling to 60 s) launches that session on the role's model from the order above without the tier, and the feed warns once until a judgment succeeds again. `status`, `history` and `log.jsonl` show a routed session's tier and the judge's probability (`tier heavy 0.99`); a pinned one shows its tier alone (`tier heavy`). `--dry-run` makes no model calls, so it lists the tiers as not checked.

`route.subagents` names the tier every subagent runs on. The loop passes that tier's selector to each session's omp as `ROUNDHOUSE_SUBAGENT_MODEL` (only when `subagents` is set; no key, no variable), probes it at startup with the other selectors, and `omp/one-shot.js` returns it from omp's `before_subagent_spawn` hook with a note (`roundhouse route.subagents`) that omp's task UI shows as the routing reason. It applies to a session of either role, even one a flag pins to a model.

The clash check (would two generators edit the same files?) and the question check (is an agent's `needs-human` question one it may decide itself?) ask yes/no questions. With `route.judge` set they go to that judge as one SystemOne request of `noul` questions, whose answers are each question's probability of yes, and `--judge-model` and `model.judge` are not used; without it the judge model above answers them through `omp -p`. Either way a call that fails (an HTTP error or `omp` failure, a timeout, an answer missing a question or outside 0 to 1) leaves the decision to plain rules, and the feed warns once until a call succeeds again.

## Budget

`budget` limits are admission and drain controls, not a spending cap. Costs are omp's own figures for each session (subagents included), in USD; nothing calls a provider's billing.

- **Issue.** Before launching a session on an issue, the loop adds up the cost of that issue's finished sessions (every generator and evaluator attempt). At `budget.issue` or over, the issue isn't launched again and gets `needs-human`. A session already running on it keeps running and can spend past the limit.
- **Run.** A run starts when the loop starts; a self-restart onto new code is the same run, a new Start is a new one. Each time a session finishes, the loop adds up the sessions that finished in this run. At `budget.run` or over, the loop drains: it starts nothing new, and the running sessions finish and can spend past the limit. Nothing is ever killed for its cost.

`roundhouse status` (and `--json`'s `budget`) and the block show both totals:

- **completed**: finished sessions' cost, which is what the limits count.
- **active**: running and blocked sessions' cost so far. A session moves from active to completed once, when it finishes. A running session reports its own running cost (its omp extension keeps it in the session's state file, subagents included), so status and the block never re-read its transcripts; a session without one (an older loop's) is measured from its transcripts. A finished session is always measured from its transcripts when it is logged.
- **left**: the limit minus both, `at most` when some cost is unknown. A cost omp hasn't reported reads `unknown`, never `$0.00`; a limit you haven't set reads `no … limit configured` in `roundhouse status`, and the block leaves it out (no Issue limit row, only the spend on Run budget).

## Command line

The block covers day-to-day use. These commands are for scripts, other terminals and running without Tern's UI.

| Command | Does |
|---|---|
| `roundhouse status [--json \| --watch]` | Read-only report: active and pending sessions, main's check, publications whose push failed or never finished (with the retry command), recent outcomes with their push outcome and costs, the [budget](#budget) of the running run and of each issue listed, plus what a running loop shows now. |
| `roundhouse history [--limit N] [--json]` | Finished sessions, newest first, with their handoffs, push outcomes (`publish`), models and costs. |
| `roundhouse doctor [--json]` | Read-only report on whether this repo is ready for the loop and what needs you, failures first, each with one manual next step: tools on PATH, `.roundhouse.json` validity, main's committed check against your working copy, each role's model selector and where it comes from, the kata binding, the prompt and kata links (or the project's prompt override), main's push remote, the lock file, the loop, run records (a blocked run with the steps that clear it) and corrupt state. What it can't know is reported as unknown: omp's default model, credentials and push access, the Tern plugin's installed copy. It changes nothing and never runs the check, the lock, omp, tern or the network; its only outside call is `kata projects show`. Exits 1 when something needs fixing. |
| `roundhouse waiting` | JSON list of the issues waiting on you, each with its latest question. |
| `roundhouse reply <id> [-m <text>]` | Reply to a `needs-human` issue (reads stdin without `-m`) and put it back in the queue. |
| `roundhouse --pause` / `--resume` | Pause or resume the running loop. |
| `roundhouse --slots N` | Change the running loop's slot count without a restart. More slots launch work at once; fewer stop nothing: running sessions finish and nothing new starts, hand-offs included, until it is under N. A self-restart keeps the count; a new `run` uses its own `--slots`. |
| `roundhouse --stop [--now]` | Drain the running loop, or with `--now` exit at once and leave sessions running. Either one stops a main check in progress. |
| `roundhouse --dry-run [--slots N] [--json]` | What the loop would launch now with N slots (default: the running loop's own count, else 8), and why each other open issue is skipped. Counts pending replies as cleared and a paused running loop as launching nothing; with no loop running, counts leftover run records as the next loop's startup recovery will leave them. Changes nothing. |
| `roundhouse init [--check <cmd>] [--project <name>] [--worktrees <path>]` | Set up the current repo (what the block's Set up runs). |
| `roundhouse run --session <name> [--slots N] [--model …]` | Run a loop headless, for CI or another supervisor. Sessions open in Tern session `<name>`; events go to `.git/roundhouse/feed.jsonl`. |
| `roundhouse next [--claim]` | The role and issue the next session would take, optionally claiming it. Issues intake hasn't marked yet are skipped. |
| `roundhouse merge <branch> --verified <sha>` | The evaluator's publish step. Prints `PUSHED: <sha>`, `UNPUSHED: <sha>` with the error and retry command, or that `push` is `false`. A `<sha>` main already contains prints `Already published` and exits 0 without a check. |
| `roundhouse verify [--fresh] [--main] [--for <label>] [--timeout <seconds>]` | Reuse a clean commit's recorded check pass, or run the committed check once, holding a verification slot (see `checks`) for just that run. It takes no other command. `--fresh` forces a run; `--main` runs the check committed on `main` (as `roundhouse merge` does). Exits with the check's status, 2 when given a command, or 75 when waiting timed out. `--for` names it to the others (default: the session's issue). |

`tower`, `supervise` and `project` print JSON for the plugin and aren't meant to be run by hand.

## Project files

`init` links the following, and keeps the omp links out of git with `.git/info/exclude`:

- **Session prompt.** `prompts/roundhouse-next.md` is linked as the user-level omp prompt `~/.omp/agent/prompts/roundhouse-next.md`. A project that needs different roles can keep its own `.omp/commands/roundhouse-next.md`, which takes precedence.
- **kata contract.** `omp/kata.js` is linked as the project's `.omp/extensions/kata.js` and into every worktree. Don't also install it user-level, or the contract is added twice.
- **Board lanes.** `init` adds tern-kata board lanes for `needs-human`, `generating`, `evaluating`, `needs-review` and `needs-work`, leaving existing mappings alone.

The loop's state lives in `.git/roundhouse/`:

- `feed.jsonl`: the event feed the block shows
- `log.jsonl`: one line per finished session, with its handoff, model, cost and omp session id
- `published/<sha>.json`: each publication's push outcome, per commit
- `verify/results/<sha>.json`: signed observed check outcomes shared by worktrees; `verify/key` signs them
- run records, counters and main-check results

Sessions run with `ROUNDHOUSE_SESSION=<issue>-<run>` set.

If a loop stops partway through claiming an issue, it blocks that run instead of guessing what happened. To clear it, follow the steps the block shows when you select the run (`roundhouse status` and `roundhouse doctor` print them too).

## Development

```sh
roundhouse verify
```

A full check runs `test/tern-plugin.test.js` (a real Tern) in a `bun test` process of its own, beside one `bun test --parallel=N` of every other file: N workers, half the cores up to 4, each file in one. Either failing fails the check. `ROUNDHOUSE_TEST_PARALLEL=N` sets N; `ROUNDHOUSE_TEST_PARALLEL=1 bun test/check.js` runs every file serially in one `bun test`, as before. Arguments pass through to a single `bun test --no-orphans --timeout 60000`, so `bun test/check.js test/cli.test.js` checks one file under the same guard.

The check takes no lock of its own: `roundhouse verify` queues it behind this repo's other checks, so run the full check that way; one file with `bun test/check.js test/cli.test.js` doesn't queue. Signals reach every runner. Bun's `--no-orphans` guard makes sure an early exit (including `--bail`) cannot leave temporary Tern or CLI processes running. Every git the tests start runs with `core.fsmonitor=false`, so no `git fsmonitor--daemon` outlives a test's temp repo.

Tests that show something didn't happen wait on a positive signal, not a fixed sleep: `fx.rounds(name, n)` waits for n of the loop's rounds (an admission, a status read, a pause, window or restart check; the loop logs them to `$ROUNDHOUSE_ROUNDS`), and the plugin test's `polls(n)` for n of the host half's polls (each rewrites `tower.json` in the plugin's data dir).

Test waits are harness deadlines, not latency contracts: `patient()` in `test/loop-fixture.js` gives each 3x what it names, times `slack()`, the machine's 1-minute load per core; a test's own timeout (`backstop()`) is 4x what it names. The block's update bounds (5 s for a change, 2 s for a newly opened block) are contracts: they stretch by `slack()` alone. `roundhouse tower`'s own deadlines on each repo's reads (2 s for git, 3 s for `status --json`) are multiplied by `ROUNDHOUSE_DEADLINE_SCALE`, which `test/tower.test.js` sets to 10: it checks what the tower shows, and a parallel check can make a healthy read late. `ROUNDHOUSE_NOW` (ms) pins the clock `roundhouse tower` draws ages against, so a test's expected ages hold however long it ran.

CLI integration tests reuse `test/loop-fixture.js`'s `cli` helper for completed commands and `spawn` for live processes. The loop's decisions are tested in-process (`test/loop.test.js`, through `test/loop-harness.js`: `startLoop` with the fixture's fake commands answered in-process and a fake clock); `test/cli.test.js` keeps the process contracts. Tern tests share scoped tree selectors; add assertions without copying subprocess or tree-walking plumbing.

See [AGENTS.md](AGENTS.md) for how to exercise changes without touching a real loop, including a throwaway Tern instance for the plugin.
