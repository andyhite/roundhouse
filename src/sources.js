// roundhouse sync [--json]: one reconcile of kata's mirrors with the tickets .roundhouse.json's source command lists
// (docs/sources.md). The tracker owns a ticket's text and whether it is yours; kata owns the breakdown and the build state,
// so a mirror (label source, meta source.key, source.url, source.hash) is rewritten from the ticket and never written
// back. The command runs with sh -c at the main checkout root (runCommand, 60 s) and must print one JSON array of
// { key, url, title, body }; any failure of it fails the pass before the first kata write: a failure is never an empty list.
// Then, as actor roundhouse: a listed ticket with no mirror gets one (needs-human, a comment to plan it); a changed one is
// rewritten (its children never), with a comment when it has children; a closed or source.gone mirror whose ticket is
// back is reopened; an open mirror whose ticket left is closed when nothing of it is open (done with a closed child,
// wontfix with none), else marked source.gone and each unowned open child not in flight asked once whether to keep
// building it; a mirror whose children are all closed is closed done. Issues without the source label are never touched.
// main(deps) returns the exit code (0 done, 1 failed, 2 usage or no source configured); fetchTickets and reconcile are
// what a loop would call.
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { runCommand } from "./command.js";
import { commands, CONFIG, questionWrites, readConfig } from "./core.js";

export const usage = "usage: roundhouse sync [--json]";
const DEADLINE = 60_000;
const IN_FLIGHT = ["generating", "evaluating", "needs-review", "merging"];
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const sha = (s) => createHash("sha256").update(s).digest("hex");
export const ticketHash = (t) => sha(JSON.stringify([t.key, t.url, t.title, t.body]));
export const mirrorTitle = (t) => `${t.key}: ${t.title}`;
export const mirrorBody = (t) => `This issue mirrors ${t.url || t.key}; every roundhouse sync rewrites it, so edit the ticket in the tracker, not here.\n\n${t.body}`;
// The question an unowned open child gets once its mirror's ticket left the filter (core questionWrites' shape).
export const goneQuestion = (key) => ({
	decision: `${key} left your tracker filter. Keep building this?`,
	options: [{ answer: "Keep building", consequence: "the issue stays in the queue and is built as planned" }, { answer: "Drop it", consequence: "close the issue as wontfix" }],
	recommended: "Drop it",
	why: "The ticket is no longer yours in the tracker, so its work likely isn't wanted.",
});

// The command's stdout → its tickets, or throws why it isn't one JSON array of { key, url, title, body } with unique keys.
export function parseTickets(out) {
	let v;
	try { v = JSON.parse(out); } catch (e) { throw new Error(`output isn't JSON (${e.message})`); }
	if (!Array.isArray(v)) throw new Error("output isn't a JSON array of tickets");
	const seen = new Set();
	for (const [n, t] of v.entries()) {
		const bad = !isObject(t) ? "isn't an object"
			: typeof t.key !== "string" || !t.key.trim() ? "has no key (a non-blank string)"
			: typeof t.title !== "string" || !t.title.trim() ? "has no title (a non-blank string)"
			: typeof t.url !== "string" ? "has no url (a string)"
			: typeof t.body !== "string" ? "has no body (a string)"
			: seen.has(t.key) ? `repeats key ${JSON.stringify(t.key)}` : null;
		if (bad) throw new Error(`ticket ${n} ${bad}`);
		seen.add(t.key);
	}
	return v.map(({ key, url, title, body }) => ({ key, url, title, body }));
}

// Runs source.command at root and returns its tickets, or throws why the pass failed.
export async function fetchTickets(source, { root, env, run = runCommand }) {
	const r = await run(["sh", "-c", source.command], { cwd: root, env, timeout: DEADLINE });
	const said = (r.err || "").trim().slice(-2000);
	if (r.timedOut) throw new Error(`the source command timed out after ${DEADLINE / 1000} s`);
	if (r.code) throw new Error(`the source command exited ${r.code}${said ? `: ${said}` : ""}`);
	try { return parseTickets(r.out); } catch (e) { throw new Error(`the source command's ${e.message}`); }
}

// One reconcile of the source mirrors with tickets. kata(args) runs one kata call as roundhouse and returns its stdout
// (throws on failure); now() is an ISO time. Returns { report: { created, updated, closed, reopened, held, unchanged }
// (issue ids), lines: one per change }.
export async function reconcile(tickets, { kata, now = () => new Date().toISOString() }) {
	const report = { created: [], updated: [], closed: [], reopened: [], held: [], unchanged: [] }, lines = [];
	const json = async (...a) => JSON.parse(await kata([...a, "--json"]));
	const listed = new Map(tickets.map((t) => [t.key, t]));
	const list = await json("list", "--label", "source", "--status", "all", "--limit", "0");
	// Found by label and source.key, never by title; for a key two issues claim, the open one, then the oldest.
	const mirrors = new Map();
	for (const m of (list.issues ?? list).sort((a, b) => (a.status === "closed") - (b.status === "closed") || String(a.created_at).localeCompare(String(b.created_at)))) {
		const key = m.metadata?.["source.key"];
		if ((m.labels ?? []).includes("source") && typeof key === "string" && !mirrors.has(key)) mirrors.set(key, m);
	}
	for (const [key, m] of mirrors) {
		const t = listed.get(key), id = m.short_id;
		if (m.status === "closed" && !t) continue; // withdrawn and done with
		const shown = await json("show", id);
		const meta = shown.issue?.metadata ?? m.metadata ?? {}, children = shown.children ?? [];
		const open = children.filter((c) => c.status !== "closed"), allClosed = children.length > 0 && !open.length;
		const gone = meta["source.gone"] != null;
		let wrote = false;
		const did = (kind, line) => { report[kind].push(id); lines.push(`${kind} ${id}  ${line}`); wrote = true; };
		const close = (how, m) => kata(["close", id, how, "-m", m]);
		if (t) {
			// A closed mirror whose children are all closed stays closed: reopening it would only be closed again below.
			const reopen = m.status === "closed" && !allClosed;
			if (reopen) await kata(["reopen", id]);
			if (gone && (reopen || m.status !== "closed")) await kata(["meta", "unset", id, "source.gone"]);
			if (reopen || (gone && m.status !== "closed")) did("reopened", `${key} is in the source's list again`);
			const hash = ticketHash(t);
			if (meta["source.hash"] !== hash) {
				await kata(["edit", id, `--title=${mirrorTitle(t)}`, `--body=${mirrorBody(t)}`]);
				await kata(["meta", "set", id, "source.url", "--", t.url]);
				await kata(["meta", "set", id, "source.hash", hash]);
				if (children.length) await kata(["comment", id, "-m", `roundhouse sync: ${key} changed in the tracker after it was planned.`]);
				did("updated", `${key} changed in the tracker`);
			}
			if (allClosed && (reopen || m.status !== "closed")) {
				await close("--done", `roundhouse sync: every child issue planned from ${key} is closed, so its mirror is done.`);
				did("closed", `${key}: all its work is closed`);
			}
		} else if (allClosed) {
			await close("--done", `roundhouse sync: ${key} left the source's filter and every child issue planned from it is closed.`);
			did("closed", `${key} left the source's filter; all its work is closed`);
		} else if (!children.length) {
			await close("--wontfix", `roundhouse sync: ${key} left the source's filter (reassigned, done or cancelled in the tracker) before any work was planned from it.`);
			did("closed", `${key} left the source's filter before it was planned`);
		} else {
			let asked = 0;
			if (!gone) {
				await kata(["meta", "set", id, "source.gone", "true"]);
				await kata(["comment", id, "-m", `roundhouse sync: ${key} left the source's filter (reassigned, done or cancelled in the tracker) while work planned from it is open. Children in flight finish; each other open child asks whether to keep building it.`]);
			}
			const q = goneQuestion(key);
			for (const c of open) {
				const labels = c.labels ?? [];
				if (c.owner || labels.some((l) => IN_FLIGHT.includes(l)) || askedAlready(c, q)) continue;
				for (const w of questionWrites("roundhouse", c.short_id, q, labels, now())) await kata(w);
				asked++;
			}
			if (!gone || asked) did("held", `${key} left the source's filter; ${asked} open child issue${asked === 1 ? "" : "s"} asked whether to keep building`);
		}
		if (!wrote) report.unchanged.push(id);
	}
	for (const t of tickets) {
		if (mirrors.has(t.key)) continue;
		const hash = ticketHash(t);
		const created = JSON.parse(await kata(["create", `--body=${mirrorBody(t)}`, "--label", "source", "--label", "needs-human", "--priority", "none",
			"--meta", `source.key=${t.key}`, "--meta", `source.url=${t.url}`, "--meta", `source.hash=${hash}`,
			"--idempotency-key", `roundhouse-source-${sha(t.key).slice(0, 32)}`, "--force-new", "--json", "--", mirrorTitle(t)]));
		const id = created.issue.short_id;
		// ponytail: a pass that fails between the create and this comment leaves the mirror without it; the next finds the mirror and writes nothing
		await kata(["comment", id, "-m", `roundhouse sync: ${t.key} is yours. Plan it into issues: roundhouse plan ${id}`]);
		report.created.push(id);
		lines.push(`created ${id}  ${mirrorTitle(t)}`);
	}
	return { report, lines };
}
// Whether child c already holds this question (work.question, a string or an object): asked once, not every pass.
function askedAlready(c, q) {
	let s = c.metadata?.["work.question"];
	if (typeof s === "string") try { s = JSON.parse(s); } catch { return false; }
	return s?.by === "roundhouse" && s.decision === q.decision;
}

export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, stdout = console.log, stderr = console.error, now }) {
	const args = argv.slice(1);
	if (args.some((a) => a !== "--json")) { stderr(usage); return 2; }
	let tickets, root;
	try {
		const r = await run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, env });
		if (r.code) throw new Error("not in a git repository: run it inside the project's repository");
		root = dirname(r.out.trim());
		const { source } = readConfig(root, env).config;
		if (!source) { stderr(`roundhouse sync: no source is configured in ${join(root, CONFIG)}: set source to { "command": "<sh>" } (docs/sources.md).`); return 2; }
		tickets = await fetchTickets(source, { root, env, run });
	} catch (e) {
		stderr(`roundhouse sync: ${e.message}. Nothing in kata changed.`);
		return 1;
	}
	const kenv = { ...env, KATA_AUTHOR: "roundhouse" };
	delete kenv.KATA_TEAMMATE;
	const { must } = commands(run, { cwd: root, env: kenv });
	try {
		const { report, lines } = await reconcile(tickets, { kata: (a) => must(["kata", ...a]), ...(now && { now }) });
		if (args.includes("--json")) stdout(JSON.stringify(report));
		else stdout([...lines, Object.entries(report).map(([k, ids]) => `${ids.length} ${k}`).join(", ")].join("\n"));
		return 0;
	} catch (e) {
		stderr(`roundhouse sync stopped: ${e.message}. The kata writes before it stand; the next sync carries on from them.`);
		return 1;
	}
}
