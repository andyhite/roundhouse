// An in-memory kata for findings (src/issues/findings.ts), as its Kata function calls it: kata(...args) →
// parsed --json output, or a thrown Error carrying status (the exit code) and kata's error JSON, as commandOut throws.
// It keeps what findings rely on, as kata v0.24 does it: show (issue, children with uid,
// labels, metadata, status and revision), conditional metadata writes and attachment uploads.
// world.before(args) runs before each call and may throw (a crash or a lost connection) or write (another client).
// world.calls lists every call; world.issues the records by short id; world.add(fields) files one directly (a person).
import { readFileSync } from "node:fs";


export function findingKata() {
	const issues = {};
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
			if (cmd === "meta" && sub === "set") {
				const { pos, f, one } = flags(args.slice(2));
				const i = get(pos[0]), [, key, value] = pos, cur = i.metadata[key];
				if (one("--if-match") !== undefined && String(i.revision) !== one("--if-match")) fail(6, "revision_conflict");
				if ((f["--if-absent"] && cur !== undefined) || (one("--if-value") !== undefined && cur !== one("--if-value"))) fail(5, "metadata_guard_failed", `metadata_guard_failed: metadata guard failed for key "${key}"`);
				i.metadata[key] = value; i.revision++;
				return { issue: view(i), changed: true };
			}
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
			throw new Error(`fake finding kata: ${args.join(" ")} is not faked`);
		},
	};
	return world;
}
