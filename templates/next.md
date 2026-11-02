---
description: Start a Acme build session; picks the role and the issue from kata
---
Start a build session. It works on one issue in one role (AGENTS.md, Roles).

If this session has already worked on an issue, stop and tell Andy to start a new session with /next.

Your role and issue: `$ARGUMENTS`. When the build loop supplies them (for example `evaluator 4xr6`), it has already claimed the issue. You MUST verify `ACME_SESSION` is set and the issue's owner matches that role; NEVER take over an unrelated claim. Without arguments, run `scripts/next-issue --claim`: it atomically claims the selected issue and prints `role id`. Empty output means no eligible issue; skip to the last step. Set `KATA_AUTHOR` to the printed role. For a manual session, read the claimed issue's `work.run` token and set `ACME_SESSION=<id>-<work.run>`; keep it through the app walk and release. NEVER replace another session's token. Owned or active issues are not resumable merely because their comments look unfinished.

Then follow AGENTS.md from "Start of a build session". Don't wait on Andy mid-session. If an entry can't be done in this slice, or a decision you face is one AGENTS.md rule 10 lets you make, make it and keep going. Otherwise put the question on the issue, add `needs-human`, and stop.

Before finishing, you MUST commit the work and record `work.handoff` as a JSON object with `commit` (full SHA), `acceptance` (entry IDs addressed), `evidence` (executed checks or screenshot paths), and `blocker` (string or null), using `kata meta set <id> work.handoff '<json>' --json-value`. Evidence MUST describe what actually ran. Set `work.attention` and `work.attention_msg` truthfully. In a loop-managed session, leave the claim and generating/evaluating label for the loop to release after finalization; in a manual session, remove your working label and unassign only after the app lock is released and the handoff is recorded.

Last, end your final message with one line telling Andy what to do next, for example "Start a new session with /next" or "Read spike <id>'s result in ARCHITECTURE §11, then close it". Below it, list every issue from `kata list --label needs-human --agent`.
