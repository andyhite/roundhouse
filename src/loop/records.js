// Run records: one file per session the loop launched, their outcomes, and the steps that clear a stuck one.
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { atomicWrite, readJsonSafe } from "../runtime/files.js";

// How to clear a blocked run (file: its record): { lead, steps, after? }, each step a Tern span list (plain
// strings, and the shell commands as code spans). status --json gives it as `clear` and the block draws it; the
// loop's feed and plain `roundhouse status` give it as stepLines. Nothing is released or deleted for the human.
export function clearSteps(rec, file) {
	const code = (t) => ({ t, s: "code" });
	const mine = rec.token ?? "(none)", [claimed, back] = rec.role === "evaluator" ? ["reviewing", "review"] : ["building", "ready (rejected when its work.status_before is rejected)"];
	return { lead: "Nothing is released or deleted for you. To clear it, in order:", steps: [
		["Stop the loop now (Stop now in the Roundhouse block, or ", code("roundhouse --stop --now"), ")."],
		[`Confirm nothing for run ${rec.runId} (session ${rec.session}) can still act: its tab ${rec.tab ?? "(none)"}${rec.statusFile ? ` and status file ${rec.statusFile}` : ""}, and no roundhouse loop, kata claim or setup process for ${rec.id} still running (`, code("ps"), ")."],
		[code(`kata show ${rec.id}`), `. If the owner is ${rec.role} and work.run is ${mine}, the claim is this run's. If the owner is ${rec.role} under any other work.run (or none), it may still be this run's claim, interrupted before it was stamped: don't release or delete it yet, keep this record.`],
		["Release only a claim you have proven is this run's: ", code(`kata meta set ${rec.id} work.status <status> --if-value ${claimed}`), `, the status being ${back}; `, code(`kata --as ${rec.role} unassign ${rec.id} --expect-owner ${rec.role}`)],
		[code(`rm '${file.replaceAll("'", `'\\''`)}'`), ` only once the claim is released, or a newer owner is established and no claim for ${rec.id} can still land. Otherwise leave it blocked. Then start the loop again.`],
	] };
}

// clearSteps as plain lines: the lead, the steps numbered "1) ", then what comes after.
export const stepLines = ({ lead, steps, after }) => [lead, ...steps.map((s, i) => `${i + 1}) ${s.map((p) => (typeof p === "string" ? p : p.t)).join("")}`), ...(after ? [after] : [])];

// One file per session run: launching → running → finalizing → (recovery) → removed after its
// line is in the log. blocked = something is ambiguous and only the human can clear it.
export function loadRecords(dir) {
	const records = [], unreadable = [];
	let names;
	// Sorted by name (runId), so records that tie on what a reader orders by keep one order on every file system (APFS lists
	// sorted, ext4 in hash order).
	try { names = readdirSync(dir).sort(); } catch (e) { if (e.code === "ENOENT") return { records, unreadable }; throw e; }
	// *.omp.json is omp's {id, file} usage sidecar and *.state.json the session's reported state, not run records.
	for (const f of names.filter((f) => f.endsWith(".json") && !f.endsWith(".omp.json") && !f.endsWith(".state.json"))) {
		const rec = readJsonSafe(join(dir, f), null);
		if (rec?.runId && rec.id && rec.state) records.push(rec); else unreadable.push(join(dir, f));
	}
	return { records, unreadable };
}

export function makeRecords(dir) {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const file = (runId) => join(dir, `${runId}.json`);
	return {
		dir,
		save: (rec) => atomicWrite(file(rec.runId), JSON.stringify(rec)),
		remove: (runId) => rmSync(file(runId), { force: true }),
		load: () => loadRecords(dir),
	};
}

// A finished session's outcome (a log.jsonl record), as the loop's closing summary and the tower's dock name it. It reads
// the status the session left (work, its work.status), not the issue's status now: a closed issue's hold is still a blocker.
export const outcomeOf = (r) => r.interrupted ? "interrupted" : r.exit === -1 ? "tab closed" : r.exit ? "failed" : r.status === "closed" ? "closed"
	: r.work === "blocked" ? "needs-human" : r.handoff?.reported?.blocker ? "blocked"
	: r.work === "rejected" ? "sent back" : r.work === "review" ? "to review" : r.work === "approved" ? "approved" : "unfinished";

// Records logged before `landed` was name it only in their notes.
export const landedOf = (r) => r.landed ?? Boolean(r.notes?.some((n) => n.endsWith(" is in main")));
