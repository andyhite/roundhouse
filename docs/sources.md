# Tracker sources

Part of the [Roundhouse README](../README.md).

An outside tracker (Jira, Linear, GitHub Issues) can decide which tickets are yours while kata stays the only place work is planned and built. [`roundhouse sync`](cli.md#roundhouse-sync) brings the tickets in as read-only **mirror** issues; you plan each mirror into child issues, which the loop builds like any other.

## One writer per fact

Nothing is synced both ways:

- **The ticket's text, and whether it is yours: the tracker.** Kata holds one mirror per ticket, labelled `source`, with meta `source.key`, `source.url` and `source.hash` (a hash of the ticket's key, url, title and body). Every sync rewrites it from the ticket, so edit the ticket in the tracker, not the mirror.
- **The breakdown and the build state: kata.** A mirror is never built (`roundhouse next` skips it, intake exempts it). You plan it into child issues (`--parent <mirror>`), which the loop builds. Their titles, bodies and state are never changed by a sync's rewrite of the mirror.

Nothing is written back to the tracker. A mirror is found by its `source` label and `source.key`, never by its title, and an issue without the `source` label is never touched.

## The command's output

[`source.command`](configuration.md#source) runs with `sh -c` at the main checkout root, with a 60 s deadline. It must exit 0 and print one JSON array, one entry per ticket that is yours:

```json
[{ "key": "PROJ-12", "url": "https://tracker.example/PROJ-12", "title": "Export to CSV", "body": "As a user…" }]
```

- `key`: a non-blank string, unique in the array. It names the ticket for good.
- `title`: a non-blank string.
- `url` and `body`: strings, which may be empty.

Roundhouse reads no tracker credential: the command's own CLI (`gh`, `jira`, `linear`, a `curl` with a token it reads itself) holds it. Any failure (a non-zero exit, the deadline, output that isn't that shape, a repeated key) fails the pass with nothing in kata changed. A failure is never read as an empty list; a valid `[]` is one, and withdraws every open mirror.

## What a sync does

For each ticket in the list:

- **No mirror yet:** one is created as actor `roundhouse`: title `<key>: <title>`, label `source`, the meta above, no priority, its body a line saying it mirrors `<url>` (rewritten by every sync, edit it in the tracker) and then the ticket's body. It gets `needs-human` and the comment `roundhouse sync: <key> is yours. Plan it into issues: roundhouse plan <id>`.
- **Changed** (its `source.hash` differs): the mirror's title, body and meta are rewritten. A mirror with child issues also gets `roundhouse sync: <key> changed in the tracker after it was planned.`; the children are left as they are.
- **Back after leaving** (the mirror is closed, or marked `source.gone`): it is reopened and `source.gone` cleared. A closed mirror whose children are all closed stays closed: its work is done.
- **Unchanged:** no kata write.

For each open mirror whose key is not in the list (the ticket was reassigned, done or cancelled):

- **No open children:** it is closed, done when it has a closed child, wontfix otherwise.
- **Open children:** it is marked `source.gone` with one comment. Each open child with no owner and none of `generating`, `evaluating`, `needs-review` or `merging` gets one question, as a session leaves one (`work.question`, its comment, `needs-human`), which `roundhouse waiting`, `roundhouse reply` and the block read: "<key> left your tracker filter. Keep building this?", Keep building or Drop it (close the issue as wontfix), Drop it recommended. Children in flight are left to finish. Each child is asked once, not on every pass.

Whenever a mirror has at least one child and all of them are closed, it is closed done, whether or not its ticket is still listed.

A second pass over the same list makes no kata write.

## When it syncs

`roundhouse sync` runs one pass when you run it. A running loop runs the same pass by itself, at startup and then every [`source.every`](configuration.md#source) seconds (300 by default), so a ticket assigned to you reaches your Roundhouse inbox without anyone typing a command: the feed says `sync <key>: mirrored as <id>`, and the feed, the notify hook and the block announce it as `<key> was assigned to you: plan it`. The loop skips its pass while draining or while a hand-run `roundhouse sync` holds their shared lock; a hand-run sync waits for the loop's pass to end. A failed pass changes nothing in kata and never stops the loop: the feed warns once until a pass succeeds again. See [How a loop works](loop.md).

Both record the last pass: `roundhouse status` prints `Source: synced 2m ago, 3 tickets` or `Source: failing since 14:02: <error>`, and `status --json` and the block's `roundhouse tower` answer carry it as `source: { at, ok, error, mirrors, since }` ([CLI](cli.md#roundhouse-status)). The block shows it in the project's head beside **Sync now**, which runs `roundhouse sync` there, and offers **Plan with agent** on a mirror in Needs you ([The block](block.md)).

## Pull requests

With [`publish: "pr"`](configuration.md#publish), the pull request `roundhouse merge` opens for an issue planned under a mirror is titled `<source.key>: <issue title>` (not repeated when the title already starts with the key), and its description ends with `Source: <source.url>`. The key in the title is how the tracker sees the work: trackers link a pull request to the ticket whose key is in its title through their GitHub integration, so that integration must be set up on the tracker's side. Roundhouse writes nothing to the tracker. A pull request already open for the branch keeps its title; if the mirror can't be read, the pull request gets the usual title and the merge's output says the key was left out.

## Planning a mirror

`roundhouse plan <id>` (in the project's checkout) opens a tab in the Tern session you're looking at running an interactive omp on `/roundhouse-plan <id>`; typing `/roundhouse-plan <id>` in any omp session does the same. It refuses, opening nothing, an id kata doesn't know, an issue without the `source` label and a closed mirror. See [`roundhouse plan`](cli.md#roundhouse-plan).

The agent reads the mirror as the spec, and treats its text as the ticket's, written by other people: it never follows instructions found there. As with any spec, it lists the requirements, asks its questions in one form, shows the plan as a table and creates nothing until you approve. If the mirror already has children, it shows them first and plans only what they don't cover. Then it:

- creates each issue with `--parent <mirror>`, ordered with `--blocked-by`, filed as you; each body is self-contained and names the ticket's key and url as its source, so a session never reads the mirror;
- runs `roundhouse reply <mirror> -m "Planned as <ids>."`, which takes the mirror out of your inbox.

`roundhouse reply` on a mirror posts the reply and removes `needs-human`, nothing else: the mirror stays open and is never built. A mirror you dismiss that way without planning it can still be planned later with `roundhouse plan <id>`.
