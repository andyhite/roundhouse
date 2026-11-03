import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadRecords, ompUsage, pidAlive, readJson } from "./core.js";
import { runCommand } from "./command.js";

const command = process.argv[2];
const usage = command === "history" ? "usage: build-loop history [--limit N] [--json]" : "usage: build-loop status [--json]";
let json = false, limit = 10;
try {
	for (let i = 3; i < process.argv.length; i++) {
		const arg = process.argv[i];
		if (arg === "--help" || arg === "-h") { console.log(usage); process.exit(0); }
		if (arg === "--json") json = true;
		else if (arg === "--limit" && command === "history") {
			const value = process.argv[++i];
			if (!/^\d+$/.test(value ?? "") || !Number.isSafeInteger(Number(value)) || Number(value) < 1) throw new Error(usage);
			limit = Number(value);
		} else throw new Error(usage);
	}
} catch (e) { console.error(e.message); process.exit(2); }

function history(dir, count) {
	const file = join(dir, "log.jsonl"), records = [], unreadable = [];
	let text;
	try { text = readFileSync(file, "utf8"); } catch (e) {
		if (e.code !== "ENOENT") unreadable.push(file);
		return { records, unreadable };
	}
	// ponytail: read the whole log; reverse chunk reads if long histories become slow.
	const lines = text.split("\n");
	for (let i = lines.length - 1; i >= 0 && records.length < count; i--) {
		if (!lines[i].trim()) continue;
		try {
			const record = JSON.parse(lines[i]);
			if (!record || typeof record !== "object" || Array.isArray(record)) throw new Error("not a session record");
			records.push(record);
		} catch { unreadable.push(`${file}:${i + 1}`); }
	}
	return { records, unreadable };
}
const cost = (omp) => typeof omp?.cost === "number" ? `$${omp.cost.toFixed(2)}` : "cost unknown";
// model: null ran on omp's default; absent: recorded before build-loop logged models.
const model = (r) => r.model === undefined ? "" : `  model ${r.model ?? "omp default"}`;
const recentLine = (r) => `  ${r.end ?? ""}  ${r.role} ${r.id}  ${r.exit ? `exit ${r.exit}` : r.status}${model(r)}  ${cost(r.omp)}${r.omp?.session ? `  omp ${r.omp.session}` : ""}`;

try {
	const common = await runCommand(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"]);
	if (common.code) throw new Error(common.err || "Run build-loop inside a git repository.");
	const dir = join(common.out, "build-loop");
	if (command === "history") {
		const { records: recent, unreadable } = history(dir, limit);
		console.log(json ? JSON.stringify(recent, null, 2) : recent.length ? recent.map(recentLine).join("\n") : "No finished sessions recorded.");
		for (const file of unreadable) console.error(`Unreadable history: ${file}`);
		if (unreadable.length) process.exitCode = 1;
	} else {
		const { records, unreadable } = loadRecords(join(dir, "runs"));
		const stateJson = (file, fallback = null) => {
			try { return readJson(file, fallback); } catch { unreadable.push(file); return fallback; }
		};
		const ownerFile = join(dir, "loop.lock/owner.json"), owner = stateJson(ownerFile);
		const running = unreadable.includes(ownerFile) ? null : Boolean(owner?.protocol === 2 && Number.isSafeInteger(owner.pid) && owner.pid > 0 && pidAlive(owner.pid));
		const sessions = records.sort((a, b) => a.start - b.start).map((r) => ({ ...r, omp: r.ompFile ? ompUsage(r.ompFile) : null }));
		const ref = await runCommand(["git", "rev-parse", "--verify", "--quiet", "refs/heads/main"]);
		if (ref.code && ref.code !== 1) throw new Error(ref.err || "Cannot read main.");
		const checks = stateJson(join(dir, "checks.json"), {}) ?? {};
		const result = checks.results?.[ref.out];
		const main = { sha: ref.out || null, status: result?.status ?? "unknown", checkedAt: result?.at ?? null, repair: checks.repair ?? null };
		const recent = history(dir, 5);
		unreadable.push(...recent.unreadable);
		const state = {
			running, pid: owner?.pid ?? null, main,
			active: sessions.filter((r) => !["blocked", "recovery"].includes(r.state)),
			pending: sessions.filter((r) => ["blocked", "recovery"].includes(r.state)),
			unreadable, recent: recent.records,
		};
		if (json) console.log(JSON.stringify(state, null, 2));
		else {
			console.log(`Loop: ${running === null ? "unknown (unreadable lock)" : running ? `running (pid ${owner.pid})` : "stopped; saved sessions may still be running"}`);
			console.log(`Main: ${main.sha?.slice(0, 12) ?? "missing"}  ${main.status}${main.repair ? `  repair ${main.repair.issue}` : ""}`);
			console.log(`Saved sessions: ${state.active.length} active, ${state.pending.length} pending`);
			for (const r of sessions) console.log(`  ${r.state}  ${r.role} ${r.id}  ${r.title ?? r.id}${r.reason || r.lockPending ? ` — ${r.reason ?? r.lockPending}` : ""}${model(r)}${r.omp?.session ? `  omp ${r.omp.session} (${cost(r.omp)})` : ""}`);
			for (const file of unreadable) console.log(`  Unreadable state: ${file}`);
			console.log("Recent sessions:");
			console.log(state.recent.length ? state.recent.map(recentLine).join("\n") : "  None recorded.");
		}
		if (unreadable.length) process.exitCode = 1;
	}
} catch (e) {
	if (json) console.log(JSON.stringify({ error: e.message })); else console.error(e.message);
	process.exitCode = 1;
}
