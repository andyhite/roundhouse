// An issue's one status (work.status), its moves and holds, and kata show's shape: the rules every writer of a status follows.

// kata's JSON is untrusted: rows and shows come in as unknown and are narrowed here, once (issueOf, normalizeShow). Not config/load.ts's
// isObject: that module imports STATUSES from here, so this one imports nothing back. A record's kind (src/issues/kind.ts, which
// imports nothing) decides whether it has a status at all.
import { isDeliverable, isObj, labelsOf, metaOf, pick } from "./kind.ts";
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

export type Meta = Record<string, unknown>;
// A label as kata gives it: show's are { label }, list's are plain names.
export interface KataLabel { label: string }
export type LabelEntry = string | KataLabel;
// One kata issue (list's row, a show's issue, a child, a blocked_by or parent reference): the fields roundhouse reads, each
// narrowed or absent; anything else kata sent stays under its own key, unknown.
export interface KataIssue {
	short_id?: string; uid?: string; title?: string; body?: string; status?: string;
	owner?: string | null; priority?: unknown; created_at?: string; updated_at?: string;
	closed_at?: string; closed_reason?: string | null; revision?: number; project?: string; qualified_id?: string;
	metadata?: Meta; labels?: LabelEntry[]; blocked_by?: KataIssue[]; parent?: KataIssue;
	[extra: string]: unknown;
}
export interface KataLink { type?: string; from: KataIssue; to: KataIssue; [extra: string]: unknown }
export interface KataComment {
	uid?: string; id?: string; handle?: string; author?: string; created_at?: string; body?: string;
	reply_to_uid?: string; reply_kind?: string; kind?: string; reply?: KataComment; [extra: string]: unknown;
}
// `kata show <id> --json`, once normalizeShow has read it.
export interface KataShow { issue: KataIssue; children: KataIssue[]; links: KataLink[]; comments: KataComment[]; labels: KataLabel[]; [extra: string]: unknown }

const labelEntries = (v: unknown): LabelEntry[] | undefined =>
	Array.isArray(v) ? v.flatMap((l: unknown): LabelEntry[] => (typeof l === "string" ? [l] : isObj(l) && typeof l.label === "string" ? [{ label: l.label }] : [])) : undefined;

export function issueOf(v: unknown): KataIssue {
	const o = isObj(v) ? v : {};
	return {
		...o,
		short_id: str(o.short_id), uid: str(o.uid), title: str(o.title), body: str(o.body), status: str(o.status),
		owner: o.owner === null ? null : str(o.owner), created_at: str(o.created_at), updated_at: str(o.updated_at),
		closed_at: str(o.closed_at), closed_reason: o.closed_reason === null ? null : str(o.closed_reason),
		revision: typeof o.revision === "number" ? o.revision : undefined, project: str(o.project), qualified_id: str(o.qualified_id),
		metadata: isObj(o.metadata) ? o.metadata : undefined, labels: labelEntries(o.labels),
		blocked_by: Array.isArray(o.blocked_by) ? o.blocked_by.map(issueOf) : undefined, parent: isObj(o.parent) ? issueOf(o.parent) : undefined,
	};
}

export function commentOf(v: unknown): KataComment {
	const o = isObj(v) ? v : {};
	return {
		...o,
		uid: str(o.uid), id: str(o.id), handle: str(o.handle), author: str(o.author), created_at: str(o.created_at), body: str(o.body),
		reply_to_uid: str(o.reply_to_uid), reply_kind: str(o.reply_kind), kind: str(o.kind), reply: isObj(o.reply) ? commentOf(o.reply) : undefined,
	};
}

// A kata list's issues: `kata list --json` answers { issues } or a bare array.
export const issuesOf = (listed: unknown): KataIssue[] => {
	const rows = Array.isArray(listed) ? listed : isObj(listed) && Array.isArray(listed.issues) ? listed.issues : [];
	return rows.map(issueOf);
};

// An open pipeline issue has one status, its metadata work.status: triage (intake hasn't admitted it), ready (waiting
// for a generator), building (a generator session holds it), review (handed off, waiting for an evaluator), reviewing
// (an evaluator session holds it), rejected (sent back: the evaluator's verdict was fail, or its pull request can't
// merge), approved (the evaluator's verdict was pass and it is publishing: the merge check runs, or its pull request is
// open) or blocked (held until something outside the loop changes). Only a deliverable has one (isDeliverable in
// src/issues/kind.ts): acceptance criteria, tasks and malformed records carry none, nor do source mirrors.
// work.status_before is what a blocked issue returns to (and what a building one was claimed from: ready or rejected);
// work.status_by is who set the current status; work.attention says who must act (needs-human, stuck or ok), never where
// the issue is. The loop, roundhouse reply and the handoff tool are its only writers, each move one conditional write.
export const STATUSES = ["triage", "ready", "building", "review", "reviewing", "rejected", "approved", "blocked"] as const;
export type Status = (typeof STATUSES)[number];
const isStatus = (v: unknown): v is Status => STATUSES.some((s) => s === v);

// The labels statuses lived in before work.status: statusMigration is the one reader, and it removes them.
const LANE_LABELS = ["needs-human", "generating", "evaluating", "needs-review", "needs-work", "merging"];

// A row is whatever the loop holds of an issue: a list row, a show (its issue under .issue), a normalized one; read
// loosely, as unknown (pick, metaOf, labelsOf: src/issues/kind.ts).
const rowIssue = (row: unknown): Record<string, unknown> => (isObj(row) ? (isObj(row.issue) ? row.issue : row) : {});

const statusless = (row: unknown) => pick(row, "status") === "closed" || !isDeliverable(row) || labelsOf(row).includes("source");

// row: a kata issue row (list's, or show's with its label objects). Null for what is no pipeline item (closed, a source
// mirror, or no deliverable: a criterion, a task or a malformed record); an open one with no work.status yet (filed
// since intake's last pass) reads as triage, or ready once intake.done is set.
export function issueStatus(row: unknown): Status | null {
	if (statusless(row)) return null;
	const m = metaOf(row), s = m["work.status"];
	return isStatus(s) ? s : m["intake.done"] == null ? "triage" : "ready";
}

// Where a claim goes when its session lets go of it: building back to what it was claimed from (rejected, else ready),
// reviewing back to review; any other status stays.
export function releasedStatus(row: unknown): Status | null {
	const s = issueStatus(row);
	if (s === "building") return metaOf(row)["work.status_before"] === "rejected" ? "rejected" : "ready";
	return s === "reviewing" ? "review" : s;
}

// What a blocked issue returns to (work.status_before; triage or ready by intake.done when it has none); any other
// issue's own status.
export function statusUnderHold(row: unknown): Status | null {
	const s = issueStatus(row), before = metaOf(row)["work.status_before"];
	if (s !== "blocked") return s;
	return isStatus(before) && before !== "blocked" ? before : metaOf(row)["intake.done"] == null ? "triage" : "ready";
}

// The row as it reads once its claim is released (roundhouse next --released, --dry-run): no owner, the released status.
export const releasedRow = (row: unknown) => ({ ...(isObj(row) ? row : {}), owner: null, metadata: { ...metaOf(row), "work.status": releasedStatus(row) } });

// Who must act on an issue: work.attention needs-human (a person's answer) or stuck (a session gave up). What waits on
// you (roundhouse waiting, the block's Needs you, the loop's Waiting on you) is the open issues it holds for, whatever their status.
export const waitsOnYou = (row: unknown): boolean => ["needs-human", "stuck"].includes(String(metaOf(row)["work.attention"]));

// A status's typed cause, work.status_reason: what no other field says about why an issue is where it is. rejected:
// review (the evaluator's verdict), verification (a failed check) or conflict (its branch can't merge); blocked:
// question, retry_limit, budget, stuck, approval or publication (an epic's publication problems, src/publish/epic.ts).
// Free text stays in work.attention_msg and the comments; a cause is
// read only where it fits the status (causeOf), so a stale or hand-written one is no cause, and an old record has none.
export const CAUSES = { rejected: ["review", "verification", "conflict"], blocked: ["question", "retry_limit", "budget", "stuck", "approval", "publication"] } as const;
const fits = (status: keyof typeof CAUSES, c: unknown): c is string => CAUSES[status].some((x) => x === c);

// An issue's causes: hold, why a blocked one is held; returned, why it was sent back, carried from rejected into the
// attempt that builds it again (building claimed from rejected) and under a hold that returns to rejected
// (work.status_before_reason keeps it while work.status_reason names the hold). null where none fits.
export function causeOf(row: unknown): { hold: string | null; returned: string | null } {
	const s = issueStatus(row), m = metaOf(row), r = m["work.status_reason"], b = m["work.status_before_reason"];
	const back = s === "rejected" || ((s === "building" || s === "blocked") && m["work.status_before"] === "rejected");
	return { hold: s === "blocked" && fits("blocked", r) ? r : null,
		returned: !back ? null : s === "blocked" && fits("rejected", b) ? b : fits("rejected", r) ? r : null };
}

// The ticket status a person reads, apart from what runs now and from who must act: backlog (triage), todo (ready),
// in-progress (claimed, handed off, sent back or publishing), blocked (held, or ready behind an open blocked-by
// issue: kata's own relationship), closed. null for an open issue that is no pipeline item (acceptance, source).
export const TICKETS: Readonly<Record<string, string>> = { backlog: "Backlog", todo: "To do", "in-progress": "In progress", blocked: "Blocked", closed: "Closed" };
export type Ticket = "backlog" | "todo" | "in-progress" | "blocked" | "closed";
export function ticketOf(row: unknown): Ticket | null {
	if (pick(row, "status") === "closed") return "closed";
	const s = issueStatus(row), blocked = pick(row, "blocked_by"), blockers = (Array.isArray(blocked) ? blocked : []).filter((b: unknown) => !(isObj(b) && b.status === "closed"));
	return s === null ? null : s === "triage" ? "backlog" : s === "blocked" || (s === "ready" && blockers.length) ? "blocked" : s === "ready" ? "todo" : "in-progress";
}

// What happens to an in-progress issue now: { key, label, waiting (no session works on it: it waits for the next one) },
// null for any other. A sent-back issue and the attempt that takes it again say their cause (review → revision,
// verification → fix, conflict → rebase); one with no cause (an old record) says it was sent back, never why. An
// approved issue no session holds is publishing through a pull request the loop follows: from kata alone that is
// Unknown, never a wait on a person, until the loop's follow of it says which (liveActivity). loop: what only the loop
// knows (liveActivity's).
export type ActivityKey = "implementing" | "revising" | "fixing" | "rebasing" | "reworking" | "awaiting-review" | "reviewing" | "awaiting-revision" | "awaiting-fix"
	| "awaiting-rebase" | "sent-back" | "awaiting-verification" | "verifying" | "awaiting-approval" | "awaiting-merge" | "merging" | "interrupted" | "unknown";
export interface Activity { key: ActivityKey; label: string; waiting: boolean }
const ACTIVITY: Record<ActivityKey, string> = { implementing: "Implementing", revising: "Revising", fixing: "Fixing", rebasing: "Rebasing", reworking: "Reworking",
	"awaiting-review": "Awaiting review", reviewing: "Reviewing", "awaiting-revision": "Awaiting revision", "awaiting-fix": "Awaiting fix",
	"awaiting-rebase": "Awaiting rebase", "sent-back": "Sent back", "awaiting-verification": "Awaiting verification", verifying: "Verifying",
	"awaiting-approval": "Awaiting approval", "awaiting-merge": "Awaiting merge", merging: "Merging", interrupted: "Interrupted", unknown: "Unknown" };
const REWORK: Record<string, readonly [ActivityKey, ActivityKey]> = { review: ["revising", "awaiting-revision"], verification: ["fixing", "awaiting-fix"], conflict: ["rebasing", "awaiting-rebase"] };
const act = (key: ActivityKey, waiting: boolean): Activity => ({ key, label: ACTIVITY[key], waiting });
export function activityOf(row: unknown, loop: LiveInfo = {}): Activity | null {
	const s = issueStatus(row), { returned } = causeOf(row), owned = pick(row, "owner") != null;
	const working = s === "building" || s === "reviewing" || (s === "approved" && owned);
	const key: ActivityKey | null = s === "building" ? (returned ? REWORK[returned][0] : metaOf(row)["work.status_before"] === "rejected" ? "reworking" : "implementing")
		: s === "reviewing" ? "reviewing" : s === "review" ? "awaiting-review" : s === "rejected" ? (returned ? REWORK[returned][1] : "sent-back")
		: s === "approved" ? (owned ? "merging" : "unknown") : null;
	return liveActivity(key && act(key, !working), loop);
}
// An activity (activityOf's, read without what only the loop knows) once that is known, from one whole status read
// (every field undefined: not known, so as it was):
// - live: whether a session of the loop holds it. A working one no session holds (false: its claim outlived its
//   session) is interrupted.
// - check: its own session's place in roundhouse verify's line (the check or the precheck, this repo's): "waiting"
//   reads Awaiting verification, "running" Verifying, whatever the session was doing around it.
// - pull: the loop's follow of its pull request (status merging's entry: wait, kind, checking, state). An unowned
//   approved one waits on a person only when that says so: wait approval (a required review) is Awaiting approval, wait
//   merge (approved, nobody merged it) Awaiting merge; kind pending is Verifying while its checks run, else Merging
//   (GitHub merges it). No follow, one that says neither, or a round that couldn't read it (state "not followed: …",
//   which keeps its last wait only so its notice doesn't repeat) stays Unknown.
export interface LiveInfo { live?: boolean; check?: string; pull?: { wait?: unknown; kind?: unknown; checking?: unknown; state?: unknown } | null }
export function liveActivity(activity: Activity | null, { live, check, pull }: LiveInfo = {}): Activity | null {
	if (!activity) return activity;
	if (!activity.waiting) return live === false ? act("interrupted", true) : check === "running" ? act("verifying", false) : check === "waiting" ? act("awaiting-verification", false) : activity;
	if (activity.key !== "unknown" || !pull || String(pull.state).startsWith("not followed")) return activity;
	return pull.wait === "approval" ? act("awaiting-approval", true) : pull.wait === "merge" ? act("awaiting-merge", true)
		: pull.kind === "pending" ? act(pull.checking ? "verifying" : "merging", true) : activity;
}
// The activity of an attempt that took a sent-back issue again, by its cause (a run record's): Revising, Fixing or
// Rebasing; null for none (an old record, or a first attempt).
export const reworkLabel = (cause: unknown): string | null => (typeof cause === "string" && Object.hasOwn(REWORK, cause) ? ACTIVITY[REWORK[cause][0]] : null);

// How a closed issue was closed, from kata's closed_reason: { reason, label, delivered } (delivered only for done: a
// resolved issue didn't always ship); a reason kata never gave reads Closed, delivered unknown (null). null while open.
const CLOSURES: Readonly<Record<string, string>> = { done: "Done", wontfix: "Won't fix", duplicate: "Duplicate", superseded: "Superseded", "audit-no-change": "No change needed" };
export interface Closure { reason: string | null; label: string; delivered: boolean | null }
export function closureOf(row: unknown): Closure | null {
	if (pick(row, "status") !== "closed") return null;
	const given = pick(row, "closed_reason"), reason = typeof given === "string" ? given : null;
	const label = reason !== null && Object.hasOwn(CLOSURES, reason) ? CLOSURES[reason] : undefined;
	return { reason, label: label ?? "Closed", delivered: reason === "done" ? true : label !== undefined ? false : null };
}

// The one way an issue moves between statuses: the kata writes for issue id going from status `from` to `to`, as
// argument lists in order. The first is the move itself, `kata meta set id work.status <to>` on the condition that it
// still holds what row shows (--if-value, or --if-absent for a row with no work.status yet): a failed condition is a
// lost race (moveStatus throws it as one) and nothing after it is written. Then work.status_by (by), and per move:
// - to blocked: work.status_before (before, else releasedStatus(row): a claim's issue returns to what it was claimed
//   from), work.attention and work.attention_msg (attention and reason, when given). On an issue already blocked only
//   those are written (status_before only when before is given): the hold stays as it was.
// - to undefined, from blocked: the hold comes off. Back to work.status_before (statusUnderHold), work.attention ok,
//   work.attention_msg cleared. work.status_before stays (it now names the status the issue is in, as after any other
//   move): a claim made as soon as the move lands writes it too, the same value, and an unset after it would erase the claim's.
// - to building: work.status_before is what it was claimed from (the status row shows).
// - to the status row already shows: no move (a retried write is idempotent), only the comment (and cause, when it differs).
// Its cause (work.status_reason, CAUSES) follows each move, written after it: cause, the new status's own (rejected's,
// or a hold's); returned, the rejected cause a hold returns to (else the one row carries, when it returns to rejected).
// A move from rejected to building, or back, keeps it (the attempt's cause); unblocking to rejected restores it; any
// other move clears it, and work.status_before_reason with it.
// comment, when given, is posted last. row is the issue as the caller read it: from, a status or an array of them, must be
// the one it shows, else nothing is written and this throws a lost race (status 5, kata's conflict exit, and lost). row
// null (unread): unconditional unless from names one status; from undefined: no expected status (a hold put on whatever
// the issue is in); from null: a closed issue (no status).
const lostRace = (message: string) => Object.assign(new Error(message), { status: 5, lost: true });

export interface StatusOptions { comment?: string | null; by?: string | null; before?: string | null; attention?: string | null; reason?: string | null; cause?: string | null; returned?: string | null }

export function statusWrites(id: string, row: unknown, from: string | string[] | null | undefined, to: string | undefined,
	{ comment = null, by = null, before = null, attention = null, reason = null, cause = null, returned = null }: StatusOptions = {}): string[][] {
	const froms = from === undefined || from === null ? [] : [from].flat(), shown = row ? issueStatus(row) : undefined;
	if (row && from !== undefined && from !== null && !froms.some((f) => f === shown)) throw lostRace(`${id} is ${shown ?? "closed"}, not ${froms.join(" or ")}: it moved under this write, which wrote nothing`);
	const m = row ? metaOf(row) : {}, raw = m["work.status"];
	const guard = row ? (raw != null ? ["--if-value", String(raw)] : ["--if-absent"]) : froms.length === 1 ? ["--if-value", froms[0]] : [];
	const set = (k: string, v: string) => ["meta", "set", id, k, "--", v];
	const metaStr = (k: string) => { const v = m[k]; return typeof v === "string" ? v : null; };
	const move = (s: string) => [["meta", "set", id, "work.status", s, ...guard], ...(by ? [set("work.status_by", by)] : [])];
	const say = comment == null ? [] : [["comment", id, "-m", comment]];
	const flag = [...(attention ? [set("work.attention", attention)] : []), ...(reason ? [set("work.attention_msg", reason)] : [])];
	// the cause writes: only what changes, so a retried move writes none
	const R = "work.status_reason", RB = "work.status_before_reason", carried = row ? causeOf(row) : { hold: null, returned: null };
	const put = (k: string, v: string) => (m[k] === v ? [] : [set(k, v)]), drop = (...ks: string[]) => ks.filter((k) => m[k] != null).map((k) => ["meta", "unset", id, k]);
	const causes = (hold: string | null, ret: string | null) => (hold ? [...put(R, hold), ...(ret ? put(RB, ret) : drop(RB))] : ret ? [...put(R, ret), ...drop(RB)] : drop(R, RB));
	if (to === "blocked") {
		const back = shown === "blocked" ? before ?? metaStr("work.status_before") : before ?? (row ? releasedStatus(row) : null);
		const why = causes(cause ?? (shown === "blocked" ? carried.hold : null), returned ?? (back === "rejected" ? carried.returned : null));
		if (shown === "blocked") return [...(before ? [set("work.status_before", before)] : []), ...why, ...flag, ...say];
		return [...move("blocked"), ...(back ? [set("work.status_before", back)] : []), ...why, ...flag, ...say];
	}
	if (to === undefined) {
		const back = before ?? statusUnderHold(row);
		// A closed issue has no status under a hold: as before typing, the move writes the word null (kata stores it as given).
		if (back === null) return [...move("null"), ...causes(null, null), set("work.attention", "ok"), ["meta", "unset", id, "work.attention_msg"], ...say];
		return [...move(back), ...causes(null, back === "rejected" ? carried.returned : null), set("work.attention", "ok"), ["meta", "unset", id, "work.attention_msg"], ...say];
	}
	if (row && shown === to) return [...(cause ? put(R, cause) : []), ...say];
	const keep = (to === "building" && shown === "rejected") || (to === "rejected" && shown === "building");
	return [...move(to), ...(to === "building" && shown ? [set("work.status_before", shown)] : []), ...(cause ? causes(cause, null) : keep ? drop(RB) : drop(R, RB)), ...say];
}

// statusWrites, run in order through kata(args, as), as actor as (by defaults to it). A refused move (kata's conflict
// exit, 5) is thrown as a lost race, and nothing after it is written.
export async function moveStatus(kata: (args: string[], as?: string) => Promise<unknown>, id: string, row: unknown, from: string | string[] | null | undefined, to: string | undefined,
	{ as, ...opts }: StatusOptions & { as?: string } = {}): Promise<void> {
	for (const w of statusWrites(id, row, from, to, { by: as ?? null, ...opts })) {
		try { await kata(w, as); } catch (e) {
			if (typeof e === "object" && e !== null && "status" in e && e.status === 5 && w[3] === "work.status") throw lostRace(`${id} moved under this write (kata refused work.status ${w[4]}: ${e instanceof Error ? e.message : String(e)}), which wrote nothing`);
			throw e;
		}
	}
}

// A reply's writes (roundhouse reply, as by): a blocked issue's hold comes off (statusWrites); any other issue waiting
// on you (kata set work.attention, or a source mirror) is only marked answered: work.attention ok, its message cleared.
export const answerWrites = (id: string, row: unknown, by: string): string[][] => issueStatus(row) === "blocked"
	? statusWrites(id, row, "blocked", undefined, { by })
	: [["meta", "set", id, "work.attention", "ok"], ["meta", "unset", id, "work.attention_msg"]];

// A hold's work.attention_msg, from the comment that explains it: its first line, without "roundhouse: ", at most 200 characters.
export const holdReason = (text: unknown): string => { const l = String(text).replace(/^roundhouse:\s*/, "").split("\n")[0]; return l.length > 200 ? `${l.slice(0, 199)}…` : l; };

// The status an open issue from before work.status gets from its lane labels, with the writes that record it and take
// those labels off; null for one that needs none (a work.status and no lane label, closed, a source mirror, or no deliverable).
// evaluating → reviewing, generating → building (claimed from rejected with needs-work, else ready), merging →
// approved, needs-review → review, needs-work → rejected, none: triage without intake.done, else ready; needs-human over
// any of them → blocked, returning to that status, work.attention needs-human. Written --if-absent, as roundhouse: a
// second run finds every issue with its status and writes nothing. A row with a work.status that still carries a lane
// label is a migration cut short after its first write: it gets the writes after the status, when the status is the one
// its labels map to; else another writer set it, and only the labels come off.
const LANES: [string, Status][] = [["evaluating", "reviewing"], ["generating", "building"], ["merging", "approved"], ["needs-review", "review"], ["needs-work", "rejected"]];

export interface Migration { status: string; before: string | null; writes: string[][] }
export function statusMigration(row: unknown): Migration | null {
	const m = metaOf(row), labels = labelsOf(row), id = rowIssue(row).short_id, had = m["work.status"] == null ? null : String(m["work.status"]);
	if (typeof id !== "string" || statusless(row) || (had !== null && !labels.some((l) => LANE_LABELS.includes(l)))) return null;
	const lane = LANES.find(([l]) => labels.includes(l))?.[1] ?? (m["intake.done"] == null ? "triage" : "ready");
	const held = labels.includes("needs-human"), status = held ? "blocked" : lane, before = held ? lane : null;
	const writes = [["meta", "set", id, "work.status", status, "--if-absent"], ["meta", "set", id, "work.status_by", "roundhouse"]];
	if (held) writes.push(["meta", "set", id, "work.status_before", lane], ["meta", "set", id, "work.attention", "needs-human"]);
	else if (lane === "building") writes.push(["meta", "set", id, "work.status_before", labels.includes("needs-work") ? "rejected" : "ready"]);
	const rm = LANE_LABELS.filter((l) => labels.includes(l)).map((l) => ["label", "rm", id, l]);
	if (had === null) return { status, before, writes: [...writes, ...rm] };
	return had === status ? { status, before, writes: [...writes.slice(1), ...rm] } : { status: had, before: null, writes: rm };
}

// statusMigration's writes for each of rows (kata list's), as roundhouse through kataDo(args, actor); each migrated row
// is updated in place to read as it now is. One another writer gave a status first (kata's 5 on --if-absent) is left as
// it is: the next run finds its status beside its lane labels.
export async function migrateStatuses(kataDo: (args: string[], actor: string) => Promise<unknown>, rows: KataIssue[]): Promise<void> {
	for (const i of rows) {
		const m = statusMigration(i);
		if (!m) continue;
		const [first, ...rest] = m.writes;
		try { await kataDo(first, "roundhouse"); } catch (e) { if (typeof e === "object" && e !== null && "status" in e && e.status === 5 && first[3] === "work.status") continue; throw e; }
		for (const w of rest) await kataDo(w, "roundhouse");
		i.metadata = { ...i.metadata, "work.status": m.status, ...(m.before ? { "work.status_before": m.before } : {}) };
		i.labels = (i.labels ?? []).filter((l) => !LANE_LABELS.includes(typeof l === "string" ? l : l.label));
	}
}

// A source issue (label source) mirrors an outside tracker's ticket: it is planned into child issues and never built.
// Why it isn't picked, from its children (kata show's, closed ones too), for --queue and --dry-run alike.
export function sourceWhy(children: { status?: unknown }[] = []): string {
	const open = children.filter((c) => c.status !== "closed").length;
	return !children.length ? "source: needs planning" : open ? `source: ${open} open` : "source: all work closed";
}

// `kata show --json` omits children (and may omit the others) for a leaf issue; absent or null
// collections are empty everywhere past this point. The issue itself must be there, and children that are there but
// aren't a list are a read that failed: never an empty list (no Criteria would make the Issue text the contract).
export function normalizeShow(shown: unknown): KataShow {
	if (!isObj(shown) || !isObj(shown.issue)) throw new Error("kata show returned no issue");
	if (shown.children != null && !Array.isArray(shown.children)) throw new Error("kata show gave unreadable children");
	const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
	// a plain-name label reads as { label }: show's own are objects
	const labels = labelEntries(shown.labels)?.map((l) => (typeof l === "string" ? { label: l } : l)) ?? [];
	return {
		...shown, issue: issueOf(shown.issue), children: list(shown.children).map(issueOf), labels, comments: list(shown.comments).map(commentOf),
		links: list(shown.links).map((l): KataLink => { const o = isObj(l) ? l : {}; return { ...o, type: str(o.type), from: issueOf(o.from), to: issueOf(o.to) }; }),
	};
}
