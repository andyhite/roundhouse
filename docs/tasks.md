# Tasks

Part of the [Roundhouse README](../README.md).

A task is a command the running loop runs for a project on a schedule, or an issue it files for an agent: a nightly report, a cleanup, a release tag, a release's notes. You set it in `.roundhouse.json`'s [`tasks`](configuration.md#tasks):

```json
{
  "tasks": {
    "tag-release": { "every": 86400, "if": "scripts/release-due", "command": "scripts/tag-release" },
    "nightly-report": { "at": "03:00", "command": "scripts/report", "timeout": 120 }
  }
}
```

## An issue for an agent

Work that needs judgment each time (release notes, a dependency review) goes to an agent: give the task an `issue` action instead of a `command`:

```json
{
  "tasks": {
    "cut-release": {
      "at": "09:00",
      "if": "test \"$(git rev-list --count \"$(git describe --tags --abbrev=0)..HEAD\")\" -gt 0",
      "issue": {
        "title": "Cut a release",
        "body": "Tag main with the next version and write the release notes from the commits since the last tag.",
        "priority": 2,
        "labels": ["release"]
      }
    }
  }
}
```

- `title` is required; `body`, `priority` (0 to 4) and `labels` are optional. A missing `priority` is set by intake like any issue's. There is no templating: the text is filed as written. `timeout` and `worktree` are refused beside `issue`.
- When the task is due, and its `if` (when set) exits 0, the loop files the issue as `roundhouse` with the metadata `task.name` set to the task's name. Intake admits it and the loop works it like any other issue, so a generator builds it and an evaluator checks it. The example's `if` passes only when `main` has commits since the last tag.
- While an issue with that `task.name` is open, the task files no other: the occurrence is skipped, and the feed names the open issue (`task cut-release: skipped (7tr5 is still open)`). Once it is closed, the next occurrence files a new one.
- The run is recorded as a command's is: it passes when the issue was filed (the record and the feed's `✓ task <name> passed: filed <id>` name it), and a failed `kata create` is a failed run. `if` runs in the task's worktree as a command task's does, bound by the default 600 s.

## When a task runs

- `every` N: N seconds after its last run started. `at` "HH:MM": once a day, when the local clock passes that time.
- A task the loop has never seen is first due at its next `at`, or one `every` after the loop first saw it: adding a task doesn't run it at once (`roundhouse task run` does).
- When a loop starts, a task whose time passed while no loop ran runs once, however many runs it missed.
- A task never overlaps itself: a time that comes while its last run still runs is skipped. Tasks run beside admission and take no session slot.
- A draining loop starts none, and exits once the ones running end.
- `if`, when set, runs first: exit 0 runs this occurrence, any other exit skips it. A skip is not a failure.
- `timeout` (default 600 s) bounds `if` and the command each: past it, TERM to its process group, then KILL 10 s later.

## Headless: a task can't commit

`if` and `command` run in the task's own worktree (`<worktrees>/.task-<name>`), a clean checkout detached at `main`'s sha, never in the main checkout. They get `ROUNDHOUSE_TASK` (the name) and `ROUNDHOUSE_MAIN_SHA` (that sha).

A headless command may not change that tree. If it exits 0 but left changed, new or deleted files, or moved HEAD (a commit), the run fails. The failure names the task and what changed, and the worktree is reset to `main`. Nothing of it reaches `main`.

The reason: only checked work reaches `main`. Sessions land through `roundhouse merge` after an evaluator verified the branch with the project's check. A task's commit would land on `main` with nobody checking it. A task that needs to commit will need `"worktree": true`, which isn't available yet.

What a command does outside the tree is its own business: a tag or other ref it makes, a push of a tag, a file it writes elsewhere, an API it calls.

## What you see

- The feed: `task <name>: started`, then `✓ task <name> passed`, `task <name>: skipped (its if exited 1)`, or `task <name> failed: <reason>`. A failure is also an alert and goes to [`notify`](configuration.md#roundhousejson).
- `roundhouse status`: one `Tasks:` line per task, with its last run and when it's next due. `--json` has them as `tasks` ([CLI](cli.md#roundhouse-status)).
- Each task's last run is kept in `.git/roundhouse/tasks/<name>.json`: when it started and ended, `ok`, the exit code or reason, and the output's last lines ([Files](files.md)).

## Running one now

`roundhouse task run <name>` runs a task now, by the same rules, with or without a loop running. `--force` skips its `if`. It prints the output and exits 0 on a pass or skip, 1 on a failure, 2 for an unknown task. The run is recorded like a scheduled one, so the next scheduled run counts from it ([CLI](cli.md#roundhouse-task)).
