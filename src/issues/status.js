// An issue's one status (work.status), its moves and holds, and kata show's shape: the rules every writer of a status follows.


// An open pipeline issue has one status, its metadata work.status: triage (intake hasn't admitted it), ready (waiting
// for a generator), building (a generator session holds it), review (handed off, waiting for an evaluator), reviewing
// (an evaluator session holds it), rejected (sent back: the evaluator's verdict was fail, or its pull request can't
// merge), approved (the evaluator's verdict was pass and it is publishing: the merge check runs, or its pull request is
// open) or blocked (held until something outside the loop changes). Issues labelled acceptance or source carry none.
// work.status_before is what a blocked issue returns to (and what a building one was claimed from: ready or rejected);
// work.status_by is who set the current status; work.attention says who must act (needs-human, stuck or ok), never where
// the issue is. The loop, roundhouse reply and the handoff tool are its only writers, each move one conditional write.
export const STATUSES = ["triage", "ready", "building", "review", "reviewing", "rejected", "approved", "blocked"];

// The labels statuses lived in before work.status: statusMigration is the one reader, and it removes them.
const LANE_LABELS = ["needs-human", "generating", "evaluating", "needs-review", "needs-work", "merging"];

const rowIssue = (row) => row?.issue ?? row ?? {};

const metaOf = (row) => row?.metadata ?? rowIssue(row).metadata ?? {};

const labelsOf = (row) => (row?.labels ?? rowIssue(row).labels ?? []).map((l) => l?.label ?? l);

const statusless = (row) => (row?.status ?? rowIssue(row).status) === "closed" || labelsOf(row).some((l) => l === "acceptance" || l === "source");

// row: a kata issue row (list's, or show's with its label objects). Null for what is no pipeline item (closed, or
// labelled acceptance or source); an open one with no work.status yet (filed since intake's last pass) reads as
// triage, or ready once intake.done is set.
export function issueStatus(row) {
	if (statusless(row)) return null;
	const m = metaOf(row);
	return STATUSES.includes(m["work.status"]) ? m["work.status"] : m["intake.done"] == null ? "triage" : "ready";
}

// Where a claim goes when its session lets go of it: building back to what it was claimed from (rejected, else ready),
// reviewing back to review; any other status stays.
export function releasedStatus(row) {
	const s = issueStatus(row);
	if (s === "building") return metaOf(row)["work.status_before"] === "rejected" ? "rejected" : "ready";
	return s === "reviewing" ? "review" : s;
}

// What a blocked issue returns to (work.status_before; triage or ready by intake.done when it has none); any other
// issue's own status.
export function statusUnderHold(row) {
	const s = issueStatus(row), before = metaOf(row)["work.status_before"];
	if (s !== "blocked") return s;
	return STATUSES.includes(before) && before !== "blocked" ? before : metaOf(row)["intake.done"] == null ? "triage" : "ready";
}

// The row as it reads once its claim is released (roundhouse next --released, --dry-run): no owner, the released status.
export const releasedRow = (row) => ({ ...row, owner: null, metadata: { ...metaOf(row), "work.status": releasedStatus(row) } });

// Who must act on an issue: work.attention needs-human (a person's answer) or stuck (a session gave up). What waits on
// you (roundhouse waiting, the block's Needs you, the loop's Waiting on you) is the open issues it holds for, whatever their status.
export const waitsOnYou = (row) => ["needs-human", "stuck"].includes(metaOf(row)["work.attention"]);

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
// - to the status row already shows: no move (a retried write is idempotent), only the comment.
// comment, when given, is posted last. row is the issue as the caller read it: from, a status or an array of them, must be
// the one it shows, else nothing is written and this throws a lost race (status 5, kata's conflict exit, and lost). row
// null (unread): unconditional unless from names one status; from undefined: no expected status (a hold put on whatever
// the issue is in); from null: a closed issue (no status).
const lostRace = (message) => Object.assign(new Error(message), { status: 5, lost: true });

export function statusWrites(id, row, from, to, { comment = null, by = null, before = null, attention = null, reason = null } = {}) {
	const froms = from === undefined || from === null ? [] : [from].flat(), shown = row ? issueStatus(row) : undefined;
	if (row && from !== undefined && from !== null && !froms.includes(shown)) throw lostRace(`${id} is ${shown ?? "closed"}, not ${froms.join(" or ")}: it moved under this write, which wrote nothing`);
	const raw = row ? metaOf(row)["work.status"] : undefined;
	const guard = row ? (raw != null ? ["--if-value", raw] : ["--if-absent"]) : froms.length === 1 ? ["--if-value", froms[0]] : [];
	const set = (k, v) => ["meta", "set", id, k, "--", v];
	const move = (s) => [["meta", "set", id, "work.status", s, ...guard], ...(by ? [set("work.status_by", by)] : [])];
	const say = comment == null ? [] : [["comment", id, "-m", comment]];
	const flag = [...(attention ? [set("work.attention", attention)] : []), ...(reason ? [set("work.attention_msg", reason)] : [])];
	if (to === "blocked") {
		if (shown === "blocked") return [...(before ? [set("work.status_before", before)] : []), ...flag, ...say];
		const back = before ?? (row ? releasedStatus(row) : null);
		return [...move("blocked"), ...(back ? [set("work.status_before", back)] : []), ...flag, ...say];
	}
	if (to === undefined) {
		const back = before ?? statusUnderHold(row);
		return [...move(back), set("work.attention", "ok"), ["meta", "unset", id, "work.attention_msg"], ...say];
	}
	if (row && shown === to) return say;
	return [...move(to), ...(to === "building" && shown ? [set("work.status_before", shown)] : []), ...say];
}

// statusWrites, run in order through kata(args, as), as actor as (by defaults to it). A refused move (kata's conflict
// exit, 5) is thrown as a lost race, and nothing after it is written.
export async function moveStatus(kata, id, row, from, to, { as, ...opts } = {}) {
	for (const w of statusWrites(id, row, from, to, { by: as ?? null, ...opts })) {
		try { await kata(w, as); } catch (e) {
			if (e.status === 5 && w[3] === "work.status") throw lostRace(`${id} moved under this write (kata refused work.status ${w[4]}: ${e.message}), which wrote nothing`);
			throw e;
		}
	}
}

// A reply's writes (roundhouse reply, as by): a blocked issue's hold comes off (statusWrites); any other issue waiting
// on you (kata set work.attention, or a source mirror) is only marked answered: work.attention ok, its message cleared.
export const answerWrites = (id, row, by) => issueStatus(row) === "blocked"
	? statusWrites(id, row, "blocked", undefined, { by })
	: [["meta", "set", id, "work.attention", "ok"], ["meta", "unset", id, "work.attention_msg"]];

// A hold's work.attention_msg, from the comment that explains it: its first line, without "roundhouse: ", at most 200 characters.
export const holdReason = (text) => { const l = String(text).replace(/^roundhouse:\s*/, "").split("\n")[0]; return l.length > 200 ? `${l.slice(0, 199)}…` : l; };

// The status an open issue from before work.status gets from its lane labels, with the writes that record it and take
// those labels off; null for one that needs none (a work.status and no lane label, closed, or labelled acceptance or source).
// evaluating → reviewing, generating → building (claimed from rejected with needs-work, else ready), merging →
// approved, needs-review → review, needs-work → rejected, none: triage without intake.done, else ready; needs-human over
// any of them → blocked, returning to that status, work.attention needs-human. Written --if-absent, as roundhouse: a
// second run finds every issue with its status and writes nothing. A row with a work.status that still carries a lane
// label is a migration cut short after its first write: it gets the writes after the status, when the status is the one
// its labels map to; else another writer set it, and only the labels come off.
const LANES = [["evaluating", "reviewing"], ["generating", "building"], ["merging", "approved"], ["needs-review", "review"], ["needs-work", "rejected"]];

export function statusMigration(row) {
	const m = metaOf(row), labels = labelsOf(row), id = rowIssue(row).short_id, had = m["work.status"];
	if (statusless(row) || (had != null && !labels.some((l) => LANE_LABELS.includes(l)))) return null;
	const lane = LANES.find(([l]) => labels.includes(l))?.[1] ?? (m["intake.done"] == null ? "triage" : "ready");
	const held = labels.includes("needs-human"), status = held ? "blocked" : lane, before = held ? lane : null;
	const writes = [["meta", "set", id, "work.status", status, "--if-absent"], ["meta", "set", id, "work.status_by", "roundhouse"]];
	if (held) writes.push(["meta", "set", id, "work.status_before", lane], ["meta", "set", id, "work.attention", "needs-human"]);
	else if (lane === "building") writes.push(["meta", "set", id, "work.status_before", labels.includes("needs-work") ? "rejected" : "ready"]);
	const rm = LANE_LABELS.filter((l) => labels.includes(l)).map((l) => ["label", "rm", id, l]);
	if (had == null) return { status, before, writes: [...writes, ...rm] };
	return had === status ? { status, before, writes: [...writes.slice(1), ...rm] } : { status: had, before: null, writes: rm };
}

// statusMigration's writes for each of rows (kata list's), as roundhouse through kataDo(args, actor); each migrated row
// is updated in place to read as it now is. One another writer gave a status first (kata's 5 on --if-absent) is left as
// it is: the next run finds its status beside its lane labels.
export async function migrateStatuses(kataDo, rows) {
	for (const i of rows) {
		const m = statusMigration(i);
		if (!m) continue;
		const [first, ...rest] = m.writes;
		try { await kataDo(first, "roundhouse"); } catch (e) { if (e.status === 5 && first[3] === "work.status") continue; throw e; }
		for (const w of rest) await kataDo(w, "roundhouse");
		i.metadata = { ...i.metadata, "work.status": m.status, ...(m.before ? { "work.status_before": m.before } : {}) };
		i.labels = (i.labels ?? []).filter((l) => !LANE_LABELS.includes(l?.label ?? l));
	}
}

// A source issue (label source) mirrors an outside tracker's ticket: it is planned into child issues and never built.
// Why it isn't picked, from its children (kata show's, closed ones too), for --queue and --dry-run alike.
export function sourceWhy(children = []) {
	const open = children.filter((c) => c.status !== "closed").length;
	return !children.length ? "source: needs planning" : open ? `source: ${open} open` : "source: all work closed";
}

// `kata show --json` omits children (and may omit the others) for a leaf issue; absent or null
// collections are empty everywhere past this point. The issue itself must be there.
export function normalizeShow(shown) {
	if (!shown?.issue) throw new Error("kata show returned no issue");
	const list = (v) => (Array.isArray(v) ? v : []);
	return { ...shown, children: list(shown.children), links: list(shown.links), comments: list(shown.comments), labels: list(shown.labels) };
}
