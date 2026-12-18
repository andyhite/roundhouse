// An Issue's agent plans: its Task children, per role, and the typed operations the role's lead writes them with
// (docs/agent-plans.md#operations). Ordinary TypeScript on an injected kata, callable without OMP or a UI; `roundhouse
// issue <id> tasks|task` (src/issues/issue.ts) is its CLI.
//
// Fencing (docs/agent-plans-capabilities.md K3–K7): kata's ownership and the parent's revision fence nothing across
// checkouts, so each role's plan has ONE record on the Issue, metadata roundhouse.plan.<role> (PlanRecord: lineage,
// revision, writer attempt, the pending operation, the last receipt), compare-and-swapped (--if-value, --if-absent for
// the first) on every write. A write is three steps: CAS the record to hold the pending operation (this is where a new
// lead takes the plan over), the one kata effect, CAS the record to rev+1 with the receipt. Every effect replays
// safely (a create finds its own child by roundhouse.op and carries an idempotency key; a title or meta write sets the
// same value; close and reopen do nothing when already done), so whoever writes next finishes an interrupted one first,
// and a retried operation id answers its receipt instead of writing twice. A stale worker's CAS fails: it can add noise
// (an unconditional kata write landing late, K6) but never advances the plan.
//
// Only the role's lead writes: the Issue's kata owner is the role and its work.run is the caller's attempt. There is no
// replace or delete: an empty client never removes a Task; a Task leaves the plan only by retire, with a reason.
// Rounds (docs/agent-plans.md#rounds-and-settlement-shipped): a generator's plan has one lineage, so a replacement after
// a rejection continues it with every Task as it was; each new evaluator attempt starts the next review round (lineage
// + 1) on its first write, and an earlier round's Tasks stay as they ended, writable only by retire. unsettled is the
// check a successful handoff, a pass and a publication make: it never closes anything itself.
// Writers stay off unless ROUNDHOUSE_PLAN_WRITES=isolated, and always off inside a managed session (writesRefusal).
import { createHash } from "node:crypto";
import { classify, isObj, labelsOf, metaOf, KIND_KEY, ROLE_KEY, TASK_LABEL, VERSION_KEY } from "./kind.ts";
import { normalizeShow } from "./status.ts";
import type { KataIssue, KataShow } from "./status.ts";
import { messageOf, statusOf } from "./failure.ts";

export type Kata = (...args: string[]) => Promise<unknown>;
export type Role = "generator" | "evaluator";
export const ROLES: readonly Role[] = ["generator", "evaluator"];
export const planKey = (role: Role) => `roundhouse.plan.${role}`;
export const LINEAGE_KEY = "roundhouse.lineage", PHASE_KEY = "roundhouse.phase", ORDER_KEY = "roundhouse.order", CRITERIA_KEY = "roundhouse.criteria",
	OP_KEY = "roundhouse.op", ATTEMPT_KEY = "roundhouse.attempt", WORKER_KEY = "roundhouse.worker";

export type Action =
	| { kind: "append"; title: string; body: string; phase: string; order: number; criteria: string[]; lineage: number }
	| { kind: "start"; task: string; worker: string }
	| { kind: "rename"; task: string; title: string }
	| { kind: "reorder"; task: string; order: number | null; phase: string | null }
	| { kind: "complete"; task: string; message: string; evidence: string[] }
	| { kind: "retire"; task: string; message: string; supersededBy: string | null }
	| { kind: "reopen"; task: string; message: string };
// What a caller asks: an append without its order and lineage (the write resolves them), any other action whole.
export type Request = { kind: "append"; title: string; body?: string; phase?: string; order?: number; criteria?: string[] } | Exclude<Action, { kind: "append" }>;

export interface Receipt { op: string; rev: number; task: string }
export interface PlanRecord { version: 1; lineage: number; rev: number; writer: string | null; pending: { op: string; attempt: string; action: Action } | null; last: Receipt | null }

// Why a write didn't happen. conflict: the plan or the record moved on (reload, then decide again); refused: not
// allowed or invalid (nothing written); interrupted: kata failed mid-operation (retry the same op to finish it).
export class PlanError extends Error {
	constructor(readonly code: "conflict" | "refused" | "interrupted", message: string) { super(message); }
}
const refuse = (m: string) => new PlanError("refused", m), conflict = (m: string) => new PlanError("conflict", m);

// The gate: null when this process may write plans, else why not. Shared projects stay off (docs/agent-plans.md
// #coordination-and-activation): only an isolated project opts in, and no managed session writes through the CLI.
export function writesRefusal(env: NodeJS.ProcessEnv): string | null {
	if (env.ROUNDHOUSE_MANAGED === "1") return "plan writes are off in a managed session";
	if (env.ROUNDHOUSE_PLAN_WRITES !== "isolated") return "plan writes are off: they are enabled only for an isolated project (ROUNDHOUSE_PLAN_WRITES=isolated)";
	return null;
}

// The record as stored: { record, raw } (raw: the exact string to compare-and-swap against; undefined when absent), or
// a refusal when it can't be read: writes stop rather than guess.
function recordOf(meta: Record<string, unknown>, role: Role): { record: PlanRecord | null; raw: string | undefined } {
	const raw = meta[planKey(role)];
	if (raw === undefined) return { record: null, raw: undefined };
	let v: unknown;
	try { v = typeof raw === "string" ? JSON.parse(raw) : undefined; } catch { /* unreadable below */ }
	if (!isObj(v) || v.version !== 1 || !Number.isInteger(v.rev) || !Number.isInteger(v.lineage) || (v.writer !== null && typeof v.writer !== "string"))
		throw refuse(`${planKey(role)} can't be read: plan writes stop until a person repairs it`);
	return { record: v as unknown as PlanRecord, raw: String(raw) };
}

export type TaskState = "pending" | "active" | "completed" | "retired";
export interface TaskView {
	id: string; uid: string | null; title: string; role: Role; lineage: number; phase: string | null; order: number | null;
	criteria: { uid: string; id: string | null }[]; state: TaskState; closedReason: string | null; attempt: string | null; worker: string | null; op: string | null;
}
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const num = (v: unknown): number | null => { const n = typeof v === "string" && v.trim() ? Number(v) : typeof v === "number" ? v : NaN; return Number.isFinite(n) ? n : null; };
const criteriaUids = (v: unknown): string[] => { try { const a: unknown = JSON.parse(String(v ?? "[]")); return Array.isArray(a) ? a.filter((x): x is string => typeof x === "string") : []; } catch { return []; } };

function taskView(c: KataIssue, byUid: Map<string, string>): TaskView {
	const m = metaOf(c), closed = c.status === "closed";
	return {
		id: c.short_id ?? "", uid: c.uid ?? null, title: c.title ?? "", role: m[ROLE_KEY] === "evaluator" ? "evaluator" : "generator",
		lineage: num(m[LINEAGE_KEY]) ?? 1, phase: str(m[PHASE_KEY]), order: num(m[ORDER_KEY]),
		criteria: criteriaUids(m[CRITERIA_KEY]).map((uid) => ({ uid, id: byUid.get(uid) ?? null })),
		state: closed ? (c.closed_reason === "done" ? "completed" : "retired") : str(m[ATTEMPT_KEY]) ? "active" : "pending",
		closedReason: closed ? c.closed_reason ?? null : null, attempt: str(m[ATTEMPT_KEY]), worker: str(m[WORKER_KEY]), op: str(m[OP_KEY]),
	};
}

interface Read { id: string; uid: string; owner: string | null; run: string | null; open: boolean; deliverable: boolean; meta: Record<string, unknown>; children: KataIssue[] }
async function readIssue(kata: Kata, id: string): Promise<Read> {
	const shown = normalizeShow(await kata("show", id)), i = shown.issue, k = classify(i, { children: shown.children }).kind;
	if (!i.uid) throw new Error(`kata gave no uid for ${id}`);
	return { id: i.short_id ?? id, uid: i.uid, owner: i.owner ?? null, run: str(metaOf(i)["work.run"]), open: i.status !== "closed", deliverable: k === "issue" || k === "epic", meta: metaOf(i), children: shown.children };
}
const taskOf = (r: Read, c: KataIssue) => classify(c, { parent: r.id }).kind === "task";

export interface Plans {
	issue: string;
	plans: Record<Role, (PlanRecord & { error?: undefined }) | { error: string } | null>;
	tasks: TaskView[];
	problems: { id: string; problem: string }[]; // children carrying Task markers that don't hold together (kind.ts: malformed)
}
// Every Task child of the Issue (role, then lineage, then order, then id), each role's plan record, and the children
// whose Task markers are malformed. role filters the tasks. plansOf is the pure read of a show; readPlans reads it.
export function plansOf(shown: KataShow, role?: Role): Plans {
	const id = shown.issue.short_id ?? "", meta = metaOf(shown.issue);
	const byUid = new Map(shown.children.flatMap((c) => (c.uid && c.short_id ? [[c.uid, c.short_id] as [string, string]] : [])));
	const plans = Object.fromEntries(ROLES.map((ro) => { try { return [ro, recordOf(meta, ro).record]; } catch (e) { return [ro, { error: messageOf(e) }]; } })) as Plans["plans"];
	const tasks = shown.children.filter((c) => classify(c, { parent: id }).kind === "task").map((c) => taskView(c, byUid)).filter((t) => !role || t.role === role)
		.sort((a, b) => a.role.localeCompare(b.role) || a.lineage - b.lineage || (a.order ?? Infinity) - (b.order ?? Infinity) || a.id.localeCompare(b.id));
	const problems = shown.children.flatMap((c) => {
		const k = classify(c, { parent: id });
		return k.kind === "malformed" && taskMarked(c) ? [{ id: c.short_id ?? "", problem: k.problem ?? "conflicting kind markers" }] : [];
	});
	return { issue: id, plans, tasks, problems };
}
export async function readPlans(kata: Kata, id: string, role?: Role): Promise<Plans> {
	const shown = normalizeShow(await kata("show", id));
	if (!shown.issue.uid) throw new Error(`kata gave no uid for ${id}`);
	return plansOf({ ...shown, issue: { ...shown.issue, short_id: shown.issue.short_id ?? id } }, role);
}
const taskMarked = (c: KataIssue) => labelsOf(c).includes(TASK_LABEL) || [KIND_KEY, ROLE_KEY, VERSION_KEY].some((x) => metaOf(c)[x] !== undefined);

// Why roles' plans aren't settled on Issue id as shown (empty: they are): every Task of those roles closed, completed or
// retired, in every round; no open child whose Task markers don't hold together (its role can't be told); and each
// role's record readable with no operation pending (an interrupted write: retrying its --op finishes it). A show
// without children is a leaf (kata omits them); one whose children aren't a list never gets here (normalizeShow).
export function unsettled(id: string, shown: { issue?: KataIssue; children?: KataIssue[] }, roles: readonly Role[]): string[] {
	const meta = metaOf(shown.issue ?? {}), out: string[] = [];
	for (const role of roles) {
		try {
			const p = recordOf(meta, role).record?.pending;
			if (p) out.push(`the ${role} plan's operation ${p.op} was interrupted: retry it with the same --op to finish it`);
		} catch (e) { out.push(messageOf(e)); }
	}
	for (const c of shown.children ?? []) {
		if (c.status === "closed") continue;
		const k = classify(c, { parent: id }), role: Role = metaOf(c)[ROLE_KEY] === "evaluator" ? "evaluator" : "generator";
		if (k.kind === "task" && roles.includes(role)) out.push(`${role} task ${c.short_id ?? "?"} (${c.title ?? ""}) is open`);
		else if (k.kind === "malformed" && taskMarked(c)) out.push(`${c.short_id ?? "?"} carries task markers that don't hold together (${k.problem ?? "conflicting kind markers"}): repair or close it`);
	}
	return out;
}

// kata's typed close evidence (`kata close --help`)
const EVIDENCE = /^(commit|pr|test|reviewed-paths|external|no-change-audit|attachment):\S/;
export const OP_ID = /^[\w.:-]{1,100}$/;

// The request, checked against the Issue as read, as the action a write records (an append gets its order, lineage and
// Criterion UIDs). Everything kata would refuse later is refused here: a pending operation kata refuses would hold
// the plan until it is abandoned.
function resolve(r: Read, role: Role, lineage: number, req: Request): Action {
	const ours = (c: KataIssue) => taskOf(r, c) && metaOf(c)[ROLE_KEY] === role;
	const tasks = r.children.filter((c) => ours(c) && (num(metaOf(c)[LINEAGE_KEY]) ?? 1) === lineage);
	if (req.kind === "append") {
		const title = req.title.trim();
		if (!title) throw refuse("a task needs a title");
		const criteria = (req.criteria ?? []).map((ref) => {
			const c = r.children.find((x) => x.short_id === ref || x.uid === ref);
			if (!c?.uid || classify(c, { parent: r.id }).kind !== "criterion") throw refuse(`${ref} is no acceptance criterion of ${r.id}: a task links only its issue's criteria`);
			return c.uid;
		});
		const order = req.order ?? Math.max(0, ...tasks.map((t) => num(metaOf(t)[ORDER_KEY]) ?? 0)) + 1;
		return { kind: "append", title, body: req.body ?? "", phase: req.phase?.trim() ?? "", order, criteria: [...new Set(criteria)], lineage };
	}
	const t = r.children.find((c) => c.short_id === req.task || c.uid === req.task);
	if (!t) throw refuse(`${req.task} is no child of ${r.id}`);
	const k = classify(t, { parent: r.id });
	if (k.kind !== "task") throw refuse(`${req.task} is ${k.kind === "malformed" ? `malformed (${k.problem}): repair its markers first` : `a ${k.kind}, not a task`}`);
	// an earlier round's Task is settled only by retire: its round is over, so nothing else of it changes
	const earlier = !tasks.includes(t) && ours(t) && (num(metaOf(t)[LINEAGE_KEY]) ?? 1) < lineage;
	if (!tasks.includes(t) && !(earlier && req.kind === "retire")) throw refuse(`${req.task} belongs to ${earlier ? "an earlier round: only retire settles it" : `another plan (${String(metaOf(t)[ROLE_KEY])}, lineage ${num(metaOf(t)[LINEAGE_KEY]) ?? 1})`}`);
	const task = t.short_id ?? req.task, open = t.status !== "closed";
	switch (req.kind) {
		case "start": if (!open) throw refuse(`${task} is closed: reopen it first`); return { ...req, task };
		case "rename": if (!req.title.trim()) throw refuse("a task needs a title"); return { ...req, task, title: req.title.trim() };
		case "reorder": if (req.order === null && req.phase === null) throw refuse("reorder needs an order or a phase"); return { ...req, task };
		case "complete":
			if (!open) throw refuse(`${task} is already closed`);
			if (!req.evidence.length) throw refuse(`completing ${task} needs proof: --evidence commit:<sha>, test:<command>, attachment:<id>, …`);
			for (const e of req.evidence) if (!EVIDENCE.test(e)) throw refuse(`${e} is no kata evidence (commit:, pr:, test:, reviewed-paths:, external:, no-change-audit:, attachment:)`);
			if (req.message.trim().length < 40) throw refuse("a completion's findings need at least 40 characters");
			return { ...req, task };
		case "retire":
			if (!open) throw refuse(`${task} is already closed`);
			if (req.message.trim().length < (req.supersededBy ? 20 : 60)) throw refuse(`a retirement's reason needs at least ${req.supersededBy ? 20 : 60} characters`);
			return { ...req, task };
		case "reopen": if (open) throw refuse(`${task} is open`); if (!req.message.trim()) throw refuse("say why it reopens"); return { ...req, task };
	}
}

// The creation key: the same Issue, role and operation always ask kata for the same record (K2).
export const createKey = (issueUid: string, role: Role, op: string) => `rh-task-${createHash("sha256").update(`${issueUid}\0${role}\0${op}`).digest("hex").slice(0, 40)}`;

// The one kata effect of an action, replayed safely; the Task's id.
async function effect(kata: Kata, r: Read, role: Role, op: string, attempt: string, a: Action): Promise<string> {
	if (a.kind === "append") {
		const own = (x: Read) => x.children.find((c) => taskOf(x, c) && metaOf(c)[OP_KEY] === op && metaOf(c)[ROLE_KEY] === role);
		if (!own(r)) {
			const meta = { [KIND_KEY]: "task", [ROLE_KEY]: role, [VERSION_KEY]: "1", [LINEAGE_KEY]: String(a.lineage), [ORDER_KEY]: String(a.order), [CRITERIA_KEY]: JSON.stringify(a.criteria), [OP_KEY]: op, ...(a.phase ? { [PHASE_KEY]: a.phase } : {}) };
			await kata("create", a.title, "--parent", r.id, "--label", TASK_LABEL, ...Object.entries(meta).flatMap(([k, v]) => ["--meta", `${k}=${v}`]),
				...(a.body ? ["--body", a.body] : []), "--idempotency-key", createKey(r.uid, role, op), "--force-new");
		}
		// read back: a child of this Issue, a Task, with its title (K1)
		const made = own(await readIssue(kata, r.id));
		if (!made?.short_id || made.title !== a.title) throw new Error(`the created task for ${op} doesn't read back as a task of ${r.id} titled ${JSON.stringify(a.title)}`);
		return made.short_id;
	}
	const t = r.children.find((c) => c.short_id === a.task), open = t?.status !== "closed";
	switch (a.kind) {
		case "start":
			await kata("meta", "set", a.task, ATTEMPT_KEY, attempt);
			if (a.worker) await kata("meta", "set", a.task, WORKER_KEY, a.worker);
			break;
		case "rename": if (t?.title !== a.title) await kata("edit", a.task, "--title", a.title); break;
		case "reorder":
			if (a.order !== null) await kata("meta", "set", a.task, ORDER_KEY, String(a.order));
			if (a.phase !== null) await kata("meta", "set", a.task, PHASE_KEY, a.phase);
			break;
		case "complete": if (open) await kata("close", a.task, "--done", "-m", a.message, ...a.evidence.flatMap((e) => ["--evidence", e])); break;
		case "retire": if (open) await kata("close", a.task, ...(a.supersededBy ? ["--superseded-by", a.supersededBy] : ["--wontfix"]), "-m", a.message); break;
		case "reopen": if (!open) await kata("reopen", a.task, "--comment", a.message); break;
	}
	return a.task;
}

export interface WriteResult { applied: boolean; rev: number; task: string }
export interface WriteRequest { role: Role; attempt: string; rev: number; op: string; request: Request }

// One plan write by the role's lead (see the file header), in a process whose env passes writesRefusal. Throws
// PlanError; anything else kata throws mid-operation is an interruption, finished by the next write.
export async function writePlan(kata: Kata, id: string, { role, attempt, rev, op, request }: WriteRequest, env: NodeJS.ProcessEnv): Promise<WriteResult> {
	const off = writesRefusal(env);
	if (off) throw refuse(off);
	if (!OP_ID.test(op)) throw refuse("an operation id is 1 to 100 letters, digits, '.', ':', '_' or '-'");
	const key = planKey(role);
	let r = await readIssue(kata, id);
	if (!r.deliverable) throw refuse(`${r.id} is no issue: only an issue has plans`);
	if (!r.open) throw refuse(`${r.id} is closed`);
	if (r.owner !== role || r.run !== attempt) throw refuse(`${attempt} isn't ${r.id}'s ${role} lead (owner ${r.owner ?? "none"}, run ${r.run ?? "none"}): only the active attempt writes its role's plan`);
	let { record, raw } = recordOf(r.meta, role);
	// a new evaluator attempt starts the next review round; a generator's replacement continues the one plan
	const round = role === "evaluator" && record !== null && record.writer !== attempt;

	// compare-and-swap the record; a failed guard is a lost race
	const cas = async (from: string | undefined, to: PlanRecord): Promise<string> => {
		const value = JSON.stringify(to);
		try { await kata("meta", "set", r.id, key, value, ...(from === undefined ? ["--if-absent"] : ["--if-value", from])); } catch (e) {
			if (statusOf(e) === 5 && messageOf(e).includes("metadata_guard_failed")) throw conflict(`${r.id}'s ${role} plan changed under this write: reload it`);
			throw e;
		}
		return value;
	};
	// finish the pending operation the record holds, as this attempt; the record after it
	const settle = async (rec: PlanRecord, from: string): Promise<[PlanRecord, string]> => {
		const p = rec.pending;
		if (!p) return [rec, from];
		if (rec.writer !== attempt) { rec = { ...rec, writer: attempt }; from = await cas(from, rec); }
		// the record must still be ours just before the effect: an old worker resuming here stops (K6 narrows, never closes, this window)
		if (recordOf((await readIssue(kata, id)).meta, role).raw !== from) throw conflict(`${r.id}'s ${role} plan was taken over: reload it`);
		const interrupted = (e: unknown) => new PlanError("interrupted", `${p.op} was interrupted (${messageOf(e)}): retry it with the same --op to finish it`);
		let task: string;
		try { task = await effect(kata, r, role, p.op, p.attempt, p.action); } catch (e) {
			// kata refused it for good (invalid, or the task is gone): abandon it, the plan unchanged
			if (statusOf(e) === 3 || statusOf(e) === 4) { await cas(from, { ...rec, pending: null }); throw refuse(`kata refused ${p.op}: ${messageOf(e)}`); }
			throw interrupted(e);
		}
		const done: PlanRecord = { ...rec, rev: rec.rev + 1, pending: null, last: { op: p.op, rev: rec.rev + 1, task } };
		try { return [done, await cas(from, done)]; } catch (e) {
			if (!(e instanceof PlanError)) throw interrupted(e); // the receipt may have landed: the retry reads it back
			// another writer finished it first
			const now = recordOf((await readIssue(kata, id)).meta, role).record;
			if (now?.last?.op === p.op) return [now, ""];
			throw e;
		}
	};

	if (record?.pending && raw !== undefined) {
		const mine = record.pending.op === op;
		[record, raw] = await settle(record, raw);
		if (mine) return { applied: true, rev: record.rev, task: record.last?.task ?? "" };
		r = await readIssue(kata, id);
		({ record, raw } = recordOf(r.meta, role));
	}
	if (record?.last?.op === op) return { applied: false, rev: record.rev, task: record.last.task };
	const made = request.kind === "append" && r.children.find((c) => taskOf(r, c) && metaOf(c)[OP_KEY] === op && metaOf(c)[ROLE_KEY] === role);
	if (made) return { applied: false, rev: record?.rev ?? 0, task: made.short_id ?? "" };
	const at = record?.rev ?? 0;
	if (rev !== at) throw conflict(`${r.id}'s ${role} plan is at revision ${at}, not ${rev}: reload it`);
	const base: PlanRecord = record ? { ...record, lineage: record.lineage + (round ? 1 : 0) } : { version: 1, lineage: 1, rev: 0, writer: null, pending: null, last: null };
	const action = resolve(r, role, base.lineage, request);
	const intent: PlanRecord = { ...base, writer: attempt, pending: { op, attempt, action } };
	const [done] = await settle(intent, await cas(raw, intent));
	return { applied: true, rev: done.rev, task: done.last?.task ?? "" };
}
