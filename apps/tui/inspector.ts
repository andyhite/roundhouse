// What the Project inspector shows, as data (no OpenTUI): blocks() cuts one issue's detail, findings and listed row into
// the blocks of a tab (Issue, Comments, History: tern/ui/project/inspector.luau's content and order); the page draws them.
// - Issue text is untrusted: every block is text, the description only Markdown source for the page to render inertly.
// - A selectable line is an `item`; items() lists their keys in order. Criteria are items (key `criterion:<id>`) that open
//   in place when their key is in `expanded`; a comment's key is its `ref` (c:<handle>), so Reply can target it; an
//   attempt's is `attempt:<run>`.
// - Unknown is never drawn as zero: an unrecorded cost, duration or model says so.
// - pubEditor/pubChanges are tern/ui/project/publication.luau's editor: which fields show when, and what a save sends.
import type { ShellIssues } from "../../src/tower/issues.ts";
import type { Child, Comment, Detail, Findings, Owner, Round } from "./ops.ts";

export type Tab = "issue" | "comments" | "history";
export const TABS: { id: Tab; label: string }[] = [{ id: "issue", label: "Issue" }, { id: "comments", label: "Comments" }, { id: "history", label: "History" }];
export type Block =
	| { kind: "text"; text: string; style?: "title" | "muted" | "warn" | "head" | "ok" }
	| { kind: "markdown"; text: string }
	| { kind: "item"; key: string; text: string; style?: "muted" | "warn" | "ok" };
type Row = ShellIssues["rows"][number];

const PRI = ["Urgent", "High", "Normal", "Low", "Lowest"];
const TICKETS: Record<string, string> = { backlog: "Backlog", todo: "To do", "in-progress": "In progress", blocked: "Blocked", closed: "Closed" };
const KINDS: Record<string, string> = { reply: "Replying to", supersede: "Superseding", refute: "Refuting", confirm: "Confirming" };
const text = (t: string, style?: Extract<Block, { kind: "text" }>["style"]): Block => ({ kind: "text", text: t, ...(style ? { style } : {}) });
const when = (at: string | null) => (at ? `${at.slice(0, 10)} ${at.slice(11, 16)}`.trim() : "");
const span = (ms: number) => { const m = Math.round(ms / 60000); return m < 1 ? "<1 min" : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
const money = (n: number) => `$${n.toFixed(2)}`;
const priorityOf = (p: string | null) => { const n = /^p(\d)$/i.exec(p ?? "")?.[1]; return n !== undefined ? PRI[Number(n)] ?? null : null; };
const excerpt = (s: string) => { const t = s.replace(/\s+/g, " ").trim(); return t.length > 160 ? `${t.slice(0, 159)}…` : t; };

export function items(bs: Block[]): string[] {
	return bs.flatMap((b) => (b.kind === "item" ? [b.key] : []));
}

function childState(c: Child): string {
	return c.closed ? c.note ?? "Closed" : c.attention ? "Needs you" : c.activity ?? (c.blockers ? `Blocked by ${c.blockers}` : c.ticket ? TICKETS[c.ticket] ?? "Unknown" : "Unknown");
}

// One round of a criterion's findings: its head says which round, result and whether it is current or stale (its owner's
// digest moved since), the rest what the evaluator wrote.
function roundBlocks(f: Round): Block[] {
	const lines = [`  ${f.reason}`, `  Commit ${f.commit.slice(0, 12)} · Evaluator ${f.attempt} · ${when(f.at)}`, ...f.evidence.map((e) => `  Evidence: ${e}`)];
	return [text(`  Round ${f.round} · ${f.result === "passed" ? "Passed" : "Failed"} · ${f.stale ? "stale" : "current"}`, f.stale ? "muted" : f.result === "passed" ? "ok" : "warn"), text(lines.join("\n"), f.stale ? "muted" : undefined)];
}

function findingsBlocks(o: Owner | undefined, findings: Findings | null, error: string | null): Block[] {
	if (!findings) return [text(`  ${error ?? "Reading findings…"}`, error ? "warn" : "muted")];
	if (!o) return [text("  No findings for this criterion.", "muted")];
	if (o.error) return [text(`  Its findings can't be read: ${o.error}`, "warn")];
	if (!o.rounds.length) return [text("  No finding recorded yet.", "muted")];
	const newest = o.rounds.toReversed();
	return newest.flatMap((f, i) => [...(i === 1 ? [text("  Earlier rounds", "muted")] : []), ...roundBlocks(f)]);
}

function publicationBlocks(d: Detail): Block[] {
	const p = d.publication;
	if (!p) return [];
	const out = [text(p.source ? `Publication · ${p.source}` : "Publication", "head")];
	if (p.error) return [...out, text(`Can't read the publication: ${p.error}`, "warn")];
	if (p.editor?.unfinished) out.push(text(p.editor.unfinished, "warn"));
	if (p.problem) out.push(text(p.problem, "warn"));
	else for (const t of [p.path, p.line]) if (t) out.push(text(t, "muted"));
	if (!p.editor && p.locked) out.push(text(p.locked, "muted"));
	return out;
}

function issueTab(row: Row | null, d: Detail, x: Parameters<typeof blocks>[1]): Block[] {
	const ticket = row ? (row.closed ? row.note ?? "Closed" : row.ticket ? TICKETS[row.ticket] : undefined) : d.closed ? "Closed" : undefined;
	const pri = priorityOf(d.priority ?? row?.priority ?? null);
	const out: Block[] = [text([d.id, ticket, pri].filter(Boolean).join(" · "), "muted"), text(d.title ?? row?.title ?? d.id, "title")];
	const need = d.attention ? `${d.attention.message ?? d.attention.state}` : row?.attention ?? "";
	const facts: [string, string | null][] = [["Owner", d.owner], ["Labels", d.labels.map((l) => `[${l}]`).join(" ")], ["Parent", d.parent ? d.parent.title ?? d.parent.id : null],
		["Blocked by", d.blockedBy.map((r) => r.title ?? r.id).join(", ")], ["Blocks", d.blocks.map((r) => r.title ?? r.id).join(", ")], ["Branch", d.branch], ["Needs you", need || null]];
	const shown = facts.flatMap(([k, v]) => (v ? [`${k}: ${v}`] : []));
	if (shown.length) out.push(text(shown.join("\n")));
	out.push(...(x.run ?? []));
	out.push(...publicationBlocks(d));
	out.push(text("Description", "head"), d.body.trim() ? { kind: "markdown", text: d.body } : text("No description", "muted"));
	if (d.criteria.length) {
		out.push(text(`Criteria ${d.criteria.filter((c) => c.state === "passed").length}/${d.criteria.length}`, "head"));
		for (const c of d.criteria) {
			const key = `criterion:${c.id}`, open = x.expanded.includes(key);
			out.push({ kind: "item", key, text: `${open ? "▾" : "▸"} ${c.title ?? c.id} · ${c.label}`, style: c.state === "passed" ? "ok" : c.state === "needs-work" ? "warn" : "muted" });
			if (open) out.push(...findingsBlocks(x.findings?.owners.find((o) => o.kind === "criterion" && o.id === c.id), x.findings, x.findingsError));
		}
	}
	const issueOwn = x.findings?.owners.find((o) => o.kind === "issue");
	if (issueOwn?.rounds.length) {
		const key = "criterion:issue", open = x.expanded.includes(key);
		out.push({ kind: "item", key, text: `${open ? "▾" : "▸"} Full check`, style: "muted" });
		if (open) out.push(...findingsBlocks(issueOwn, x.findings, x.findingsError));
	}
	if (d.children.length) out.push(text(`Children ${d.children.filter((c) => c.closed).length}/${d.children.length}`, "head"), ...d.children.map((c) => text(`${c.title ?? c.id} · ${childState(c)}`)));
	for (const [label, list] of [["Blocked by", d.blockedBy], ["Blocks", d.blocks]] as const) {
		if (list.length) out.push(text(label, "head"), ...list.map((r) => text(`${r.title ?? r.id} · ${r.open ? "Open" : "Closed"}`)));
	}
	return out;
}

function commentBlocks(cs: Comment[]): Block[] {
	if (!cs.length) return [text("No comments yet", "muted")];
	const byRef = new Map(cs.flatMap((c) => (c.ref ? [[c.ref, c] as const] : [])));
	return cs.map((c): Block => {
		const r = c.reply, target = r ? byRef.get(r.ref ?? "") ?? r : null;
		const t = [`${c.author ?? "Unknown"} · ${when(c.at)}`, ...(r && target ? [`  ${KINDS[r.kind] ?? "Replying to"} ${target.author ?? "Unknown"}: ${excerpt(target.body)}`] : []), c.body].join("\n");
		return c.ref ? { kind: "item", key: c.ref, text: t } : text(t);
	});
}

function historyBlocks(d: Detail): Block[] {
	const h = d.history;
	if (!h) return [text("Roundhouse can't read this checkout's session records, so its attempts are unknown.", "muted")];
	if (!h.attempts.length) return [text("No session has worked on this issue yet.", "muted")];
	const running = h.attempts.filter((a) => a.running).length, done = h.attempts.length - running;
	const parts = [`${done} finished session${done === 1 ? "" : "s"}`, ...(done ? [span(h.ran)] : []),
		h.cost === null ? "cost unknown" : h.unknownCost ? `${money(h.cost)} + ${h.unknownCost} unknown` : money(h.cost), ...(running ? [`${running} running`] : [])];
	return [text(parts.join(" · "), "muted"), ...h.attempts.map((a, i): Block => {
		const head = [a.label, a.outcome, a.running ? "running" : a.ran === null ? "time unknown" : span(a.ran), a.cost === null ? "cost unknown" : money(a.cost), a.model ?? "model not recorded"].join(" · ");
		return { kind: "item", key: `attempt:${a.run ?? i + 1}`, text: a.message ? `${head}\n${a.message}` : head, style: /^(Failed|Needs you|Interrupted|Stuck)/.test(a.outcome) ? "warn" : /^(Approved|Closed)/.test(a.outcome) ? "ok" : undefined };
	})];
}

// run: the issue's Run section (./work.ts runBlocks), shown under its facts.
export function blocks(tab: Tab, x: { row: Row | null; detail: Detail | null; detailError: string | null; findings: Findings | null; findingsError: string | null; expanded: string[]; run?: Block[] }): Block[] {
	const d = x.detail;
	if (!d) {
		const waiting = x.detailError ? text(x.detailError, "warn") : text("Reading…", "muted");
		return tab === "issue" && x.row ? [text(x.row.issue, "muted"), text(x.row.title, "title"), ...(x.run ?? []), waiting] : [waiting];
	}
	return tab === "issue" ? issueTab(x.row, d, x) : tab === "comments" ? commentBlocks(d.comments) : historyBlocks(d);
}

// ---- Publication editor (tern/ui/project/publication.luau) ----
export interface PubField { key: "integration" | "publish" | "autoMerge" | "branch"; label: string; choices: { id: string; label: string }[]; value: string }
export interface PubModel { id: string; rev: string; parent: boolean; own: Record<string, unknown>; inherit: Record<string, unknown>; unfinished: string | null; fields: PubField[] }
const NAMES = { integration: "Integration", publish: "Publish", autoMerge: "Auto-merge", branch: "Epic branch" } as const;
const CHOICES = { integration: ["issue", "epic"], publish: ["merge", "merge-request"], autoMerge: ["off", "on"] } as const;
type Draft = Record<string, string>;

// A choice's id from a detail value: autoMerge off/on, "inherit" for none.
const idOf = (k: string, v: unknown) => (v === null || v === undefined ? "inherit" : k === "autoMerge" ? (v === true ? "on" : "off") : String(v));
const nameOf = (k: string, id: string) => (k === "autoMerge" ? (id === "on" ? "On" : "Off") : id);
const choiceOf = (m: Pick<PubModel, "own" | "inherit">, k: string, draft: Draft) => { const v = draft[k] ?? idOf(k, m.own[k]); return v === "inherit" ? idOf(k, m.inherit[k]) : v; };
// Integration shows for a parent (or one that already sets it), Auto-merge for a merge request, the branch for an epic.
function shown(m: Pick<PubModel, "parent" | "own" | "inherit">, draft: Draft) {
	return { integration: m.parent || (m.own.integration ?? null) !== null, publish: true, autoMerge: choiceOf(m, "publish", draft) === "merge-request",
		branch: m.parent && choiceOf(m, "integration", draft) === "epic" };
}

// draft: the choices being edited (default: the issue's own), so what shows follows what is picked.
export function pubEditor(detail: Detail, draft: Draft = {}): PubModel | { why: string } {
	const p = detail.publication;
	if (!p) return { why: "This issue has no publication to edit" };
	if (p.error) return { why: `Can't read the publication: ${p.error}` };
	const e = p.editor;
	if (!e) return { why: p.locked ?? "Its publication can't be edited" };
	const m = { parent: e.parent, own: e.own, inherit: e.inherit }, on = shown(m, draft);
	const fields = (["integration", "publish", "autoMerge", "branch"] as const).flatMap((key): PubField[] => {
		if (!on[key]) return [];
		if (key === "branch") return [{ key, label: NAMES.branch, choices: [], value: draft.branch ?? (typeof e.own.branch === "string" ? e.own.branch : "") }];
		return [{ key, label: NAMES[key], value: draft[key] ?? idOf(key, e.own[key]),
			choices: [{ id: "inherit", label: `Inherit (${nameOf(key, idOf(key, e.inherit[key]))})` }, ...CHOICES[key].map((id) => ({ id, label: nameOf(key, id) }))] }];
	});
	return { id: e.id, rev: e.rev, ...m, unfinished: e.unfinished, fields };
}

// Only what differs from the issue's own choices (all shown fields while an earlier save is unfinished), as the CLI flags take them.
export function pubChanges(editor: PubModel, draft: Draft): Partial<Record<PubField["key"], string>> {
	const on = shown(editor, draft), out: Partial<Record<PubField["key"], string>> = {};
	for (const k of ["integration", "publish", "autoMerge", "branch"] as const) {
		if (!on[k]) continue;
		const own = k === "branch" ? (typeof editor.own.branch === "string" && editor.own.branch ? editor.own.branch : "inherit") : idOf(k, editor.own[k]);
		const d = k === "branch" ? (draft.branch === undefined ? own : draft.branch.trim() || "inherit") : draft[k] ?? own;
		if (editor.unfinished !== null || d !== own) out[k] = k === "autoMerge" && d !== "inherit" ? String(d === "on") : d;
	}
	return out;
}
