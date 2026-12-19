// roundhouse worker: the headless host's attempts, seen and steered from a terminal (docs/cli.md#worker). Everything here
// reads the attempt folders under the checkout's state dir (src/integrations/headless/worker.ts) or talks to the attempt's
// owner over its socket (client.ts); nothing a worker owns is touched directly, and list/show/follow create nothing.
//   worker list [--json]                 every attempt: status, outcome, whether its owner runs, cwd, when it ended
//   worker show <attempt> [--json]       the owner's record, and why its cleanup blocked
//   worker follow <attempt> [--from N]   the attempt's journal and live frames as JSON lines until the attempt's end (the
//                                        journal file once its owner has ended); frames it will never get are a gap frame;
//                                        a connection lost before the end says how to resume (exit 1); ending the follow
//                                        (Ctrl-C) changes nothing for the worker
//   worker abort <attempt>               cancels the worker's current turn only, through the owner's frame gate; exit 1 when
//                                        refused or not written, 3 when the write's outcome is unknown (delivery.ts)
// main(deps) returns the exit code, printing through stdout/stderr, so tests run it in-process.
import { readdirSync, readFileSync } from "node:fs";
import { errCode, isRecord } from "../../runtime/files.ts";
import { checkoutOf, projectState } from "../../runtime/project-state.ts";
import { runCommand, type RunCommand } from "../../runtime/command.ts";
import { messageOf, type CliDeps } from "../../projects/setup.ts";
import { gapFrame, liveness, psStart, readRecord, workerDir, workerFiles, workersDir, type OwnerRecord } from "./worker.ts";
import { follow, request } from "./client.ts";

const USAGE = "usage: roundhouse worker list [--json] | show <attempt> [--json] | follow <attempt> [--from N] | abort <attempt>";
// An attempt is a launch token: a plain name, never a path.
const validAttempt = (s: string) => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(s);

const attemptsOf = (statusDir: string): string[] => {
	try { return readdirSync(workersDir(statusDir)).filter(validAttempt).sort(); } catch (e) { if (errCode(e) === "ENOENT") return []; throw e; }
};

const cwdOf = (dir: string): string | null => {
	try { const spec: unknown = JSON.parse(readFileSync(workerFiles(dir).spec, "utf8")); return isRecord(spec) && typeof spec.cwd === "string" ? spec.cwd : null; } catch { return null; }
};

async function alive(rec: OwnerRecord, run: RunCommand): Promise<string> {
	const ps = await run(psStart(rec.owner.pid), {}).catch(() => null);
	return ps ? liveness(rec.owner, { code: ps.code, stdout: ps.out }) : "unknown";
}

export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, stdout = console.log, stderr = console.error }: CliDeps): Promise<number> {
	const [, sub, ...rest] = argv;
	const bad = () => { stderr(USAGE); return 2; };
	const json = rest.includes("--json");
	const from = rest.indexOf("--from");
	const fromN = from === -1 ? 0 : Number(rest[from + 1]);
	const positional = rest.filter((a, i) => a !== "--json" && a !== "--from" && !(from !== -1 && i === from + 1));
	if (sub === "--help" || sub === "-h") { stdout(USAGE); return 0; }
	const attempt = positional[0];
	if (sub === "list" ? positional.length > 0 : sub === "show" || sub === "follow" || sub === "abort" ? positional.length !== 1 || !validAttempt(attempt ?? "") : true) return bad();
	if (json && sub !== "list" && sub !== "show") return bad();
	if (from !== -1 && (sub !== "follow" || !Number.isSafeInteger(fromN) || fromN < 0)) return bad();

	const checkout = await checkoutOf(run, cwd, env);
	if (!checkout) { stderr("roundhouse worker runs inside a git repository."); return 1; }
	const s = await projectState(checkout, { env, run });
	if (!s.ok) { stderr(`${s.why}. ${s.next}`); return 1; }

	if (sub === "list") {
		const rows = [];
		for (const a of attemptsOf(s.dir)) {
			const dir = workerDir(s.dir, a);
			try {
				const rec = readRecord(dir);
				if (!rec) { rows.push({ attempt: a, status: "no record", outcome: null, alive: null, cwd: cwdOf(dir), ended: null }); continue; }
				rows.push({ attempt: a, status: rec.status, outcome: rec.outcome, alive: await alive(rec, run), cwd: cwdOf(dir), ended: rec.ended ?? null });
			} catch (e) { rows.push({ attempt: a, status: `unreadable: ${messageOf(e)}`, outcome: null, alive: null, cwd: cwdOf(dir), ended: null }); }
		}
		if (json) stdout(JSON.stringify(rows));
		else if (!rows.length) stdout("No workers.");
		else for (const r of rows) stdout(`${r.attempt}  ${r.status}${r.outcome ? ` (${r.outcome})` : ""}  owner ${r.alive ?? "?"}${r.ended ? `  ended ${r.ended}` : ""}${r.cwd ? `  ${r.cwd}` : ""}`);
		return 0;
	}

	const dir = workerDir(s.dir, attempt!);
	let rec: OwnerRecord | null;
	try { rec = readRecord(dir); } catch (e) { stderr(`worker ${attempt}: ${messageOf(e)}`); return 1; }
	if (!rec) { stderr(`worker ${attempt}: no owner record (no such attempt, or its owner hasn't started).`); return 1; }

	if (sub === "show") {
		if (json) { stdout(JSON.stringify({ ...rec, alive: await alive(rec, run), cwd: cwdOf(dir) })); return 0; }
		stdout(`${rec.attempt}  ${rec.status}${rec.outcome ? ` (${rec.outcome})` : ""}  owner ${rec.owner.pid} ${await alive(rec, run)}${rec.ended ? `  ended ${rec.ended}` : ""}`);
		if (rec.failed) stdout(`failed: ${rec.failed}`);
		for (const [i, l] of rec.launches.entries()) stdout(`launch ${i + 1}: pid ${l.pid}${l.resume ? " (resumed)" : ""} at ${l.at}${l.exit ? `, exit ${l.exit.code ?? l.exit.signal}` : ", running"}`);
		if (rec.cleanup?.why.length) for (const w of rec.cleanup.why) stdout(`cleanup: ${w}`);
		return 0;
	}

	if (sub === "follow") {
		// the attach reply is the owner's answer, not a frame: a refusal ends the command, an acceptance prints nothing
		let refusal: string | null = null, last = fromN, ended = false;
		const print = (frame: Record<string, unknown>): void => {
			stdout(JSON.stringify(frame));
			const gap = isRecord(frame.gap) ? frame.gap : null;
			if (gap && typeof gap.next === "number") {
				stderr(`worker ${attempt}: ${String(gap.missed)} frame(s) after ${String(gap.after)} weren't kept (the journal's cap); \`roundhouse worker show ${attempt}\` counts the dropped bytes.`);
				last = gap.next - 1;
			}
			if (typeof frame.seq === "number") last = frame.seq;
			if (frame.owner === "end") ended = true;
		};
		const f = follow(rec.socket, rec.attempt, fromN, (frame) => {
			if (frame.reply !== true) print(frame);
			else if (frame.ok !== true) refusal = typeof frame.why === "string" ? frame.why : JSON.stringify(frame);
		});
		let lost = "the owner closed the connection";
		try { await f.done; } catch (e) { lost = messageOf(e); }
		if (refusal) { stderr(`worker ${attempt}: ${refusal}`); return 1; }
		if (ended) return 0;
		// Before the end: an owner that has ended left the rest in its journal (owner.json's `ended` is saved before it stops).
		let now: OwnerRecord | null = null;
		try { now = readRecord(dir); } catch { /* unreadable: resume by hand */ }
		if (!now?.ended) { stderr(`worker ${attempt}: ${lost} after seq ${last}; resume with: roundhouse worker follow ${attempt} --from ${last}`); return 1; }
		let text: string;
		try { text = readFileSync(workerFiles(dir).journal, "utf8"); } catch (e) { stderr(`worker ${attempt}: its owner ended and its journal can't be read: ${messageOf(e)}`); return 1; }
		for (const line of text.split("\n")) {
			const n = Number(/^\{"seq":(\d+)/.exec(line)?.[1]);
			if (!(n > last)) continue;
			let m: unknown;
			try { m = JSON.parse(line); } catch { continue; } // a torn last line isn't a frame
			if (!isRecord(m)) continue;
			if (n > last + 1) print(gapFrame(last, n));
			print(m);
		}
		return 0;
	}

	// abort: the owner's gate decides and writes it (delivery.ts); a refusal is its own words, an unknown outcome exits 3
	try {
		const reply = await request(rec.socket, rec.attempt, { op: "send", frame: { type: "abort" } });
		if (reply.ok === true) { stdout(`Wrote abort to worker ${attempt}'s omp (it hasn't confirmed it yet).`); return 0; }
		stderr(`worker ${attempt}: ${typeof reply.error === "string" ? reply.error : typeof reply.why === "string" ? reply.why : JSON.stringify(reply)}`);
		if (reply.delivery === "unknown") return 3;
	} catch (e) { stderr(`worker ${attempt}: ${messageOf(e)}`); }
	return 1;
}
