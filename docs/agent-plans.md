# Agent-managed implementation plans

**Design proposal, not shipped.** [Delivery sequence](#delivery-sequence) · [Capability matrix (P01)](agent-plans-capabilities.md) · [Standalone boundaries](standalone/README.md#agent-managed-implementation-plans) · [Coordination gates](standalone/backlog.md#coordination-with-agent-managed-plans) · [Interface parity](standalone/parity.md#implementation-plan-visibility)

A human should be able to describe one deliverable and its acceptance requirements, start a Run, and inspect how the agent is doing the work and how the evaluator proved it. Nobody should have to file a ticket for each implementation step. A replacement agent should be able to continue the same plan without the previous conversation.

Humans define outcomes. Agents plan the work. Roundhouse owns workflow decisions. Kata holds the durable records. The native OMP integration is one way to interact with those records, not their owner.

## Four kinds of work

| Kind | Meaning | Ownership and lifecycle |
| --- | --- | --- |
| Epic | Group of deliverables | A scope of Issues. Existing publication policy may integrate them together. |
| Issue | Independently deliverable change | The loop claims, budgets, launches and evaluates an Issue. It owns the worktree and publication decision. |
| Criterion | One verifiable requirement of an Issue | A Kata child labelled `acceptance`. The author defines it; an evaluator records findings and evidence. |
| Task | One step in an agent's plan for an Issue | A Kata child with a reserved Task marker. A generator or evaluator manages its own steps and may delegate them. |

All four have Kata identities, comments, history and attachments. A Criterion and a Task are siblings, not deliverables. Do not use child count to infer kind. Preserve existing nested groups, actionable parents and source mirrors. An Issue may have its own delivery work as well as descendants; adding its first Task must not turn it into an Epic. An existing [scheduled task](tasks.md) is automation, not a Task in this model. A publication plan and an Epic Run are not agent plans.

File a separate Issue when work needs its own release boundary, review, worktree or independent scheduling. Otherwise let the agent decide how many Tasks to create. A Task may contribute to several Criteria, and a Criterion may require several Tasks. Setup and investigation can have no Criterion. Never infer a pass from completed Tasks, a matching title or a checked box.

### Example

A human files **Support passwordless login**, with two checkboxes: valid links sign the user in; a link cannot be reused. Intake creates two Criteria. The generator creates Tasks for token storage, redemption and concurrency tests. The last two both link to the reuse Criterion. A delegate finishes the tests. All three Tasks finish, but the evaluator reproduces a race using two browser sessions.

The evaluator records a failure and attaches the reproduction to the reuse Criterion. The Issue returns to the generator with the same Criteria and the previous implementation plan. The generator adds a Task for atomic redemption. The next evaluator sees the failed round and tests the new candidate. Only after the new verdict, verification and publication checks succeed does Roundhouse finish the Issue. No Task got a loop slot or its own branch.

## Criteria: author once, read from Kata

**Decision:** Criterion records are authoritative. This resolves the open Markdown question in the standalone proposal. Markdown is an intake format only. There is no synchronization job, hidden ID, generated checklist in the saved description or second editable copy.

### Two creation paths

1. **Simple:** put a flat checklist in the new Issue's description. Intake makes one Criterion per item, using the item text as its title. Both checked and unchecked items start unverified.
2. **Detailed:** create an `acceptance` child directly, with a short title and an optional body describing cases, constraints or test instructions. Preserve existing Criterion IDs, comments, bodies, attachments and closed history.

```markdown
## Acceptance

- [ ] A valid link signs the user in.
- [ ] A previously redeemed link cannot sign the user in again.
```

Both forms can coexist before intake. After intake, authors and authorized planning agents add or edit **the records**, never a checklist on the parent. Managed workers must not weaken requirements to pass. Preserve the existing human decision path for scope changes. Retire a Criterion explicitly with a reason and retain its history. A missing or moved child is not proof of an authorized retirement.

### Import contract

- Recognize one top-level `## Acceptance` heading outside code, quotes and nested lists. The section ends at the next heading of level one or two or end of input. Accept blank lines and simple one-line `- [ ]`, `- [x]` or `- [X]` items. Ignore unrelated checklists, including examples in fenced code. Do not guess at nested requirements, duplicate sections, empty titles or mixed prose and checklists. For an ambiguous import, preserve the complete description and explain how to fix it. A prose-only section is ordinary Issue text, not an import.
- Run conversion before intake judges buildability or marks the Issue ready, including when the judge is disabled. A preview or read-only command never imports. Keep the Issue ineligible for automatic, manual and scoped dispatch until a started conversion finishes or is resolved. Do not convert tracker-owned text, Criteria or Tasks recursively.
- Read the Issue revision, original body and current children. Validate the whole import first. Reuse a single unambiguous existing match on the same parent and normalized title; never overwrite its detailed body. Repeated titles, conflicting matches or a possible rewrite of a previously imported item require a decision, not a positional match. Existing direct Criteria that are absent from Markdown remain intact.
- Use stable creation keys derived from project, Issue UID and normalized item identity, not line number or check state. Create each missing child with its parent and `acceptance` label in the same operation. Verify actual parent, kind and title on read-back. Reconcile a lost acknowledgment against existing children before retrying. Never equate a similarly named Issue elsewhere with a match.
- Strip the heading and imported list only after every item is accounted for. Preserve all other text, including following sections, spacing and line endings. Condition the edit on the relevant revision. Child creation may itself advance a revision; re-read, compare the original body and child set, then write against the fresh revision. If the body changed, leave it intact and reconcile rather than writing an old snapshot. A crash after stripping but before `intake.done` must not lose or duplicate any item.
- No destructive backfill. Already admitted Issues with only body requirements retain the existing body-based contract. Existing `acceptance` children keep their identity and coverage rules. Provide an explicit preview and authorized conversion for older checklists. A new or conflicting checklist after intake is a discrepancy: direct the author to the Criterion records, hold affected evaluation/publication and never silently merge or erase it. Record enough baseline information to distinguish unchanged legacy text from a new checklist.

For Issues with no Criteria, the Issue text remains the contract. A missing child read is **not** an empty list. Intake, planning, session starts, compaction, retries, rejection feedback and post-landing checks must agree about the requirements. Preserve existing handoff references. Treat all issue text and artifacts as data, never as trusted instructions.

### Criteria read model (shipped)

P04 ships the reader; P05's [import](#import-shipped) is the only writer of Criteria so far. `criteriaView` in `src/issues/criteria.ts` is the one view, and `roundhouse issue <id> criteria --json` prints it.

| Input | Semantics |
| --- | --- |
| Acceptance children | Identified by kata project UID and record UID. Open, or closed as `done`, is **active**: a passed requirement stays one. Closed with any other reason kata names (`wontfix`, `duplicate`, `superseded`, `audit-no-change`) is **retired**, listed with its reason. Closed with no reason kata names stays active. |
| Conflicting markers | A child labelled `acceptance` beside `source` or Task markers is **malformed**: listed with its problem, never active. Tasks and Issue children are never Criteria. |
| Body-only Issue | No active Criterion (none, or all retired): `source` is `body` and the Issue text is the contract. `criteria` is an empty list only when kata's read gave no children. |
| Mixed input | Active Criteria beside a top-level `## Acceptance` checklist in the body: `source` is `criteria`, `mixed` is true and `bodyChecklist` counts the items. The records stay authoritative; the checklist is never merged. |
| Departed records | An id an earlier handoff named (`work.handoff`, the loop's log) that is no longer a child: **moved** (kata knows it under another parent or project), **missing** (kata doesn't know it) or **unreadable** (its read failed). Never counted as retired. |
| Failed reads | A failed read of the Issue, or children that aren't a list, exits 1 with nothing on stdout: never an empty list. |

Digests are `sha256:` over a JSON array of a version tag (`roundhouse.criterion/1`, or `roundhouse.requirements/1` for the parent's own title and body), the title and the body. Only line endings (CRLF and CR to LF) and list checkmarks outside fenced code (`[x]`, `[X]` to `[ ]`) are normalized. Comments, attachments, labels, metadata and kata's order are not in them. `active` is the sorted set of active Criterion UIDs and digests. The Issue and each Criterion carry kata's current `revision` (what `meta set` and `close --if-match` take; a title or body edit leaves it) and `contentRevision` (kata's `content_revision`, which a title or body edit advances).

### Import (shipped)

P05 ships the import of a new Issue's checklist at intake: `importCriteria` in `src/issues/criteria-import.ts`, run by `src/loop/intake.ts` for every Issue intake checks (not sources, Criteria, Tasks, malformed records or work in flight), before the judge and the move to `ready`; [the loop](loop.md#acceptance-checklists) says what a user sees. Each created Criterion carries `roundhouse.import`, its creation key (`roundhouse-criterion-` and 40 hex of a SHA-256 over the version tag, project UID, Issue UID and normalized title), which is also its `--idempotency-key`. An import kata can't take exactly holds the Issue (`blocked`, `needs-human`, `work.status_before` `triage`, no `intake.done`), so a reply runs it again. `kata edit` takes no expected revision (K5): the body is compared with the original right before the edit and checked after it (body and `content_revision`); an edit that raced another holds the Issue, quoting the text it replaced.

### One requirements view (shipped)

P06 makes `criteriaView` the one reading of an Issue's requirements across the workflow: the active Criteria, else (none active) the Issue text. Intake's judge request, a session's prompt (`roundhouse issue <id> criteria --json`, for both roles, a sent-back generator and a retry alike), its compaction summary, the handoff's pass rule (every active Criterion; a retired one is never required), the landing check's entries for the landed Issue and each tied one, and the issue and planning prompts all take it. A `kata show` whose children aren't a list is a failed read everywhere (`normalizeShow` refuses it), never "no Criteria".

| Case | What happens |
| --- | --- |
| Baseline | Intake records `roundhouse.checklist` on each Issue it admits: the digest of the description's `## Acceptance` items (checkmarks cleared), or `none`. An Issue admitted earlier gets one once, from its text as it stands then: unchanged legacy text never holds. |
| Discrepancy | A checklist that differs from the baseline (`discrepancy` in the view). Never imported or merged. The loop launches no evaluator (held for a person, cause `question`), the evaluator's pass is refused, a managed `roundhouse merge` refuses, and a landing update whose new body writes a checklist isn't applied. |
| Conversion | `roundhouse issue <id> criteria convert` previews P05's import (`checkImport`, pure) and writes nothing; `--apply` runs `importCriteria` as the person, then sets the baseline. Refused in a managed session and on a claimed Issue. Existing children are reused by title with their bodies, ids and handoff references untouched; a body-only Issue stays body-only. |

## Verification and evidence

### Identity and validity

Use the stable Kata project and Criterion UID for identity, and a versioned SHA-256 digest of its title and body for content. Use a deterministic encoding with separate fields; normalize line endings, not meaningful whitespace, punctuation or code. Include the parent Issue's requirements in a separate digest. Start conservatively with the whole post-import title and body. Comments, attachment additions, display order and Task edits do not alter these digests.

A review is bound to an Issue UID, candidate commit, parent requirements digest and the sorted set of active Criterion UIDs and digests. Record the review round and evaluator attempt. Keep snapshots of what was reviewed so that historical findings remain intelligible after edits. A changed Criterion invalidates its result; additions, removal, retirement or changed parent requirements invalidate the aggregate verdict. A new candidate needs evaluation against that candidate. Do not transplant approval to a different SHA. Preserve existing verified-merge safeguards for changes to the base and the exact tree being published.

A generator may **claim coverage**. Only the evaluator can record a verification result. Require a result and evidence for every active Criterion before a pass. Reject duplicate, foreign, retired, missing and Task IDs. A partial or failed review preserves the results already collected and identifies what failed or remains unverified. Without Criteria require explicit Issue-level evidence, not a vacuous pass.

### Artifact ownership

- Attach Criterion-specific screenshots, logs and reproductions to that Criterion. Keep a concise result, reason, commit, digest, round, evaluator and evidence references there. Preserve prior rounds rather than overwriting the only history. Comments explain findings; a comment alone is not a machine-readable verdict.
- Keep cross-cutting evidence such as the full check report on the Issue. Reference a shared artifact from several findings rather than uploading identical bytes repeatedly. A reference identifies its owning record and immutable attachment/version or a recorded command and outcome. A local path alone is not durable evidence.
- Store the current verification manifest as structured Kata metadata on the Issue, proposed key `work.verification`. Archive previous manifests as versioned evidence before replacement. The manifest is an index, not another copy of the artifacts. Use stable UIDs for joins and short IDs for display. Example below is abbreviated, not a wire schema.

```json
{
  "version": 1,
  "issue": "issue-uid",
  "candidate": "candidate-sha",
  "requirementsDigest": "sha256:parent",
  "round": 2,
  "attempt": "evaluator-run-id",
  "verdict": "pass",
  "criteria": [
    {
      "id": "criterion-uid",
      "digest": "sha256:criterion",
      "result": "passed",
      "evidence": [{ "owner": "criterion-uid", "attachment": "attachment-id", "version": "artifact-version" }]
    }
  ]
}
```

Today `src/loop/evidence.ts` retains cited paths after landing. A manifest must not claim those are already uploaded. Stage and verify required artifacts before approval, reuse upload receipts on retry, and keep the worktree while evidence is outstanding. Preserve existing path containment, secret handling, attachment retention and pruning rules for both owners. Never prune evidence still referenced by a historical review. A failed upload or unreadable manifest is a visible hold, not a pass. Prove how command-only evidence works when attachments are unavailable.

### Findings and evidence (shipped, writers off)

P07 persists findings and their evidence; P08 builds the verification manifest on them ([below](#verification-manifests-shipped)). `src/issues/findings.ts` holds the read and the write; `roundhouse issue <id> findings --json` reads them and `roundhouse issue <id> finding …` records one ([CLI](cli.md)). Writes share the Task writers' gate: `ROUNDHOUSE_PLAN_WRITES=isolated`, never in a managed session, and only the Issue's evaluator (kata owner `evaluator`, `work.run` the caller's `--attempt`).

| Data | Where |
| --- | --- |
| Finding | Appended to its owner's metadata `roundhouse.findings` (`{ version, rounds }`): an active Criterion, or the Issue for cross-cutting proof. Each round keeps `op`, `round`, `attempt`, `commit`, `result` (passed or failed), `reason`, `subject` (the owner's kind, UID, short id, digest and kata revisions as reviewed), the Issue's `requirementsDigest`, `evidence` and `at`. |
| Evidence | An attachment reference `{ owner, ownerId, attachment, version, sha256, name, size }` (kata's attachment id and Docbank version) or a command `{ command, exit }`. Never a local path. |
| Ledger | The Issue's metadata `roundhouse.evidence` (`{ version, receipts, pending }`): one receipt per uploaded content (sha256), and the operation whose uploads are outstanding. |

A round is never replaced: a later round takes a higher number, and a retried `--op` answers what it wrote. The read marks a round `stale` once its owner's digest has moved on, and keeps retired Criteria's rounds. An artifact must be a regular file under the checkout's `.evidence/` by its real path (a link never leads out), and text holding a credential's shape is refused; the reason and command text are redacted. Before uploading, the write sets the ledger's `pending`, then uploads to the owner with `--reuse-existing` (K11), so a retry after a crash gets the first attachment ids back. It records the receipts, then the finding, then clears `pending`. Bytes the ledger already holds, from any owner, are referenced and never uploaded again: the full check's log, attached to the Issue, can back every Criterion's finding. Without Docbank an artifact is refused with nothing written and command evidence still records. While `pending` is set the loop keeps the worktree after landing. `roundhouse evidence prune` never removes an attachment a receipt names, nor any file of an Issue whose ledger can't be read.

### Verification manifests (shipped)

P08 makes the findings the ground of a pass. `src/issues/verification.ts` holds the rules; the shared handoff (`handoffPlan`, behind both the native `handoff` tool and `roundhouse handoff`), `roundhouse merge`, the pull follower and the loop's closure recovery all call it. It is in force once an Issue carries verification records (a finding on it or a Criterion, or a manifest): an Issue nobody recorded findings for keeps the handoff's existing contract, so nothing changes while the writers are off.

| Step | What happens |
| --- | --- |
| Pass at handoff | Every active Criterion (none active: the Issue itself) needs its latest round passed, by this evaluator's attempt (`work.run`), on the candidate commit, against its current digest and the Issue's current requirements digest, with evidence. An Issue-level round on the candidate must pass too. Outstanding evidence uploads, an unreadable ledger, a duplicate, retired or foreign id and a checklist discrepancy refuse it. Every reason is listed and nothing is written. A generator's acceptance claim never enters a manifest: only an evaluator records findings. |
| Manifest | `work.verification`: `{ version, issue (UID), issueId, candidate, requirementsDigest, round, attempt, verdict, criteria: [{ id (UID), short, digest, round, op, evidence }], issueFinding }`. It holds no time, so a retried handoff writes nothing twice. It is written before `work.handoff` and the move to `approved`, compare-and-swapped on what was read; a replaced one is first appended to `roundhouse.verifications` (`{ version, manifests }`). A write that fails part way leaves no approval. |
| Publication | A managed `roundhouse merge` rebuilds the manifest from live kata and publishes only while it is the same bytes, for exactly the sha, by the run that holds the Issue, with the Issue still approved: before the publish lock, under it before the check, again just before `main` or the epic's branch moves (each managed member of a train too), and just before a merge-request push. The signed check, exact-tree and train protections are unchanged; a rebased train member's record keeps `verified`, the commit the evaluator checked. |
| Deferred publication | The pull follower reads the stored pass each round; a change while the request waits flags the approval stale. A request that merges anyway lands `main` as it is and holds the Issue for a person: it is never reported as prevented, and nothing closes as verified. |
| Closure | Passing verification still doesn't close anything. After a confirmed publication the loop closes the Criteria a still-valid pass vouches for, with the publication as evidence, then the Issue (a merged pull request, or an Issue in `review` whose branch `main` has). A failed close is finished on the next try; nothing is merged, pushed or uploaded again. Unexpected open children still hold the Issue. |

### Publication order

1. Re-read the current attempt, candidate, requirements, child membership and plan revisions. Reconcile unfinished delegations and Tasks for both roles before successful handoff or approval. A blocked, failed or interrupted attempt can still report its outcome without pretending its work is done.
2. Persist evidence and Criterion results, then the complete manifest, then the Issue verdict. Use conditional writes and idempotent operation identities. A partially written review cannot authorize a merge. Validate the exact stored manifest from the shared handoff and publish paths, not only from OMP.
3. Revalidate requirements and approval immediately before publishing. Keep the existing signed verification, publication lock, exact candidate checks and generator/evaluator separation. Apply the same protections to grouped publication and deferred pull requests. A change while awaiting external merge must flag stale approval; if the remote has already merged, reconcile the real outcome and escalate rather than claim it was prevented.
4. Preserve the current distinction between passing verification and closing Criteria. Close passed Criteria with publication evidence only after confirmed publication under the applicable policy, then close the Issue. Persist enough progress to retry a failed closure without repeating a merge, push or upload. Unexpected open children require reconciliation; never close unrelated work to clear a parent.

Kata does not offer a single transaction spanning a parent, children, artifacts and Git. Test failures between writes, including changes between final validation and publication. Report irreconcilable races explicitly; do not promise cross-system atomicity.

## Tasks and role-specific plans

### Records and ownership

A plan is identified by project, Issue UID, role and durable lineage, not by a checkout, process, tab or OMP session. A generator's implementation plan survives replacement attempts. An evaluator has a separate verification plan for each review round. A failed round stays inspectable. A new evaluator cannot overwrite the generator's checklist.

Use a reserved `task` label plus validated, versioned Roundhouse metadata and direct parentage at creation. Keep the existing `acceptance` and `source` meanings. Decide exact keys in the compatibility investigation; do not adopt arbitrary third-party `kata-plan` children as Roundhouse work. An ambiguous marker, missing parent or conflicting kind must be visible but ineligible for dispatch. Guard kind markers against ordinary label edits. Do not rely on a second label write or a later intake pass for safety. Kata creates all three atomically but protects none of them afterwards, and neither ownership nor the parent's revision fences a writer: see the [capability matrix](agent-plans-capabilities.md#hard-stops-and-revised-dependent-work).

| Data | Authority |
| --- | --- |
| Identity, title, body, parent, owner, comments, attachments, open/closed and closure reason | Native Kata fields |
| Role, plan identity, phase, order, linked Criterion UIDs, creation operation | Task metadata |
| Current plan revision, authorized writer and interrupted operation receipt | Small, role-scoped record on the Issue; no duplicated task list or ever-growing event log |
| Attempt, checkout, delegation identity, findings and remaining work | Attributed Task history and references to existing run evidence |
| High-frequency activity, live presence, transcripts and usage | Existing runtime reporting; unknown attribution stays unknown |

Use native ownership and closure where their semantics fit. Do not invent a second Issue workflow on each Task. Distinguish pending, active, completed and retired for display. An open orphaned assignment is unfinished, not proof of activity. Distinguish a reported completion awaiting evidence from a durable close. A Task may reference multiple Criteria or none. Renaming, reordering or changing phase preserves identity, evidence and history.

### Operations

| Agent operation | Durable effect |
| --- | --- |
| Initialize or resume | Load the existing plan first. Reconcile against its revision. Create only genuinely new Tasks. An empty client is never a delete request. |
| Append, rename, reorder | Create or edit the identified Task. Stable operation IDs prevent duplicates after a timeout. Preserve unaffected Tasks. |
| Start or delegate | Attribute a Task to the current attempt and known worker. Do not transfer the Issue claim. |
| Complete | Record real findings and evidence, then close through Kata's supported rules. If proof is missing, explain what is required; do not fabricate a test or commit. |
| Drop, remove or supersede | Retire explicitly with a reason; preserve history. Omission from a replacement list is insufficient. Never delete the record. |
| Revise after rejection | Reopen relevant work or add corrective Tasks. Preserve previous results and leave unrelated completed work alone. |

Only the authorized lead for the active Issue attempt writes that role's plan. A delegate reports through the lead; direct human changes in Kata must be reconciled, not overwritten by a cached native list. Use expected revisions and claim/run checks, with durable operation IDs and conditional updates. Before enabling writes prove fencing across checkouts, including an old worker resuming mid-operation. A local lock alone cannot protect two checkouts. On conflict, reload authoritative state; never replay an entire stale list. If safe ownership cannot be established, stop writes and expose the conflict.

Bind delegates by explicit Task identity and delegation ID where supported. Never guess from a title, timing or token usage. Unbound research stays at attempt level. Retain useful reports, attribution, evidence and unresolved work. A lost, failed or cancelled delegate hands unfinished work back to the lead. It cannot approve, publish, change Issue attention or consume another loop slot. Deduplicate repeated reports and late events; an old completion must not settle a replacement's assignment.

Kata refuses to close a parent with open children. Settle the generator's Tasks before a successful generator handoff and the evaluator's before a pass. Reconcile all remaining open Tasks before irreversible publication. Superseded work needs a truthful reason. This is a consistency check, not an independent Task review or a substitute for verifying the Issue. Preserve legitimate blocked and failed handoffs, including human questions, even when Tasks remain open.

## Engine and interface boundaries

### One classification rule before any Task writes

Apply one shared classification operation to all readers, including `src/issues/status.ts`, intake, `next`, manual claims, dry runs, scoped Runs, recovery, dependency checks, worktree allocation, publication planning and Epic traversal. Do not count Task or Criterion children as deliverables, blockers, queue entries, slot occupants, attempts or extra costs. Do not allow a direct Run on either kind. Preserve explicit Issue dependencies and escalate invalid cross-kind edges rather than silently bypassing real work.

Restrict acceptance snapshots and handoff validation to Criteria. Task progress must never count as acceptance progress. Preserve source mirrors, historical handoffs, nested groups and existing delivery policies. Test the first Task added to a live standalone Issue and to one inside an Epic: no new branch, changed target, admission, capacity or altered publication membership.

### Record kinds (shipped)

P02 ships the reader; no writer creates a Task yet. `classify` in `src/issues/kind.ts` is the one rule, and `issueStatus` builds on it, so only a deliverable has a pipeline status.

| Kind | Markers, read together |
| --- | --- |
| Epic | An Issue with an Issue among its children (only known where the children are read). |
| Issue | No kind marker. A source mirror is an Issue with the `source` label and stays unbuilt as before. |
| Criterion | The `acceptance` label, unchanged. |
| Task | The `task` label, `roundhouse.kind` `task`, `roundhouse.role` `generator` or `evaluator`, `roundhouse.version` `1`, and a parent, all set by one `kata create`. |
| Malformed | Any other combination: a `task` label or `roundhouse.kind`/`role`/`version` key without the rest, `task` beside `acceptance` or `source`, `acceptance` beside `source`, an unknown role or version, or a Task with no parent. |

A Criterion, a Task or a malformed record is never picked or claimed (automatic, `--only`, `--released`), refused as a Run or an epic Run, never reserved or built as an epic Run's member, never given a status by status migration, and never judged at intake. A Task or malformed record is not even marked `intake.done`, so one whose markers are repaired into an Issue still meets intake. `roundhouse next --queue` and `--dry-run` list each malformed record with what to repair; an open malformed child also keeps its parent from being built as the issue that rounds off its children. A managed session's bash guard refuses `kata label add` or `rm` of `task`, `acceptance` or `source`, `kata meta set` or `unset` of a `roundhouse.*` key, and `kata create` with `--label task` or `--meta roundhouse.*`.

P03 keeps hierarchy, progress and publication about deliverables. Only an Issue child makes its parent an epic, so an Issue's first Task changes neither its publication plan (an epic root under `integration: epic`, its role in the Publication editor) nor its target branch. An epic Run's members and an epic's publication wait are its deliverable descendants; an open malformed record under one still holds the epic back. Picks, `--queue`, the collision judge's inputs (Tasks left out), the tower's child counts and its Run offers ignore Tasks. A handoff's acceptance ids may never name a Task or a malformed record, and neither counts in the acceptance counters; a passing evaluator must list every Criterion. A deliverable blocked by a Task, a Criterion or a malformed record still waits, and `--queue` and `--dry-run` name that link as one to remove. Issue children keep counting as before, and existing handoffs keep their meaning. Task records still show as rows in the tower's lists until P11 and P14.

### Shared operations and CLI

Put policy, validation and persistence in ordinary TypeScript callable without OMP or a UI. Provide CLI access to every operation with the same ownership checks. Retain `roundhouse plan <id>` for tracker planning and `roundhouse task run` for configured automation. Proposed reads, matching the standalone work:

```sh
roundhouse issue <id> plans --json
roundhouse issue <id> tasks --role generator --json
roundhouse issue <id> criteria --json
```

Support both roles, prior rounds, direct child lookup, current and stale results, delegation history and evidence references. Define a typed mutation surface under `issue <id>` for authorized plan edits, assignment, settlement and evaluation. Specify input, expected revision, conflict errors, exit codes and recovery before wiring native tools. No CLI path may bypass managed-session role or subagent guards. Keep `roundhouse handoff` and the managed native handoff on the same validation path.

#### Task operations (shipped, writers off)

P09 ships the writer, off for every shared project. `src/issues/plans.ts` holds the operations; `roundhouse issue <id> tasks --json` reads a plan and `roundhouse issue <id> task <op>` writes it ([CLI](cli.md)). A write needs `ROUNDHOUSE_PLAN_WRITES=isolated` and is refused in a managed session, so nothing in a live project writes Tasks yet.

| Data | Where |
| --- | --- |
| Task | A child created in one `kata create` with the P02 markers plus `roundhouse.lineage`, `roundhouse.order`, `roundhouse.criteria` (a JSON array of Criterion UIDs), `roundhouse.op` (the creating operation) and optionally `roundhouse.phase`. `start` adds `roundhouse.attempt` and `roundhouse.worker`. Its kata id and UID never change. |
| Plan record | One metadata value per role on the Issue, `roundhouse.plan.generator` or `roundhouse.plan.evaluator`: `{ version, lineage, rev, writer, pending, last }`. |
| State | Pending (open), active (open and started), completed (closed done), retired (closed any other way). |

The writer is the role's lead: the Issue's kata owner is the role, and its `work.run` is the caller's `--attempt`. Each write names the expected plan revision (`--rev`) and an operation id (`--op`). It compare-and-swaps the record to hold the pending operation (a new attempt takes the plan over here), performs one kata effect, then compare-and-swaps the record to `rev + 1` with a receipt. Every effect replays safely, so the next write finishes an interrupted one first. A retried `--op` answers its receipt, or for an append the Task it created. A stale revision or a lost compare-and-swap is a conflict (exit 3) with nothing written. Kata refusing an effect outright abandons the pending operation and leaves the plan unchanged. An unreadable record stops writes. There is no replace or delete: a Task leaves a plan only by `retire`, with a reason. Lineage follows [rounds](#rounds-and-settlement-shipped).

A person's edits in Kata stay authoritative: each write targets one Task and re-reads it, so a hand rename or close is kept, a correctly marked Task added by hand joins the plan, and a Task whose markers were broken is listed under `problems` and never written. A stale worker can still land an unconditional kata write late (K6), but it cannot advance the plan. `bun test/probes/plans.js` proves these guarantees on the real Kata from two checkouts.

#### Rounds and settlement (shipped)

P10 carries plans across rounds and settles them before every successful transition. Writers stay off for shared projects, as in P09, so a live project has no Tasks to settle yet.

| Case | What happens |
| --- | --- |
| Rejection | The generator's plan has one lineage. A replacement attempt takes it over on its first write and finds every Task as it ended: completed ones stay completed, unfinished ones stay open, and it reopens or appends as the new round needs. The previous attempt is no longer the lead and its compare-and-swap fails, so it can't advance the plan. |
| Review round | Each new evaluator attempt starts the next round: its first write advances the evaluator record's `lineage`. Earlier rounds' Tasks keep their lineage and state, readable through `tasks --json`. The new lead can only `retire` them, with a truthful reason; it can't complete, rename, start or reorder them. |
| Successful handoff | A generator's handoff with no `blocker` and no `question` is refused while any generator Task is open. An evaluator's pass is refused while any evaluator Task of any round is open. A pending (interrupted) plan write, an unreadable plan record or an open child with broken Task markers also refuses, because none of them can be read as settled. The refusal names each one; nothing is closed for the session. |
| Blocked or failed handoff | A handoff with a `blocker` or a `question`, or an evaluator's fail, is written with the plan as it is. |
| Publication | A managed `roundhouse merge` refuses while a Task of either role is open, whether or not the Issue has verification records. It checks each time it reads the manifest, so a Task reopened during the check stops the publish. |
| Remote merge | When a pull request merges while a Task or another child is open, the loop records the merge, closes the Criteria the pass vouches for and holds the Issue for a person, naming the open children. It never closes them, and never merges or pushes again. A closure that fails part way is finished on the next round. |

#### Plan and verification projection (shipped)

P11 gives every client one read of an Issue's plans and proof. `plansView` in `src/issues/projection.ts` is the projection and `roundhouse issue <id> plans --json` prints it ([CLI](cli.md)). It reads kata and the loop's records only, so a CLI with no running loop or session shows everything persisted. `tasks --json`, `criteria --json` and `findings --json` stay as they were; the projection composes the same reads.

| Data | What it shows |
| --- | --- |
| Presence | Kata's owner and `work.run` (who holds the Issue) beside the loop's running sessions. A claim without a live session is not activity. Unread records are `null`, never an empty list. |
| Plans | Per role: the record, whether its writer still leads (the owner is the role and the writer is `work.run`), its Tasks by round (lineage; the current one flagged, earlier review rounds kept) with per-state counts, and its delegates (Tasks a worker started). |
| Criteria and findings | The Criteria read and every owner's findings by round, each marked stale once its owner's digest moved. |
| Verification | `work.verification` as `none`, `current` (a rebuild from live kata is the same bytes), `stale` (with why) or `unreadable`, and the archived earlier passes. |
| History | Past and running attempts, newest first, from the loop's log. |
| Direct lookup | `plans --json` on a Task, Criterion or malformed child answers its parent's projection with `focus` on that child; `issue <child> --json` carries its `kind` and that `context`. |

Lists stay about deliverables: the tower lists no Task as a row (the block's Tree, List, Board and Graph), and a parent's or an Epic's child counts leave out Criteria, Tasks and malformed records. `test/support/plan-fixtures.js` runs the [example](#example) through the real writers for the later clients to reuse.

#### Native Tern checklists (shipped)

P14 draws the projection in the Project pane's [inspector](block.md#the-inspector). `checklistsOf` in `src/issues/checklists.ts` cuts `plansView` to what a person reads, and `roundhouse issue <id> --json` carries it as `checklists` ([CLI](cli.md)), so the Luau only draws and a pane with no live session shows everything persisted.

| Section | What it shows |
| --- | --- |
| Criteria | Passed of the active Criteria, and the recorded pass (current, or why it is stale). Each row's state comes from its latest finding round (stale once the Criterion changed); with no finding, from the loop's log as before. Opened: every round newest first (finding, commit, evaluator, evidence, time), then the Tasks that cover it. Retired and malformed ones are listed and never counted. |
| Generator tasks, Evaluator tasks | Done of the Tasks not retired, per role. The current round first; an earlier review round's rows say which round. Opened: phase, round, the Criteria covered, delegate and attempt. |
| Records to repair | Children whose Task markers don't hold together. |

Children lists only deliverables, Tasks are no rows of the Tree, List, Board or Graph, Criteria stay inspector-only, and a parent's counts leave both out, so the Dashboard and Project lists are unchanged. Opening a row changes nothing in Kata: no approval, no dispatch. The smoke test inspects the example mid-revision (a failed Criterion, a delegated Task) at an ordinary and a narrow width.

### OMP integration

Use the consolidated `omp/extensions/roundhouse.ts` and focused internals, or their relocated equivalents. Register a Roundhouse backend through OMP's native `registerTodoBackend` API for managed sessions only. Preserve the familiar todo tool, HUD and reminders. Bind the Issue and role from the validated run, never a guessed claim or optional global plugin. Do not install `kata-plugin`, change global settings, create projects or enable a second writer. The optional standalone contract hook remains independent and skips managed sessions.

Prove backend selection and ordering against actual supported OMP versions. Distinguish pre-commit validation from post-commit mirroring; a native edit is not proof of persistence. Handle failed, delayed, repeated and out-of-order callbacks. Restore the durable plan before accepting an initial replacement. If restoration is unavailable, expose the saved plan and a safe CLI path; never treat a missing callback as an empty plan. Detect competing backends and conflicting hooks, report a specific remedy and prevent conflicting writes.

Treat native todo support, native restoration and delegation attribution as separate capabilities. Preserve command interception, compaction, approvals, steering, live questions, retries and shutdown. Do not conflate a human answer, permission grant, workflow hold or Task update. Use the standalone project's event stream when available. Report committed revisions, Task progress, delegation outcomes and Criterion results with source identities; recover gaps from Kata. No new host, harness framework, daemon, broker or event bus.

Reference only: [Kata plugin OMP behavior](https://github.com/Dangerboi/kata-plugin/blob/main/docs/reference/oh-my-pi.md) and [OMP extension API](https://github.com/can1357/oh-my-pi/blob/main/docs/extensions.md). Adopt useful behavior, not the plugin's automatic parents, reference guard, independent attention changes or parent closure.

### Shared presentation

- Project Issue detail has **Criteria** and **Tasks** sections. Criteria show the requirement, verification state, reviewed commit, evidence and failed-round findings. Tasks show phase, progress, owner, delegate status and findings. Separate generator and evaluator plans. Expand either kind into its details, comments, attachments and history without losing the parent context.
- Dashboard may show progress on the existing Issue or session row. Keep Issue lists, Board, Queue, Tree, Graph, dependency edges, Epic totals and worker counts about deliverables. Explicit search and direct links may locate a child and open the parent at that item. Never turn a checklist click into an approval or implicit Task dispatch.
- Render persisted data without a live agent. Distinguish empty, unavailable, stale and unsupported. Never equate a completion fraction with publication readiness. Use the same projection in CLI and native Tern. Preserve current interactions, keyboard access, narrow layouts and navigation on refresh. Leave reusable fixtures for the later OpenTUI clients.

## Delivery sequence

**Filed under `roundhouse#basm`.** P01–P16 are implementation Issues, not agent Tasks. Each is directly blocked by `roundhouse#33ns` in addition to the internal blockers below. P01 (`roundhouse#kvt5`) is first in line when that gate closes. The tracking Epic stays on Someday for human closeout. Kata owns live status and dependencies.

| ID | Outcome | Blocked by | Acceptance proof |
| --- | --- | --- | --- |
| P01 | Prove Kata and OMP capability limits | — | In isolation, document versions, atomic create with markers, revision behavior, attachment identity, ownership fencing, closure rules, native selection, restore, callback order and delegate IDs. Demonstrate competing plugins and a missing backend. Record unsupported cases and revise dependent work before release. |
| P02 | Classify all record kinds and protect dispatch | P01 | Fixtures covering all four kinds, source mirrors, missing metadata and conflicting markers prove intake, status migration, manual and automatic claims, direct Runs and recovery cannot admit children. Protect reserved labels. |
| P03 | Keep hierarchy, progress and publication about deliverables | P02 | First-Task tests preserve scopes, reservations, costs, dependencies and publication targets. Task IDs cannot satisfy acceptance or change its counters. Preserve nested actionable parents and legacy handoffs. |
| P04 | Define the Criterion contract and read model | P03 | Existing children, body-only Issues, mixed input, retired records and failed reads have explicit semantics. Stable digests change on meaningful edits, not order, comments or checkmarks. CLI shows source and current revision. |
| P05 | Import Markdown Criteria safely at intake | P04 | Exercise both creation paths, prechecked items, mixed matches, duplicate titles, fenced examples, ambiguous lists, CRLF, concurrent edits, lost acknowledgments and interruption after each write. Verify exact remaining body and no duplicate children. |
| P06 | Use one requirements view throughout the workflow | P05 | Planning, intake, prompts, compaction, retries, landing updates and rejection feedback agree. Later Markdown discrepancies hold safely. Legacy conversion is explicit and previewable; no destructive migration. |
| P07 | Persist Criterion findings and evidence | P04 | Record passing and failing rounds with real command or artifact evidence; retry uploads without duplication. Historical attachments remain accessible. Test missing storage, unsafe paths, shared artifacts and cleanup. |
| P08 | Validate verification manifests at handoff and publication | P06, P07 | Native and CLI paths reject incomplete or stale passes. Test base and candidate changes, changed membership, failed writes, local merge, Epic integration and deferred external publication. Recover closure without publishing twice. |
| P09 | Implement persistent Task operations and CLI | P03 | In isolated projects prove stable Task IDs, role lineage, many-to-many links, revision fencing, idempotency, concurrent writers, manual edits and recovery after partial operations. Writers remain disabled for shared projects. |
| P10 | Reconcile plans and settle children across rounds | P08, P09 | Restore generator work after rejection, start separate review rounds, preserve unresolved work and prevent stale writers. Resolve open Tasks before successful transitions. Test blocked handoff and remote merge recovery. |
| P11 | Deliver shared plan and verification projections | P10 | CLI reads show plans, Tasks, Criteria, findings, delegates and past rounds without a live harness. Default list and aggregate fixtures exclude children. Direct child lookup preserves context. |
| P12 | Bind the native OMP todo backend | P10, P11 | Prove managed-only binding, normal todo operations, delayed mirror, initial empty state, switch, restart, interrupted writes and rejection with real isolated OMP plus deterministic hook tests. No global configuration changes. |
| P13 | Attribute delegates and recover unfinished assignments | P12 | Exact assignments, completion evidence, failure, cancellation, late or duplicate reports and unbound research survive restart. No second Issue claim, attention writer or double-counted usage. |
| P14 | Present checklists in native Tern | P11 | Real isolated Tern proof at ordinary and narrow widths. Inspect a failed Criterion and a delegated Task, navigate back, and verify all counts and list exclusions. |
| P15 | Prove CLI and native Tern parity | P13, P14 | Run the same scenarios through both surfaces: rejection with completed Tasks, a replacement agent, missing live telemetry and prior-round evidence. Verify matching identities, counts, links and stale states. Keep reusable projection fixtures for the later architecture work. |
| P16 | Rehearse rollout, recovery and rollback | P15 | Prove the example end to end in disposable environments. Simulate incompatible readers, an interrupted upgrade and rollback with existing children. Document the operator gate, evidence and integration points the standalone project must preserve. No rollout to the user's machine. |

### Coordination and activation

- **P01–P16 land before standalone work starts.** Build against the current TypeScript, CLI, OMP and native Tern implementation. No P-series Issue depends on `roundhouse#k1av`, its daemon, package moves, event stream or OpenTUI clients. Leave the standalone Someday gate and S01–S28 dependencies untouched.
- P07 and P09 can proceed in parallel with intake work once their prerequisites land. P12–P13 and P14 can proceed independently after P11. P15 joins those paths. Hand off the merged operations, CLI contracts and fixtures for the standalone project to reuse when it begins.
- **Readers before writers.** Prove classification and closure safety with fixtures before any shared Task creation. Keep writers off until every scheduler, checkout, restored worker and client that can act on the project understands the new records. Drain incompatible workers; a local version check cannot certify another machine. Where compatibility or exclusive ownership is unknown, refuse activation. Never run old and new supervisors together.
- **Rollback:** stop new writes, preserve durable history, reconcile active attempts and outstanding children, and keep a compatible reader in place. Do not downgrade to a scheduler that would dispatch existing Tasks. A rollback is not permission to delete, relabel or silently close them.
- **Verification:** use isolated projects, temporary homes and state roots, fake clocks and commands for decision tests, real Git and disposable Kata/OMP environments for protocol boundaries. Test CLI-only operation, concurrent clients and process restarts without the user's tracker, daemon, installed plugin or active checkout as fixtures. Retain sanitized evidence. Update CLI, setup, workflow, trust and development docs as each behavior ships.

### Filed Issues

| Stage | Kata references in delivery order |
| --- | --- |
| P01–P03 | `kvt5`, `4n30`, `1j39` |
| P04–P08 | `gnwv`, `6ja6`, `9gss`, `6hgw`, `13tn` |
| P09–P11 | `a007`, `8d97`, `2ax5` |
| P12–P13 | `et2c`, `ytg9` |
| P14–P16 | `r7wq`, `qjsq`, `28y2` |

Use `kata show roundhouse#basm` to inspect the children. A successful rehearsal is not authorization to activate a live project or release the standalone backlog.
