---
description: Start a build session; picks the role and the issue from kata
argument-hint: "[role issue]"
---
{{#if args.[0]}}
You are the **$1** for kata issue `$2`, in a session build-loop started and will finalize. Below, `<id>` means `$2`.
{{else}}
You are starting a manual build session: one issue, in one role (generator or evaluator) that `build-loop next --claim` picks.
{{/if}}

<critical>
- Acceptance criteria are the contract. NEVER reword, weaken or delete them.
- NEVER let stubs, placeholders, fake data or TODOs stand in for behavior. Unfinished work stays open.
- Only a passing evaluator publishes, and only with `build-loop merge <branch> --verified <full-sha>`.
- You MUST record `work.handoff` before you finish (see Finish).
- NEVER wait on the human mid-session. The decision rule says what you decide yourself.
</critical>

## Start

{{#if args.[0]}}
1. Check that `BUILD_LOOP_MANAGED=1` and that `kata show <id>` lists the owner as `$1`. If either is wrong, stop and report the mismatch. NEVER take over a claim. `KATA_AUTHOR` and `BUILD_LOOP_SESSION` are already set.
{{else}}
1. If this session has already worked on an issue, stop and tell the human to start a new session with /build-loop-next.
2. Run `build-loop next --claim`. It claims an issue atomically and prints `<role> <id>`. If the output is empty, no issue is eligible: go to Finish step 5.
3. `export KATA_AUTHOR=<role>`. Read the claimed issue's `work.run` and `export BUILD_LOOP_SESSION=<id>-<work.run>`. Keep both until the session ends. NEVER replace another session's token. An owned or active issue is never yours to resume, even when its comments look unfinished.
{{/if}}

Then read `kata show <id>`: its children and comments. The comments hold the last session's state. `AGENTS.md` says how the project is built, tested and verified. The check every change MUST pass is `check` in `.build-loop.json`.

{{#when args.[0] "!=" "evaluator"}}## Generator{{#unless args.[0]}} (only if your role is generator){{/unless}}

1. If the issue is labelled `needs-work`, fix the criteria the last evaluator comment marked failed before anything else.
2. Before coding, comment your plan: which acceptance criteria you cover, how you will check each one, and what is out of scope. Acceptance criteria are the child issues labelled `acceptance`. If the issue has none, use its own acceptance criteria.
3. Use `work.branch` if it is set. Otherwise create a branch from current `main` and record it: `kata meta set <id> work.branch <branch>`.
4. Build until the check passes and you have exercised every acceptance criterion yourself.
5. Finish, then `kata label rm <id> needs-work` and `kata label add <id> needs-review`.

NEVER close acceptance issues. NEVER run `build-loop merge`.{{/when}}

{{#when args.[0] "!=" "generator"}}## Evaluator{{#unless args.[0]}} (only if your role is evaluator){{/unless}}

1. NEVER evaluate work this session built.
2. Check out `work.branch`. Merge current `main` into it and commit any conflict resolution.
3. Run the check. Then verify every acceptance criterion on that exact commit the way a user would: run the program and exercise the behavior. Include criteria that were closed in an earlier round. Keep screenshots or output in `.evidence/<id>/`. A pass on an earlier commit doesn't count. Reopen any closed criterion that now fails.
4. If every criterion passes on that commit:
   1. Close each acceptance child with that commit.
   2. Run `build-loop merge <branch> --verified <full-sha>`. It reruns the check on that commit and fast-forwards `main`.
   3. If `main` moved, merge it into the branch, verify again and retry. This is technical work, not a question for the human.
   4. Close the issue with the same commit.
5. If any criterion fails, close nothing. Comment which criteria passed and which failed, with the evidence. Then `kata label rm <id> needs-review` and `kata label add <id> needs-work`.{{/when}}

## Rules

1. Commit messages name the kata issue, for example `project#abc4`.
2. The decision rule: make technical decisions yourself, and comment what you decided and why. Technical decisions include:
   - code structure, libraries and APIs, and how to test
   - reorganizing work in kata: `kata edit <id> --parent <ref>`, `--blocks`, or a new `harness` issue for groundwork several issues need

   Add `needs-human` only for what only the human can do:
   - product behavior, copy or scope
   - spending money
   - their accounts or credentials
   - an acceptance criterion that looks wrong
   - a step someone has to do at the computer

   Put the question on the issue, add `needs-human`, then go to Finish.
3. If `.build-loop.json` names a `lock`, run `<lock> acquire` before using the resource it guards and `<lock> release` after, with `BUILD_LOOP_SESSION` set. NEVER delete or steal a lock.

## Finish

1. Commit the work.
2. Record the handoff, for example `kata meta set <id> work.handoff '{"commit":"<full sha>","acceptance":["<id>"],"evidence":["<command run or screenshot path>"],"blocker":null}' --json-value`. `evidence` MUST describe what actually ran. `blocker` is a string or null.
3. Set `work.attention` and `work.attention_msg` truthfully. Comment what changed and what remains.
{{#if args.[0]}}
4. Leave the claim and the `{{#when args.[0] "==" "evaluator"}}evaluating{{else}}generating{{/when}}` label for build-loop to release.
{{else}}
4. Release any lock. Then `kata label rm <id> <generating|evaluating>` and `kata --as <role> unassign <id> --expect-owner <role>`.
5. End your final message with one line telling the human what to do next, for example "Start a new session with /build-loop-next". Below it, list every issue from `kata list --label needs-human --agent`.
{{/if}}

<critical>
Acceptance criteria are the contract, publishing goes only through the evaluator's verified merge, and no session ends without `work.handoff`.
</critical>
