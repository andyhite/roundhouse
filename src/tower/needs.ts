// The tower's Needs you: every durable request waiting on you, each listed once (one issue in two clones of its kata
// project too) and only while its source says it holds: issues waiting on your reply or approval (work.attention
// needs-human or stuck, whatever their status), sessions the loop's watch finds stuck, blocked runs (a claim the loop
// couldn't settle), and a project that can't be read. Never a live interaction: an agent's live ask, a tool waiting for
// approval in its tab or a provider omp retries is its session's state (sessions.ts), reached from its row and the
// sidebar, not a request here; nor a dependency or a slot wait. Its rows and their items, the questions' targets and
// answer controls, each scope's inbox head and filters, and the dashboard's inbox (shellNeedsOf).
// Pure, on the facts src/tower/facts.ts decides; towerView (src/tower/tower-view.ts) composes it.
import { createHash } from "node:crypto";
import { patchSections } from "../publish/patch.ts";
import { homePath } from "../runtime/platform.ts";
import { ago } from "../runtime/time.ts";
import { isObject } from "../config/load.ts";
import type { PatchSection } from "../publish/patch.ts";
import { ALERT_WHY, targetBase } from "./facts.ts";
import type { Ctx, Facts } from "./facts.ts";
import { issueHistory } from "./sessions.ts";
import type { DetailFact, Span, Target } from "./sessions.ts";
import type { IssueRow } from "./issues.ts";

// What the Needs you list holds, as the dashboard's inbox draws it (the fields are described with needsList below).
export type NeedKind = [kind: string, dot: string, icon: string, tone: string, filter: string | null];
export interface NeedItem {
	kind: string; filter: string | null; icon: string; tone: string; label: string; detail: string; value: string; issue: string | null; meta: string; author: string | null; body: string | null;
	type: string; head: string; why: string; context: string[];
}
export interface NeedRow { id: string; dir: string; disabled?: string; item: NeedItem }
export interface Need { rank: number; kind: string; at: number; reason: string; row: NeedRow }
export interface NeedOptions { disabled?: string | null; meta?: string; author?: string | null; body?: unknown; type?: string; head?: unknown; why?: unknown; context?: string[] }
export interface Needs {
	has: (key: string) => boolean;
	add: (key: string, rank: number, id: string, kind: NeedKind, dir: string, name: string, issue: { id: string; title?: string | null } | null, reason: unknown, at: number, options?: NeedOptions) => void;
	counted: () => Need[]; countFor: (dir: string) => number; rows: () => NeedRow[]; reasons: () => Map<string, string>;
}
export interface Inbox {
	meta: string; filters: { id: string; label: string; count: number }[]; order: string[]; types: { id: string; label: string; count: number }[];
}
// A structured question's form (roundhouse waiting's ask), and a pending proposed change to the guarded files as waiting prints it (reply.ts).
// Both are read from disk: askIn and proposalIn check what the inbox relies on, the rest is the producer's contract.
export interface Ask { decision: string; options: unknown[]; [extra: string]: unknown }
export interface ProposalIn {
	files: string[]; diff: string; branch?: string; by?: string; at?: string; commit?: string; digest?: unknown; path?: string; stats?: Omit<PatchSection, "text">[]; truncated?: unknown; lines?: number; bytes?: number;
}
const askIn = (v: unknown): v is Ask => isObject(v) && Array.isArray(v.options) && typeof v.decision === "string";
const proposalIn = (v: unknown): v is ProposalIn => isObject(v) && Array.isArray(v.files) && typeof v.diff === "string";
// A proposal as the inbox draws it.
export interface PatchPart { path: string; from: string | null; label: string; adds: number | null; dels: number | null; text: string | null; note: string | null }
export interface Proposal {
	files: string[]; branch: string | null; by: string | null; when: string; commit: string | null; digest: string | null; path: string | null; shown: string; patch: string | null; full: boolean;
	notice: { tone: string; text: string } | null; parts: PatchPart[];
}
export interface AnswerButton { key: string; act: string; label: string; variant: string; primary: boolean; keys: string[] | null; needs: string | null; off?: string }
export interface Answer { buttons: AnswerButton[]; placeholder: string | null; empty: string | null; keys: string }

// The kinds: each one's text and dot tone, its inbox entry's icon and tone, and the inbox filter that shows it.
const NEED: Record<string, NeedKind> = { question: ["question", "pending", "help", "warning", "questions"], proposal: ["proposal", "pending", "file-code", "accent", "proposals"],
	alert: ["alert", "warning", "warn", "error", null], blocked: ["blocked", "error", "lock", "error", null], unknown: ["unknown", "muted", "slash-circle", "muted", null] };
const INBOX_FILTERS: [string, string][] = [["all", "All"], ["questions", "Questions"], ["proposals", "Proposals"]];
// The Needs you tile's breakdown: each kind's words for one and for more.
const NEED_PLURAL: Record<string, [string, string]> = { question: ["question", "questions"], proposal: ["proposal", "proposals"], alert: ["alert", "alerts"], blocked: ["blocked run", "blocked runs"], unknown: ["unknown", "unknown"] };
const unknown: Span[] = [{ t: "unknown", s: "muted" }];
// A sheet's fact without a slot.
const row = (label: string, spans: Span[]): DetailFact => [label, spans];
const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
// The first line of s that says something, its whitespace collapsed ("" for none).
const firstLine = (s: unknown): string => (typeof s === "string" ? s.split("\n").map((l) => l.replace(/\s+/g, " ").trim()).find(Boolean) ?? "" : "");
// The Project block's request types, in its filter's order, and what a blocked run's hold asks you to decide.
const TYPES: [string, string][] = [["all", "All requests"], ["question", "Questions"], ["proposal", "Proposals"], ["blocked", "Blocked runs"]];
const HOLD_HEAD: Record<string, string> = { retry_limit: "Retry limit reached", budget: "Budget limit reached", stuck: "The agent stopped and asks for help", approval: "Its branch changes guarded files" };
// What a reply is typed against: the question, its structured form, why it waits and the hold it answers (roundhouse
// waiting's hold: the same words asked again are another). A reply carries it back, and one typed against another is
// refused (the target's asks; tern/host/shell.luau's needRefusal); the reply passes the hold on (roundhouse reply --hold).
const asksOf = (question: string | null, ask: Ask | null, why: string | undefined, hold: string | undefined) => createHash("sha256").update(JSON.stringify([question ?? null, ask ?? null, why ?? null, hold ?? null])).digest("hex").slice(0, 16);

// Untrusted markdown (an issue's comment, what an agent said) made inert for the inbox's `md`: its emphasis, code and
// lists stay, but no link forms. An inline link's `](`, a reference definition's `]:` and an autolink's `<scheme:` are
// escaped, so `[x](roundhouse://answer/1)` reads as written and nothing in it opens.
export const inertMarkdown = (md: string) => md.replace(/\](\s*)([(:])/g, "]$1\\$2").replace(/<([a-z][a-z0-9+.-]*:)/gi, "\\<$1");

// The Needs you list an answer builds across its repos, in their order: one { rank, kind, at, reason, row } per
// condition key, the first kept, so a condition shows once. A row: { id, dir, disabled (why nothing acts on it, else
// absent), item }, item its inbox entry: its kind and the filter that shows it (none: All only), icon, tone, label (the
// issue's title, else its id, else the project), detail (project · issue · reason), value (its age), and the selected
// item's head: issue (its id), meta (project · who · when) and author (who wrote what it shows), and body: what it shows
// as markdown (an issue's question; inertMarkdown: untrusted, so no link), else null; and as the Project block's Needs you
// lists it: type (question, proposal or blocked: what it asks of you), head (the decision, one line), why (its reason,
// one line: what the agent or roundhouse said) and context (its ancestors' titles and its own, outermost first).
// counted: the rows but the disabled unknown ones, which say only that nothing is known: every count of what needs you
// counts these. rows: all of them, by rank (questions and proposals, stuck sessions, blocked runs, then projects that
// can't be read), a stable sort keeping each rank's order.
export function needsList(now: number): Needs {
	const needed = new Map<string, Need>();
	const add: Needs["add"] = (key, rank, id, [kind, dot, icon, tone, filter], dir, name, issue, reason, at, { disabled = null, meta = name, author = null, body = null, type = "blocked", head = null, why = null, context = [] } = {}) => {
		if (needed.has(key)) return;
		const text = String(reason).replace(/\s+/g, " ");
		needed.set(key, { rank, kind, at, reason: text, row: { id, dir, ...(disabled ? { disabled } : {}),
			item: { kind, filter, icon, tone, label: issue ? issue.title ?? issue.id : name, detail: [name, issue?.id, text].filter(Boolean).join(" · "), value: ago(now, at, { bare: true }),
				issue: issue?.id ?? null, meta, author, body: typeof body === "string" && /\S/.test(body) ? inertMarkdown(body) : null,
				type, head: firstLine(head) || text, why: firstLine(why), context } } });
	};
	const counted = () => [...needed.values()].filter(({ row }) => !row.disabled);
	return { has: (key) => needed.has(key), add, counted, countFor: (dir) => counted().filter(({ row }) => row.dir === dir).length,
		rows: () => [...needed.values()].sort((a, b) => a.rank - b.rank).map(({ row }) => row), reasons: () => new Map([...needed.values()].map((n): [string, string] => [n.row.id, n.reason])) };
}

// A repo's own Needs you (facts f, ctx { now, home, targets }, needs: needsList's): its unknown row (cant),
// the issues waiting on you (row id "ask <dir>#<issue>", reason its question; one with a pending proposed change to the
// guarded files, roundhouse waiting's `proposal`, is kind "proposal", reason its question else the files it proposes;
// their targets in ctx.targets, each with asks: asksOf, what a reply to it is typed against), then, with a fresh read,
// the sessions the loop's watch finds stuck (kind "alert") and the blocked runs, on their session rows' ids. Each its
// type for the Project block: a proposal; a question (a structured one, or an agent's question with no hold of another
// cause); else a blocked run (a hold's limit, a stuck agent, a branch that changes guarded files, a stuck session or a
// run the loop couldn't settle). Returns how many issues wait on your reply.
export function repoNeeds(f: Facts, ctx: Ctx, needs: Needs): number {
	const { repo, dir, name, s, unreadAll, cant, waiting } = f;
	const { now, home, targets } = ctx;
	const tree = new Map((repo.issues ?? []).map((r): [string, IssueRow] => [r.id, r]));
	const contextOf = (id: string) => [...(tree.get(id)?.path ?? []).map((a) => tree.get(a)?.title ?? a), tree.get(id)?.title ?? id];
	if (cant) needs.add(`unknown ${dir}`, 4, `unknown ${dir}`, NEED.unknown, dir, name, null, cant, NaN, { disabled: "Nothing here can be answered until its next read succeeds." });
	let questions = 0;
	const replyable: Target[] = []; // this project's question targets: each card's Unblock with agent, and Walk me through all N once there are two
	for (const i of waiting) {
		const from = i.question ? [i.question.author, ago(now, Date.parse(i.question.at ?? ""))].filter(Boolean).join(" · ") : "";
		const question = i.question?.body ?? null, id = `ask ${dir}#${i.id}`; // the prefix, not the "#": a project's dir may hold one
		const ask = askIn(i.ask) ? i.ask : null, said = i.reason?.body ?? null;
		// a pending proposed change to the guarded files (roundhouse waiting's `proposal`): its row, like a question's, carries
		// the files and the diff, which the card shows beside its Approve and Reject
		const p = proposalIn(i.proposal) ? i.proposal : null;
		// a tracker ticket's mirror (roundhouse waiting's `source`, its key): Plan with agent, not Unblock with agent
		const mirror = typeof i.source === "string" ? i.source : null;
		// one issue is one request: kata's uid names it in every clone of its project and nowhere else (an entry without one,
		// by its id, title and question), so two clones list it once and one id in two projects stays two
		const key = `${p ? "proposal" : "question"} ${i.uid ?? `${i.id} ${i.title} ${question}`}`;
		if (unreadAll || needs.has(key)) continue;
		questions++;
		const at = Date.parse(i.question?.at ?? p?.at ?? ""), who = i.question?.author ?? p?.by ?? null;
		const hold = tree.get(i.id)?.cause?.hold ?? null;
		const type = p ? "proposal" : ask || (question && (!hold || hold === "question")) ? "question" : "blocked";
		const head = p ? `Review changes to ${count(p.files.length, "restricted file")}` : ask?.decision ?? (type === "question" ? question : HOLD_HEAD[hold ?? ""] ?? "Needs your reply");
		const why = p ? p.files.join(" and ") : type === "question" ? (ask ? i.why ?? said ?? "The agent timed out waiting for an answer." : said ?? i.why) : i.why ?? question;
		needs.add(key, 0, id, p ? NEED.proposal : NEED.question, dir, name, { id: i.id, title: i.title }, ask?.decision ?? question ?? (p ? `proposes a change to ${p.files.join(", ")}` : i.why ?? "no question asked"), at,
			{ meta: [name, who, ago(now, at) && `${p && !question ? "proposed" : "asked"} ${ago(now, at)}`].filter(Boolean).join(" · "), author: who, body: question,
				type, head, why, context: contextOf(i.id) });
		targets[id] = { ...targetBase(repo, i.id, null), ...(mirror ? { plan: mirror } : {}),
			asked: null, alert: null, reason: null, clear: null, question, ask, said, from, asks: asksOf(question, ask, i.why, i.hold), hold: typeof i.hold === "string" ? i.hold : null,
			...(p ? { proposal: proposalOf(p, i.id, now, home) } : {}),
			detail: { head: [{ t: i.id, s: "code" }, { t: `  ${i.title ?? i.id}` }], meta: `${name} · waiting on you`,
				facts: [row("Project", [{ t: name }]), ...(mirror ? [row("Ticket", [{ t: mirror, s: "mono" }])] : []), row("Asked", from ? [{ t: from, s: "mono" }] : unknown), ...(i.why ? [row("Why", [{ t: i.why }])] : []),
					...(p ? [row("Proposes", [{ t: p.files.join(", "), s: "mono" }]), ...(p.branch ? [row("Branch", [{ t: p.branch, s: "mono" }])] : [])] : [])], agent: null,
				history: issueHistory(s?.issues?.[i.id] ?? [], null, now, home) } };
		// a proposal alone is approved, not replied to, and a mirror is planned (src/issues/unblock.ts takes the same ones)
		if (!mirror && (question || !p)) replyable.push(targets[id]);
	}
	for (const t of replyable) t.unblock = replyable.length;
	if (!f.s || unreadAll) return questions;
	// a session the loop's watch finds stuck and a blocked run, while they hold; a live ask, approval or provider retry is the
	// session's own state, not a request
	for (const r of f.active) if (r.alert === "stuck") {
		const at = Date.parse(r.reported?.activity ?? ""), since = Number.isFinite(at) ? at : r.start;
		needs.add(`run ${r.runId}`, 2, `run ${r.runId}`, NEED.alert, dir, name, { id: r.id, title: r.title }, ALERT_WHY.stuck, since,
			{ meta: [name, r.role, ago(now, since) && `waiting ${ago(now, since, { bare: true })}`].filter(Boolean).join(" · "), author: [r.id, r.role].filter(Boolean).join(" "),
				head: "Its session looks stuck", why: ALERT_WHY.stuck, context: contextOf(r.id) });
	}
	for (const r of f.s.pending) needs.add(`run ${r.runId}`, 3, `run ${r.runId}`, NEED.blocked, dir, name, { id: r.id, title: r.title }, r.reason ?? r.lockPending ?? r.state, r.start,
		{ meta: [name, r.role].filter(Boolean).join(" · "), head: "Its run couldn't be settled", why: r.reason ?? r.lockPending ?? r.state, context: contextOf(r.id) });
	return questions;
}

// The counted rows' breakdown by kind, in NEED's order: ["2 questions", "1 blocked run"].
export const needKinds = (counted: Need[]): string[] => {
	const byKind = Object.groupBy(counted, (n) => n.kind);
	return Object.values(NEED).flatMap(([kind]) => { const n = byKind[kind]?.length ?? 0; return n ? [`${n} ${NEED_PLURAL[kind][n === 1 ? 0 : 1]}`] : []; });
};
// A scope's Needs you page head (from its counted entries): meta ("N items · oldest Xm", "Nothing needs you"), its
// filters ({ id: all | questions | proposals | approvals, label, count }), each counting the rows it shows by the same
// rule as the tab and the rail (All every counted row; a blocked run shows under All alone), and as the Project block
// lists them: order (the row ids, oldest first; one with no known time last) and types ({ id: all | question | proposal
// | blocked, label, count }, by each row's type).
export function inboxOf(list: Need[], now: number): Inbox {
	const oldest = Math.min(...list.map((n) => n.at).filter(Number.isFinite));
	const when = (n: Need) => (Number.isFinite(n.at) ? n.at : Infinity);
	return { meta: list.length ? `${count(list.length, "item")}${Number.isFinite(oldest) ? ` · oldest ${ago(now, oldest, { bare: true })}` : ""}` : "Nothing needs you",
		filters: INBOX_FILTERS.map(([id, label]) => ({ id, label, count: id === "all" ? list.length : list.filter((n) => n.row.item.filter === id).length })),
		order: list.toSorted((a, b) => when(a) - when(b)).map((n) => n.row.id),
		types: TYPES.map(([id, label]) => ({ id, label, count: id === "all" ? list.length : list.filter((n) => n.row.item.type === id).length })) };
}

// A pending proposal (roundhouse waiting's, src/issues/reply.ts) as the inbox draws it: { files, branch, by, when, commit, digest, path,
// shown, patch, full (the preview is cut: the block offers the stored file), notice ({ tone, text } what the preview leaves out or
// why nothing can be approved, else null), parts: one per file of the patch, cut or not: { path, from, label (added, deleted,
// modified, renamed from X, with binary), adds, dels (null for a binary file), text (its diff; null for a binary file or one past
// the cut), note (under it: why there is no text, or that the preview ends in it, else null) } }.
const kb = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`);
function proposalOf(p: ProposalIn, id: string, now: number, home: string): Proposal {
	const sections = patchSections(p.diff), stats = Array.isArray(p.stats) ? p.stats : sections.map(({ text, ...s }) => s);
	const digest = typeof p.digest === "string" && p.digest ? p.digest : null, truncated = p.truncated === true;
	const parts = stats.map((s, i): PatchPart => {
		const text = sections[i]?.text ?? null, last = truncated && i === sections.length - 1;
		return { path: s.path, from: s.from ?? null, label: [s.status === "renamed" ? `renamed from ${s.from}` : s.status ?? "modified", s.binary ? "binary" : null].filter(Boolean).join(" · "),
			adds: s.binary ? null : s.adds ?? 0, dels: s.binary ? null : s.dels ?? 0, text: s.binary ? null : text,
			note: s.binary ? "Binary file: git printed no text for it, so there is nothing to preview; its bytes are in the stored proposal." : text === null ? "Past the preview's cut: not shown here." : last ? "The preview ends inside this file." : null };
	});
	const shown = homePath(p.path ?? "", home), shownLines = p.diff.split("\n").length - 1;
	const notice = !digest ? { tone: "error", text: `${shown || "The stored proposal"} holds no patch text: there is nothing to review and Approve is off. Reject it with a reason, or have the session propose again.` }
		: truncated ? { tone: "warning", text: `Showing the first ${shownLines} of ${p.lines ?? "?"} lines (${kb(Buffer.byteLength(p.diff))} of ${kb(p.bytes ?? 0)}). Approve applies the whole patch, not only this part. The full patch: \`roundhouse approve ${id} --show\`, or the stored proposal.` }
		: null;
	return { files: p.files, branch: p.branch ?? null, by: p.by ?? null, when: ago(now, Date.parse(p.at ?? ""), { bare: true }), commit: p.commit ?? null, digest, path: p.path ?? null, shown,
		patch: [digest && `sha256 ${digest.slice(0, 12)}`, p.commit && `commit ${String(p.commit).slice(0, 9)}`].filter(Boolean).join(" · ") || null, full: truncated && Boolean(p.path), notice, parts };
}

// The answer controls the inbox draws under a question or proposal (target t, its row's item):
// - buttons, in order: { key, act (its click is `<act>=<row id>`), label, variant (danger or default), primary (the
//   one the block makes primary while its primary rule gives the inbox its send), keys (its shortcut, else null), needs
//   (its tooltip, disabled, while what it sends is blank: Reject's reason, Reply's reply; null: never disabled), off (only on
//   Approve of a proposal with no patch text: its tooltip, disabled whatever is typed) }.
// - placeholder: the reply field's; null for a structured question, whose own form takes the answer.
// - empty: the line shown in place of what was asked when nothing was; null when there is something to show.
// - keys: which key hints its open field takes: proposal (⌘↵ approves) for a proposal alone, else field.
export function inboxAnswer(t: Target, item: NeedItem): Answer {
	const p = t.proposal ?? null, q = t.ask ?? null, decideOnly = Boolean(p && !t.question);
	const buttons: AnswerButton[] = [
		...(p ? [{ key: "reject", act: "reject", label: "Reject", variant: "danger", primary: false, keys: null, needs: "Type the reason first" },
			{ key: "approve", act: "approve", label: "Approve", variant: "default", primary: decideOnly, keys: decideOnly ? ["cmd", "enter"] : null, needs: null, ...(p.digest ? {} : { off: "There is no patch to apply" }) }] : []),
		...(!q && (t.question || !p) ? [{ key: "reply", act: "send", label: "Reply", variant: "default", primary: true, keys: ["cmd", "enter"], needs: "Type a reply first" }] : []),
	];
	return { buttons, placeholder: q ? null : decideOnly ? `Reason for rejecting ${t.id}'s proposal` : t.pane ? `Answer ${t.id}'s agent` : `Reply to ${t.id}`,
		empty: item.body || p ? null : t.pane ? "It said nothing before waiting: its tab has the whole conversation." : "No question asked", keys: decideOnly ? "proposal" : "field" };
}

// The Needs you inbox as the dashboard's inbox draws it (tern/ui/dashboard/needs.luau), towerView's shellNeeds: inbox (each
// scope's inboxOf, "all" and each listed dir), rows (the Needs you rows in their order, grouped by project: { id, dir,
// project (its scope label), disabled (why nothing acts on an unknown row, else absent), item (its inbox entry: kind,
// filter, icon, tone, label, detail, value, issue, meta, author, body, type, head, why, context) }) and targets (by row id,
// what its item shows and acts on: { issue, pane, hasEvidence, evidence, input, asked, alert, reason, clear, from, said, ask,
// asks, hold, proposal (proposalOf's, each file's diff text with it), plan, unblock, inbox (its answer controls, inboxAnswer's),
// detail: { head, meta, facts } }).
// Each text its first NEED_TEXT characters (ids, paths, the digest, a question's body and a proposal's diffs whole: what an
// event names, and what's answered or approved); a view over NEED_BYTES of JSON drops rows (and their targets) from the
// end, counted in more.
export const NEED_BYTES = 384 * 1024;
const NEED_TEXT = 2000;
const NEED_WHOLE = new Set(["id", "dir", "evidence", "path", "digest", "body", "text", "run", "ask", "asks", "hold"]);
const capped = (v: unknown, key?: string): unknown => (typeof v === "string" ? (key !== undefined && NEED_WHOLE.has(key) || v.length <= NEED_TEXT ? v : `${v.slice(0, NEED_TEXT - 1)}…`)
	: Array.isArray(v) ? v.map((x) => capped(x)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, capped(x, k)])) : v ?? null);
// capped keeps v's own shape (it only cuts long strings and turns undefined into null), which a walk over unknown can't say.
const needCap = <T>(v: T): T => capped(v) as T;
// A target as the dashboard's inbox gets it: what its item shows and acts on.
export interface ShellNeedTarget {
	issue: string; pane: number | null; hasEvidence: boolean; evidence: string; input: Target["input"]; asked: string | null; alert: string | null; reason: string | null; clear: Target["clear"];
	from: string | null; said: string | null; ask: Ask | null; asks: string | null; hold: string | null; proposal: Proposal | null; plan: string | null; unblock: number | null; inbox: Answer | null;
	detail: { head: Span[]; meta: string; facts: DetailFact[] } | null;
}
export interface ShellNeeds { inbox: Record<string, Inbox>; rows: (NeedRow & { project: string })[]; targets: Record<string, ShellNeedTarget>; more: number }
export function shellNeedsOf(inbox: Record<string, Inbox>, needList: NeedRow[], targets: Record<string, Target>, label: (dir: string) => string): ShellNeeds {
	const target = ({ id, pane, hasEvidence, evidence, input, asked, alert, reason, clear, from, said, ask, asks, hold, proposal, plan, unblock, inbox: answer, detail }: Target): ShellNeedTarget => ({
		issue: id, pane, hasEvidence, evidence, input: input ?? null, asked: asked ?? null, alert: alert ?? null, reason: reason ?? null, clear: clear ?? null, from: from ?? null, said: said ?? null,
		ask: ask ?? null, asks: asks ?? null, hold: hold ?? null, proposal: proposal ?? null, plan: plan ?? null, unblock: unblock ?? null, inbox: answer ?? null, detail: detail ? { head: detail.head, meta: detail.meta, facts: detail.facts } : null });
	const rows = needList.map(({ id, dir, disabled, item }) => ({ id, dir, project: label(dir), ...(disabled ? { disabled } : {}), item }));
	const out: ShellNeeds = needCap({ inbox, rows, targets: Object.fromEntries(rows.filter((r) => targets[r.id]).map((r): [string, ShellNeedTarget] => [r.id, target(targets[r.id])])), more: 0 });
	const bytes = (x: unknown) => Buffer.byteLength(JSON.stringify(x));
	let over = bytes(out) - NEED_BYTES;
	while (over > 0 && out.rows.length) {
		const r = out.rows.pop();
		if (!r) break;
		over -= bytes(r) + (out.targets[r.id] ? bytes(out.targets[r.id]) + r.id.length + 4 : 0);
		delete out.targets[r.id];
		out.more++;
	}
	return out;
}
