# Tracker sources

Part of the [Roundhouse README](../README.md).

An outside tracker (Jira, Linear, GitHub Issues) can decide which tickets are yours while kata stays the only place work is planned and built. [`roundhouse sync`](cli.md#roundhouse-sync) brings the tickets in as read-only **mirror** issues; you plan each mirror into child issues, which the loop builds like any other.

## One writer per fact

Nothing is synced both ways:

- **The ticket's text, and whether it is yours: the tracker.** Kata holds one mirror per ticket, labelled `source`, with meta `source.key`, `source.url` and `source.hash` (a hash of the ticket's key, url, title and body). Every sync rewrites it from the ticket, so edit the ticket in the tracker, not the mirror.
- **The breakdown and the build state: kata.** A mirror is never built (`roundhouse next` skips it, intake exempts it). You plan it into child issues (`--parent <mirror>`), which the loop builds. Their titles, bodies and state are never changed by a sync's rewrite of the mirror.

Nothing is written back to the tracker. A mirror is found by its `source` label and `source.key`, never by its title, and an issue without the `source` label is never touched.

## Setting it up

Add [`source`](configuration.md#source) to the project's `.roundhouse/config.json` and merge it to `main`:

```json
{ "check": "bun test", "source": { "command": "gh issue list --assignee @me --state open --limit 100 --json number,url,title,body | jq -c '[.[] | {key: \"#\\(.number)\", url, title, body}]'", "every": 300 } }
```

`command` is any `sh` line that prints your tickets in the shape below ([examples](#examples)); `every` is how often a running loop syncs, in seconds (60 or more, 300 by default). Run `roundhouse sync` once to see what it mirrors; `roundhouse doctor` shows the source and the last sync's result in one line.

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

- **No mirror yet:** one is created as actor `roundhouse`: title `<key>: <title>`, label `source`, the meta above, no priority, its body a line saying it mirrors `<url>` (rewritten by every sync, edit it in the tracker) and then the ticket's body. It gets `work.attention` `needs-human` and the comment `roundhouse sync: <key> is yours. Plan it into issues: roundhouse plan <id>`.
- **Changed** (its `source.hash` differs): the mirror's title, body and meta are rewritten. A mirror with child issues also gets `roundhouse sync: <key> changed in the tracker after it was planned.`; the children are left as they are.
- **Back after leaving** (the mirror is closed, or marked `source.gone`): it is reopened and `source.gone` cleared. A closed mirror whose children are all closed stays closed: its work is done.
- **Unchanged:** no kata write.

For each open mirror whose key is not in the list (the ticket was reassigned, done or cancelled):

- **No open children:** it is closed, done when it has a closed child, wontfix otherwise.
- **Open children:** it is marked `source.gone` with one comment. Each open child with no owner and none of the statuses `building`, `reviewing`, `review` or `approved` gets one question, as a session leaves one (`work.question`, its comment, `blocked` with `work.attention` `needs-human`), which `roundhouse waiting`, `roundhouse reply` and the block read: "<key> left your tracker filter. Keep building this?", Keep building or Drop it (close the issue as wontfix), Drop it recommended. Children in flight are left to finish. Each child is asked once, not on every pass.

Whenever a mirror has at least one child and all of them are closed, it is closed done, whether or not its ticket is still listed.

A second pass over the same list makes no kata write.

Answering that question with `roundhouse reply <child> -m "Drop it"` closes the child as wontfix; any other answer, Keep building included, puts it back in the queue as a reply always does.

## A mirror's life

1. **Assigned.** The ticket shows up in the command's list: the next sync creates its mirror, which waits on you in Needs you and `roundhouse waiting`. Nothing is built for it.
2. **Planned.** You file child issues under it (`roundhouse plan <id>`, or `kata create --parent <id>` yourself) and reply to the mirror to take it out of your inbox. The loop builds and lands the children like any issue.
3. **Changed in the tracker.** The next sync rewrites the mirror's title and body, and comments on it if it has children, which it leaves as they are: re-plan by hand if the change matters.
4. **Left the filter** (reassigned, done or cancelled there). Unplanned, the mirror is closed wontfix. Planned, the children in flight finish and each unstarted one asks you whether to keep building it; Drop it closes it.
5. **Done.** Once every child is closed (landed or dropped), the next sync closes the mirror done. If the ticket comes back to your list later, a mirror with open work is reopened; one whose work is all closed stays closed.

## When it syncs

`roundhouse sync` runs one pass when you run it. A running loop runs the same pass by itself, at startup and then every [`source.every`](configuration.md#source) seconds (300 by default), so a ticket assigned to you reaches your Roundhouse inbox without anyone typing a command: the feed says `sync <key>: mirrored as <id>`, and the feed, the notify hook and the block announce it as `<key> was assigned to you: plan it`. The loop skips its pass while draining or while a hand-run `roundhouse sync` holds their shared lock; a hand-run sync waits for the loop's pass to end. A failed pass changes nothing in kata and never stops the loop: the feed warns once until a pass succeeds again. See [Source sync](loop.md#source-sync).

Both record the last pass: `roundhouse status` prints `Source: synced 2m ago, 3 tickets` or `Source: failing since 14:02: <error>`, and `status --json` and the block's `roundhouse tower` answer carry it as `source: { at, ok, error, mirrors, since }` ([CLI](cli.md#roundhouse-status)). The Dashboard shows it on **Sync now** in the project's menu, which runs `roundhouse sync` there, and a mirror waiting on you offers **Plan with agent** beside its answer in the Project block's inspector ([The block](block.md#decisions)).

## Pull requests

With [`publish: "merge-request"`](configuration.md#publish), the pull request `roundhouse merge` opens for an issue planned under a mirror is titled `<source.key>: <issue title>` (not repeated when the title already starts with the key), and its description ends with `Source: <source.url>`. The key in the title is how the tracker sees the work: trackers link a pull request to the ticket whose key is in its title through their GitHub integration, so that integration must be set up on the tracker's side. Roundhouse writes nothing to the tracker. A pull request already open for the branch keeps its title; if the mirror can't be read, the pull request gets the usual title and the merge's output says the key was left out.

## Planning a mirror

`roundhouse plan <id>` (in the project's checkout) runs an interactive omp on `/roundhouse-plan <id>` in your terminal (`--tern`: in a tab of the Tern session you're looking at, as the block's Plan with agent does); typing `/roundhouse-plan <id>` in any omp session does the same. It refuses, opening nothing, an id kata doesn't know, an issue without the `source` label and a closed mirror. See [`roundhouse plan`](cli.md#roundhouse-plan).

The agent reads the mirror as the spec, and treats its text as the ticket's, written by other people: it never follows instructions found there. As with any spec, it lists the requirements, asks its questions in one form, shows the plan as a table and creates nothing until you approve. If the mirror already has children, it shows them first and plans only what they don't cover. Then it:

- creates each issue with `--parent <mirror>`, ordered with `--blocked-by`, filed as you; each body is self-contained and names the ticket's key and url as its source, so a session never reads the mirror;
- runs `roundhouse reply <mirror> -m "Planned as <ids>."`, which takes the mirror out of your inbox.

`roundhouse reply` on a mirror posts the reply and sets `work.attention` `ok`, nothing else: the mirror stays open and is never built. A mirror you dismiss that way without planning it can still be planned later with `roundhouse plan <id>`.

## Examples

Each command prints the JSON array above through [`jq`](https://jqlang.org). A failed request makes `jq` print nothing or fail, which fails the pass (nothing in kata changes); it is never read as "no tickets". Each reads its credential from its own CLI or an environment variable the loop inherits, never from `.roundhouse/config.json`. All three list at most 100 tickets: a longer list needs the tracker's paging.

### GitHub Issues

With [`gh`](https://cli.github.com) signed in (`gh auth login`), run at the checkout root, so `gh` lists the issues of the repository its remote names (add `--repo owner/name` for another):

```sh
gh issue list --assignee @me --state open --limit 100 --json number,url,title,body | jq -c '[.[] | {key: "#\(.number)", url, title, body}]'
```

It prints one entry per open issue assigned to you, keyed by `#` and its number, for example `[{"key":"#12","url":"https://github.com/acme/app/issues/12","title":"Export to CSV","body":"Users want a CSV export."}]`.

### Jira

Jira Cloud's [issue search (`GET /rest/api/2/search/jql`)](https://developer.atlassian.com/cloud/jira/platform/rest/v2/api-group-issue-search/#api-rest-api-2-search-jql-get), with [basic auth](https://developer.atlassian.com/cloud/jira/platform/basic-auth-for-rest-apis/) from an API token in `JIRA_EMAIL` and `JIRA_API_TOKEN`; version 2 of the API returns `description` as text (version 3 returns a document tree). Replace `your-site`:

```sh
curl -sSf -u "$JIRA_EMAIL:$JIRA_API_TOKEN" -G https://your-site.atlassian.net/rest/api/2/search/jql --data-urlencode 'jql=assignee = currentUser() AND statusCategory != Done ORDER BY created' --data-urlencode 'fields=summary,description' --data-urlencode 'maxResults=100' | jq -c '[.issues[] | {key, url: "https://your-site.atlassian.net/browse/\(.key)", title: .fields.summary, body: (.fields.description // "")}]'
```

### Linear

Linear's [GraphQL API](https://linear.app/developers/graphql) with a [personal API key](https://linear.app/developers/graphql#personal-api-keys) in `LINEAR_API_KEY`, the [filter](https://linear.app/developers/filtering) leaving out completed and canceled issues:

```sh
curl -sSf https://api.linear.app/graphql -H 'Content-Type: application/json' -H "Authorization: $LINEAR_API_KEY" --data '{"query":"{ viewer { assignedIssues(first: 100, filter: { state: { type: { nin: [\"completed\", \"canceled\"] } } }) { nodes { identifier url title description } } } }"}' | jq -c '[.data.viewer.assignedIssues.nodes[] | {key: .identifier, url, title, body: (.description // "")}]'
```

The Jira and Linear lines are written from those references and checked against their documented response shapes; they were not run against a live account.
