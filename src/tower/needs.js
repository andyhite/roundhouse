// The tower's Needs you: every condition waiting on you, each listed once (one issue in two clones of its kata project
// too) and only while its source says it holds: issues waiting on your reply or approval, agents waiting for input,
// sessions the loop's watch alerts about, blocked runs, and a project that can't be read. Its rows and their items, the
// questions' targets and answer controls, each scope's inbox head and filters, and the dashboard's inbox (shellNeedsOf).
// Pure, on the facts src/tower/facts.js decides; towerView (src/tower/tower-view.js) composes it.
import { patchSections } from "../publish/patch.js";
import { homePath } from "../runtime/platform.js";
import { ago } from "../runtime/time.js";
import { ALERT_WHY, targetBase, WAITING_WHY } from "./facts.js";
import { issueHistory } from "./sessions.js";

// The kinds: each one's text and dot tone, its inbox entry's icon and tone, and the inbox filter that shows it.
const NEED = { question: ["question", "pending", "help", "warning", "questions"], proposal: ["proposal", "pending", "file-code", "accent", "proposals"], asks: ["agent asks", "pending", "message", "warning", "questions"],
	approval: ["approval", "pending", "shield-alert", "warning", "approvals"], waiting: ["waiting", "pending", "app-window", "warning", null],
	alert: ["alert", "warning", "warn", "error", "approvals"], blocked: ["blocked", "error", "lock", "error", null], unknown: ["unknown", "muted", "slash-circle", "muted", null] };
const INBOX_FILTERS = [["all", "All"], ["questions", "Questions"], ["proposals", "Proposals"], ["approvals", "Approvals"]];
// The Needs you tile's breakdown: each kind's words for one and for more.
const NEED_PLURAL = { question: ["question", "questions"], proposal: ["proposal", "proposals"], "agent asks": ["agent ask", "agent asks"], approval: ["approval", "approvals"], waiting: ["waiting", "waiting"], alert: ["alert", "alerts"], blocked: ["blocked run", "blocked runs"], unknown: ["unknown", "unknown"] };
const unknown = [{ t: "unknown", s: "muted" }];
const count = (n, what) => `${n} ${what}${n === 1 ? "" : "s"}`;

// Untrusted markdown (an issue's comment, what an agent said) made inert for the inbox's `md`: its emphasis, code and
// lists stay, but no link forms. An inline link's `](`, a reference definition's `]:` and an autolink's `<scheme:` are
// escaped, so `[x](roundhouse://answer/1)` reads as written and nothing in it opens.
export const inertMarkdown = (md) => md.replace(/\](\s*)([(:])/g, "]$1\\$2").replace(/<([a-z][a-z0-9+.-]*:)/gi, "\\<$1");

// The Needs you list an answer builds across its repos, in their order: one { rank, kind, at, reason, row } per
// condition key, the first kept, so a condition shows once. A row: { id, dir, disabled (why nothing acts on it, else
// absent), item }, item its inbox entry: its kind and the filter that shows it (none: All only), icon, tone, label (the
// issue's title, else its id, else the project), detail (project · issue · reason), value (its age), and the selected
// item's head: issue (its id), meta (project · who · when) and author (who wrote what it shows), and body: what it shows
// as markdown (an issue's question, what a waiting agent said; inertMarkdown: untrusted, so no link), else null.
// counted: the rows but the disabled unknown ones, which say only that nothing is known: every count of what needs you
// counts these. rows: all of them, by rank (questions, agents asking, alerts, blocked runs, then projects that can't be
// read), a stable sort keeping each rank's order.
export function needsList(now) {
	const needed = new Map();
	const add = (key, rank, id, [kind, dot, icon, tone, filter], dir, name, issue, reason, at, { disabled = null, meta = name, author = null, body = null } = {}) => {
		if (needed.has(key)) return;
		const why = String(reason).replace(/\s+/g, " ");
		needed.set(key, { rank, kind, at, reason: why, row: { id, dir, ...(disabled ? { disabled } : {}),
			item: { kind, filter, icon, tone, label: issue ? issue.title ?? issue.id : name, detail: [name, issue?.id, why].filter(Boolean).join(" · "), value: ago(now, at, { bare: true }),
				issue: issue?.id ?? null, meta, author, body: typeof body === "string" && /\S/.test(body) ? inertMarkdown(body) : null } } });
	};
	const counted = () => [...needed.values()].filter(({ row }) => !row.disabled);
	return { has: (key) => needed.has(key), add, counted, countFor: (dir) => counted().filter(({ row }) => row.dir === dir).length,
		rows: () => [...needed.values()].sort((a, b) => a.rank - b.rank).map(({ row }) => row), reasons: () => new Map([...needed.values()].map((n) => [n.row.id, n.reason])) };
}

// A repo's own Needs you (facts f, ctx { now, agents, asked, home, targets }, needs: needsList's): its unknown row (cant),
// the issues waiting on you (row id "ask <dir>#<issue>", reason its question; one with a pending proposed change to the
// guarded files, roundhouse waiting's `proposal`, is kind "proposal", reason its question else the files it proposes;
// their targets in ctx.targets), then, with a fresh read, the agents waiting for input (kind "agent asks" for a live ask,
// "approval" for a pending tool approval, "waiting" for the rest; alerts from the loop's watch: approval, stuck,
// provider) and the blocked runs, on their session rows' ids. Returns how many issues wait on your reply.
export function repoNeeds(f, ctx, needs) {
	const { repo, dir, name, s, unreadAll, cant, waiting } = f;
	const { now, asked, home, targets } = ctx;
	if (cant) needs.add(`unknown ${dir}`, 4, `unknown ${dir}`, NEED.unknown, dir, name, null, cant, NaN, { disabled: "Nothing here can be answered until its next read succeeds." });
	let questions = 0;
	const replyable = []; // this project's question targets: each card's Unblock with agent, and Walk me through all N once there are two
	for (const i of waiting) {
		const from = i.question ? [i.question.author, ago(now, Date.parse(i.question.at))].filter(Boolean).join(" · ") : "";
		const question = i.question?.body ?? null, id = `ask ${dir}#${i.id}`; // the prefix, not the "#": a project's dir may hold one
		const ask = Array.isArray(i.ask?.options) && typeof i.ask.decision === "string" ? i.ask : null, said = i.reason?.body ?? null;
		// a pending proposed change to the guarded files (roundhouse waiting's `proposal`): its row, like a question's, carries
		// the files and the diff, which the card shows beside its Approve and Reject
		const p = Array.isArray(i.proposal?.files) && typeof i.proposal.diff === "string" ? i.proposal : null;
		// a tracker ticket's mirror (roundhouse waiting's `source`, its key): Plan with agent, not Unblock with agent
		const mirror = typeof i.source === "string" ? i.source : null;
		const key = `${p ? "proposal" : "question"} ${i.id} ${i.title} ${question}`;
		// the same issue (two clones of one kata project) is one question, replied to from the first
		if (unreadAll || needs.has(key)) continue;
		questions++;
		const at = Date.parse(i.question?.at ?? p?.at), who = i.question?.author ?? p?.by ?? null;
		needs.add(key, 0, id, p ? NEED.proposal : NEED.question, dir, name, { id: i.id, title: i.title }, ask?.decision ?? question ?? (p ? `proposes a change to ${p.files.join(", ")}` : i.why ?? "no question asked"), at,
			{ meta: [name, who, ago(now, at) && `${p && !question ? "proposed" : "asked"} ${ago(now, at)}`].filter(Boolean).join(" · "), author: who, body: question });
		targets[id] = { ...targetBase(repo, i.id, null), ...(mirror ? { plan: mirror } : {}),
			asked: null, alert: null, reason: null, clear: null, question, ask, said, from, ...(p ? { proposal: proposalOf(p, i.id, now, home) } : {}),
			detail: { head: [{ t: i.id, s: "code" }, { t: `  ${i.title ?? i.id}` }], meta: `${name} · waiting on you`,
				facts: [["Project", [{ t: name }]], ...(mirror ? [["Ticket", [{ t: mirror, s: "mono" }]]] : []), ["Asked", from ? [{ t: from, s: "mono" }] : unknown], ...(i.why ? [["Why", [{ t: i.why }]]] : []),
					...(p ? [["Proposes", [{ t: p.files.join(", "), s: "mono" }]], ...(p.branch ? [["Branch", [{ t: p.branch, s: "mono" }]]] : [])] : [])], agent: null,
				history: issueHistory(s?.issues?.[i.id] ?? [], null, now, home) } };
		// a proposal alone is approved, not replied to, and a mirror is planned (src/issues/unblock.js takes the same ones)
		if (!mirror && (question || !p)) replyable.push(targets[id]);
	}
	for (const t of replyable) t.unblock = replyable.length;
	if (!s || unreadAll) return questions;
	// a session's alert from the loop's watch (approval, stuck, provider), its agent's question, a blocked run: while they hold
	for (const r of f.active) if (f.needs(r)) {
		const at = Date.parse(r.reported?.activity ?? ""), since = Number.isFinite(at) ? at : r.start;
		const kind = f.inputs.get(r), [look, why] = r.alert ? [NEED.alert, ALERT_WHY[r.alert]] : kind === "ask" ? [NEED.asks, asked[r.tab] || "waiting for an answer"] : kind === "approval" ? [NEED.approval, ALERT_WHY.approval] : [NEED.waiting, WAITING_WHY];
		needs.add(`run ${r.runId}`, r.alert ? 2 : 1, `run ${r.runId}`, look, dir, name, { id: r.id, title: r.title }, why, since,
			{ meta: [name, r.role, ago(now, since) && `waiting ${ago(now, since, { bare: true })}`].filter(Boolean).join(" · "), author: [r.id, r.role].filter(Boolean).join(" "), body: !r.alert && kind === "ask" ? asked[r.tab] : null });
	}
	for (const r of s.pending) needs.add(`run ${r.runId}`, 3, `run ${r.runId}`, NEED.blocked, dir, name, { id: r.id, title: r.title }, r.reason ?? r.lockPending ?? r.state, r.start, { meta: [name, r.role].filter(Boolean).join(" · ") });
	return questions;
}

// The counted rows' breakdown by kind, in NEED's order: ["2 questions", "1 blocked run"].
export const needKinds = (counted) => {
	const byKind = Object.groupBy(counted, (n) => n.kind);
	return Object.values(NEED).map(([kind]) => kind).filter((k) => byKind[k]).map((k) => `${byKind[k].length} ${NEED_PLURAL[k][byKind[k].length === 1 ? 0 : 1]}`);
};
// A scope's Needs you page head (from its counted entries): meta ("N items · oldest Xm", "Nothing needs you") and its
// filters ({ id: all | questions | proposals | approvals, label, count }), each counting the rows it shows by the same
// rule as the tab and the rail (All every counted row; a blocked run shows under All alone).
export function inboxOf(list, now) {
	const oldest = Math.min(...list.map((n) => n.at).filter(Number.isFinite));
	return { meta: list.length ? `${count(list.length, "item")}${Number.isFinite(oldest) ? ` · oldest ${ago(now, oldest, { bare: true })}` : ""}` : "Nothing needs you",
		filters: INBOX_FILTERS.map(([id, label]) => ({ id, label, count: id === "all" ? list.length : list.filter((n) => n.row.item.filter === id).length })) };
}

// A pending proposal (roundhouse waiting's, src/issues/reply.js) as the inbox draws it: { files, branch, by, when, commit, digest, path,
// shown, patch, full (the preview is cut: the block offers the stored file), notice ({ tone, text } what the preview leaves out or
// why nothing can be approved, else null), parts: one per file of the patch, cut or not: { path, from, label (added, deleted,
// modified, renamed from X, with binary), adds, dels (null for a binary file), text (its diff; null for a binary file or one past
// the cut), note (under it: why there is no text, or that the preview ends in it, else null) } }.
const kb = (n) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`);
function proposalOf(p, id, now, home) {
	const sections = patchSections(p.diff), stats = Array.isArray(p.stats) ? p.stats : sections.map(({ text, ...s }) => s);
	const digest = typeof p.digest === "string" && p.digest ? p.digest : null, truncated = p.truncated === true;
	const parts = stats.map((s, i) => {
		const text = sections[i]?.text ?? null, last = truncated && i === sections.length - 1;
		return { path: s.path, from: s.from ?? null, label: [s.status === "renamed" ? `renamed from ${s.from}` : s.status ?? "modified", s.binary ? "binary" : null].filter(Boolean).join(" · "),
			adds: s.binary ? null : s.adds ?? 0, dels: s.binary ? null : s.dels ?? 0, text: s.binary ? null : text,
			note: s.binary ? "Binary file: git printed no text for it, so there is nothing to preview; its bytes are in the stored proposal." : text === null ? "Past the preview's cut: not shown here." : last ? "The preview ends inside this file." : null };
	});
	const shown = homePath(p.path ?? "", home), shownLines = p.diff.split("\n").length - 1;
	const notice = !digest ? { tone: "error", text: `${shown || "The stored proposal"} holds no patch text: there is nothing to review and Approve is off. Reject it with a reason, or have the session propose again.` }
		: truncated ? { tone: "warning", text: `Showing the first ${shownLines} of ${p.lines ?? "?"} lines (${kb(Buffer.byteLength(p.diff))} of ${kb(p.bytes ?? 0)}). Approve applies the whole patch, not only this part. The full patch: \`roundhouse approve ${id} --show\`, or the stored proposal.` }
		: null;
	return { files: p.files, branch: p.branch ?? null, by: p.by ?? null, when: ago(now, Date.parse(p.at), { bare: true }), commit: p.commit ?? null, digest, path: p.path ?? null, shown,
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
export function inboxAnswer(t, item) {
	const p = t.proposal ?? null, q = t.ask ?? null, decideOnly = Boolean(p && !t.question);
	const buttons = [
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
// filter, icon, tone, label, detail, value, issue, meta, author, body) }) and targets (by row id, what its item shows and
// acts on: { issue, pane, hasEvidence, evidence, input, asked, alert, reason, clear, from, said, ask, proposal (proposalOf's,
// each file's diff text with it), plan, unblock, inbox (its answer controls, inboxAnswer's), detail: { head, meta, facts } }).
// Each text its first NEED_TEXT characters (ids, paths, the digest, a question's body and a proposal's diffs whole: what an
// event names, and what's answered or approved); a view over NEED_BYTES of JSON drops rows (and their targets) from the
// end, counted in more.
export const NEED_BYTES = 384 * 1024;
const NEED_TEXT = 2000;
const NEED_WHOLE = new Set(["id", "dir", "evidence", "path", "digest", "body", "text", "run", "ask"]);
const needCap = (v, key) => (typeof v === "string" ? (NEED_WHOLE.has(key) || v.length <= NEED_TEXT ? v : `${v.slice(0, NEED_TEXT - 1)}…`)
	: Array.isArray(v) ? v.map((x) => needCap(x)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, needCap(x, k)])) : v ?? null);
export function shellNeedsOf(inbox, needList, targets, label) {
	const target = ({ id, pane, hasEvidence, evidence, input, asked, alert, reason, clear, from, said, ask, proposal, plan, unblock, inbox: answer, detail }) => ({
		issue: id, pane, hasEvidence, evidence, input: input ?? null, asked: asked ?? null, alert: alert ?? null, reason: reason ?? null, clear: clear ?? null, from: from ?? null, said: said ?? null,
		ask: ask ?? null, proposal: proposal ?? null, plan: plan ?? null, unblock: unblock ?? null, inbox: answer ?? null, detail: detail ? { head: detail.head, meta: detail.meta, facts: detail.facts } : null });
	const rows = needList.map(({ id, dir, disabled, item }) => ({ id, dir, project: label(dir), ...(disabled ? { disabled } : {}), item }));
	const out = needCap({ inbox, rows, targets: Object.fromEntries(rows.filter((r) => targets[r.id]).map((r) => [r.id, target(targets[r.id])])), more: 0 });
	const bytes = (x) => Buffer.byteLength(JSON.stringify(x));
	let over = bytes(out) - NEED_BYTES;
	while (over > 0 && out.rows.length) {
		const r = out.rows.pop();
		over -= bytes(r) + (out.targets[r.id] ? bytes(out.targets[r.id]) + r.id.length + 4 : 0);
		delete out.targets[r.id];
		out.more++;
	}
	return out;
}
