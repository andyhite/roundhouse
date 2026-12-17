# Tasks

Part of the [Roundhouse README](../README.md).

A task is a command the running loop runs for a project on a schedule, or an issue it files for an agent: a nightly report, a cleanup, a version bump, a release tag, a release's notes. You set it in `.roundhouse/config.json`'s [`tasks`](configuration.md#tasks):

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

By default `if` and `command` run in the task's own worktree (`<worktrees>/.task-<name>`), a clean checkout detached at `main`'s sha, never in the main checkout. They get `ROUNDHOUSE_TASK` (the name) and `ROUNDHOUSE_MAIN_SHA` (that sha).

A headless command may not change that tree. If it exits 0 but left changed, new or deleted files, or moved HEAD (a commit), the run fails. The failure names the task and what changed, and the worktree is reset to `main`. Nothing of it reaches `main`.

The reason: only checked work reaches `main`. Sessions land through `roundhouse merge` after an evaluator verified the branch with the project's check. A headless task's commit would land on `main` with nobody checking it. A task that needs to commit takes `"worktree": true` (below).

What a command does outside the tree is its own business: a tag or other ref it makes, a push of a tag, a file it writes elsewhere, an API it calls.

## Worktree tasks: commit on a branch

With `"worktree": true`, `if` and `command` run in a fresh worktree of their own (`<worktrees>/.task-<name>`, made as a session's is, by [`clone`](configuration.md#roundhousejson) and with the [`shared`](configuration.md#roundhousejson) paths linked) on a new branch `roundhouse/task-<name>` from `main`. The command may commit there. Once it exits 0:

- **No new commits and a clean tree:** the run passes and nothing is published. The worktree and branch are removed, and no check runs.
- **Uncommitted changes or untracked files:** the run fails, naming the task and the files: a task must commit what it means to keep. Nothing is published.
- **Commits that change `AGENTS.md`, `.roundhouse/config.json` or `.omp`:** refused, as a session's branch is: the run fails saying so, and nothing is published. A human changes those on `main`.
- **Other new commits:** published as [`roundhouse merge`](cli.md#roundhouse-merge) publishes, with no evaluator session. Under `publish` `"merge"` the full check runs on the branch's head under the publish lock, then `main` fast-forwards and is pushed as [`push`](configuration.md#roundhousejson) says. Under `"merge-request"` a pull request titled `Task <name>` is opened, as for a session's branch (with auto-merge only when `autoMerge` is true, else it waits for a person to merge it), and CI is the check. A worktree task uses the project's defaults.

A failed check, or a `main` that moved so the branch can't fast-forward, fails the run saying which; `main` is untouched. A failed run's worktree and branch are kept so you can read them, until the task's next run starts: that run removes them and starts again from the new `main`. [`roundhouse cleanup`](cli.md#roundhouse-cleanup) and `doctor` treat a task's worktree and branch as they treat a closed issue's.

A landing from a task is in the feed (`✓ task <name> passed: landed <sha> on main`), in `roundhouse history` and `log.jsonl` (role `task`, id `task:<name>`), and counts as a landing: the loop checks `main` at it.

## Example: releases

Roundhouse builds no release step in. Two tasks make one from the conventional commits a session writes.

```json
{
  "tasks": {
    "bump-version": { "at": "02:00", "worktree": true, "command": "scripts/bump-version" },
    "tag-release": { "every": 3600, "if": "scripts/release-due", "command": "scripts/tag-release" }
  }
}
```

`bump-version` asks a conventional-commits tool for the next version from the commits since the last tag, writes it, and commits. With [git-cliff](https://git-cliff.org):

```sh
#!/bin/sh
# scripts/bump-version: in the task's worktree, on roundhouse/task-bump-version
set -e
next=$(git cliff --bumped-version)          # e.g. v1.4.0
[ "v$(cat VERSION)" = "$next" ] && exit 0   # nothing to release: commit nothing, the run passes
echo "${next#v}" > VERSION
git commit -qam "chore(release): $next"
```

A Node project can use [commit-and-tag-version](https://github.com/absolute-version/commit-and-tag-version) instead: `npx commit-and-tag-version --skip.tag` bumps `package.json`, writes `CHANGELOG.md` and commits, without tagging. The commit then lands through the check like any other.

`tag-release` is headless: it tags `main` when `VERSION` names a tag that doesn't exist yet, and pushes the tag. A tag is a ref, not a change to the tree, so a headless task may make it.

```sh
#!/bin/sh
# scripts/release-due: exit 0 when main's version has no tag yet
! git rev-parse -q --verify "refs/tags/v$(cat VERSION)" >/dev/null
```

```sh
#!/bin/sh
# scripts/tag-release: tag main's sha (the task's worktree is a checkout of it) and push the tag
set -e
v="v$(cat VERSION)"
git tag -a "$v" -m "$v" && git push origin "$v"
```

The tag is a second task because the bump isn't on `main` until its check passes: `bump-version` ends with its commit checked and landed, or failed and kept off `main` (with `"merge-request"`, still waiting on its pull request). Tagging inside it would tag a commit that may never reach `main`. `tag-release` reads `main` itself, so it tags only a version that landed.

## When a task fails

A failed run of a command task files an issue for an agent to find the cause: a non-zero exit, a timeout, a headless command that changed its tree, a `worktree` task that left uncommitted changes, committed a guarded file, failed its check or couldn't be fast-forwarded onto `main`. It is filed as `roundhouse`, titled `Task <name> failed: <reason in a few words>`, labelled `bug`, with the metadata `task.failure` set to the task's name, whether the loop or `roundhouse task run` ran it.

- **The body** holds what a session needs without the loop's state: the task's config as written (a missing `timeout` shown at its default), where it ran (headless, or on its branch and worktree, kept until the task's next run), `main`'s sha, when it started and how long it took, the exit code or reason, and the output's last 100 lines. It asks for the cause to be found and, when it is in the repo, fixed; when it isn't (a credential, a remote, the task's own `command`, which lives in the guarded `.roundhouse/config.json`), for the issue to be handed to a person with what was found and the exact change or action proposed.
- **While it is open**, a further failure of the task comments on it with that run's reason, exit and output tail instead of filing another, and the next run that passes comments once that the task passed again, with when. The loop doesn't close it: that is for the session or you. Once it is closed, the next failure files a new one.
- **Nothing is filed** for a skipped run (`if` exiting non-zero), for a failed `issue` task (its failed `kata create` is the failed run), or for a run the loop's own stop cut off.
- Where kata can't be reached the run is still recorded as failed and says so in its output; the next failure tries again.

## What you see

- The feed: `task <name>: started`, then `✓ task <name> passed`, `task <name>: skipped (its if exited 1)`, or `task <name> failed: <reason>`. A failure is also an alert and goes to [`notify`](configuration.md#roundhousejson), and files or comments on its [issue](#when-a-task-fails).
- `roundhouse status`: one `Tasks:` line per task, with its last run and when it's next due. `--json` has them as `tasks` ([CLI](cli.md#roundhouse-status)).
- Each task's last run is kept in `<state dir>/tasks/<name>.json` (`<state dir>` is the project's state dir, `$XDG_STATE_HOME/roundhouse/projects/<uuid>/`; `roundhouse state-dir` prints it): when it started and ended, `ok`, the exit code or reason, and the output's last lines ([Files](files.md)).
- The block's [settings](block.md#settings), on the project's page: a Tasks section with a group per task, each with its last run, next due and **Run now**, and **Add task**. `roundhouse config` edits a task a leaf at a time (`tasks.<name>.at`), a new one kept as a draft until it has a trigger and an action ([CLI](cli.md#roundhouse-config)).

## Running one now

`roundhouse task run <name>` runs a task now, by the same rules, with or without a loop running. `--force` skips its `if`. It prints the output and exits 0 on a pass or skip, 1 on a failure, 2 for an unknown task. The run is recorded like a scheduled one, so the next scheduled run counts from it ([CLI](cli.md#roundhouse-task)).
