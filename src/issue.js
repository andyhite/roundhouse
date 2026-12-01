// roundhouse issue <id> --json: one issue of this repo's kata project, shaped for the Tern block's issue sheet (host.luau's
// Issues.sheet). Read-only: `kata show <id>`, then `kata show` of its parent and of the issues it is blocked by or blocks,
// for their titles. Prints { id, title, status (work.status), attention ({ state, message } while work.attention isn't ok,
// else null), owner, priority, labels, created, updated, closed ({ at, reason } once closed, else null), parent ({ id,
// title } or null), children ([{ id, title, status: work.status, or "closed" }]), blockedBy and blocks ([{ id, title,
// open }]), body, comments ([{ author, at, body }], oldest first) }. A failed kata read, an id kata doesn't know (or
// another project's: refs with a `#` are refused) exits 1 with one line on stderr and nothing on stdout.
import { runCommand } from "./command.js";
import { commands, normalizeShow } from "./core.js";

const usage = "usage: roundhouse issue <id> --json";

export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, stdout = console.log, stderr = console.error }) {
	const ids = argv.slice(1).filter((a) => a !== "--json");
	if (ids.length !== 1 || ids[0].startsWith("-") || ids[0].includes("#") || !argv.includes("--json")) { stderr(usage); return 2; }
	const [id] = ids;
	const { kata } = commands(run, { cwd, env, timeout: 20_000 });
	const line = (e) => e.message.split("\n").find((l) => l.trim()) ?? String(e);
	let shown;
	try {
		shown = normalizeShow(await kata("show", id));
	} catch (e) {
		stderr(e.status === 4 ? `roundhouse issue: kata doesn't know ${id} in this project` : `roundhouse issue: ${line(e)}`);
		return 1;
	}
	const i = shown.issue, m = i.metadata ?? {};
	// links: blocks from → to (kata's); the related issues' titles from their own show (null when that read fails)
	const blocks = shown.links.filter((l) => l.type === "blocks");
	const blockedBy = blocks.filter((l) => l.to.short_id === i.short_id).map((l) => l.from), blocking = blocks.filter((l) => l.from.short_id === i.short_id).map((l) => l.to);
	const titles = new Map(await Promise.all([...new Set([i.parent?.short_id, ...blockedBy.map((b) => b.short_id), ...blocking.map((b) => b.short_id)].filter(Boolean))]
		.map(async (ref) => [ref, await kata("show", ref).then((s) => s.issue?.title ?? null, () => null)])));
	const rel = (b) => ({ id: b.short_id, title: titles.get(b.short_id) ?? null, open: b.status !== "closed" });
	const closed = i.status === "closed";
	stdout(JSON.stringify({
		id: i.short_id, title: i.title ?? null, status: m["work.status"] ?? null,
		attention: m["work.attention"] && m["work.attention"] !== "ok" ? { state: m["work.attention"], message: m["work.attention_msg"] ?? null } : null,
		owner: i.owner ?? null, priority: i.priority ?? null, labels: shown.labels.map((l) => l.label ?? l),
		created: i.created_at ?? null, updated: i.updated_at ?? null, closed: closed ? { at: i.closed_at ?? null, reason: i.closed_reason ?? null } : null,
		parent: i.parent ? { id: i.parent.short_id, title: titles.get(i.parent.short_id) ?? null } : null,
		children: shown.children.map((c) => ({ id: c.short_id, title: c.title ?? null, status: c.status === "closed" ? "closed" : c.metadata?.["work.status"] ?? null })),
		blockedBy: blockedBy.map(rel), blocks: blocking.map(rel),
		body: i.body ?? "",
		comments: shown.comments.toSorted((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? "")).map((c) => ({ author: c.author ?? null, at: c.created_at ?? null, body: c.body ?? "" })),
	}));
	return 0;
}
