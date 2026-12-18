// roundhouse issue: one issue of this repo's kata project, for the Tern block's issue sheet (tern/host/main.luau's Issues.sheet)
// and the Project block's inspector (tern/ui/project/inspector.luau).
//   issue <id> --json            read-only: `kata show <id>`, then `kata show` of its parent and of the issues it is blocked by or
//     blocks, for their titles, `kata docbank attachments ls` for its files and the loop's own records (log.jsonl and the
//     running sessions' records under the project's state dir) for its attempts. Prints { id, title, status
//     (work.status), attention ({ state, message } while work.attention isn't ok, else null), owner, priority, labels, created,
//     updated, closed ({ at, reason } once closed, else null), branch (work.branch or null), kind (src/issues/kind.ts's), parent ({ id, title } or null),
//     context (a Task's, Criterion's or malformed child's place in its parent's plans: plansView's focus; else null),
//     children (childOf's: [{ id, title, and the fields the Issues list draws a status from }], deliverables only: never a
//     Criterion, Task or malformed record), checklists (src/issues/checklists.ts's checklistsOf over plansView: the Criteria
//     with their finding rounds and each role's Tasks by round, criteriaOf's log states where no finding exists), blockedBy and blocks ([{ id, title, open }]), attachments ([{ id, name, size }] in kata's
//     order; [] where kata has no Docbank), body, comments ([{ id (kata's uid), ref (its c:<handle>, what --reply takes),
//     author, at, body, reply ({ id, ref, kind, author, body (its first QUOTE characters) } when it answers another comment,
//     in one line), history (attemptsOf: null when the loop's records can't be found), publication (publicationOf in
//     src/publish/publication.ts, from main's .roundhouse/config.json, `kata list --status all` and the plans the loop kept under the
//     project's state dir: null outside a git repo; { error } when the config can't be read) }.
//   issue <id> comment -m <text> [--reply c:<handle>] posts the text as a kata comment, a reply to that comment of the issue
//     when --reply names one: one no longer on the issue is refused, nothing posted. Only `kata comment` runs: a comment,
//     reply or not, never changes the issue's status or releases a hold (`roundhouse reply` is that, apart).
//   issue <id> label add|rm <label> attaches or detaches a label (never `acceptance` or `source`: roundhouse sets those).
//   issue <id> blocked-by add|rm <blocker> adds or removes the one kata link "<blocker> blocks <id>" (`kata edit <id>
//     --blocked-by|--remove-blocked-by <blocker>`), the Project block's Graph's dependency editing. kata's own read of the
//     project (`kata list --status all`) is checked first (links.ts's linkRefusal: self, a parent and its own child, a
//     closed end, a duplicate, a cycle, a pair no longer linked): a refusal exits 1 with why and runs no edit. rm's blocker
//     may be another project's qualified id, as kata lists it.
//   issue <id> publication --rev <digest> [--integration issue|epic|inherit] [--publish merge|merge-request|inherit]
//     [--auto-merge true|false|inherit] [--branch <name>|inherit] changes the publication choices the issue sets (kata
//     metadata publication.*; inherit unsets one), the Project block's Publication editor. Checked first, with nothing
//     written on a refusal (exit 1, why on stderr): the issue's publication as `--json` shows it now must still have
//     editor.id <id> and editor.rev <digest> (else it changed since it was shown: stale), then publicationEdit's own checks
//     (src/publish/publication.ts: values, branch, kept plans, every plan the change reaches). Then the save is one decision:
//     its whole choice goes in publication.save (plan.ts's SAVE_CHOICE, which every planning reader takes over the per-key
//     choices) in one write on the issue's revision as read (kata --if-match), then the per-key sets and unsets, then
//     publication.save is cleared, each also on the revision the write before left. Any write to the issue since the read
//     refuses the next one: before the decision, a stale save that changed nothing; after it, the decision stands whole and
//     the error says to save again, which finishes it (publicationEdit then writes what the per-key choices still lack).
//   issue <id> criteria --json   read-only: the issue's requirements as src/issues/criteria.ts's criteriaView types them (its
//     source, digests, revisions, each acceptance child's state, the departed records its handoffs once named). A failed read
//     of the issue or its children exits 1 with nothing on stdout: never an empty list.
//   issue <id> criteria convert [--apply]   the explicit conversion of an older Issue's `## Acceptance` checklist (or one
//     written after intake, a discrepancy) into Criterion records, through intake's own import (src/issues/criteria-import.ts):
//     without --apply a read-only preview ({ id, state (none, held, ready), reason and how when held, create (the titles
//     it would create), reuse (the existing children it would keep, bodies untouched), body (the description after it) });
//     with --apply it converts, then records the converted description as the checklist baseline. A body-only Issue
//     without a checklist stays as it is. Refused (exit 1, nothing written) in a loop's session, on a claimed issue, on
//     anything but a deliverable Issue and on a held import.
//   issue <id> tasks [--role generator|evaluator] --json   read-only: the issue's agent plans (src/issues/plans.ts readPlans):
//     { issue, plans ({ generator, evaluator }: each role's fencing record, null before its first write, { error } when
//     unreadable), tasks ([{ id, uid, title, role, lineage, phase, order, criteria [{ uid, id }], state (pending, active,
//     completed, retired), closedReason, attempt, worker, op }]), problems ([{ id, problem }]: children with broken Task markers) }.
//   issue <id> task <op> … the plan writes (writePlan; taskUsage below): the role's lead, at the expected revision, under an
//     operation id. Exit 1 refused or interrupted (the same --op finishes it), 3 a conflict (reload), nothing else written.
//   issue <id> findings --json   read-only: findingsView (src/issues/findings.ts): { issue, ledger (the evidence receipts and the
//     pending upload; { error } when unreadable), owners ([{ id, uid, kind (issue, criterion), state, digest, rounds (each
//     finding with stale: its owner's digest moved since), error? }]) }.
//   issue <id> finding … the evaluator's write of one round's finding (recordFinding; findingUsage below), exit codes as task's.
//   issue <id> plans --json   read-only: plansView (src/issues/projection.ts), the one projection of the issue's plans and
//     verification from kata and the loop's records, no live session needed; on a Task, Criterion or malformed child, its
//     parent's, with focus on that child. A failed read of the issue exits 1 with nothing on stdout.
//   issue --labels               the project's label names, a JSON array.
// A failed kata call, an id kata doesn't know (or another project's: refs with a `#` are refused) exits 1 with one line on
// stderr and nothing on stdout. The writes are yours, whatever this terminal's KATA_AUTHOR and KATA_TEAMMATE say: the block
// may run in a session's pane, and a comment must never be signed with a loop role.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkoutOf, projectState, readStateDir } from "../runtime/project-state.ts";
import { runCommand, commands } from "../runtime/command.ts";
import type { RunCommand } from "../runtime/command.ts";
import { modelShown } from "../config/models.ts";
import { loadRecords, outcomeOf } from "../loop/records.ts";
import type { LogRecord, RunRecord } from "../loop/records.ts";
import { activityOf, causeOf, closureOf, issueOf, issuesOf, normalizeShow, reworkLabel, ticketOf } from "./status.ts";
import type { KataIssue, KataShow } from "./status.ts";
import { classify, isCriterion } from "./kind.ts";
import type { Kind } from "./kind.ts";
import { linkRefusal } from "./links.ts";
import { SAVE_CHOICE, readPlan } from "../publish/plan.ts";
import type { Plan } from "../publish/plan.ts";
import { publicationEdit, publicationOf } from "../publish/publication.ts";
import { isObject, readConfig } from "../config/load.ts";
import type { Config } from "../config/load.ts";
import { errCode } from "../runtime/files.ts";
import { PlanError, readPlans, writePlan } from "./plans.ts";
import type { Kata, Request } from "./plans.ts";
import { messageOf, statusOf } from "./failure.ts";
import { CHECKLIST_KEY, checklistDigest, criteriaView, departedOf, namedIds } from "./criteria.ts";
import { checkImport, importCriteria } from "./criteria-import.ts";
import type { DepartedRead } from "./criteria.ts";
import { findingsView, recordFinding } from "./findings.ts";
import { plansView } from "./projection.ts";
import type { Focus } from "./projection.ts";
import { checklistsOf } from "./checklists.ts";

// the kinds a direct lookup opens in their parent's context: never deliverables of their own
const CHILD_KINDS: readonly Kind[] = ["task", "criterion", "malformed"];
const usage = "usage: roundhouse issue <id> --json | issue <id> plans --json | issue <id> criteria --json | issue <id> criteria convert [--apply] | issue <id> comment -m <text> [--reply c:<handle>] | issue <id> label add|rm <label> | issue <id> blocked-by add|rm <blocker> | issue <id> publication --rev <digest> [--integration <v>] [--publish <v>] [--auto-merge <v>] [--branch <v>] | issue <id> tasks [--role <role>] --json | issue <id> task <op> … (roundhouse issue <id> task --help) | issue <id> findings --json | issue <id> finding … (roundhouse issue <id> finding --help) | issue --labels";
const taskUsage = `usage: roundhouse issue <id> task <op> [<task>] --role generator|evaluator --attempt <run> --rev <n> --op <id> [--json], where <op> is
  append --title <text> [--body <text>] [--phase <name>] [--order <n>] [--criterion <criterion>]...
  start <task> [--worker <name>]
  rename <task> --title <text>
  reorder <task> [--order <n>] [--phase <name>]
  complete <task> -m <findings> --evidence <kind:value>...
  retire <task> -m <reason> [--superseded-by <ref>]
  reopen <task> -m <why>
Exit 0 written (or already written by this --op), 1 refused or interrupted (retry the same --op), 2 usage, 3 conflict (reload with tasks --json).`;
const findingUsage = `usage: roundhouse issue <id> finding (--criterion <criterion> | --issue) --result passed|failed -m <reason> --commit <sha> --round <n>
  --attempt <run> --op <id> [--artifact <.evidence/file>]... [--command <cmd> --exit <code>]... [--json]
Record the evaluator's finding for one round, on a criterion or on the issue (cross-cutting proof), with at least one piece of
evidence. Exit 0 written (or already written by this --op), 1 refused or interrupted (retry the same --op), 2 usage, 3 conflict.`;
// labels roundhouse itself sets: planning marks an acceptance criterion, the sync a tracker ticket's mirror, a plan write a task
const LOCKED_LABELS: Record<string, string> = { acceptance: "acceptance marks an acceptance criterion of its parent: planning sets it", source: "source marks a tracker ticket's mirror: the sync sets it", task: "task marks a step of its parent's plan: a plan write sets it" };
const QUOTE = 200;

// roundhouse issue <id> tasks|task: src/issues/plans.ts's read and writes, its PlanError codes as exit codes.
const FLAG_KEYS: Record<string, string> = { "--role": "role", "--attempt": "attempt", "--rev": "rev", "--op": "op", "--title": "title", "--body": "body", "--phase": "phase",
	"--order": "order", "--worker": "worker", "-m": "message", "--superseded-by": "supersededBy", "--criterion": "criterion", "--evidence": "evidence" };
const MANY: Record<string, true> = { criterion: true, evidence: true };
async function planCommand(kata: Kata, id: string, verb: string, rest: string[], env: NodeJS.ProcessEnv, stdout: (t: string) => void, stderr: (t: string) => void, line: (e: unknown) => string): Promise<number> {
	const json = rest.includes("--json"), words = rest.filter((w) => w !== "--json");
	const pos: string[] = [], one: Record<string, string> = {}, many: Record<string, string[]> = { criterion: [], evidence: [] };
	for (let k = 0; k < words.length; k++) {
		const f = FLAG_KEYS[words[k]];
		if (!f) { if (words[k].startsWith("-")) { stderr(taskUsage); return 2; } pos.push(words[k]); continue; }
		const v = words[++k];
		if (v === undefined || (!MANY[f] && f in one)) { stderr(taskUsage); return 2; }
		if (MANY[f]) many[f].push(v); else one[f] = v;
	}
	const role = one.role;
	if (role !== undefined && role !== "generator" && role !== "evaluator") { stderr(taskUsage); return 2; }
	if (verb === "tasks") {
		if (pos.length || !json || Object.keys(one).some((k) => k !== "role") || many.criterion.length || many.evidence.length) { stderr(usage); return 2; }
		try { stdout(JSON.stringify(await readPlans(kata, id, role))); return 0; } catch (e) { stderr(`roundhouse issue: ${line(e)}`); return 1; }
	}
	const [op, task, ...extra] = pos;
	const int = (v: string | undefined) => (v !== undefined && /^-?\d+$/.test(v) ? Number(v) : undefined);
	const rev = int(one.rev), order = int(one.order);
	if (!role || !one.attempt || rev === undefined || !one.op || extra.length || (one.order !== undefined && order === undefined) || (op === "append") !== (task === undefined)) { stderr(taskUsage); return 2; }
	const t = task ?? "", m = one.message ?? "";
	const requests: Record<string, () => Request | null> = {
		append: () => (one.title === undefined ? null : { kind: "append", title: one.title, body: one.body, phase: one.phase, order, criteria: many.criterion }),
		start: () => ({ kind: "start", task: t, worker: one.worker ?? "" }),
		rename: () => (one.title === undefined ? null : { kind: "rename", task: t, title: one.title }),
		reorder: () => ({ kind: "reorder", task: t, order: order ?? null, phase: one.phase ?? null }),
		complete: () => ({ kind: "complete", task: t, message: m, evidence: many.evidence }),
		retire: () => ({ kind: "retire", task: t, message: m, supersededBy: one.supersededBy ?? null }),
		reopen: () => ({ kind: "reopen", task: t, message: m }),
	};
	const request = Object.hasOwn(requests, op ?? "") ? requests[op]() : null;
	if (!request) { stderr(taskUsage); return 2; }
	try {
		const r = await writePlan(kata, id, { role, attempt: one.attempt, rev, op: one.op, request }, env);
		stdout(json ? JSON.stringify(r) : `${r.applied ? "Wrote" : "Already wrote"} ${one.op} (${op} ${r.task}) to ${id}'s ${role} plan: revision ${r.rev}.`);
		return 0;
	} catch (e) {
		if (e instanceof PlanError) { stderr(`roundhouse issue: ${e.message}${e.code === "refused" ? ": nothing written" : ""}`); return e.code === "conflict" ? 3 : 1; }
		stderr(`roundhouse issue: ${op} interrupted (${line(e)}): retry it with the same --op to finish it`);
		return 1;
	}
}

// roundhouse issue <id> findings|finding: src/issues/findings.ts's read and write, exit codes as planCommand's.
const FINDING_FLAGS: Record<string, string> = { "--criterion": "criterion", "--result": "result", "-m": "reason", "--commit": "commit", "--round": "round", "--attempt": "attempt", "--op": "op" };
async function findingCommand(kata: Kata, id: string, verb: string, rest: string[], env: NodeJS.ProcessEnv, cwd: string, stdout: (t: string) => void, stderr: (t: string) => void, line: (e: unknown) => string): Promise<number> {
	const json = rest.includes("--json"), words = rest.filter((w) => w !== "--json");
	if (verb === "findings") {
		if (words.length || !json) { stderr(usage); return 2; }
		try { stdout(JSON.stringify(findingsView(normalizeShow(await kata("show", id))))); return 0; } catch (e) { stderr(`roundhouse issue: ${line(e)}`); return 1; }
	}
	const one: Record<string, string> = {}, artifacts: string[] = [], commands: string[] = [], exits: string[] = [];
	let issue = false;
	for (let k = 0; k < words.length; k++) {
		const w = words[k], v = words[k + 1];
		if (w === "--issue") { issue = true; continue; }
		const list = w === "--artifact" ? artifacts : w === "--command" ? commands : w === "--exit" ? exits : null, f = FINDING_FLAGS[w];
		if (v === undefined || (!list && (!f || f in one))) { stderr(findingUsage); return 2; }
		if (list) list.push(v); else one[f] = v;
		k++;
	}
	const round = /^\d+$/.test(one.round ?? "") ? Number(one.round) : NaN;
	if (issue === ("criterion" in one) || !one.result || one.reason === undefined || !one.commit || Number.isNaN(round) || !one.attempt || !one.op
		|| commands.length !== exits.length || exits.some((x) => !/^-?\d+$/.test(x))) { stderr(findingUsage); return 2; }
	try {
		const r = await recordFinding(kata, id, { attempt: one.attempt, op: one.op, round, criterion: issue ? null : one.criterion, result: one.result, reason: one.reason, commit: one.commit,
			artifacts, commands: commands.map((command, n) => ({ command, exit: Number(exits[n]) })) }, env, { root: cwd });
		stdout(json ? JSON.stringify(r) : `${r.applied ? "Recorded" : "Already recorded"} ${one.op}: round ${r.round} on ${r.owner}, ${r.evidence.length} piece${r.evidence.length === 1 ? "" : "s"} of evidence.`);
		return 0;
	} catch (e) {
		if (e instanceof PlanError) { stderr(`roundhouse issue: ${e.message}${e.code === "refused" ? ": nothing written" : ""}`); return e.code === "conflict" ? 3 : 1; }
		stderr(`roundhouse issue: finding ${one.op} interrupted (${line(e)}): retry it with the same --op to finish it`);
		return 1;
	}
}

// what a record says an attempt changed among the acceptance entries: { id, from, to } each
const changedOf = (r: LogRecord) => {
	const a = r.handoff?.acceptance, changed = isObject(a) ? a.changed : undefined;
	return Array.isArray(changed) ? changed.filter(isObject) : [];
};
const CRITERIA_LABELS: Record<string, string> = { passed: "Passed", "needs-work": "Needs work", "not-reviewed": "Not yet reviewed" };

// The acceptance criteria among kata show's children (src/issues/kind.ts: never a task), each { id, title, state, label }: passed (closed as done), closed
// (closed any other way: label says how), needs-work (open after an evaluator reviewed the issue since the criterion
// existed, or reopened by one), else not-reviewed. logged: the issue's log.jsonl records.
export function criteriaOf(children: KataIssue[], logged: LogRecord[]) {
	const reviews = logged.filter((r) => r.role === "evaluator").map((r) => Date.parse(r.end ?? r.start ?? ""));
	const reopened = new Set(logged.flatMap((r) => changedOf(r).filter((c) => c.from === "closed").map((c) => c.id)));
	return children.filter(isCriterion).map((c) => {
		const closure = closureOf(c), made = Date.parse(c.created_at ?? "");
		const state = closure ? (closure.delivered ? "passed" : "closed")
			: reopened.has(c.short_id) || reviews.some((t) => !(t < made)) ? "needs-work" : "not-reviewed";
		return { id: c.short_id, title: c.title ?? null, state, label: CRITERIA_LABELS[state] ?? closure?.label };
	});
}

// A child as the Issues list reads an issue (issueView's row fields its status is drawn from, the same rules): closed and
// note (closureOf's label) once closed; else ticket (ticketOf), activity (activityOf, kata's alone: what only the loop
// knows is the list's own row's), attention (work.attention while it isn't ok), hold (a blocked one's cause) and blockers
// (its open blocked-by issues), each only when set.
function childOf(c: KataIssue) {
	const head = { id: c.short_id, title: c.title ?? null }, closure = closureOf(c);
	if (closure) return { ...head, closed: true, note: closure.label };
	const ticket = ticketOf(c), activity = activityOf(c), att = c.metadata?.["work.attention"], { hold } = causeOf(c);
	const blockers = (c.blocked_by ?? []).filter((b) => b.status !== "closed").length;
	return { ...head, ...(ticket ? { ticket } : {}), ...(activity ? { activity } : {}), ...(att && att !== "ok" ? { attention: att } : {}),
		...(hold ? { hold } : {}), ...(blockers ? { blockers } : {}) };
}

// What an attempt's outcome says to a person (outcomeOf's, per role).
const OUTCOMES: Record<string, string> = { closed: "Closed", "needs-human": "Needs you", blocked: "Blocked", approved: "Approved", "to review": "Sent for review",
	unfinished: "Unfinished", failed: "Failed", interrupted: "Interrupted", "tab closed": "Tab closed" };
const REWORKED: Record<string, string> = { Revising: "Revision", Fixing: "Fix", Rebasing: "Rebase" };
const ms = (t: number | string | undefined): number => (typeof t === "number" ? t : Date.parse(t ?? ""));
export interface Attempt {
	run: string | null; role: string | null; label: string; cause: string | null; start: string | null; end: string | null; ran: number | null; running: boolean;
	outcome: string; cost: number | null; model: string | null; message: unknown; blocker: unknown; commit: string | null; evidence: string[];
	criteria: { id: unknown; result: string }[]; worktree: string | null; notes: string[];
}
// An issue's attempts, newest first, from its log.jsonl records (logged) and the running sessions' run records (running):
// { attempts: [{ run, role, label (Implementation, Revision, Fix, Rebase, Review, else the role), cause (why it was sent
// back: review, verification or conflict; null for none), start, end (null while it runs), ran (ms; null unknown), running,
// outcome, cost (USD; null: not recorded, never 0), model (model:effort as it ran; null: not recorded), message (its handoff
// in one line), blocker, commit, evidence ([paths]), criteria ([{ id, result: passed | failed }]: what it closed or reopened),
// worktree, notes (the loop's diagnostics) }], ran (the known durations' sum), cost (the known costs' sum, null when none is
// known), unknownCost (how many attempts' cost isn't known) }. A running one's cost and end are unknown, not 0.
export function attemptsOf(logged: LogRecord[], running: RunRecord[]) {
	const label = (r: { role?: string | null; cause?: string | null }) => (r.role === "evaluator" ? "Review" : r.role === "generator" ? REWORKED[reworkLabel(r.cause) ?? ""] ?? "Implementation" : r.role ?? "Session");
	const iso = (t: number | string | undefined) => (Number.isFinite(ms(t)) ? new Date(ms(t)).toISOString() : null);
	const done = logged.map((r): Attempt => {
		const h = r.handoff ?? {}, rep = h.reported ?? null, o = outcomeOf(r);
		const sentBack = o === "sent back" ? (r.role === "evaluator" ? "Changes requested" : "Sent back") : null;
		return { run: r.runId ?? null, role: r.role ?? null, label: label(r), cause: r.cause ?? null, start: iso(r.start), end: iso(r.end),
			ran: Number.isFinite(ms(r.end) - ms(r.start)) ? ms(r.end) - ms(r.start) : null, running: false, outcome: sentBack ?? OUTCOMES[o] ?? o,
			cost: typeof r.omp?.cost === "number" ? r.omp.cost : null, model: modelShown(r) || null, message: h.message ?? null, blocker: h.blocker ?? null,
			commit: rep?.commit ?? h.commit ?? null, evidence: rep?.evidence ?? [],
			criteria: changedOf(r).flatMap((c) => { const result = c.to === "closed" ? "passed" : c.from === "closed" ? "failed" : null; return result ? [{ id: c.id, result }] : []; }),
			worktree: r.wt ?? null, notes: (r.notes ?? []).slice(0, 5) };
	});
	const live = running.map((r): Attempt => ({ run: r.runId, role: r.role ?? null, label: label(r), cause: r.cause ?? null, start: iso(r.start), end: null, ran: null, running: true,
		outcome: r.state === "blocked" ? "Stuck: needs clearing" : "Running", cost: null, model: modelShown(r) || null, message: null, blocker: null, commit: null,
		evidence: [], criteria: [], worktree: r.wt ?? null, notes: r.state === "blocked" ? (r.notes ?? []).slice(0, 5) : [] }));
	const attempts = [...done, ...live].sort((a, b) => (ms(b.start ?? undefined) || 0) - (ms(a.start ?? undefined) || 0));
	const known = attempts.filter((a) => a.cost !== null);
	return { attempts, ran: attempts.reduce((s, a) => s + (a.ran ?? 0), 0), cost: known.length ? known.reduce((s, a) => s + (a.cost ?? 0), 0) : null, unknownCost: attempts.length - known.length };
}

// the issue's finished sessions' log.jsonl records and its running sessions' run records
interface IssueRecords { logged: LogRecord[]; running: RunRecord[] }

// The issue's log.jsonl records, oldest first (only lines naming it are parsed; a torn one is skipped), and its sessions'
// run records; null when there's no project state dir to read them from.
async function recordsOf(run: RunCommand, cwd: string, env: NodeJS.ProcessEnv, id: string): Promise<IssueRecords | null> {
	const dir = await readStateDir(run, cwd, { env });
	if (!dir) return null;
	const needle = JSON.stringify(id);
	let text = "";
	try { text = readFileSync(join(dir, "log.jsonl"), "utf8"); } catch (e) { if (errCode(e) !== "ENOENT") throw e; }
	// every field of a LogRecord is optional, so an object naming this issue is one
	const isLogged = (v: unknown): v is LogRecord => isObject(v) && v.id === id;
	const logged = text.split("\n").filter((l) => l.includes(needle)).flatMap((l) => { try { const r: unknown = JSON.parse(l); return isLogged(r) ? [r] : []; } catch { return []; } });
	return { logged, running: loadRecords(join(dir, "runs")).records.filter((r) => r.id === id) };
}

// What publication reads besides kata: { defaults (main's config), kept (readPlan's), branchTaken (name) }, { error } when
// the config can't be read, or null outside a git repo. Main's config is the main checkout's, as the loop reads it.
interface Planning { defaults: Config; kept: (id: string) => Plan | null; branchTaken: (name: string) => Promise<boolean> }
async function planning(run: RunCommand, cwd: string, env: NodeJS.ProcessEnv): Promise<Planning | { error: string } | null> {
	const checkout = await checkoutOf(run, cwd, env);
	if (!checkout) return null;
	const state = await projectState(checkout, { env }); // no state: no kept plans yet
	try {
		return { defaults: readConfig(checkout.root, env).config, kept: (id) => (state.ok ? readPlan(state.dir, id) : null),
			branchTaken: async (name) => (await run(["git", "rev-parse", "--verify", "-q", `refs/heads/${name}`], { cwd, env })).code === 0 };
	} catch (e) { return { error: messageOf(e).split("\n")[0] }; }
}

export interface IssueDeps {
	argv: string[]; cwd?: string; env?: NodeJS.ProcessEnv; run?: RunCommand; stdout?: (text: string) => void; stderr?: (text: string) => void;
}

export async function main({ argv, cwd = process.cwd(), env: processEnv = process.env, run = runCommand, stdout = console.log, stderr = console.error }: IssueDeps): Promise<number> {
	const env: NodeJS.ProcessEnv = { ...processEnv };
	delete env.KATA_TEAMMATE;
	delete env.KATA_AUTHOR;
	const { must, kata } = commands(run, { cwd, env, timeout: 20_000 });
	const line = (e: unknown) => messageOf(e).split("\n").find((l) => l.trim()) ?? String(e);
	const args = argv.slice(1);
	if (args.length === 1 && args[0] === "--labels") {
		try {
			const labels = await kata("labels");
			stdout(JSON.stringify((isObject(labels) && Array.isArray(labels.labels) ? labels.labels : []).flatMap((l: unknown) => (isObject(l) && typeof l.label === "string" ? [l.label] : []))));
			return 0;
		} catch (e) { stderr(`roundhouse issue: ${line(e)}`); return 1; }
	}
	const [id, verb, ...rest] = args;
	if (id && !id.startsWith("-") && !id.includes("#") && verb === "blocked-by") {
		const [op, blocker] = rest;
		if (rest.length !== 2 || !(op === "add" || op === "rm") || !/^([\w.-]+#)?[\w-]+$/.test(blocker ?? "") || (op === "add" && blocker.includes("#"))) { stderr(usage); return 2; }
		try {
			const issues = issuesOf(await kata("list", "--status", "all", "--limit", "0"));
			const why = linkRefusal(issues, op, blocker, id);
			if (why) { stderr(`${why} Nothing changed.`); return 1; }
			await must(["kata", "edit", id, op === "add" ? "--blocked-by" : "--remove-blocked-by", blocker]);
		} catch (e) { stderr(`roundhouse issue: ${line(e)}`); return 1; }
		stdout(op === "add" ? `${blocker} now blocks ${id}.` : `${blocker} no longer blocks ${id}.`);
		return 0;
	}
	if (id && !id.startsWith("-") && !id.includes("#") && (verb === "comment" || verb === "label")) {
		const comment = verb === "comment";
		// comment: -m <text>, then optionally --reply <ref>
		const reply = comment && rest.length === 4 && rest[2] === "--reply" ? rest[3] : null;
		if (comment ? !(rest[0] === "-m" && (rest.length === 2 || (rest.length === 4 && reply !== null))) : !(rest.length === 2 && (rest[0] === "add" || rest[0] === "rm"))) { stderr(usage); return 2; }
		const [a, b] = rest;
		if (comment && !b.trim()) { stderr("Empty comment: nothing posted."); return 2; }
		if (reply !== null && !/^c:[0-9a-z]+$/.test(reply)) { stderr(`${usage}\n--reply takes a comment's c:<handle>.`); return 2; }
		if (!comment && !b.trim()) { stderr("Empty label: nothing changed."); return 2; }
		if (!comment && Object.hasOwn(LOCKED_LABELS, b.trim())) { stderr(`${LOCKED_LABELS[b.trim()]}: nothing changed.`); return 2; }
		try {
			// a reply's target must still be a comment of this issue, as kata shows it now
			if (reply !== null && !normalizeShow(await kata("show", id)).comments.some((c) => c.handle === reply)) {
				stderr(`That comment is no longer on ${id}: nothing posted.`);
				return 1;
			}
			await must(comment ? ["kata", "comment", id, ...(reply ? ["--reply", reply] : []), "-m", b.trimEnd()] : ["kata", "label", a, id, b.trim()]);
		} catch (e) { stderr(`roundhouse issue: ${line(e)}`); return 1; }
		stdout(comment ? `Posted your ${reply ? "reply" : "comment"} on ${id}.` : `${a === "add" ? "Added" : "Removed"} label ${b.trim()} ${a === "add" ? "to" : "from"} ${id}.`);
		return 0;
	}
	if (id && !id.startsWith("-") && !id.includes("#") && verb === "publication") {
		const FLAGS: Record<string, string> = { "--rev": "rev", "--integration": "integration", "--publish": "publish", "--auto-merge": "autoMerge", "--branch": "branch" };
		const opts: Record<string, string> = {};
		for (let k = 0; k < rest.length; k += 2) {
			const f = FLAGS[rest[k]];
			if (!f || rest[k + 1] === undefined || f in opts) { stderr(usage); return 2; }
			opts[f] = rest[k + 1];
		}
		const { rev, ...asked } = opts;
		if (!rev || !Object.keys(asked).length) { stderr(usage); return 2; }
		const changes = Object.fromEntries(Object.entries(asked).map(([k, v]) => [k, v === "inherit" ? null : k === "autoMerge" ? (v === "true" ? true : v === "false" ? false : v) : v]));
		try {
			const p = await planning(run, cwd, env);
			if (!p) { stderr("roundhouse issue: not in a git repo: nothing changed."); return 1; }
			if ("error" in p) { stderr(`roundhouse issue: ${p.error}: nothing changed.`); return 1; }
			const issues = issuesOf(await kata("list", "--status", "all", "--limit", "0"));
			const shown = publicationOf(p.defaults, issues, p.kept, id);
			if (!shown) { stderr(`${id} isn't one of this project's issues: nothing changed.`); return 1; }
			if (shown.editor?.id !== id || shown.editor.rev !== rev) { stderr(`${id}'s publication changed since it was shown: nothing changed. Look at it again and save once more.`); return 1; }
			const branch = changes.branch, taken = typeof branch === "string" && branch ? await p.branchTaken(branch) : false;
			const edit = publicationEdit(p.defaults, issues, p.kept, id, changes, () => taken);
			if ("problem" in edit) { stderr(`${edit.problem}: nothing changed.`); return 1; }
			// each write only on the revision the one before left: a newer save, or any other write, stops this one
			let at = issues.find((i) => i.short_id === id)?.revision;
			if (!Number.isInteger(at)) { stderr(`roundhouse issue: kata gave no revision for ${id}: nothing changed.`); return 1; }
			const write = async ([op, key, value]: string[]) => {
				const done = await kata("meta", op, id, key, ...(op === "set" ? [value] : []), "--if-match", String(at));
				const next = isObject(done) ? issueOf(done.issue).revision : undefined;
				if (next === undefined) throw new Error(`kata gave no revision for ${id}`);
				at = next;
			};
			try { await write(["set", SAVE_CHOICE, edit.save]); } catch (e) {
				if (statusOf(e) === 6) { stderr(`${id}'s publication changed since it was shown: nothing changed. Look at it again and save once more.`); return 1; }
				throw e;
			}
			try {
				for (const w of edit.writes) await write(w);
				await write(["unset", SAVE_CHOICE]);
			} catch (e) {
				stderr(`${statusOf(e) === 6 ? `${id} changed while it was saved` : `roundhouse issue: ${line(e)}`}: the save stopped before it finished. ${id}'s publication stands whole as its newest save decided: look at it again and save once more to finish it.`);
				return 1;
			}
		} catch (e) { stderr(`roundhouse issue: ${line(e)}`); return 1; }
		stdout(`Saved ${id}'s publication.`);
		return 0;
	}
	if (id && !id.startsWith("-") && !id.includes("#") && verb === "criteria" && rest[0] === "convert") {
		const apply = rest.includes("--apply");
		if (rest.slice(1).some((a) => a !== "--apply" && a !== "--json") || rest.length > 3) { stderr(usage); return 2; }
		if (apply && processEnv.ROUNDHOUSE_MANAGED === "1") { stderr("roundhouse issue: converting an issue's requirements is a person's decision, never a loop session's: nothing written."); return 1; }
		const show = async (ref: string) => normalizeShow(await kata("show", ref));
		try {
			const shown = await show(id), i = shown.issue;
			const kind = classify(i).kind;
			if (kind !== "issue" || shown.labels.some((l) => l.label === "source")) { stderr(`roundhouse issue: ${id} is ${kind === "issue" ? "a tracker ticket's mirror" : `a ${kind}`}, not an issue with requirements of its own: nothing ${apply ? "written" : "to convert"}.`); return 1; }
			const check = checkImport(shown);
			const preview = { id, state: check.state, ...(check.state === "held" ? { reason: check.reason, how: check.how } : {}),
				create: check.state === "ready" ? check.missing.map((m) => m.title) : [], reuse: check.state === "ready" ? check.reused : [],
				body: check.state === "ready" ? check.stripped : null };
			if (!apply) { stdout(JSON.stringify(preview)); return 0; }
			if (check.state === "held") { stderr(`roundhouse issue: ${check.reason}. ${check.how}: nothing written.`); return 1; }
			if (check.state === "none") { stdout(JSON.stringify({ ...preview, converted: false })); return 0; }
			if (i.owner) { stderr(`roundhouse issue: ${id} is claimed by ${i.owner}, whose session works from its text: nothing written. Convert it once that session ends.`); return 1; }
			const done = await importCriteria(id, { show, write: (args) => must(["kata", ...args]) });
			if (done.state === "held") { stderr(`roundhouse issue: ${done.reason}. ${done.how}.`); return 1; }
			// the description as converted is the new baseline: unchanged from here on, it holds nothing
			await must(["kata", "meta", "set", id, CHECKLIST_KEY, checklistDigest((await show(id)).issue.body ?? "")]);
			stdout(JSON.stringify({ ...preview, converted: done.state === "imported", ...(done.state === "imported" ? { created: done.created, reused: done.reused } : {}) }));
		} catch (e) { stderr(`roundhouse issue: ${statusOf(e) === 4 ? `kata doesn't know ${id} in this project` : line(e)}`); return 1; }
		return 0;
	}
	// the criteria read's departed records: the ids the issue's handoffs named that are no longer its children
	const departedFor = (shown: KataShow, logged: LogRecord[]) => Promise.all(namedIds(shown, logged).map(async (ref) => departedOf(ref,
		await kata("show", ref).then((s): DepartedRead => ({ shown: normalizeShow(s) }), (e: unknown): DepartedRead => (statusOf(e) === 4 ? { missing: true } : { error: line(e) })))));
	if (id && !id.startsWith("-") && !id.includes("#") && (verb === "criteria" || verb === "plans")) {
		if (rest.length !== 1 || rest[0] !== "--json") { stderr(usage); return 2; }
		let raw: unknown;
		try { raw = await kata("show", id); } catch (e) {
			stderr(statusOf(e) === 4 ? `roundhouse issue: kata doesn't know ${id} in this project` : `roundhouse issue: ${line(e)}`);
			return 1;
		}
		try {
			let shown = normalizeShow(raw), focus: string | null = null;
			// a direct lookup of a Task, Criterion or malformed child answers its parent's plans, at that child
			if (verb === "plans" && CHILD_KINDS.includes(classify(shown.issue).kind) && shown.issue.parent?.short_id) {
				focus = shown.issue.short_id ?? id;
				shown = normalizeShow(await kata("show", shown.issue.parent.short_id));
			}
			const records = await recordsOf(run, cwd, env, shown.issue.short_id ?? id), departed = await departedFor(shown, records?.logged ?? []);
			stdout(JSON.stringify(verb === "criteria" ? criteriaView(shown, departed)
				: plansView(shown, { history: records ? attemptsOf(records.logged, records.running).attempts : null, departed, focus })));
		} catch (e) { stderr(`roundhouse issue: ${line(e)}`); return 1; }
		return 0;
	}
	if (id && !id.startsWith("-") && !id.includes("#") && (verb === "tasks" || verb === "task")) return planCommand(kata, id, verb, rest, processEnv, stdout, stderr, line);
	if (id && !id.startsWith("-") && !id.includes("#") && (verb === "findings" || verb === "finding")) return findingCommand(kata, id, verb, rest, processEnv, cwd, stdout, stderr, line);
	const ids = args.filter((a) => a !== "--json");
	if (ids.length !== 1 || ids[0].startsWith("-") || ids[0].includes("#") || !argv.includes("--json")) { stderr(usage); return 2; }
	let shown;
	try {
		shown = normalizeShow(await kata("show", ids[0]));
	} catch (e) {
		stderr(statusOf(e) === 4 ? `roundhouse issue: kata doesn't know ${ids[0]} in this project` : `roundhouse issue: ${line(e)}`);
		return 1;
	}
	const i = shown.issue, m = i.metadata ?? {};
	// links: blocks from → to (kata's); the related issues' titles from their own show (null when that read fails)
	const blocks = shown.links.filter((l) => l.type === "blocks");
	const blockedBy = blocks.filter((l) => l.to.short_id === i.short_id).map((l) => l.from), blocking = blocks.filter((l) => l.from.short_id === i.short_id).map((l) => l.to);
	// kata answers the files as an object keyed by attachment id (ULIDs: JSON keeps their order); without a Docbank it fails with
	// the code docbank_not_configured, which is no files, not a failed read
	const files = () => kata("docbank", "attachments", "ls", ids[0]).then((r) => {
		const listed = isObject(r) && isObject(r.attachments) ? r.attachments : {};
		return Object.entries(listed).map(([id, a]) => { const f = isObject(a) ? a : {}; return { id, name: f.name ?? id, size: f.size ?? null }; });
	}, (e: unknown) => (messageOf(e).includes("docbank_not_configured") ? [] : Promise.reject(e)));
	let shows: Map<string, unknown>, attachments: { id: string; name: unknown; size: unknown }[], records: IssueRecords | null, publication: unknown;
	try {
		[shows, attachments, records, publication] = await Promise.all([
			Promise.all([...new Set([i.parent?.short_id, ...blockedBy.map((b) => b.short_id), ...blocking.map((b) => b.short_id)].filter((ref): ref is string => Boolean(ref)))]
				.map(async (ref): Promise<[string, unknown]> => [ref, await kata("show", ref).catch(() => null)])).then((e) => new Map(e)),
			files(),
			recordsOf(run, cwd, env, i.short_id ?? ids[0]),
			planning(run, cwd, env).then(async (p) => (!p || "error" in p ? p
				: publicationOf(p.defaults, issuesOf(await kata("list", "--status", "all", "--limit", "0")), p.kept, i.short_id ?? ids[0]))).catch((e: unknown) => ({ error: line(e) })),
		]);
	} catch (e) { stderr(`roundhouse issue: ${line(e)}`); return 1; }
	const titleOf = (ref: string | undefined) => { const s = shows.get(ref ?? ""); return isObject(s) && isObject(s.issue) && typeof s.issue.title === "string" ? s.issue.title : null; };
	const rel = (b: KataIssue) => ({ id: b.short_id, title: titleOf(b.short_id), open: b.status !== "closed" });
	const closed = i.status === "closed", kind = classify(i, { children: shown.children }).kind;
	// a Task, Criterion or malformed child keeps its parent's context: where it sits in the parent's plans (null when the
	// parent can't be read)
	let context: Focus | null = null;
	if (CHILD_KINDS.includes(kind) && i.parent?.short_id && shows.get(i.parent.short_id)) {
		try { context = plansView(normalizeShow(shows.get(i.parent.short_id)), { focus: i.short_id ?? ids[0] }).focus; } catch { /* unreadable parent: no context */ }
	}
	stdout(JSON.stringify({
		id: i.short_id, kind, title: i.title ?? null, status: m["work.status"] ?? null,
		attention: m["work.attention"] && m["work.attention"] !== "ok" ? { state: m["work.attention"], message: m["work.attention_msg"] ?? null } : null,
		owner: i.owner ?? null, priority: i.priority ?? null, labels: shown.labels.map((l) => l.label),
		created: i.created_at ?? null, updated: i.updated_at ?? null, closed: closed ? { at: i.closed_at ?? null, reason: i.closed_reason ?? null } : null,
		branch: m["work.branch"] ?? null,
		parent: i.parent ? { id: i.parent.short_id, title: titleOf(i.parent.short_id) } : null, context,
		children: shown.children.filter((c) => !CHILD_KINDS.includes(classify(c, { parent: i.short_id }).kind)).map(childOf),
		checklists: checklistsOf(plansView(shown), criteriaOf(shown.children, records?.logged ?? [])),
		blockedBy: blockedBy.map(rel), blocks: blocking.map(rel), attachments,
		body: i.body ?? "",
		comments: shown.comments.toSorted((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? "")).map((c) => ({
			id: c.uid ?? null, ref: c.handle ?? null, author: c.author ?? null, at: c.created_at ?? null, body: c.body ?? "",
			reply: c.reply_to_uid ? { id: c.reply_to_uid, ref: c.reply?.handle ?? null, kind: c.reply_kind ?? c.reply?.kind ?? "reply", author: c.reply?.author ?? null, body: String(c.reply?.body ?? "").slice(0, QUOTE) } : null })),
		history: records ? attemptsOf(records.logged, records.running) : null,
		publication: isObject(publication) && publication.error ? { error: publication.error } : publication ?? null,
	}));
	return 0;
}
