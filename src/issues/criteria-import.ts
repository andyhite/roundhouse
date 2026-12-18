// The one-time import of a new Issue's Markdown acceptance checklist into Criterion records (docs/agent-plans.md#import-contract),
// which intake (src/loop/intake.ts) runs before it judges or admits the Issue. Markdown is an intake format only: once every
// item is a record, the heading and list leave the description and the records are the contract.
// - parseAcceptance (pure): the one top-level `## Acceptance` section outside code, quotes and lists, holding only blank lines
//   and one-line `- [ ]`, `- [x]` or `- [X]` items. Anything else in it (nested or continued items, prose, code, other bullets),
//   a second such section, an empty or a repeated title makes it ambiguous: nothing is imported. A section with no items
//   is ordinary text. A ticked box is no verification: every item becomes an open Criterion.
// - importCriteria: validates the whole import before writing (checkImport, pure: also the explicit conversion's preview); reuses one direct acceptance child of the same normalized
//   title (its body untouched), holds on a repeated or retired match or on an item imported earlier that the list no longer
//   holds, creates the rest with parent, label and an idempotency key from project UID, Issue UID and normalized title in one
//   create, checks parent, kind and title on read-back, then removes the section only if the description is still the one it
//   read. Every step re-reads kata, so a run cut off after any write (or whose acknowledgment was lost) finishes on the
//   next pass without a duplicate. kata edit takes no expected revision (docs/agent-plans-capabilities.md K5): the body is
//   compared right before the edit and checked after it, and an edit that raced another is held with the text it replaced.
import { createHash } from "node:crypto";
import { classify, labelsOf, metaOf } from "./kind.ts";
import { closureOf } from "./status.ts";
import type { KataShow } from "./status.ts";

export const IMPORT_KEY = "roundhouse.import";

export interface ImportItem { title: string; norm: string; checked: boolean }
export type ImportPlan =
	| { state: "none" }
	| { state: "ambiguous"; reason: string }
	| { state: "import"; items: ImportItem[]; stripped: string };

// A title as matching compares it: Unicode NFC, whitespace runs to one space, trimmed, case folded.
export const normalizeTitle = (t: string): string => t.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$|^(#{1,6})[ \t]*$/;
const ITEM = /^- \[([ xX])\](?:[ \t]+(.*?))?[ \t]*$/;

export function parseAcceptance(body: string): ImportPlan {
	// each line with its own ending, so what is kept is byte for byte what was there
	const lines = body.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? [];
	const text = (l: string) => l.replace(/\r?\n$|\r$/, "");
	const sections: { start: number; end: number; items: ImportItem[]; other: string | null }[] = [];
	let fence: string | null = null, open: (typeof sections)[number] | null = null;
	lines.forEach((raw, n) => {
		const line = text(raw), f = FENCE.exec(line)?.[1];
		const heading = fence === null && !f ? HEADING.exec(line) : null;
		const level = heading ? (heading[1] ?? heading[3] ?? "").length : 0;
		if (open && heading && level <= 2) { open.end = n; open = null; }
		if (heading && level === 2 && (heading[2] ?? "").toLowerCase() === "acceptance") {
			open = { start: n, end: lines.length, items: [], other: null };
			sections.push(open);
		} else if (open) {
			const item = fence === null && !f ? ITEM.exec(line) : null;
			if (item && item[2]) open.items.push({ title: item[2], norm: normalizeTitle(item[2]), checked: item[1] !== " " });
			else if (item) open.other ??= "an item with no title";
			else if (line.trim() !== "") open.other ??= f || fence !== null ? "code in the section" : /^\s/.test(line) ? "a nested or continued item" : heading ? "a subheading in the section" : /^\s*(?:[-*+]|\d+[.)])(?:\s|$)/.test(line) ? "a list item that isn't a one-line `- [ ]` checkbox" : "prose mixed with the checklist";
		}
		if (f && (fence === null || (f[0] === fence[0] && f.length >= fence.length))) fence = fence === null ? f : null;
	});
	const withItems = sections.filter((s) => s.items.length);
	if (!withItems.length) return { state: "none" }; // no section, or prose only: ordinary Issue text
	if (sections.length > 1) return { state: "ambiguous", reason: `the description has ${sections.length} top-level ## Acceptance sections` };
	const s = withItems[0]!;
	if (s.other) return { state: "ambiguous", reason: `its ## Acceptance section holds ${s.other}` };
	const seen = new Set<string>();
	for (const i of s.items) {
		if (seen.has(i.norm)) return { state: "ambiguous", reason: `"${i.title}" is listed more than once` };
		seen.add(i.norm);
	}
	// A section that ends the description takes the blank lines before it along, so no trailing gap is left.
	let start = s.start;
	if (s.end === lines.length) while (start > 0 && text(lines[start - 1]!).trim() === "") start--;
	return { state: "import", items: s.items, stripped: [...lines.slice(0, start), ...lines.slice(s.end)].join("") };
}

// The idempotency key one item's create carries: the same from any checkout, whatever its line or check state.
export const creationKey = (project: string, issue: string, norm: string): string =>
	`roundhouse-criterion-${createHash("sha256").update(JSON.stringify(["roundhouse.import/1", project, issue, norm])).digest("hex").slice(0, 40)}`;

export type ImportResult =
	| { state: "none" }
	| { state: "imported"; created: string[]; reused: string[] }
	| { state: "held"; reason: string; how: string; note: string };

export interface ImportDeps {
	show: (id: string) => Promise<KataShow>;
	// one kata write as roundhouse: its stdout, or throws (status: kata's exit code)
	write: (args: string[]) => Promise<unknown>;
}

const held = (id: string, reason: string, how: string, extra = ""): ImportResult => ({
	state: "held", reason: `acceptance checklist not imported: ${reason}`, how,
	note: `The description's ## Acceptance checklist wasn't imported: ${reason}. ${how}, then reply (roundhouse reply ${id}) and intake tries again.${extra}`,
});
// body in a fence longer than any backtick run inside it
const quoted = (body: string) => { const f = "`".repeat(Math.max(4, ...[...body.matchAll(/`+/g)].map((m) => m[0].length + 1))); return `\n\n${f}markdown\n${body}\n${f}`; };

// What an import of shown (its show, children read) would do, writing nothing: none (no checklist), held (why, and how
// to fix it), or ready: the items to create and the existing children each other item reuses. What importCriteria runs
// before every write, and what `roundhouse issue <id> criteria convert` previews.
export type ImportCheck =
	| { state: "none" }
	| { state: "held"; reason: string; how: string }
	| { state: "ready"; items: ImportItem[]; stripped: string; missing: ImportItem[]; reused: string[]; project: string; uid: string };
export function checkImport(shown: KataShow): ImportCheck {
	const issue = shown.issue, plan = parseAcceptance(issue.body ?? "");
	if (plan.state === "none") return plan;
	if (plan.state === "ambiguous") return { state: "held", reason: plan.reason, how: "The description is unchanged. Make the section one flat list of one-line `- [ ]` items with distinct titles (move other text out of it), or create the requirements as children labelled acceptance and remove the section" };
	const project = typeof issue.project_uid === "string" ? issue.project_uid : null;
	if (!issue.uid || !project) throw new Error(`kata gave ${issue.short_id} no ${issue.uid ? "project_uid" : "uid"}, which the import's keys need`);
	const criteria = shown.children.filter((c) => labelsOf(c).includes("acceptance"));
	const wanted = new Set(plan.items.map((i) => i.norm));
	const dropped = criteria.find((c) => metaOf(c)[IMPORT_KEY] != null && c.status !== "closed" && !wanted.has(normalizeTitle(c.title ?? "")));
	if (dropped) return { state: "held", reason: `${dropped.short_id} ("${dropped.title}") was imported from an earlier version of this checklist, which no longer lists it`, how: "The description is unchanged. Put the item back, or retire that criterion (kata close --reason superseded), or reword it to the new item" };
	const missing: ImportItem[] = [], reused: string[] = [];
	for (const item of plan.items) {
		const m = criteria.filter((c) => normalizeTitle(c.title ?? "") === item.norm);
		if (m.length > 1) return { state: "held", reason: `"${item.title}" matches ${m.length} acceptance children (${m.map((c) => c.short_id).join(", ")})`, how: "The description is unchanged. Retitle or retire all but one of them" };
		const c = m[0];
		if (!c) { missing.push(item); continue; }
		const bad = classify(c, { parent: issue.short_id });
		if (bad.kind !== "criterion") return { state: "held", reason: `"${item.title}" matches ${c.short_id}, a malformed record (${bad.problem})`, how: "The description is unchanged. Repair that record's labels or metadata" };
		const closure = closureOf(c);
		if (closure?.delivered === false) return { state: "held", reason: `"${item.title}" matches ${c.short_id}, retired (${closure.reason})`, how: "The description is unchanged. Remove the item, or reopen that criterion" };
		reused.push(c.short_id ?? "");
	}
	return { state: "ready", items: plan.items, stripped: plan.stripped, missing, reused, project, uid: issue.uid };
}

// id's checklist as Criterion records, or why it is held, or none (nothing to import). Throws on a failed read or write:
// the caller tries again on its next pass, which picks up whatever landed.
export async function importCriteria(id: string, { show, write }: ImportDeps): Promise<ImportResult> {
	const created: string[] = [];
	for (let round = 0; round < 3; round++) {
		const shown = await show(id), body = shown.issue.body ?? "";
		// validate the whole import before any write
		const plan = checkImport(shown);
		if (plan.state === "none") return created.length ? { state: "imported", created, reused: [] } : { state: "none" };
		if (plan.state === "held") return held(id, plan.reason, plan.how);
		for (const item of plan.missing) {
			const key = creationKey(plan.project, plan.uid, item.norm);
			let out: unknown;
			try {
				out = await write(["create", "--parent", id, "--label", "acceptance", "--meta", `${IMPORT_KEY}=${key}`, "--idempotency-key", key, "--force-new", "--json", "--", item.title]);
			} catch (e) {
				// exit 5 with --force-new: the key names an earlier record with other fields (an imported item that was edited or moved)
				if (typeof e === "object" && e !== null && "status" in e && e.status === 5) return held(id, `kata refused to create "${item.title}" (${e instanceof Error ? e.message : String(e)})`, "The description is unchanged. A record imported for this item earlier was changed or moved: find it, then remove the item or restore that record");
				throw e;
			}
			const made: unknown = JSON.parse(String(out));
			const madeId = typeof made === "object" && made !== null && "issue" in made && typeof made.issue === "object" && made.issue !== null && "short_id" in made.issue ? String(made.issue.short_id) : "";
			if (!madeId) throw new Error(`kata create of "${item.title}" answered no issue`);
			if (!created.includes(madeId)) created.push(madeId);
		}
		// read back: every item is exactly one criterion under this issue, with its title
		const fresh = await show(id), freshBody = fresh.issue.body ?? "";
		for (const item of plan.items) {
			const m = fresh.children.filter((c) => labelsOf(c).includes("acceptance") && normalizeTitle(c.title ?? "") === item.norm);
			if (m.length !== 1 || classify(m[0], { parent: id }).kind !== "criterion") return held(id, `reading ${id} back shows ${m.length} criteria titled "${item.title}"`, "The description is unchanged. Check its acceptance children");
		}
		if (freshBody !== body) continue; // edited meanwhile: never write an old snapshot; import what it says now
		const before = fresh.issue.content_revision;
		await write(["edit", id, `--body=${plan.stripped}`]);
		const after = await show(id), now = after.issue.content_revision;
		const raced = (after.issue.body ?? "") !== plan.stripped || (typeof before === "number" && typeof now === "number" && now !== before + 1);
		if (raced) return held(id, "the description was edited while roundhouse removed the imported section", "Check the description: the criteria exist as acceptance children", ` The description before the import's edit:${quoted(body)}`);
		return { state: "imported", created, reused: plan.reused.filter((r) => !created.includes(r)) };
	}
	throw new Error(`${id}'s description kept changing during the import`);
}
