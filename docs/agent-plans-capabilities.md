# Agent-managed plans: Kata and OMP capability matrix

**P01 investigation, not shipped behaviour.** What the current Kata and OMP guarantee for [agent-managed plans](agent-plans.md), proved in isolation, with the fallback or hard stop each later Issue must use. Nothing here enables a writer.

## Reproduce

```sh
bun test/probes/capabilities.js --out matrix.json   # about 15 s; --keep leaves the temp root
```

The probe runs the real `kata`, `docbank` and `omp` on `PATH`, each on its own state in one temp root (`HOME`, `KATA_HOME`, `DOCBANK_HOME`, `PI_CODING_AGENT_DIR`), with every `KATA_`, `TERN_`, `ROUNDHOUSE_`, `PI_`, `OMP_` and `DOCBANK_` variable of the caller dropped. Two git checkouts bind one throwaway Kata project. OMP runs in `--mode rpc --no-ui --no-extensions --no-skills --no-rules` with two probe extensions and a scripted model on loopback, so no account or paid model is used. It stops the daemons it started. Each row below is an assertion: a newer tool that behaves differently exits 1 and names the row, so re-run it before relying on this page after an upgrade.

## Versions proved

| Tool | Version |
| --- | --- |
| Kata | v0.24.0 |
| Docbank | 0.18.0 |
| OMP | 19.8.0 |

## Kata

| Row | Guarantee | Verdict | Fallback or hard stop |
| --- | --- | --- | --- |
| K1 | Parent, reserved label and metadata land in one create | **Supported.** One `issue.created` event carries `links`, `labels` and `metadata`; no reader can see the child without them. | None needed. Still check parent, kind and title on read-back. |
| K2 | A lost create acknowledgment replays from any checkout | **Supported.** The same `--idempotency-key` and fields return the original record with `event: null`; different fields fail `idempotency_mismatch` (exit 5) and name the existing UID. Keys last seven days. | Derive keys from project, Issue UID, role and operation ID. After seven days, reconcile against the listed children before retrying. |
| K3 | A child's creation advances the parent's revision | **Unsupported.** The parent stays at the same revision. | Never fence the child set with the parent revision. Keep a plan revision in Issue metadata, advance it by compare-and-swap, and re-list children. |
| K4 | Metadata and close writes take an expected revision across checkouts | **Supported.** A stale `meta set --if-match` or `close --if-match` from the other checkout fails `revision_conflict` (exit 6). A retried write whose acknowledgment was lost fails the same way. Comments and labels do not advance the revision. | On exit 6, read back first: the write may have landed. Then reload and retry. Never replay a cached list. |
| K5 | Edits, labels, comments, claims, reopen and attachments take an expected revision | **Unsupported.** Only `meta set` and `close` accept `--if-match`. | Put every plan write behind the K6 guard first. Writes that cannot be conditioned run after it and re-read their target. |
| K6 | A writer token fences an old worker resuming mid-operation | **Partial.** `meta set --if-absent` and `--if-value` are atomic per key (`metadata_guard_failed`, exit 5): a takeover from A to B makes A's next guarded write fail. The guard covers only the key being written, and A's unconditional writes, such as comments, still land. | Keep the writer token and plan revision in **one** metadata value and compare-and-swap it on every plan write. A stale worker can add noise but cannot advance the plan. |
| K7 | Kata ownership refuses writes from a previous owner | **Unsupported.** `claim --if-unowned` and a plain `claim` refuse (`already_claimed`), but `--force` takes over, and the old owner's writes still succeed. | The owner is for display, not fencing. Use K6 for writes. Never `--force` a Task claim. |
| K8 | Reserved kind markers resist ordinary edits | **Unsupported.** Anyone can remove `task`, add `acceptance` or unset the kind metadata. | Classify from label and metadata together, as they were created. A missing, extra or conflicting marker is visible and ineligible for dispatch. Never re-guess it. |
| K9 | Closure rules | **Supported.** A parent with an open child fails `parent_has_open_children`. `--wontfix` needs 60+ characters, and `--reason superseded` needs `--superseded-by <ref>`. Reopening a child leaves its closed parent closed. | Settle Tasks before the Issue closes. Retire with one of those reasons. A Task reopened after landing leaves a closed Issue with an open child, which needs reconciliation. |
| K10 | A verification manifest fits in one metadata value | **Recorded.** 16 kB, 256 kB and 1 MB JSON values are accepted. The CLI takes the value as an argument, so the argument-size limit comes first. | Keep `work.verification` an index of IDs and digests, and put artifacts in attachments. |
| K11 | Attachment identity and retried uploads | **Supported when Docbank is configured.** Each add returns an attachment ID. A plain retry adds a **second** ID over the same content version, while `--reuse-existing` returns the first ID. Without Docbank the add fails `docbank_not_configured`. | Retry uploads with `--reuse-existing`. Reference evidence by attachment ID and Docbank version. Without Docbank, record command evidence (`close --test`) and keep the worktree while evidence is outstanding. |

## OMP todo backend and delegation

| Row | Guarantee | Verdict | Fallback or hard stop |
| --- | --- | --- | --- |
| O1 | `todo.backend` selects one backend; competing registrations are reported | **Supported.** The first extension loaded keeps the ID. The second gets `extension_error`: "is ignored: an extension loaded earlier registers the same id", and is never called. | Register a managed-only ID. At `session_start`, refuse to bind and block todo writes with a named remedy when another extension holds it. |
| O2 | `apply` runs before a `todo` call commits; `replace` mirrors after | **Supported.** Observed order: `apply:init`, `replace`, `apply:start`, `replace`. `apply` receives `{op, previous, next}`; tasks carry only `content` and `status`, with **no stable ID**. | Validate in `apply`, and persist to Kata there or before accepting. Treat `replace` as a mirror that may arrive late, collapsed or repeated. Bind native items to Tasks by content plus the durable plan, never by position. |
| O3 | A refused `apply` leaves the list unchanged | **Supported.** Both the refused `append` and an `init` that would drop durable items left the list unchanged. OMP still re-sends the unchanged list through `replace`. | Refuse a replacement that omits durable Tasks, because omission is never a delete. A `replace` matching the durable plan is a no-op. |
| O4 | Every change to the list asks `apply` first | **Unsupported.** RPC `set_todos` skips `apply` (probed), and OMP's extension docs say `/todo` and subagents skip it too. Only `replace` sees the result. | `replace` must reconcile against Kata, never overwrite it. An unrequested list is a proposal diffed by identity. Unmatched removals are ignored and reported. |
| O5 | A delegate is bound by explicit IDs | **Partial.** `before_subagent_spawn` carries `parentToolCallId` (equal to the `task` call's `toolCallId`), `itemIndex` and `spawnKey`. The child's `ctx.agent` is `{kind: "sub", id, parentId}`. The `task` tool carries no Task ID, and `id` is the cleaned, made-unique task name. | The lead records a Task ↔ (`parentToolCallId`, `itemIndex`) binding before spawning, then confirms it from the child's `ctx.agent`. Unbound work stays at attempt level. |
| O6 | Restore | **Partial.** A resumed session (`--continue`) restores its own list from its session file and re-sends it through `replace` without `apply`. There is no API for an extension to load a list into the native todo, and nothing restores from the backend. | A replacement attempt in a new session starts empty. Show the saved plan in the prompt and CLI, and refuse an `init` that drops it. Never read a restored list as authoritative over Kata. |
| O7 | A fresh session's empty list is never sent as a delete | **Supported.** No `replace` call is made before the first change. | Still treat an empty `replace` as a no-op: `/new` after a list sends the empty list. |
| O8 | A missing backend is reported | **Supported, not blocking.** A selected ID that no extension registers gets one `extension_error` ("the todo list is not mirrored"), and todos keep working unmirrored. | A managed session must detect this itself and block plan writes. OMP will not. |

## Hard stops and revised dependent work

- **No cross-checkout fencing from Kata ownership or revisions alone** (K3, K5, K7). P09 and P10 MUST use one compare-and-swap metadata record per role plan, holding the writer token and plan revision. Writes stay disabled when that record cannot be read.
- **Markers are unprotected** (K8). P02 classifies conservatively. A conflicting or partial marker is ineligible and visible. It does not count as an Issue or a Task.
- **Native todos have no IDs, and some paths skip `apply`** (O2, O4). P12 binds by durable plan identity, validates in `apply` and reconciles in `replace`. It never takes a native list as a full replacement.
- **No native restore into a new session** (O6). P12's restart and switch cases need a prompt- and CLI-visible plan, not a restored native list.
- **Delegation is bound by call ID, not Task ID** (O5). P13 records the binding at spawn. Late or duplicate reports are matched against it.
- **Evidence uploads need Docbank, and a plain retry duplicates** (K11). P07 retries with `--reuse-existing`, and without Docbank it falls back to command evidence.
