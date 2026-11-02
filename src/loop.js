#!/usr/bin/env bun
// Works through kata unattended, up to --slots N issues at once (default 2). Each session gets a
// git worktree (.worktrees/<id>) and a tab in this pane's Tern session, named "<title> · <role>",
// with `/next <role> <id>` typed into the tab's shell. Every start goes through one admission
// (fill): scripts/next-issue --claim picks and claims, the loop checks it won't collide with work
// in flight, then launches. A finished session is finalized step by step (stash, check the branch
// reached main, handoff, tab, worktree, claim) and each step is saved in .git/acme-loop/runs/,
// so a crash or a flaky kata/tern call resumes instead of guessing. Sessions walk the app one at a
// time through scripts/app-lock; its lock is recovered, never deleted.
//
// Run it in a Tern pane at the repo root: scripts/build-loop [--slots N]
// In this pane: Enter lists the issues waiting on Andy, a number replies to one (the reply is
// posted as Andy's comment and needs-human comes off), s shows what's running, q or Ctrl-C drains:
// no new sessions or hand-offs, running ones finish and are finalized, then it exits. q or Ctrl-C
// again detaches: it exits now and leaves the sessions running for the next loop. SIGTERM and
// SIGHUP drain too; `scripts/build-loop --stop` asks the running loop (not an older one) to drain.
//
// Merges aren't the loop's job: the evaluator merges with scripts/merge-to-main. A closed issue
// whose branch isn't in main is reopened for the evaluator. After main changes, the loop runs
// scripts/check at that SHA; a failing main admits only its repair issue until a later SHA passes.
// Finished sessions are logged to .build/build-loop.jsonl with their handoff.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { acquireLock, atomicWrite, claimState, clashReason, clefCall, finalize, lockOwner, makeChecks, makeCounters, makeFill, makeRecords, newRunId, normalizeShow, parseArgs, pidAlive, readJson, releaseLock, retry, snapshot, sigOf, usage, MAX_INFRA } from "./build-loop-core.js";

const root = resolve(import.meta.dir, "..");
process.chdir(root);
const lane = (role) => (role === "evaluator" ? "evaluating" : "generating");
const args = parseArgs(process.argv.slice(2));
if (args.error) { console.error(args.error); process.exit(2); }
if (args.help) { console.log(usage); process.exit(0); }
const slots = args.slots;

// ── output ──────────────────────────────────────────────────────────────────────────────────
const tty = process.stdout.isTTY;
const ansi = (n) => (s) => (tty ? `\x1b[${n}m${s}\x1b[0m` : String(s));
const [dim, bold, red, green, yellow, blue, magenta, cyan] = [2, 1, 31, 32, 33, 34, 35, 36].map(ansi);
const clock = () => new Date().toTimeString().slice(0, 5);
const mins = (ms) => (ms < 3_600_000 ? `${Math.round(ms / 60_000)}m` : `${Math.floor(ms / 3_600_000)}h${String(Math.round((ms % 3_600_000) / 60_000)).padStart(2, "0")}m`);
const roleTag = (role) => (role === "evaluator" ? magenta : cyan)(role.padEnd(9));
let rl, replying = false;
const held = [];
function say(...lines) {
	if (replying) return void held.push(...lines);
	if (tty) process.stdout.write("\r\x1b[K");
	for (const line of lines) console.log(line);
	rl?.prompt(true);
}
function notify(text, sound) {
	Bun.spawn(["osascript", "-e", `display notification ${JSON.stringify(text)} with title "Acme"${sound ? ` sound name "${sound}"` : ""}`]);
}
function alert(text) {
	say(`${clock()}  ${yellow("⏰")} ${text}`);
	notify(text, "Glass");
}
function fail(text) {
	console.error(text);
	process.exit(1);
}

// ── commands ────────────────────────────────────────────────────────────────────────────────
async function run(cmd, { cwd = root, env = process.env } = {}) {
	let p;
	try { p = Bun.spawn(cmd, { cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" }); } catch (e) { return { code: 127, signal: null, out: "", err: e.message }; }
	const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
	return { code: await p.exited, signal: p.signalCode, out: out.trim(), err: err.trim() };
}
async function must(cmd, opts) {
	const r = await run(cmd, opts);
	if (r.code) throw Object.assign(new Error(`${cmd.slice(0, 3).join(" ")}: ${r.err || r.out || `status ${r.code}`}`), { status: r.code });
	return r.out;
}
const kata = async (...args) => JSON.parse(await must(["kata", ...args, "--json"]));
const showIssue = async (id) => normalizeShow(await kata("show", id));
// Andy's own writes (replies) and the loop's, whatever the pane's KATA_* says.
const as = (author) => {
	const env = { ...process.env };
	delete env.KATA_TEAMMATE;
	if (author) env.KATA_AUTHOR = author;
	else delete env.KATA_AUTHOR;
	return { env };
};
const kataDo = (args, who) => must(["kata", ...args], as(who));
const escalate = (id, message) => kataDo(["label", "add", id, "needs-human", "--comment", message], "build-loop");
const quote = (s) => `'${s.replaceAll("'", `'\\''`)}'`;

// ── state ───────────────────────────────────────────────────────────────────────────────────
const common = await must(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"]);
const statusDir = join(common, "acme-loop");
const lockDir = join(statusDir, "loop.lock");
const legacyPid = join(statusDir, "loop.pid"), legacyState = join(statusDir, "state.json");
mkdirSync(statusDir, { recursive: true });

if (args.stop) {
	const owner = readJson(join(lockDir, "owner.json"), null);
	if (owner?.protocol === 2 && pidAlive(owner.pid)) {
		process.kill(owner.pid, "SIGTERM");
		console.log(`Asked build loop ${owner.pid} to drain: no new sessions, it exits when the running ones are finalized.`);
		process.exit(0);
	}
	const old = existsSync(legacyPid) ? Number(readFileSync(legacyPid, "utf8")) : 0;
	if (old && pidAlive(old)) fail(`Loop ${old} is an older build loop that exits at once on SIGTERM and leaves its sessions unfinished. Not signalling it: press q in its pane.`);
	fail("No build loop is running.");
}

if (!process.env.TERN_PANE) fail("Run scripts/build-loop in a Tern pane.");
const oldPid = existsSync(legacyPid) ? Number(readFileSync(legacyPid, "utf8")) : 0;
if (oldPid && oldPid !== process.pid && pidAlive(oldPid)) fail(`An older build loop is running (pid ${oldPid}). Press q in its pane first.`);
let lockToken = null;
{
	const got = acquireLock(lockDir);
	if (!got.ok) fail(`Another build loop is running${got.pid ? ` (pid ${got.pid})` : ""}${got.why ? `: ${got.why}` : ""}.`);
	lockToken = got.token;
}
process.on("exit", () => releaseLock(lockDir, lockToken));

const records = makeRecords(join(statusDir, "runs"));
// Corrupt durable state is reported and left as it is, never reset to zero.
const strict = (file, make) => { try { return make(file); } catch (e) { return fail(`${file} is unreadable (${e.message}). Left untouched: fix or delete it, then start again.`); } };
const counters = strict(join(statusDir, "counters.json"), makeCounters);
const checks = strict(join(statusDir, "checks.json"), (f) => makeChecks(f));
const logFile = join(root, ".build", "build-loop.jsonl");
if (counters.state.infra >= MAX_INFRA) { say(yellow(`The last loop stopped after ${counters.state.infra} infrastructure failures; starting again counts as acknowledging them.`)); counters.resetInfra(); }

const running = new Map(); // runId -> record: launching, running or finalizing: holds a slot
const pending = new Map(); // runId -> record: recovery or blocked: no slot, claim and worktree kept
const finalizing = new Set();
const finished = [];
let draining = false, idle = false, interrupts = 0, ticking = false, watching = false, cancelReply = null;
let initializing = true, admitting = 0; // no exit until startup is done and no claim is in flight
// Drain handlers go in before anything awaits, so a signal never meets the default action.
for (const signal of ["SIGTERM", "SIGHUP"]) process.on(signal, () => drain(signal));
if (!tty) process.on("SIGINT", interrupt);
process.on("unhandledRejection", (e) => say(red(`${clock()}  ${e?.message ?? e}`)));
async function admit() { // every fill, counted until its claim is launched or released
	admitting++;
	try { await fill(); } finally { admitting--; finishIfDone(); }
}

// ── clef ────────────────────────────────────────────────────────────────────────────────────
// Clef answers typed questions about a piece of text with a probability per option. Answers are
// bounded and validated (clefCall); when it isn't there, plain rules decide.
const clefModel = join(process.env.HOME, "Models/mlx-community/clef-flash-4bit");
let clefUrl = null;
async function startClef() {
	if (!existsSync(join(clefModel, "clef_mlx.py"))) return say(dim(`clef isn't in ${clefModel}: the loop goes on without it.`));
	const probe = Bun.serve({ port: 0, fetch: () => new Response() });
	const port = probe.port;
	probe.stop(true);
	const server = Bun.spawn(["uv", "run", "--no-project", "--python", "3.13", "--with", "mlx-vlm>=0.7.4,<0.8", "--with", "huggingface_hub",
		"python", "clef_mlx.py", "serve", "--port", String(port)], { cwd: clefModel, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
	process.on("exit", () => server.kill());
	for (let i = 0; i < 300 && server.exitCode === null; i++) {
		await Bun.sleep(1000);
		if (await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false)) {
			clefUrl = `http://127.0.0.1:${port}`;
			return say(dim(`${clock()}  clef is up.`));
		}
	}
	server.kill();
	say(yellow(`${clock()}  clef didn't start: the loop goes on without it.`));
}
const clef = (state, questions) => clefCall(clefUrl, state, questions);

// ── worktrees ───────────────────────────────────────────────────────────────────────────────
const shared = [".evidence", ...readdirSync(join(root, "spikes"))
	.map((spike) => join("spikes", spike, ".work"))
	.filter((path) => existsSync(join(root, path)))];
{
	const exclude = join(common, "info", "exclude");
	const have = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
	const lines = ["/.evidence", "/spikes/*/.work"].filter((line) => !have.split("\n").includes(line));
	if (lines.length) { mkdirSync(join(common, "info"), { recursive: true }); appendFileSync(exclude, (have && !have.endsWith("\n") ? "\n" : "") + lines.join("\n") + "\n"); }
	mkdirSync(join(root, ".evidence"), { recursive: true });
}
// Build caches cloned (APFS, no extra disk) into a new worktree, only from a source proven idle:
// the loop's main check when it isn't running, else the main checkout when no build or check runs
// anywhere. Otherwise the worktree builds from scratch.
const caches = [".build", "Packages/AcmeKit/.build"];
const mainCheck = join(root, ".worktrees", ".main-check");
let checking = false, seeding = 0;
async function idleSource(dir) {
	if (dir === mainCheck) return !checking;
	return (await run(["pgrep", "-f", "xcodebuild|swift-build|swift-frontend|scripts/check"])).code === 1; // 1 = nothing found; anything else is unknown
}
async function seedCaches(wt) {
	seeding++;
	try {
		for (const cache of caches) {
			if (existsSync(join(wt, cache))) continue;
			let from = null;
			for (const dir of [mainCheck, root]) {
				const path = join(dir, cache);
				if (path !== join(wt, cache) && existsSync(path) && (await idleSource(dir))) { from = path; break; }
			}
			if (!from) continue;
			mkdirSync(dirname(join(wt, cache)), { recursive: true });
			const r = await run(["cp", "-c", "-R", from, join(wt, cache)]); // sockets in .build can't be copied; the rest is
			if (r.code && !existsSync(from)) rmSync(join(wt, cache), { recursive: true, force: true });
		}
	} finally { seeding--; }
}
async function worktree(id) {
	const wt = join(root, ".worktrees", id);
	if (!existsSync(wt)) {
		await must(["git", "worktree", "add", "--detach", wt, "main"]);
		await seedCaches(wt);
	}
	for (const path of shared) if (!existsSync(join(wt, path))) symlinkSync(join(root, path), join(wt, path));
	return wt;
}

// ── main stays green ────────────────────────────────────────────────────────────────────────
// Checked by SHA, saved in checks.json. Failing: a harness issue, and admission narrows to it.
async function ensureRepair(detail) {
	const b = checks.state.broken;
	if (!b || checks.state.repair?.sha === b.sha) return;
	const body = `scripts/check fails on main at ${b.sha.slice(0, 12)}:\n\n${detail ?? "(details were in the loop's output; see .worktrees/.main-check/.check/check.log or run scripts/check on that commit)"}\n\nFix it on a branch and merge it as usual.`;
	const prev = checks.state.repair?.issue;
	if (prev && (await showIssue(prev)).issue.status === "open") {
		await kataDo(["comment", prev, "-m", body], "build-loop");
		checks.setRepair(b.sha, prev);
		return;
	}
	const created = JSON.parse(await must(["kata", "create", `Fix main: scripts/check fails at ${b.sha.slice(0, 8)}`, "--label", "harness", "--priority", "0", "--body", body, "--idempotency-key", `main-fail-${b.sha}`, "--json"], as("build-loop")));
	checks.setRepair(b.sha, created.issue.short_id);
	alert(`main fails scripts/check at ${b.sha.slice(0, 8)}: ${created.issue.short_id} is the only work admitted.`);
}
async function checkMain() {
	if (checking || seeding || draining) return; // a draining loop exits; the next one checks main
	checking = true;
	try {
		await ensureRepair();
		const sha = await must(["git", "rev-parse", "main"]);
		if (!checks.needs(sha)) return;
		let status = "unknown", detail;
		try {
			if (existsSync(mainCheck)) await must(["git", "switch", "--detach", sha], { cwd: mainCheck });
			else { await must(["git", "worktree", "add", "--detach", mainCheck, sha]); await seedCaches(mainCheck); }
			say(dim(`${clock()}  checking main at ${sha.slice(0, 8)}…`));
			const r = await run(["scripts/check"], { cwd: mainCheck });
			if (!r.code) { status = "ok"; say(`${clock()}  ${green("✓")} main passes scripts/check at ${sha.slice(0, 8)}`); }
			else if (r.signal) say(yellow(`${clock()}  checking main at ${sha.slice(0, 8)} was interrupted (${r.signal}); it runs again`));
			else { status = "fail"; detail = r.out.split("\n").filter((l) => !/^ok\s/.test(l)).join("\n"); }
		} catch (e) {
			say(red(`${clock()}  checking main: ${e.message}`));
		}
		checks.record(sha, status);
		if (status === "fail") await ensureRepair(detail);
	} catch (e) {
		say(red(`${clock()}  checking main: ${e.message}`));
	} finally {
		checking = false;
		finishIfDone();
	}
}

// ── tabs ────────────────────────────────────────────────────────────────────────────────────
const ternSession = await (async () => {
	const { sessions } = JSON.parse(await must(["tern", "inspect", "--json"]));
	const mine = sessions.find((s) => s.tabs.some((t) => t.blocks.some((b) => String(b.id) === process.env.TERN_PANE)));
	return mine ? String(mine.id) : fail("Can't find this pane's Tern session.");
})();
// true / false, or null when tern couldn't say: that never means the tab is gone.
async function tabAlive(tab) {
	try {
		const { sessions } = JSON.parse(await must(["tern", "inspect", "--json"]));
		const block = sessions.flatMap((s) => s.tabs.flatMap((t) => t.blocks)).find((b) => String(b.id) === tab);
		return Boolean(block && block.exited == null);
	} catch { return null; }
}
const readStatus = (file) => { try { const t = readFileSync(file, "utf8").trim(); return /^-?\d+$/.test(t) ? Number(t) : null; } catch { return null; } };
// The code the typed command wrote when omp exited; -1 once tern says the tab is gone and no code came.
async function exitCode(rec) {
	for (let i = 1; ; i++) {
		await Bun.sleep(2000);
		const code = readStatus(rec.statusFile);
		if (code !== null) return code;
		if (i % 15 === 0 && (await tabAlive(rec.tab)) === false) {
			await Bun.sleep(2000);
			return readStatus(rec.statusFile) ?? -1;
		}
	}
}
// Keeps observing until the exit is recorded: a failed save or tern hiccup schedules another look, never a silent stop.
function watchExit(rec) {
	Object.assign(rec, { screen: "", changed: Date.now(), alerted: null });
	const observe = () => exitCode(rec).then((code) => ended(rec, code)).catch((e) => {
		say(red(`${rec.id}: ${e.message}`));
		setTimeout(observe, 5000);
	});
	observe();
}

// ── sessions ────────────────────────────────────────────────────────────────────────────────
const occupied = () => running.size;
const ids = () => [...running.values(), ...pending.values()].map((r) => r.id);
const ctx = {
	run, must, kataDo, escalate, records, counters, logFile, retry: { tries: 3, delay: 1000 },
	show: showIssue,
	// Lane labels and the claim are touched only while work.run still matches this record's token
	// (claimState): a newer worker, even the same actor, is never disturbed. A failed write is
	// forgiven only if a fresh read shows the issue is no longer ours to change.
	clearWorking: async (id, role, token) => {
		const s = await showIssue(id);
		if (claimState(s, role, token) !== "ours") return;
		for (const label of ["generating", "evaluating"]) {
			if (!s.labels.some((l) => l.label === label)) continue;
			try { await must(["kata", "label", "rm", id, label], as("build-loop")); } catch (e) {
				const again = await showIssue(id);
				if (claimState(again, role, token) === "ours" && again.labels.some((l) => l.label === label)) throw e;
			}
		}
	},
	release: async (id, role, token) => {
		if (claimState(await showIssue(id), role, token) !== "ours") return;
		try { await must(["kata", "unassign", id, "--expect-owner", role], as(role)); } catch (e) {
			const again = await showIssue(id);
			if (claimState(again, role, token) === "ours" && again.issue.owner === role) throw e;
		}
	},
	app: {
		holder: () => must(["scripts/app-lock", "holder"]),
		recover: (session) => must(["scripts/app-lock", "recover"], { env: { ...process.env, ACME_SESSION: session } }),
	},
	tern: { close: (tab) => must(["tern", "close", tab]), rename: (tab, name) => must(["tern", "rename", tab, name]) },
	onFinished: (record) => finished.push(record),
};

// A claim is recorded the moment next-issue hands it over, before anything else can fail, then
// re-keyed by its work.run token (its identity for every later write to the issue).
async function reserve(role, id) {
	let runId = newRunId();
	const rec = { runId, id, title: id, role, token: null, session: `${id}-${runId}`, state: "claimed", start: Date.now(), wt: join(root, ".worktrees", id), tab: null, statusFile: join(records.dir, `${runId}.status`), done: {}, notes: [], launch: {} };
	records.save(rec);
	running.set(runId, rec);
	idle = false;
	const shown = await showIssue(id).catch((e) => { block(rec, `couldn't read ${id} after claiming it: ${e.message}`); throw e; });
	const token = shown.issue.metadata?.["work.run"] ?? null;
	if (shown.issue.owner !== role) {
		block(rec, `next-issue claimed ${id} as ${role} but its owner is ${shown.issue.owner ?? "nobody"}`);
		throw new Error(`${id}: claim not held by ${role}`);
	}
	if (token) { // the new record is saved before the old one goes, so a crash between leaves one
		const old = runId;
		Object.assign(rec, { runId: token, token, session: `${id}-${token}`, statusFile: join(records.dir, `${token}.status`) });
		records.save(rec);
		running.set(token, rec);
		running.delete(old);
		records.remove(old);
	}
	return rec;
}
// Gives the claim back, if it is still this record's. If that fails the record stays, blocked.
async function unreserve(rec) {
	running.delete(rec.runId);
	try {
		if (!rec.token) { // saved before its token was known: only an issue with no token is surely this claim
			const s = await showIssue(rec.id);
			if (s.issue.owner === rec.role && s.issue.metadata?.["work.run"]) return block(rec, `the claim on ${rec.id} has no recorded token; check it, then kata label rm ${rec.id} ${lane(rec.role)} and kata unassign ${rec.id}`);
		}
		await retry(async () => { await ctx.release(rec.id, rec.role, rec.token); await ctx.clearWorking(rec.id, rec.role, rec.token); }, ctx.retry);
		records.remove(rec.runId);
	} catch (e) {
		block(rec, `couldn't release the claim on ${rec.id}: ${e.message}`);
	}
}
async function launch(rec) {
	const { role, id } = rec;
	rec.state = "launching";
	records.save(rec);
	const clean = async (why) => {
		if (rec.tab) await run(["tern", "close", rec.tab]);
		rec.tab = null;
		say(red(`${clock()}  ✗ can't start ${role} ${id}: ${why}`));
		return false;
	};
	try {
		const shown = await showIssue(id);
		rec.title = shown.issue.title;
		const branch = shown.issue.metadata?.["work.branch"];
		rec.wt = await worktree(id);
		rec.pre = snapshot(shown, (await run(["git", "rev-parse", "--verify", "--quiet", branch ? `refs/heads/${branch}` : "HEAD"], { cwd: rec.wt })).out || null);
		const tab = JSON.parse(await must(["tern", "new", "tab", ternSession, "--cwd", rec.wt, "--json"])).block;
		rec.tab = String(tab);
		records.save(rec);
		await must(["tern", "wait", rec.tab, "--until", "prompt", "--timeout", "30"]); // no prompt, no typing
		await must(["tern", "rename", rec.tab, `${rec.title} · ${role}`]);
	} catch (e) {
		infraCheck(counters.infraFail(rec.runId), `couldn't open ${id}`);
		return clean(e.message);
	}
	if (draining) return clean("the loop is draining");
	// From here a failure is ambiguous: the command may have been typed. Never retried.
	rec.launch.typing = true;
	records.save(rec);
	try {
		// cd first: the tab's shell may sit in a directory that was removed and made again.
		await must(["tern", "run", rec.tab, `cd ${quote(rec.wt)} && KATA_AUTHOR=${quote(role)} ACME_LOOP_MANAGED=1 ACME_SESSION=${quote(rec.session)} omp -e ${quote(join(root, "scripts/one-shot.js"))} ${quote(`/next ${role} ${id}`)}; echo $? > ${quote(rec.statusFile + ".tmp")} && mv ${quote(rec.statusFile + ".tmp")} ${quote(rec.statusFile)}`]);
	} catch (e) {
		block(rec, `typing the command into tab ${rec.tab} failed and it may have run: ${e.message}`);
		infraCheck(counters.infraFail(rec.runId + ":type"), `couldn't start ${role} ${id}`);
		return "keep";
	}
	rec.state = "running";
	records.save(rec);
	say(`${clock()}  ${green("▶")} ${roleTag(role)} ${bold(id)}  ${rec.title}`);
	watchExit(rec);
	return true;
}
// Ambiguous: only Andy can say what happened. The claim, tab and worktree stay.
function block(rec, why) {
	rec.state = "blocked";
	rec.reason = why;
	records.save(rec);
	running.delete(rec.runId);
	pending.set(rec.runId, rec);
	alert(`${rec.id} (${rec.role}) is blocked: ${why}. Record: ${join(records.dir, rec.runId + ".json")}; once you've checked, delete it and run: kata label rm ${rec.id} ${lane(rec.role)}; kata unassign ${rec.id}`);
}
function infraCheck(n, why) {
	if (n < MAX_INFRA || draining) return;
	drain(`${n} infrastructure failures in a row, the last: ${why}`);
	notify("The build loop stopped: repeated infrastructure failures.");
}

async function ended(rec, code) {
	rec.exit = code;
	rec.state = "finalizing";
	records.save(rec);
	if (code > 0) infraCheckAfter(rec, code);
	await finalizeRun(rec);
}
function infraCheckAfter(rec, code) { rec.notes.push(`exited ${code}`); }
async function finalizeRun(rec) {
	if (finalizing.has(rec.runId)) return;
	finalizing.add(rec.runId);
	try {
		await finalize(ctx, rec);
		if (rec.state === "done") {
			running.delete(rec.runId);
			pending.delete(rec.runId);
			say(...outcomeLines(rec.final));
			if (counters.state.infra >= MAX_INFRA) infraCheck(counters.state.infra, `the ${rec.role} session on ${rec.id} ended with ${rec.exit}`);
		} else if (rec.state === "recovery") {
			running.delete(rec.runId);
			pending.set(rec.runId, rec);
			say(yellow(`${clock()}  ⚑ ${rec.id}: app lock recovery pending (${rec.appPending}); worktree and claim kept`));
		}
	} catch (e) {
		rec.failures = (rec.failures ?? 0) + 1;
		say(red(`${clock()}  finalizing ${rec.id}: ${e.message}`));
		if (draining && rec.failures >= 3) block(rec, `finalizing failed ${rec.failures} times: ${e.message}`);
		else { rec.state = "finalizing"; records.save(rec); setTimeout(() => finalizeRun(rec), Math.min(60, 5 * rec.failures) * 1000); }
	} finally {
		finalizing.delete(rec.runId);
	}
	void checkMain();
	admit().catch((e) => say(red(`${clock()}  ${e.message}`)));
	finishIfDone();
}
function outcomeLines(r) {
	const outcome = r.exit === -1 ? yellow("■ tab closed")
		: r.exit !== 0 ? red(`✗ exited ${r.exit}`)
		: r.status === "closed" ? green("✓ closed")
		: r.labels.includes("needs-human") ? yellow("⚑ needs you")
		: r.labels.includes("needs-work") ? magenta("↺ needs work")
		: r.labels.includes("needs-review") ? blue("→ review")
		: dim("… unfinished");
	return [`${clock()}  ${outcome.padEnd(tty ? 22 : 13)} ${roleTag(r.role)} ${bold(r.id)}  ${dim(mins(Date.parse(r.end) - Date.parse(r.start)))}  ${dim(r.labels.join(", "))}`,
		...r.notes.map((n) => `       ${dim("·")} ${n}`)];
}

// ── admission ───────────────────────────────────────────────────────────────────────────────
const toldClash = new Set(), clashCache = new Map();
async function branchFiles(branch) {
	if (!branch || (await run(["git", "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).code) return [];
	return (await must(["git", "diff", "--name-only", `main...${branch}`])).split("\n").filter((f) => f && !f.startsWith("docs/"));
}
async function describe(id) {
	const shown = await showIssue(id);
	return { shown, files: await branchFiles(shown.issue.metadata?.["work.branch"]) };
}
async function clash(role, id) {
	const generators = [...running.values()].filter((t) => t.role === "generator" && t.id !== id);
	if (!generators.length) return null;
	const mine = await describe(id);
	for (const t of generators) {
		const key = `${id} ${t.id}`, hit = clashCache.get(key);
		if (hit && Date.now() - hit.at < 10 * 60_000) { if (hit.clash) return hit.clash; continue; }
		const theirs = await describe(t.id);
		const linked = mine.shown.links.some((l) => [l.from.short_id, l.to.short_id].includes(t.id));
		let score = null;
		if (!linked && !mine.files.some((f) => theirs.files.includes(f)) && clefUrl) {
			const work = ({ shown, files }) => ({ title: shown.issue.title, entries: shown.children.map((c) => c.title), "files changed so far": files });
			const a = await clef({ "work A (in progress)": work(theirs), "work B": work(mine) }, {
				overlap: { type: "noul", instructions: "Two coding agents would build these two pieces of work at the same time on separate branches of one macOS app. Would they likely edit the same source files, shared UI components, or database migrations, so their branches conflict?" },
			});
			score = a?.overlap?.noul ?? null;
		}
		const why = clashReason({ linked, mineFiles: mine.files, theirFiles: theirs.files, clef: score });
		const result = why ? { with: t.id, why } : null;
		if (score !== null || linked || why?.startsWith("both change")) clashCache.set(key, { clash: result, at: Date.now() }); // a fallback answer isn't kept: clef may be up next time
		if (result) return result;
	}
	return null;
}
async function allowed(role, id) {
	const why = counters.blockedReason(role, id);
	if (!why) return true;
	await escalate(id, `build-loop: ${why}. Read their comments, then reply.`);
	say(`${clock()}  ${yellow("⚑")} ${bold(id)}  ${why}: needs you`);
	return false;
}
const fill = makeFill({
	slots: () => slots,
	occupied,
	busy: ids,
	draining: () => draining,
	gate: () => checks.gate(),
	nextIssue: ({ exclude, only }) => must(["scripts/next-issue", "--claim", ...exclude.flatMap((id) => ["--exclude", id]), ...(only ? ["--only", only] : [])]),
	reserve,
	unreserve,
	clash,
	onClash(id, c) {
		const key = `${id} ${c.with}`;
		if (!toldClash.has(key)) say(`${clock()}  ${dim("⏸")} ${bold(id)}  ${dim(`waits for ${c.with}: ${c.why}`)}`);
		toldClash.add(key);
	},
	allowed,
	launch,
});

// ── waiting on Andy ─────────────────────────────────────────────────────────────────────────
let waiting = [], seen = new Set(), waitingBusy = false;
// Runs beside admission, never in front of it: clef can be slow.
async function checkWaiting() {
	if (waitingBusy) return;
	waitingBusy = true;
	try {
		const list = await kata("list", "--label", "needs-human", "--status", "open");
		const all = (list.issues ?? list).sort((a, b) => a.created_at.localeCompare(b.created_at));
		const fresh = all.filter((i) => !seen.has(i.short_id));
		seen = new Set(all.map((i) => i.short_id));
		waiting = all;
		const bounced = new Set();
		for (const i of fresh) {
			try { if (await triage(i)) bounced.add(i.short_id); } catch (e) { say(red(`${clock()}  triage ${i.short_id}: ${e.message}`)); }
		}
		waiting = all.filter((i) => !bounced.has(i.short_id));
		const news = fresh.filter((i) => !bounced.has(i.short_id));
		if (news.length) {
			say(...news.map((i) => `${clock()}  ${yellow("⚑")} ${bold(i.short_id)}  ${i.title}${i.metadata?.["work.attention_msg"] ? dim(` · ${i.metadata["work.attention_msg"]}`) : ""}`),
				dim(`       Enter lists what's waiting on you; type its number to reply.`));
			notify(news.length === 1 ? `${news[0].short_id} needs you: ${news[0].title}` : `${news.length} issues need you.`);
		}
	} catch (e) {
		say(red(`${clock()}  waiting list: ${e.message}`));
	} finally { waitingBusy = false; }
}

// A question rule 10 lets the agent answer goes back to it instead of to Andy: clef has to find
// it technical (≥ 0.8) and none of Andy's kinds of decision (all < 0.5). Once per question.
const humanKinds = {
	product: "Is this about what the product should do, its UI wording or copy, or what is in or out of scope?",
	money: "Does this involve spending money, signing up for a service, or a personal account, login or credential?",
	physical: "Does a person need to physically do or approve something at the computer?",
	contract: "Does it say an acceptance entry or the spec itself looks wrong?",
	review: "Is it asking the owner to read a finished result and sign it off?",
};
async function triage(issue) {
	if (!clefUrl || (issue.labels ?? []).includes("spike")) return false;
	const { comments } = await showIssue(issue.short_id);
	const since = comments.slice(comments.findLastIndex((c) => c.author === "andyhite") + 1);
	const question = since.at(-1);
	if (!question || since.some((c) => c.author === "build-loop")) return false;
	const questions = { technical: { type: "noul", instructions: "Is this an engineering choice: code structure, which library or API, issue tracking, dependencies between tasks, or how to test?" } };
	for (const [kind, instructions] of Object.entries(humanKinds)) questions[kind] = { type: "noul", instructions };
	const a = await clef({ "question from a coding agent": question.body.slice(-8000) }, questions);
	if (!a) return false;
	const human = Math.max(...Object.keys(humanKinds).map((k) => a[k].noul));
	if (a.technical.noul < 0.8 || human >= 0.5) return false;
	await must(["kata", "label", "rm", issue.short_id, "needs-human", "--comment",
		`build-loop: this looks like a decision AGENTS.md rule 10 lets you make (clef: technical ${a.technical.noul.toFixed(2)}, Andy's kind ${human.toFixed(2)}). Decide it, say what you decided and why, and carry on. If it really is Andy's call, add needs-human again and say which kind: product, copy or scope, money, accounts or credentials, a wrong entry, or a step at the Mac.`], as("build-loop"));
	say(`${clock()}  ${blue("↩")} ${bold(issue.short_id)}  ${dim("question sent back to the agent: rule 10 lets it decide")}`);
	return true;
}
function listWaiting() {
	if (!waiting.length) return say(dim("Nothing is waiting on you."));
	say(bold("Waiting on you:"), ...waiting.map((i, n) => `  ${yellow(`${n + 1}`)}  ${bold(i.short_id)}  ${i.title}${i.metadata?.["work.attention_msg"] ? `\n       ${dim(i.metadata["work.attention_msg"])}` : ""}`));
}

async function reply(issue) {
	const { comments } = await showIssue(issue.short_id);
	const question = [...comments].reverse().find((c) => c.author !== "andyhite");
	say("", `${bold(issue.short_id)}  ${issue.title}`,
		...(question ? [dim(`${question.author}, ${question.created_at.slice(0, 16).replace("T", " ")}:`), question.body.replace(/^/gm, "  ")] : []),
		"", dim("Your reply; an empty line ends it, an empty reply cancels:"));
	replying = true;
	const abort = new AbortController();
	cancelReply = () => abort.abort();
	const lines = [];
	try {
		for (;;) {
			const line = await rl.question(lines.length ? "  " : "› ", { signal: abort.signal });
			if (!line.trim()) break;
			lines.push(line);
		}
	} catch {
		lines.length = 0;
	} finally {
		replying = false;
		cancelReply = null;
	}
	if (lines.length) {
		await must(["kata", "comment", issue.short_id, "-m", lines.join("\n")], as());
		await must(["kata", "label", "rm", issue.short_id, "needs-human"], as());
		counters.clearIssue(issue.short_id);
		say(green(`Replied on ${issue.short_id}; it's back in the queue.`));
	} else say(dim("Not sent."));
	say(...held.splice(0));
	tick();
}

function status() {
	const lines = [...running.values()].map((t) => `  ${roleTag(t.role)} ${bold(t.id)}  ${dim(`${t.state} ${mins(Date.now() - t.start)}`)}  ${t.title}`);
	const stuck = [...pending.values()].map((t) => `  ${yellow(t.state)} ${bold(t.id)}  ${dim(t.reason ?? t.appPending ?? "")}`);
	say(bold(`${running.size} of ${slots} slots busy${draining ? ", draining" : ""}`), ...lines, ...stuck,
		dim(`  app lock: ${holderNow || "free"} · clef: ${clefUrl ? "on" : "off"} · main: ${checking ? "checking" : checks.label()} · infra failures: ${counters.state.infra} · this run: ${finished.length} sessions · waiting on you: ${waiting.length}`));
}
let holderNow = "";

function finishIfDone() {
	if (draining && !initializing && !admitting && !running.size && !checking && !finalizing.size) finish();
}
function finish() {
	rl?.close();
	rl = null;
	const counts = {};
	for (const r of finished) {
		const k = r.exit === -1 ? "tab closed" : r.exit ? "failed" : r.status === "closed" ? "closed" : r.labels.includes("needs-human") ? "needs you" : r.labels.includes("needs-review") ? "to review" : r.labels.includes("needs-work") ? "needs work" : "unfinished";
		counts[k] = (counts[k] ?? 0) + 1;
	}
	say("", bold(`This run: ${finished.length} sessions`) + (finished.length ? dim(` · ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(" · ")}`) : ""),
		...finished.map((r) => `  ${new Date(r.end).toTimeString().slice(0, 5)}  ${roleTag(r.role)} ${bold(r.id)}  ${dim(r.exit === -1 ? "tab closed" : r.exit ? `exited ${r.exit}` : [r.status, ...r.labels].join(", "))}`));
	listWaiting();
	for (const r of pending.values()) say(yellow(`Left for you: ${r.id} (${r.role}) ${r.state}: ${r.reason ?? r.appPending}. Record ${join(records.dir, r.runId + ".json")}`));
	notify("The build loop stopped.");
	process.exit(pending.size ? 1 : 0);
}

// ── loop ────────────────────────────────────────────────────────────────────────────────────
async function tick() {
	if (ticking) return;
	ticking = true;
	try {
		void checkWaiting();
		void checkMain();
		for (const rec of [...running.values()].filter((r) => r.state === "finalizing")) void finalizeRun(rec);
		if (!draining) for (const rec of [...pending.values()].filter((r) => r.state === "recovery")) void finalizeRun(rec);
		await admit();
		if (!running.size && !idle && !draining) {
			idle = true;
			say(`${clock()}  ${dim("Nothing is ready.")}${waiting.length ? ` ${yellow(`${waiting.length} waiting on you`)}: press Enter.` : ""}`);
			notify("Nothing is ready: waiting on you.");
		}
		finishIfDone();
	} catch (e) {
		say(red(`${clock()}  ${e.message}`), dim("       Trying again in a minute."));
	} finally {
		ticking = false;
	}
}

// ── watching sessions ───────────────────────────────────────────────────────────────────────
// Once a minute: a locked screen, a session waiting for Andy to approve something on screen,
// and a session whose screen hasn't changed for 15 minutes (45 if clef sees a long command
// running) get an alert. Only letters count as change, so clocks and spinners don't.
async function watch() {
	if (watching) return;
	watching = true;
	try {
		holderNow = (await run(["scripts/app-lock", "holder"])).out;
		const active = [...running.values()].filter((t) => t.state === "running");
		if (!active.length) return;
		const locked = /"CGSSessionScreenIsLocked"=Yes/.test((await run(["ioreg", "-n", "Root", "-d1"])).out);
		if (locked && !watch.locked) alert("The screen is locked: sessions that walk the app can't see it. Unlock the Mac.");
		watch.locked = locked;
		for (const t of active) {
			const r = await run(["tern", "capture", t.tab, "--surfaces"]);
			if (r.code) continue;
			const screen = r.out.split("\n").slice(-60).join("\n");
			const letters = screen.replace(/[^A-Za-z]/g, "");
			const state = { "terminal screen of an AI coding agent": screen.slice(-6000) };
			if (letters !== t.screen) {
				Object.assign(t, { screen: letters, changed: Date.now() });
				const a = await clef(state, { approval: { type: "noul", instructions: "Is the agent waiting right now for a person to approve, allow or confirm something, such as taking control of the screen?" } });
				if (a?.approval?.noul >= 0.8) {
					if (t.alerted !== "approval") alert(`${t.id} (${t.title}) is waiting for you to approve something in its tab.`);
					t.alerted = "approval";
				} else t.alerted = null;
				continue;
			}
			const still = (Date.now() - t.changed) / 60_000;
			if (t.alerted || still < 15) continue;
			const a = await clef(state, { busy: { type: "noul", instructions: "Is a long-running command, such as a build, test run, download or training, still in progress?" } });
			if ((a?.busy?.noul ?? 0) >= 0.5 && still < 45) continue;
			t.alerted = "stuck";
			alert(`${t.id} (${t.title}) hasn't changed for ${Math.round(still)} min: it looks stuck.`);
		}
	} finally { watching = false; }
}

// ── shutdown ────────────────────────────────────────────────────────────────────────────────
// The first interrupt (q, Ctrl-C), SIGTERM or SIGHUP drains: nothing new starts, no hand-offs,
// running sessions finish and are finalized (bounded retries, then blocked), then it exits. A
// second q or Ctrl-C detaches: exit now; every record is already on disk for the next loop.
function drain(why) {
	if (draining) return;
	draining = true;
	say(yellow(`${why ? `${why}. ` : ""}Draining: no new sessions; exiting once ${running.size} running session${running.size === 1 ? " is" : "s are"} finalized. q or Ctrl-C again detaches and leaves them running.`));
	finishIfDone();
}
function interrupt() {
	if (cancelReply) return cancelReply();
	if (++interrupts > 1) {
		if (admitting) { // a claim may be mid-flight with no record yet: leaving now would orphan it
			interrupts = 1;
			return say(yellow("A claim is being recorded; press q or Ctrl-C again in a moment to detach."));
		}
		say(yellow(`Detaching: ${running.size} session${running.size === 1 ? "" : "s"} left running; the next loop picks them up.`));
		process.exit(0);
	}
	drain("");
}

Bun.spawn(["caffeinate", "-dims", "-w", String(process.pid)]); // the evaluator needs an awake, unlocked screen
rl = createInterface({ input: process.stdin, output: process.stdout, prompt: dim("› ") });
rl.on("SIGINT", interrupt);
rl.on("line", (line) => {
	const cmd = line.trim();
	if (!cmd || cmd === "l") return listWaiting();
	if (/^\d+$/.test(cmd)) {
		const issue = waiting[Number(cmd) - 1];
		return issue ? reply(issue).catch((e) => say(red(e.message))) : say(dim(`No issue ${cmd}; Enter lists them.`));
	}
	if (cmd === "s") return status();
	if (cmd === "q") return interrupt();
	if (cmd === "stop") return drain("stop");
	say(dim("Enter: what's waiting on you · <number>: reply · s: status · stop: drain and exit · q: same, again detaches"));
});
say(`${bold("Acme build loop")}  ${dim(`${slots} slot${slots === 1 ? "" : "s"} · Enter: what's waiting on you · <number>: reply · s: status · stop: drain and exit · q: same, again detaches`)}`);

// ── recovery of what an earlier loop left ───────────────────────────────────────────────────
// An older loop's state.json: only sessions with full identity whose tab still runs, or whose
// status file is already there, are taken over. Anything else is blocked, never cleaned up.
if (existsSync(legacyState)) {
	const old = readJson(legacyState, null);
	for (const t of Array.isArray(old) ? old : []) {
		const whole = t?.id && t.title && t.wt && t.tab && (t.role === "generator" || t.role === "evaluator") && t.start;
		const rec = { runId: `legacy-${t?.id ?? "unknown"}`, id: t?.id ?? "unknown", title: t?.title ?? "?", role: t?.role ?? "?", session: t?.id, state: whole ? "running" : "blocked", start: t?.start ?? Date.now(), wt: t?.wt, tab: t?.tab && String(t.tab), statusFile: join(statusDir, `${t?.id}.status`), done: {}, notes: [], legacy: true, reason: whole ? undefined : "an older loop's record has no complete identity" };
		if (whole && !records.load().records.some((r) => r.runId === rec.runId)) records.save(rec);
		else if (!whole) records.save(rec);
	}
	renameSync(legacyState, `${legacyState}.migrated`);
}
{
	const { records: saved, unreadable } = records.load();
	if (unreadable.length) fail(`Refusing to start: unreadable run record${unreadable.length === 1 ? "" : "s"} (can't tell which issue or process is live):\n  ${unreadable.join("\n  ")}\nLeft untouched. Check them, then fix or delete them and start again.`);
	for (const rec of saved) {
		if (rec.state === "blocked" || rec.state === "recovery") { pending.set(rec.runId, rec); continue; }
		if (rec.state === "claimed" || (rec.state === "launching" && !rec.launch?.typing)) { // never reached the shell: nothing ran
			if (rec.tab) await run(["tern", "close", rec.tab]);
			await unreserve(rec);
			continue;
		}
		running.set(rec.runId, rec);
		if (rec.state === "finalizing") { say(`${clock()}  ${blue("↻")} ${roleTag(rec.role)} ${bold(rec.id)}  ${dim("finishing its completion")}`); finalizeRun(rec); continue; }
		const code = readStatus(rec.statusFile);
		const alive = rec.tab ? await tabAlive(rec.tab) : false;
		if (rec.state === "launching" && code === null && alive !== true) { block(rec, "launch state unknown and its tab is gone"); continue; }
		if (rec.state === "launching") { rec.state = "running"; rec.notes.push("launch was interrupted: adopted its running tab"); records.save(rec); }
		say(`${clock()}  ${blue("↻")} ${roleTag(rec.role)} ${bold(rec.id)}  ${rec.title}  ${dim("picked up from the last run")}`);
		watchExit(rec);
	}
}
// Worktrees nobody here knows about are reported, never removed.
{
	const known = new Set([...running.values(), ...pending.values()].map((r) => r.id));
	for (const id of existsSync(join(root, ".worktrees")) ? readdirSync(join(root, ".worktrees")) : []) {
		if (id.startsWith(".") || known.has(id)) continue;
		say(dim(`Left alone: .worktrees/${id} (no run owns it; remove it yourself when you're done with it).`));
	}
}
await run(["git", "worktree", "prune"]);
// git's fsmonitor daemon inherits the pipe SwiftPM reads `git status` through, and Xcode's build
// then waits on it forever. This repo is small enough not to need it.
await run(["git", "config", "core.fsmonitor", "false"]);
if (await must(["git", "status", "--porcelain"])) say(yellow("The main checkout has uncommitted changes: the evaluator's merges into main will fail until it's clean."));

startClef();
setInterval(tick, 60_000);
setInterval(() => watch().catch((e) => say(red(`watching: ${e.message}`))), 60_000);
initializing = false;
finishIfDone();
tick();
