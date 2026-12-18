// Evidence that outlives its issue (src/loop/loop.ts, src/publish/pulls.ts): a session's screenshots and output live in its worktree's
// own .evidence/<id>/ and go with the worktree once the issue has landed. Before the loop removes that worktree it keeps
// what the issue's handoffs cite: makeEvidence(deps) is called once by the loop, which passes the effects it uses:
// logFile (log.jsonl, where every finished session's handoff is recorded), show(id), kata(args, opts) (kata as roundhouse,
// failing as must does) and say, clock and yellow (the feed). It returns keep(id, wt, handoff).
// Cited means: an entry of the `evidence` list of a recorded handoff of the issue (generator and evaluator, every round:
// the log's, plus the handoff the issue holds now, which the session that just ended hasn't logged yet) that is a path
// under .evidence/ and still exists. A cited folder counts as every file in it; nothing else in .evidence/ is read.
// While the issue's evidence ledger names a finding whose uploads are outstanding (src/issues/findings.ts), the worktree stays.
// A file is attached under one flat name (kata attachments have no folders): the path below .evidence/<id>/ with its
// folders joined by "-", told apart from another that flattens alike by a counter before the extension. kata uploads a
// file under its own name, so each goes to kata from a staging folder under its flat name.
// The ids of the attachments made go in the issue's meta key evidence.attachments (a JSON list), so a later prune can tell
// them from files a person attached. A rerun (a crash between the upload and that write) asks kata with --reuse-existing,
// which hands back the references the first run made, so nothing is attached twice.
import { copyFileSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, relative, resolve, sep } from "node:path";
import { isObject } from "../config/load.ts";
import { parseHandoff } from "../issues/handoff.ts";
import { ledgerIn } from "../issues/findings.ts";
import { logRecords } from "./budget.ts";
import { messageOf } from "./types.ts";
import type { Paint, Say, ShowIssue } from "./types.ts";

export interface EvidenceDeps {
	logFile: string;
	show: ShowIssue;
	// kata as roundhouse, failing as must does: its stdout.
	kata: (args: string[], opts?: { timeout?: number }) => Promise<string>;
	say: Say;
	clock: () => string;
	yellow: Paint;
}
// [name relative to .evidence, real path]
export type CitedFile = [string, string];

export const META_KEY = "evidence.attachments";
const NOT_CONFIGURED = "docbank_not_configured";

const within = (root: string, p: string) => p === root || p.startsWith(root + sep);

// Every cited path that is a file in wt's .evidence (or in a cited folder there), as [name relative to .evidence, real path],
// in path order. A link that leads out of .evidence is never followed: an entry is agent-written text.
export function citedFiles(entries: string[], wt: string): CitedFile[] {
	let root: string;
	try { root = realpathSync(join(wt, ".evidence")); } catch { return []; }
	const found = new Map<string, string>(); // real path -> relative name
	const walk = (dir: string) => {
		for (const d of readdirSync(dir, { withFileTypes: true })) { // a Dirent doesn't follow links: a linked entry is neither file nor folder here
			const p = join(dir, d.name);
			if (d.isDirectory()) walk(p);
			else if (d.isFile()) found.set(p, relative(root, p));
		}
	};
	for (const entry of entries) {
		let real: string;
		try { real = realpathSync(resolve(wt, entry)); } catch { continue; } // gone since
		if (!within(root, real)) continue;
		const st = statSync(real);
		if (st.isDirectory()) walk(real);
		else if (st.isFile()) found.set(real, relative(root, real));
	}
	return [...found].map(([real, rel]): CitedFile => [rel, real]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

// The flat names of citedFiles' results (id: the issue, whose own folder's name is dropped), one per file, all different.
export function flatNames(files: CitedFile[], id: string): string[] {
	const used = new Set<string>();
	return files.map(([rel]) => {
		const parts = rel.split(sep);
		if (parts.length > 1 && parts[0] === id) parts.shift();
		const whole = parts.join("-").replace(/[\\\x00-\x1f\x7f]/g, "_"), ext = extname(whole), stem = whole.slice(0, whole.length - ext.length);
		let name = whole;
		for (let n = 2; used.has(name); n++) name = `${stem}-${n}${ext}`;
		used.add(name);
		return name;
	});
}

export function makeEvidence({ logFile, show, kata, say, clock, yellow }: EvidenceDeps): { keep(id: string, wt: string, handoff: unknown): Promise<string | null> } {
	let said = false; // Docbank's absence is said once per loop run
	const entries = (id: string, handoff: unknown): string[] => {
		const cited: unknown[] = [
			...logRecords(logFile).filter((r) => r.id === id).flatMap((r) => r.handoff?.reported?.evidence ?? []),
			...(parseHandoff(handoff)?.evidence ?? []),
		];
		return [...new Set(cited.filter((e): e is string => typeof e === "string" && /^\.evidence\/[^\n]+$/.test(e)))];
	};

	// Keeps what id's handoffs cite from wt's .evidence as the issue's attachments. null: the worktree may go (nothing was
	// cited, it is kept, or this kata has no Docbank); else why it must stay, in words for a run's notes.
	// ponytail: a name over kata's 255 bytes fails the upload and the worktree stays; shorten it if that is ever seen.
	async function keep(id: string, wt: string, handoff: unknown): Promise<string | null> {
		let stage: string | null = null;
		try {
			// a finding's upload still outstanding (src/issues/findings.ts): its artifacts exist only here
			const pending = ledgerIn((await show(id)).issue.metadata ?? {})?.pending;
			if (pending) return `its finding ${pending.op} still has evidence to upload (${pending.files.join(", ")}): retry that finding to finish it`;
			const files = citedFiles(entries(id, handoff), wt);
			if (!files.length) return null;
			const names = flatNames(files, id);
			const dir = (stage = mkdtempSync(join(tmpdir(), "roundhouse-evidence-")));
			files.forEach(([, real], n) => copyFileSync(real, join(dir, names[n] ?? "")));
			let out: string;
			try { out = await kata(["docbank", "attachments", "add", id, ...names.map((n) => join(dir, n)), "--reuse-existing", "--json"], { timeout: 600_000 }); }
			catch (e) {
				if (!messageOf(e).includes(NOT_CONFIGURED)) throw e;
				if (!said) {
					said = true;
					say(yellow(`${clock()}  Evidence is not kept: kata has no Docbank (${NOT_CONFIGURED}), so a landed issue's .evidence/ goes with its worktree. kata docbank setup turns it on.`));
				}
				return null;
			}
			const parsed: unknown = JSON.parse(out);
			const made: unknown[] = isObject(parsed) && Array.isArray(parsed.results) ? parsed.results : [];
			const ids = names.map((n) => { const r = made.find((m) => isObject(m) && m.file === join(dir, n)); return isObject(r) ? r.attachment_id : undefined; });
			const missing = names.filter((n, i) => !ids[i]);
			if (missing.length) throw new Error(`kata gave no attachment for ${missing.join(", ")}`);
			const had = (await show(id)).issue.metadata?.[META_KEY];
			const prior: unknown = typeof had === "string" ? JSON.parse(had) : had;
			const all = [...new Set([...(Array.isArray(prior) ? prior : []), ...ids])];
			if (all.length !== (Array.isArray(prior) ? prior.length : 0)) await kata(["meta", "set", id, META_KEY, JSON.stringify(all), "--json-value"]);
			return null;
		} catch (e) {
			return `couldn't keep its evidence as attachments: ${messageOf(e)}`;
		} finally {
			if (stage) rmSync(stage, { recursive: true, force: true });
		}
	}
	return { keep };
}
