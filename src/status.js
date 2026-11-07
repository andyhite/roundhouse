import { readFileSync } from "node:fs";
import { join } from "node:path";
import { clearSteps, loadRecords, ompUsage, ownerAlive, readJson } from "./core.js";
import { runCommand } from "./command.js";

const command = process.argv[2];
const usage = command === "history" ? "usage: build-loop history [--limit N] [--json]" : "usage: build-loop status [--json | --watch [--interval SECONDS]]";
let json = false, limit = 10, watch = false, interval = null;
try {
	for (let i = 3; i < process.argv.length; i++) {
		const arg = process.argv[i];
		if (arg === "--help" || arg === "-h") { console.log(usage); process.exit(0); }
		if (arg === "--json") json = true;
		else if (arg === "--watch" && command === "status") watch = true;
		else if (arg === "--interval" && command === "status") {
			const value = Number(process.argv[++i]);
			if (!(value > 0) || !Number.isFinite(value)) throw new Error(usage);
			interval = value;
		} else if (arg === "--limit" && command === "history") {
			const value = process.argv[++i];
			if (!/^\d+$/.test(value ?? "") || !Number.isSafeInteger(Number(value)) || Number(value) < 1) throw new Error(usage);
			limit = Number(value);
		} else throw new Error(usage);
	}
	// A redrawing screen isn't a JSON stream; poll `status --json` instead.
	if (watch && json) throw new Error("status --watch can't be combined with --json; poll `build-loop status --json` instead.");
	if (interval !== null && !watch) throw new Error(usage);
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

// Reads saved state only; returns the text report (or JSON) and whether every state file was readable.
async function status() {
	const common = await runCommand(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"]);
	if (common.code) throw new Error(common.err || "Run build-loop inside a git repository.");
	const dir = join(common.out, "build-loop");
	const { records, unreadable } = loadRecords(join(dir, "runs"));
	const stateJson = (file, fallback = null) => {
		try { return readJson(file, fallback); } catch { unreadable.push(file); return fallback; }
	};
	const ownerFile = join(dir, "loop.lock/owner.json"), owner = stateJson(ownerFile);
	const running = unreadable.includes(ownerFile) ? null : ownerAlive(owner); // its wrapper holds it while it restarts onto new code
	const sessions = records.sort((a, b) => a.start - b.start).map((r) => ({ ...r, omp: r.ompFile ? ompUsage(r.ompFile) : null }));
	const ref = await runCommand(["git", "rev-parse", "--verify", "--quiet", "refs/heads/main"]);
	if (ref.code && ref.code !== 1) throw new Error(ref.err || "Cannot read main.");
	const checks = stateJson(join(dir, "checks.json"), {}) ?? {};
	const result = checks.results?.[ref.out];
	const main = { sha: ref.out || null, status: result?.status ?? "unknown", checkedAt: result?.at ?? null, repair: checks.repair ?? null };
	const recent = history(dir, 5);
	unreadable.push(...recent.unreadable);
	// What the running loop saved (owner.json, board.json); null unless it's running, never a stopped loop's leftovers.
	const board = running ? stateJson(join(dir, "loop.lock/board.json")) : null;
	const live = (v) => (running ? v ?? null : null);
	const state = {
		running, pid: owner?.pid ?? null, slots: live(owner?.slots), session: live(owner?.session),
		draining: live(board?.draining), paused: live(board?.paused), idle: live(board?.idle), waitingForWindow: live(board?.waitingForWindow), waits: live(board?.waits), checking: live(board?.checking), waitingOnYou: live(board?.waitingOnYou),
		lock: live(board?.lock), infra: live(board?.infra), done: live(board?.done),
		// why the last start failed ({at, error}), saved by the loop until one gets through startup; null while one runs
		startError: running === false ? stateJson(join(dir, "start-error.json")) : null,
		main,
		// a record's own alerted is whatever it was when last saved; alert is the board's, now
		active: sessions.filter((r) => !["blocked", "recovery"].includes(r.state)).map(({ alerted, ...r }) => ({ ...r, alert: live(board?.alerts?.[r.runId]) })),
		// a blocked run carries the steps that clear it, as the loop's feed gives them
		pending: sessions.filter((r) => ["blocked", "recovery"].includes(r.state)).map((r) => (r.state === "blocked" ? { ...r, clear: clearSteps(r, join(dir, "runs", `${r.runId}.json`)) } : r)),
		unreadable, recent: recent.records,
	};
	if (json) return { text: JSON.stringify(state, null, 2), ok: !unreadable.length };
	const lines = [
		`Loop: ${running === null ? "unknown (unreadable lock)" : running ? `running (pid ${owner.pid}${state.slots ? `, ${state.slots} slots` : ""}${state.session ? `, tabs in Tern session ${state.session}` : ""}${state.draining ? ", draining" : ""}${state.paused ? ", paused" : ""}${state.waitingForWindow ? ", waiting for a Tern window" : ""}${state.lock ? `, lock ${state.lock.holder ?? "free"}` : ""}${state.infra ? `, ${state.infra} infra failures` : ""})` : "stopped; saved sessions may still be running"}`,
		...(state.startError ? [`Last start failed: ${state.startError.error}`] : []),
		`Main: ${main.sha?.slice(0, 12) ?? "missing"}  ${main.status}${main.repair ? `  repair ${main.repair.issue}` : ""}`,
		`Saved sessions: ${state.active.length} active, ${state.pending.length} pending`,
		...sessions.flatMap((r) => [`  ${r.state}  ${r.role} ${r.id}  ${r.title ?? r.id}${r.reason || r.lockPending ? ` — ${r.reason ?? r.lockPending}` : ""}${model(r)}${r.omp?.session ? `  omp ${r.omp.session} (${cost(r.omp)})` : ""}`,
			...(r.state === "blocked" ? clearSteps(r, join(dir, "runs", `${r.runId}.json`)).map((l) => `      ${l}`) : [])]),
		...unreadable.map((file) => `  Unreadable state: ${file}`),
		"Recent sessions:",
		state.recent.length ? state.recent.map(recentLine).join("\n") : "  None recorded.",
	];
	return { text: lines.join("\n"), ok: !unreadable.length };
}

try {
	if (command === "history") {
		const common = await runCommand(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"]);
		if (common.code) throw new Error(common.err || "Run build-loop inside a git repository.");
		const { records: recent, unreadable } = history(join(common.out, "build-loop"), limit);
		console.log(json ? JSON.stringify(recent, null, 2) : recent.length ? recent.map(recentLine).join("\n") : "No finished sessions recorded.");
		for (const file of unreadable) console.error(`Unreadable history: ${file}`);
		if (unreadable.length) process.exitCode = 1;
	} else if (watch) {
		// Redraws until Ctrl-C (default SIGINT exit). A failed read is shown in place and retried next tick.
		for (;;) {
			let text;
			try { text = (await status()).text; } catch (e) { text = e.message; }
			process.stdout.write(`\x1b[H\x1b[2J${text}\n\nEvery ${interval ?? 2}s, ${new Date().toLocaleTimeString()}. Ctrl-C to stop.\n`);
			await Bun.sleep((interval ?? 2) * 1000);
		}
	} else {
		const { text, ok } = await status();
		console.log(text);
		if (!ok) process.exitCode = 1;
	}
} catch (e) {
	if (json) console.log(JSON.stringify({ error: e.message })); else console.error(e.message);
	process.exitCode = 1;
}
