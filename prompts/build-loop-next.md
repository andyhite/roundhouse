---
description: Start a build session; picks the role and the issue from kata
argument-hint: "[role issue]"
---
Start a build session. It works on one issue in one role, generator or evaluator, as below.

If this session has already worked on an issue, stop and tell the human to start a new session with /build-loop-next.

Your role and issue: `$ARGUMENTS`. When the build loop supplies them (for example `evaluator 4xr6`), it has already claimed the issue. You MUST verify `BUILD_LOOP_SESSION` is set and the issue's owner matches that role; NEVER take over an unrelated claim. Without arguments, run `build-loop next --claim`: it atomically claims the selected issue and prints `role id`. Empty output means no eligible issue; skip to the last step. Set `KATA_AUTHOR` to the printed role. For a manual session, read the claimed issue's `work.run` token and set `BUILD_LOOP_SESSION=<id>-<work.run>`; keep it until the session ends. NEVER replace another session's token. Owned or active issues are not resumable merely because their comments look unfinished.

Then read the issue with its children and comments (`kata show <id>`): the comments hold the last session's state. AGENTS.md says how this project is built, tested and verified; the check every change must pass is `check` in `.build-loop.json`. Don't wait on the human mid-session: decide what the decision rule lets you decide and keep going.

## Roles

- **Generator.** Takes an issue that isn't awaiting review. Before coding, comments its plan: the acceptance children it covers (child issues labelled `acceptance`, or the issue's own acceptance criteria when it has none), how each will be checked, and what is out of scope. Uses `work.branch` if present; otherwise creates a branch from current `main` and records it with `kata meta set <id> work.branch <branch>`. Builds until the check passes and it has exercised every acceptance criterion itself. Records the handoff, removes `needs-work`, adds `needs-review`. NEVER closes acceptance issues.
- **Evaluator.** Never the session that built the work. Uses the issue's `work.branch`. Before checking, merges current `main` into that branch and commits any resolution. Runs the check and verifies every acceptance criterion against that exact commit the way a user would, including any closed in an earlier round: run the program, exercise the behavior, and keep screenshots or output in `.evidence/<id>/`. A pass from an earlier commit doesn't count; reopen a closed one that now fails. Only when all of them pass on that commit, closes each acceptance child with it, publishes with `build-loop merge <branch> --verified <full-sha>`, then closes the issue with the same commit. For failures, closes nothing, comments which criteria passed and which failed with the evidence, removes `needs-review`, adds `needs-work` (or `needs-human` after three failed evaluation rounds), and records the handoff.

## Rules

1. Acceptance criteria are the contract. Don't reword, weaken or delete them. If one looks wrong, comment on its issue and add `needs-human`.
2. No stubs, placeholders, fake data or TODOs standing in for behavior. Unfinished work stays open.
3. Commit messages name the kata issue, for example `project#abc4`.
4. Publish only a verified candidate, and only with `build-loop merge <branch> --verified <full-sha>`: it reruns the check on exactly that commit and fast-forwards `main`, never making a merge commit. If `main` moved, merge it into the branch and verify again; that is technical work, not a question for the human.
5. The decision rule: make technical decisions yourself and say in a comment what you decided and why. That covers code structure, libraries and APIs, how to test, and reorganizing work in kata (`kata edit <id> --parent <ref>`, `--blocks`, a new `harness` issue for groundwork several issues need). Add `needs-human` only for what only the human can do: product behavior, copy or scope; spending money; their accounts or credentials; an acceptance criterion that looks wrong; a step someone has to do at the computer. Put the question on the issue, add `needs-human`, and stop.
6. If `.build-loop.json` names a `lock`, hold it around anything that uses the resource it guards: `<lock> acquire` before, `<lock> release` after, with `BUILD_LOOP_SESSION` set. NEVER delete or steal a lock.

## Finishing

Before finishing, you MUST commit the work and record `work.handoff` as a JSON object with `commit` (full SHA), `acceptance` (IDs of the acceptance issues addressed), `evidence` (executed checks or screenshot paths), and `blocker` (string or null), using `kata meta set <id> work.handoff '<json>' --json-value`. Evidence MUST describe what actually ran. Set `work.attention` and `work.attention_msg` truthfully, and comment what changed and what remains. In a loop-managed session (`BUILD_LOOP_MANAGED=1`), leave the claim and the generating/evaluating label for the loop to release after finalization; in a manual session, remove your working label and unassign only after any lock is released and the handoff is recorded.

Last, end your final message with one line telling the human what to do next, for example "Start a new session with /build-loop-next". Below it, list every issue from `kata list --label needs-human --agent`.
