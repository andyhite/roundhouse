// An in-memory kata for the plan operations (src/issues/plans.ts), as their Kata function calls it: kata(...args) →
// parsed --json output, or a thrown Error carrying status (the exit code) and kata's error JSON, as commandOut throws.
// It keeps what plans rely on, as kata v0.24 does it (docs/agent-plans-capabilities.md): show (issue, children with uid,
// labels, metadata, status, closed_reason, revision), create with --parent/--label/--meta/--body (one write, K1) and an
// --idempotency-key that replays the same fields and refuses others (idempotency_mismatch, 5), meta set's
// --if-absent/--if-value (metadata_guard_failed, 5) and --if-match (revision_conflict, 6), edit --title, close (its
// reasons and message lengths, 3; a closed one answers unchanged), reopen and comment.
// world.before(args) runs before each call and may throw (a crash or a lost connection) or write (another client).
// world.calls lists every call; world.issues the records by short id; world.add(fields) files one directly (a person).
import { readFileSync } from "node:fs";

const CLOSE_MIN = { done: 40, wontfix: 60, superseded: 20 };

export function planKata() {
	const issues = {}, keys = {};
	let n = 0;
	const fail = (status, code, message = code) => { throw Object.assign(new Error(`kata: ${JSON.stringify({ error: { code, message, exit_code: status } })}`), { status }); };
	const add = (f) => {
		n++;
		const id = f.short_id ?? `k${String(n).padStart(3, "0")}`;
		issues[id] = { short_id: id, uid: `UID${String(n).padStart(6, "0")}`, title: "", body: "", status: "open", owner: null, labels: [], metadata: {}, revision: 1, parent: null, closed_reason: null, ...f };
		return issues[id];
	};
	const flags = (args) => {
		const pos = [], f = {};
		for (let k = 0; k < args.length; k++) {
			const a = args[k];
			if (a === "--json" || a === "--force-new" || a === "--if-absent" || a === "--done" || a === "--wontfix" || a === "--reuse-existing") { f[a] = [true]; continue; }
			if (a.startsWith("-")) { (f[a] ??= []).push(args[++k]); continue; }
			pos.push(a);
		}
		return { pos, f, one: (x) => f[x]?.at(-1) };
	};
	const view = (i) => ({ ...i, parent: i.parent ? { short_id: i.parent, uid: issues[i.parent].uid } : null, metadata: { ...i.metadata }, labels: [...i.labels] });
	const get = (ref) => issues[ref] ?? Object.values(issues).find((i) => i.uid === ref) ?? fail(4, "issue_not_found");
	const world = {
		issues, calls: [], add, before: null, docbank: true, uploads: 0,
		async kata(...args) {
			world.calls.push(args);
			await world.before?.(args);
			const [cmd, sub] = args;
			if (cmd === "show") {
				const i = get(args[1]);
				return { issue: view(i), children: Object.values(issues).filter((c) => c.parent === i.short_id).map(view), links: [], comments: [] };
			}
			if (cmd === "create") {
				const { pos, f, one } = flags(args.slice(1));
				const fields = { title: pos[0], body: one("--body") ?? "", labels: f["--label"] ?? [], parent: one("--parent") ?? null,
					metadata: Object.fromEntries((f["--meta"] ?? []).map((m) => [m.slice(0, m.indexOf("=")), m.slice(m.indexOf("=") + 1)])) };
				const key = one("--idempotency-key");
				if (key && keys[key]) {
					const had = keys[key];
					if (JSON.stringify(had.fields) !== JSON.stringify(fields)) fail(5, "idempotency_mismatch");
					return { issue: view(issues[had.id]), event: null };
				}
				if (fields.parent) get(fields.parent);
				const i = add(fields);
				if (key) keys[key] = { id: i.short_id, fields };
				return { issue: view(i), event: { type: "issue.created" } };
			}
			if (cmd === "meta" && sub === "set") {
				const { pos, f, one } = flags(args.slice(2));
				const i = get(pos[0]), [, key, value] = pos, cur = i.metadata[key];
				if (one("--if-match") !== undefined && String(i.revision) !== one("--if-match")) fail(6, "revision_conflict");
				if ((f["--if-absent"] && cur !== undefined) || (one("--if-value") !== undefined && cur !== one("--if-value"))) fail(5, "metadata_guard_failed", `metadata_guard_failed: metadata guard failed for key "${key}"`);
				i.metadata[key] = value; i.revision++;
				return { issue: view(i), changed: true };
			}
			if (cmd === "edit") {
				const { pos, one } = flags(args.slice(1));
				const i = get(pos[0]);
				if (one("--title") !== undefined) { i.title = one("--title"); i.revision++; }
				return { issue: view(i) };
			}
			if (cmd === "close") {
				const { pos, f, one } = flags(args.slice(1));
				const i = get(pos[0]);
				if (i.status === "closed") return { issue: view(i), event: null, changed: false };
				const reason = f["--wontfix"] ? "wontfix" : f["--superseded-by"] ? "superseded" : "done";
				if ((one("-m") ?? "").trim().length < CLOSE_MIN[reason]) fail(3, "close_message_too_short");
				if (Object.values(issues).some((c) => c.parent === i.short_id && c.status !== "closed")) fail(3, "parent_has_open_children");
				Object.assign(i, { status: "closed", closed_reason: reason, evidence: f["--evidence"] ?? [] }); i.revision++;
				return { issue: view(i), changed: true };
			}
			if (cmd === "reopen") { const i = get(args[1]); if (i.status === "closed") { Object.assign(i, { status: "open", closed_reason: null }); i.revision++; } return { issue: view(i) }; }
			if (cmd === "comment") { get(args[1]); return {}; }
			// docbank attachments add <owner> <file>... [--reuse-existing], as fake-loop-kata.js answers it: each file an attachment.<id>
			// reference on its owner ({ name, size, docbank_version }: a digest of the bytes); --reuse-existing hands back the id
			// already naming that name and version. world.docbank false: kata has no Docbank (docbank_not_configured, 1).
			if (cmd === "docbank" && sub === "attachments" && args[2] === "add") {
				if (!world.docbank) fail(1, "docbank_not_configured");
				const { pos, f } = flags(args.slice(3)), i = get(pos[0]);
				const results = pos.slice(1).map((file) => {
					const bytes = readFileSync(file), ref = { name: file.split("/").pop(), size: bytes.length, docbank_version: new Bun.CryptoHasher("sha1").update(bytes).digest("hex") };
					const made = Object.entries(i.metadata).filter(([k]) => k.startsWith("attachment."));
					const same = f["--reuse-existing"] && made.find(([, v]) => v.name === ref.name && v.docbank_version === ref.docbank_version);
					const att = same ? same[0].slice("attachment.".length) : `att${String(++world.uploads).padStart(4, "0")}`;
					if (!same) i.metadata[`attachment.${att}`] = ref;
					return { file, attachment_id: att };
				});
				return { results };
			}
			throw new Error(`fake plan kata: ${args.join(" ")} is not faked`);
		},
	};
	return world;
}
