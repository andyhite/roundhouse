// roundhouse evidence prune --older-than <N>d [--run] [--json]: removes the evidence the loop kept (src/loop/evidence.ts) from
// issues that closed longer ago than that. Only the attachment ids in an issue's meta key evidence.attachments are
// touched, so a file a person attached stays, and only closed issues are read. An attachment a verification finding cites
// (the issue's roundhouse.evidence ledger, src/issues/findings.ts) stays too: it is the history of a review. For each id, in this order:
//   1. docbank document versions show <the reference's docbank_version>  -> the Docbank document it is a version of,
//   2. docbank document remove id:<node>                                -> its trash, which is recoverable,
//   3. kata docbank attachments rm <issue> <id>                         -> the reference is unlinked,
// and then the issue's record loses the ids that went (the key is unset once it is empty). The trash comes before the
// unlink because the reference is the only thing that names the document: a step that fails leaves it in place, and the
// next run starts over from the same state (a document already in the trash counts as done). Nothing here empties the
// trash or reclaims space: the output names the Docbank commands that do, and they are the human's.
// Without --run it only reads and prints what it would remove. A failure on one attachment is reported and the rest carry
// on; the exit code is 1 when any failed.
// main(deps) as src/projects/cleanup.ts's: argv as after `roundhouse`, commands through run; returns the exit code (0 done, 1 a
// refusal or a failed read or attachment, 2 usage).
import { runCommand } from "../runtime/command.ts";
import type { CommandResult, RunCommand } from "../runtime/command.ts";
import { isObject } from "../config/load.ts";
import { LEDGER_KEY, ledgerIn } from "./findings.ts";

export const META_KEY = "evidence.attachments";
const UNITS: Record<string, number> = { h: 3_600_000, d: 86_400_000, w: 604_800_000 };
const RECLAIM = ["docbank trash empty", "docbank vault gc --run", "docbank storage repack"];

const usage = `usage: roundhouse evidence prune --older-than <N>d [--run] [--json]
  Remove the evidence the loop kept as attachments (the ids in an issue's evidence.attachments) from closed issues that
  closed more than <N> days ago (also <N>h and <N>w): each file is unlinked from its issue and its Docbank document is
  moved to Docbank's trash, which is recoverable. Files a person attached and open issues are never touched. Without
  --run it changes nothing and prints what it would remove (--json: as data). Exits 1 when any file failed; run it again
  to finish what a failed run left. Space is reclaimed only by what the output names (docbank trash empty, docbank vault
  gc --run, docbank storage repack), which roundhouse never runs.`;

const bytes = (n: number) => (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KiB` : `${(n / 1024 ** 2).toFixed(1)} MiB`);
const tryJson = (s: string): unknown => { try { return JSON.parse(s); } catch { return null; } };
const said = (r: CommandResult) => (r.err || r.out || `status ${r.code}`).trim().slice(-300);

// one attachment of a closed issue's evidence.attachments: what is read of its reference, and how pruning it went
interface PruneFile { id: string; name: string | null; size: number; version: string | null; outcome: string; error?: string }
interface PruneIssue { issue: string; closedAt: unknown; files: PruneFile[]; record: string[] }
export interface PruneDeps { argv: string[]; cwd?: string; env?: NodeJS.ProcessEnv; run?: RunCommand; now?: () => number; stdout?: (text: string) => void; stderr?: (text: string) => void }

export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, now = () => Date.now(), stdout = console.log, stderr = console.error }: PruneDeps): Promise<number> {
	const args = argv.slice(2);
	if (argv[1] !== "prune" || args.includes("--help") || args.includes("-h")) { (argv[1] === "prune" ? stdout : stderr)(usage); return argv[1] === "prune" ? 0 : 2; }
	let older: string | null = null, doRun = false, json = false;
	for (let k = 0; k < args.length; k++) {
		if (args[k] === "--run") doRun = true;
		else if (args[k] === "--json") json = true;
		else if (args[k] === "--older-than" && older === null) older = args[++k] ?? "";
		else { stderr(usage); return 2; }
	}
	const m = /^([1-9]\d*)([hdw])$/.exec(older ?? "");
	if (!m) { stderr(older === null ? usage : `--older-than takes a number and h, d or w (90d), not ${JSON.stringify(older)}.\n${usage}`); return 2; }
	if (env.ROUNDHOUSE_MANAGED === "1") { stderr("roundhouse evidence prune is the human's: it refuses in a loop's session (ROUNDHOUSE_MANAGED=1). Nothing changed."); return 1; }

	const cutoff = now() - Number(m[1]) * UNITS[m[2]];
	const exec = (cmd: string[]) => run(cmd, { cwd, env, timeout: 60_000 });
	const listed = await exec(["kata", "list", "--status", "closed", "--meta", META_KEY, "--limit", "0", "--json"]);
	const body = listed.code ? null : tryJson(listed.out), issues: unknown = isObject(body) ? body.issues : null;
	if (!Array.isArray(issues)) { stderr(`couldn't list the closed issues: ${said(listed)}. Nothing changed.`); return 1; }

	const report: PruneIssue[] = [], rows: unknown[] = issues;
	for (const issue of rows) {
		if (!isObject(issue) || typeof issue.short_id !== "string") continue;
		const closed = typeof issue.closed_at === "string" ? Date.parse(issue.closed_at) : NaN;
		if (issue.status !== "closed" || !(closed < cutoff)) continue;
		const meta = isObject(issue.metadata) ? issue.metadata : {}, had = meta[META_KEY], listedIds: unknown = typeof had === "string" ? tryJson(had) : had;
		const ids = Array.isArray(listedIds) ? listedIds.filter((id): id is string => typeof id === "string") : [];
		// an attachment a finding cites (src/issues/findings.ts's ledger) is history: never pruned, nor any while that ledger is unreadable
		const ledger = ledgerIn(meta);
		if (meta[LEDGER_KEY] !== undefined && !ledger) continue;
		const cited = new Set(ledger?.receipts.map((r) => r.attachment));
		if (!ids.some((id) => !cited.has(id))) continue;
		const files = ids.filter((id) => !cited.has(id)).map((id): PruneFile => {
			const found = meta[id] ?? meta[`attachment.${id}`], ref = isObject(found) ? found : {};
			return { id, name: typeof ref.name === "string" ? ref.name : null, size: Number(ref.size) || 0, version: typeof ref.docbank_version === "string" ? ref.docbank_version : null, outcome: doRun ? "pending" : "would" };
		});
		report.push({ issue: issue.short_id, closedAt: issue.closed_at, files, record: ids });
	}

	if (doRun) for (const r of report) {
		for (const f of r.files) {
			const fail = (why: string) => { f.outcome = "failed"; f.error = why; };
			let node: string | null = null; // null: no document to trash (its reference is gone, or the document is)
			if (f.version) {
				const v = await exec(["docbank", "document", "versions", "show", f.version, "--json"]);
				if (!v.code) { const got = tryJson(v.out); node = isObject(got) && (typeof got.node_id === "string" || typeof got.node_id === "number") ? String(got.node_id) : null; }
				else if (!/not_found/.test(v.err + v.out)) { fail(`docbank document versions show ${f.version}: ${said(v)}`); continue; }
				if (!v.code && node === null) { fail(`docbank document versions show ${f.version}: no node_id in its answer`); continue; }
			}
			if (node !== null) {
				const t = await exec(["docbank", "document", "remove", `id:${node}`, "--json"]);
				if (t.code && !/trashed/.test(t.err + t.out)) { fail(`docbank document remove id:${node}: ${said(t)}`); continue; }
			}
			if (f.version) {
				const u = await exec(["kata", "docbank", "attachments", "rm", r.issue, f.id]);
				if (u.code) { fail(`kata docbank attachments rm ${r.issue} ${f.id}: ${said(u)}`); continue; }
			}
			f.outcome = "done";
		}
		const left = r.record.filter((id) => { const f = r.files.find((x) => x.id === id); return !f || f.outcome === "failed"; });
		if (left.length === r.record.length) continue;
		const set = left.length ? await exec(["kata", "meta", "set", r.issue, META_KEY, JSON.stringify(left), "--json-value"]) : await exec(["kata", "meta", "unset", r.issue, META_KEY]);
		if (set.code) for (const f of r.files) if (f.outcome === "done") { f.outcome = "failed"; f.error = `pruned, but the record of ${r.issue} couldn't be updated (run it again): ${said(set)}`; }
	}

	const all = report.flatMap((r) => r.files), failed = all.filter((f) => f.outcome === "failed");
	const total = all.reduce((n, f) => n + f.size, 0);
	if (json) {
		stdout(JSON.stringify({ ok: !failed.length, run: doRun, olderThan: older, cutoff: new Date(cutoff).toISOString(), issues: report.map(({ issue, closedAt, files }) => ({ issue, closedAt, files: files.map(({ id, name, size, outcome, error }) => ({ id, name, size, outcome, ...(error ? { error } : {}) })) })), files: all.length, bytes: total, failed: failed.length, reclaim: RECLAIM }, null, 2));
		return failed.length ? 1 : 0;
	}
	if (!all.length) stdout(`No kept evidence on issues closed more than ${older} ago.`);
	else {
		stdout(`${doRun ? "" : "would remove "}${all.length} file${all.length === 1 ? "" : "s"} (${bytes(total)}) of ${report.length} issue${report.length === 1 ? "" : "s"} closed more than ${older} ago${doRun ? ":" : " (pass --run to do it):"}`);
		for (const r of report) for (const f of r.files) stdout(`  ${r.issue}  ${f.name ?? f.id}  ${bytes(f.size)}${f.outcome === "done" ? "  removed" : f.outcome === "failed" ? `  FAILED: ${f.error}` : ""}`);
	}
	if (all.length) stdout(`${doRun ? "The files are in" : "They would go to"} Docbank's trash, which is recoverable (docbank trash list, docbank document restore). To reclaim the space for good, run, as you choose: ${RECLAIM.join(", ")}. roundhouse never runs them.`);
	if (failed.length) stderr(`${failed.length} file${failed.length === 1 ? "" : "s"} failed; run it again to finish them.`);
	return failed.length ? 1 : 0;
}
