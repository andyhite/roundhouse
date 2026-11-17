// The loop fixture's fake kata (test/loop-fixture.js): the fake `kata` command on a fixture's PATH runs it, and
// so does the in-process harness (test/loop-harness.js), on the same files. State is in $FAKE_DIR/kata.json and
// every call is logged to kata.log. While hold-claim exists a claim blocks (and writes claim-started), so a test
// can stop the loop mid-claim; while hold-show-<id> exists a show of <id> blocks, and while fail-show-<id> exists it
// fails (exit 4, not found: no in-call retries; its stderr the file's text, if any). hold-comment-<id> blocks a comment on <id> the same way (writing
// comment-started first); fail-comment-<id> and fail-meta-<id> fail a comment or meta write on <id> (exit 1); fail-projects fails `projects show`. Calls run one at a time under
// kata.json.lock (taken after the holds): the loop and a test's own `kata` call write concurrently, and an
// unlocked load → save would drop the other's change. kataCall(argv, env) → { code, out, err }.
// withKata(dir, fn) is the same lock and save for a test's own synchronous edit (setKata): fn(state) mutates it.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";

// Through a temp file and a rename, so a reader never sees a truncated kata.json.
const kataSave = (file, s) => {
	const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}`;
	writeFileSync(tmp, JSON.stringify(s));
	renameSync(tmp, file);
};

export function withKata(dir, fn) {
	const file = `${dir}/kata.json`, lock = `${file}.lock`;
	for (;;) {
		try { mkdirSync(lock); break; } catch { if (!existsSync(dir)) throw new Error(`${dir} is gone`); } // held, unless cleanup removed the fixture
		try { if (Date.now() - statSync(lock).mtimeMs > 5000) rmSync(lock, { recursive: true, force: true }); } catch {} // a killed holder
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
	}
	try { const s = JSON.parse(readFileSync(file, "utf8")); fn(s); kataSave(file, s); } finally { rmSync(lock, { recursive: true, force: true }); }
}
export async function kataCall(argv, env) {
	const dir = env.FAKE_DIR, file = `${dir}/kata.json`;
	appendFileSync(`${dir}/kata.log`, `${argv.join(" ")}\n`);
	let a = argv.filter((x) => x !== "--json"), role = null;
	if (a[0] === "--as") { role = a[1]; a = a.slice(2); }
	const load = () => JSON.parse(readFileSync(file, "utf8"));
	const save = (s) => kataSave(file, s);
	let out = "", err = "";
	const print = (v) => { out += `${JSON.stringify(v)}\n`; };
	const sub = a[0] === "label" || a[0] === "meta" ? a[2] : a[1];
	if (a[0] === "show") while (existsSync(`${dir}/hold-show-${a[1]}`)) await Bun.sleep(50);
	if (a[0] === "show" && existsSync(`${dir}/fail-show-${a[1]}`)) return { code: 4, out, err: readFileSync(`${dir}/fail-show-${a[1]}`, "utf8") || "show failed\n" };
	if (a[0] === "comment") {
		if (existsSync(`${dir}/hold-comment-${a[1]}`)) appendFileSync(`${dir}/comment-started`, `${a[1]}\n`);
		while (existsSync(`${dir}/hold-comment-${a[1]}`)) await Bun.sleep(50);
	}
	if ((a[0] === "comment" || a[0] === "meta") && existsSync(`${dir}/fail-${a[0]}-${sub}`)) return { code: 1, out, err: `${a[0]} failed\n` };
	if (a[0] === "claim" && existsSync(`${dir}/hold-claim`)) {
		appendFileSync(`${dir}/claim-started`, `${a[1]}\n`);
		while (existsSync(`${dir}/hold-claim`)) await Bun.sleep(50);
	}
	const lock = `${file}.lock`;
	for (;;) {
		try { mkdirSync(lock); break; } catch { if (!existsSync(dir)) return { code: 1, out, err }; } // cleanup removed the fixture: never spin on it
		try { if (Date.now() - statSync(lock).mtimeMs > 5000) rmSync(lock, { recursive: true, force: true }); } catch {} // a killed holder
		await Bun.sleep(5);
	}
	try {
		const s = load(), i = s.issues[sub];
		const author = role ?? env.KATA_AUTHOR ?? "human";
		switch (a[0]) {
			// ready: open issues nothing open blocks, without needs-human (what roundhouse next's --no-label asks for)
			case "ready": print(Object.values(s.issues).filter((x) => x.status === "open" && !x.labels.includes("needs-human") && !Object.values(s.issues).some((o) => o.status === "open" && o.blocks?.some((b) => b.short_id === x.short_id)))); break;
			// list: an issue's author defaults to human (whoami), as real kata always names one
			case "list": { const l = a.includes("--label") ? a[a.indexOf("--label") + 1] : null; print({ issues: Object.values(s.issues).filter((x) => x.status === "open" && (!l || x.labels.includes(l))).map((x) => ({ author: "human", ...x })) }); break; }
			// search: every open issue without --no-label's label, up to --limit, whatever the query (the tests pick the candidates)
			case "search": {
				const no = a.includes("--no-label") ? a[a.indexOf("--no-label") + 1] : null, limit = a.includes("--limit") ? Number(a[a.indexOf("--limit") + 1]) : 20;
				print({ results: Object.values(s.issues).filter((x) => x.status === "open" && !x.labels.includes(no)).slice(0, limit).map((issue) => ({ issue, score: 1 })) });
				break;
			}
			// edit: --priority, --related (symmetric), and --title and --body (a landing's check of the issues tied to it)
			case "edit":
				if (a.includes("--priority")) i.priority = Number(a[a.indexOf("--priority") + 1]);
				if (a.includes("--title")) i.title = a[a.indexOf("--title") + 1];
				if (a.includes("--body")) i.body = a[a.indexOf("--body") + 1];
				if (a.includes("--related")) {
					const o = a[a.indexOf("--related") + 1];
					i.related = [...new Set([...(i.related ?? []), o])];
					s.issues[o].related = [...new Set([...(s.issues[o].related ?? []), sub])];
				}
				save(s);
				break;
			case "whoami": print({ actor: "human" }); break;
			// show: children are the issue's own list if it has one, else the issues whose parent it is; links as real kata
			// gives them (parent: child → parent, blocks: blocker → blocked, related: either way) from parent, blocks and related.
			case "show": {
				if (!i) return { code: 4, out, err: `${JSON.stringify({ error: { kind: "not_found", code: "issue_not_found", message: "issue not found", exit_code: 4 } })}\n` };
				const all = Object.values(s.issues), link = (type, from, to) => ({ type, from: { short_id: from }, to: { short_id: to } });
				const links = [
					...(i.parent ? [link("parent", sub, i.parent)] : []), ...all.filter((o) => o.parent === sub).map((o) => link("parent", o.short_id, sub)),
					...(i.blocks ?? []).map((b) => link("blocks", sub, b.short_id)), ...all.filter((o) => o.blocks?.some((b) => b.short_id === sub)).map((o) => link("blocks", o.short_id, sub)),
					...(i.related ?? []).map((r) => link("related", sub, r)),
				];
				print({ issue: i, labels: i.labels.map((label) => ({ label, author: i.labelBy?.[label] ?? null })), children: i.children ?? all.filter((o) => o.parent === sub), links, comments: i.comments ?? [] }); break;
			}
			case "comment": i.comments = [...(i.comments ?? []), { author: env.KATA_AUTHOR ?? "human", body: a[a.indexOf("-m") + 1], created_at: "2026-01-03T00:00:00Z" }]; save(s); break;
			case "create": print({ issue: { short_id: "fix1" } }); break;
			case "reopen": i.status = "open"; save(s); break;
			case "close": i.status = "closed"; save(s); break;
			case "claim":
				if (i.owner) return { code: 5, out, err: "already owned\n" };
				i.owner = role; save(s);
				break;
			case "unassign":
				if (i.owner !== a[a.indexOf("--expect-owner") + 1]) return { code: 4, out, err };
				i.owner = null; save(s);
				break;
			case "label":
				if (a[1] === "rm" && existsSync(`${dir}/fail-label-rm`)) return { code: 1, out, err: "label rm failed\n" };
				if (a[1] === "add") { i.labels = [...new Set([...i.labels, a[3]])]; i.labelBy = { ...i.labelBy, [a[3]]: author }; }
				else { i.labels = i.labels.filter((l) => l !== a[3]); delete i.labelBy?.[a[3]]; }
				if (a.includes("--comment")) i.comments = [...(i.comments ?? []), { author, body: a[a.indexOf("--comment") + 1], created_at: "2026-01-03T00:00:00Z" }];
				save(s);
				break;
			case "meta": i.metadata[a[3]] = a[4]; save(s); break;
			case "projects":
				if (existsSync(`${dir}/fail-projects`)) return { code: 1, out, err: "projects show failed\n" };
				print({ project: { name: a[2], uid: `uid-${a[2]}`, metadata: {} } }); break;
		}
		return { code: 0, out, err };
	} finally { rmSync(lock, { recursive: true, force: true }); }
}
