// roundhouse issue: one issue of this repo's kata project, for the Tern block's issue sheet (tern/host/main.luau's Issues.sheet).
//   issue <id> --json            read-only: `kata show <id>`, then `kata show` of its parent and of the issues it is blocked by or
//     blocks, for their titles, and `kata docbank attachments ls` for its files. Prints { id, title, status (work.status),
//     attention ({ state, message } while work.attention isn't ok, else null), owner, priority, labels, created, updated, closed
//     ({ at, reason } once closed, else null), parent ({ id, title } or null), children ([{ id, title, status: work.status, or
//     "closed" }]), blockedBy and blocks ([{ id, title, open }]), attachments ([{ id, name, size }] in kata's order; [] where
//     kata has no Docbank), body, comments ([{ author, at, body }], oldest first) }.
//   issue <id> comment -m <text> posts the text as a kata comment.
//   issue <id> label add|rm <label> attaches or detaches a label (never `acceptance` or `source`: roundhouse sets those).
//   issue --labels               the project's label names, a JSON array.
// A failed kata call, an id kata doesn't know (or another project's: refs with a `#` are refused) exits 1 with one line on
// stderr and nothing on stdout. The writes are yours, whatever this terminal's KATA_AUTHOR and KATA_TEAMMATE say: the block
// may run in a session's pane, and a comment must never be signed with a loop role.
import { runCommand, commands } from "../runtime/command.js";
import { normalizeShow } from "./status.js";

const usage = "usage: roundhouse issue <id> --json | issue <id> comment -m <text> | issue <id> label add|rm <label> | issue --labels";
// labels roundhouse itself sets: planning marks an acceptance criterion, the sync a tracker ticket's mirror
const LOCKED_LABELS = { acceptance: "acceptance marks an acceptance criterion of its parent: planning sets it", source: "source marks a tracker ticket's mirror: the sync sets it" };

export async function main({ argv, cwd = process.cwd(), env: processEnv = process.env, run = runCommand, stdout = console.log, stderr = console.error }) {
	const env = { ...processEnv };
	delete env.KATA_TEAMMATE;
	delete env.KATA_AUTHOR;
	const { must, kata } = commands(run, { cwd, env, timeout: 20_000 });
	const line = (e) => e.message.split("\n").find((l) => l.trim()) ?? String(e);
	const args = argv.slice(1);
	if (args.length === 1 && args[0] === "--labels") {
		try {
			stdout(JSON.stringify((await kata("labels")).labels.map((l) => l.label)));
			return 0;
		} catch (e) { stderr(`roundhouse issue: ${line(e)}`); return 1; }
	}
	const [id, verb, ...rest] = args;
	if (id && !id.startsWith("-") && !id.includes("#") && (verb === "comment" || verb === "label")) {
		const comment = verb === "comment";
		if (comment ? !(rest.length === 2 && rest[0] === "-m") : !(rest.length === 2 && (rest[0] === "add" || rest[0] === "rm"))) { stderr(usage); return 2; }
		const [a, b] = rest;
		if (comment && !b.trim()) { stderr("Empty comment: nothing posted."); return 2; }
		if (!comment && !b.trim()) { stderr("Empty label: nothing changed."); return 2; }
		if (!comment && Object.hasOwn(LOCKED_LABELS, b.trim())) { stderr(`${LOCKED_LABELS[b.trim()]}: nothing changed.`); return 2; }
		try {
			await must(comment ? ["kata", "comment", id, "-m", b.trimEnd()] : ["kata", "label", a, id, b.trim()]);
		} catch (e) { stderr(`roundhouse issue: ${line(e)}`); return 1; }
		stdout(comment ? `Posted your comment on ${id}.` : `${a === "add" ? "Added" : "Removed"} label ${b.trim()} ${a === "add" ? "to" : "from"} ${id}.`);
		return 0;
	}
	const ids = args.filter((a) => a !== "--json");
	if (ids.length !== 1 || ids[0].startsWith("-") || ids[0].includes("#") || !argv.includes("--json")) { stderr(usage); return 2; }
	let shown;
	try {
		shown = normalizeShow(await kata("show", ids[0]));
	} catch (e) {
		stderr(e.status === 4 ? `roundhouse issue: kata doesn't know ${ids[0]} in this project` : `roundhouse issue: ${line(e)}`);
		return 1;
	}
	const i = shown.issue, m = i.metadata ?? {};
	// links: blocks from → to (kata's); the related issues' titles from their own show (null when that read fails)
	const blocks = shown.links.filter((l) => l.type === "blocks");
	const blockedBy = blocks.filter((l) => l.to.short_id === i.short_id).map((l) => l.from), blocking = blocks.filter((l) => l.from.short_id === i.short_id).map((l) => l.to);
	// kata answers the files as an object keyed by attachment id (ULIDs: JSON keeps their order); without a Docbank it fails with
	// the code docbank_not_configured, which is no files, not a failed read
	const files = () => kata("docbank", "attachments", "ls", ids[0]).then((r) => Object.entries(r.attachments ?? {}).map(([id, a]) => ({ id, name: a.name ?? id, size: a.size ?? null })),
		(e) => (String(e.message).includes("docbank_not_configured") ? [] : Promise.reject(e)));
	let titles, attachments;
	try {
		[titles, attachments] = await Promise.all([
			Promise.all([...new Set([i.parent?.short_id, ...blockedBy.map((b) => b.short_id), ...blocking.map((b) => b.short_id)].filter(Boolean))]
				.map(async (ref) => [ref, await kata("show", ref).then((s) => s.issue?.title ?? null, () => null)])).then((e) => new Map(e)),
			files(),
		]);
	} catch (e) { stderr(`roundhouse issue: ${line(e)}`); return 1; }
	const rel = (b) => ({ id: b.short_id, title: titles.get(b.short_id) ?? null, open: b.status !== "closed" });
	const closed = i.status === "closed";
	stdout(JSON.stringify({
		id: i.short_id, title: i.title ?? null, status: m["work.status"] ?? null,
		attention: m["work.attention"] && m["work.attention"] !== "ok" ? { state: m["work.attention"], message: m["work.attention_msg"] ?? null } : null,
		owner: i.owner ?? null, priority: i.priority ?? null, labels: shown.labels.map((l) => l.label ?? l),
		created: i.created_at ?? null, updated: i.updated_at ?? null, closed: closed ? { at: i.closed_at ?? null, reason: i.closed_reason ?? null } : null,
		parent: i.parent ? { id: i.parent.short_id, title: titles.get(i.parent.short_id) ?? null } : null,
		children: shown.children.map((c) => ({ id: c.short_id, title: c.title ?? null, status: c.status === "closed" ? "closed" : c.metadata?.["work.status"] ?? null })),
		blockedBy: blockedBy.map(rel), blocks: blocking.map(rel), attachments,
		body: i.body ?? "",
		comments: shown.comments.toSorted((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? "")).map((c) => ({ author: c.author ?? null, at: c.created_at ?? null, body: c.body ?? "" })),
	}));
	return 0;
}
