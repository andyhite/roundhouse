// The Tern host probe (roundhouse#keq5, S09): the Tern execution host (src/integrations/tern-host.ts) driving workers in
// visible tabs on a real Tern, as the loop drives them, checked on a real Tern, never on the fake SDK.
// Not a test file: it opens real Tern windows on the desktop, on a `tern daemon` of its own (config, socket, logs and
// blobs in a temp dir, every TERN_* variable of the user's dropped, so the user's Tern and its plugins are never
// touched), links this checkout (for its reopen filter, tern/host/reopen.luau, and its window half's reveal) and the
// probe package test/tern/park-probe (what only a window can do: park, focus, a pane's tab) into that daemon only, and
// prints one PASS/GAP/N/A line per case and the JSON report. Its workers are a stand-in omp (below): no model, no network.
//
//   bun test/integration/host-probe.js [--keep]      # --keep leaves the temp dir (its logs) and prints its path
//
// Every launch, presence, label, exit, close and recovery goes through makeTernHost, with the loop's launch shape
// (tabProgram: `env … ROUNDHOUSE_LAUNCH=<token> … omp --config <run>.config.yml --session-id <uuid> '/roundhouse-next …'`)
// and real commands (runCommand), from a loop env whose TERN_PANE and TERN_WINDOW_KEY name another window. Peek, steer,
// a question and its native answer use what Tern offers a host-launched worker (capture, send, a window's input).
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { faultOf, makeTernHost } from "../../src/integrations/tern-host.ts";
import { LAUNCH_VAR } from "../../src/loop/host.ts";
import { commands, runCommand } from "../../src/runtime/command.ts";

const repo = resolve(import.meta.dir, "../..");
const tmp = realpathSync(mkdtempSync("/var/tmp/roundhouse-host-probe-"));
const bin = join(tmp, "bin"), sessionsDir = join(tmp, "sessions"), runsDir = join(tmp, "runs");
for (const d of [bin, sessionsDir, runsDir]) mkdirSync(d);
// The stand-in omp: named by --session-id, or by the transcript Tern restores it from (--resume/--restore <file>). It
// reports that transcript as omp does (the omp_session_file user variable), logs each start (`<name> <pid> <args>`) to
// starts.log, prints a ready line, appends each line typed or sent to it to the transcript, with --ask raises a question
// (OSC 9) a second in, and runs until stop-<name> appears, then exits with the status written in it.
const omp = join(bin, "omp");
writeFileSync(omp, `#!/bin/bash
name=; prev=; ask=
for a in "$@"; do
	[ "$prev" = --session-id ] && name=$a
	{ [ "$prev" = --restore ] || [ "$prev" = --resume ]; } && name=$(basename "$a" .jsonl)
	[ "$a" = --ask ] && ask=1
	prev=$a
done
file=${sessionsDir}/$name.jsonl
touch "$file"
echo "$name $$ $*" >> ${tmp}/starts.log
printf '\\033]1337;SetUserVar=omp_session_file=%s\\007' "$(printf %s "$file" | base64)"
echo "omp stand-in $name ready"
[ -n "$ask" ] && { sleep 1; printf '\\033]9;%s asks: pick one\\007' "$name"; }
while [ ! -e ${tmp}/stop-$name ]; do
	if read -r -t 1 line; then printf '{"type":"user","text":"%s"}\\n' "$line" >> "$file"; echo "got: $line"; fi
done
exit "$(cat ${tmp}/stop-$name)"
`);
chmodSync(omp, 0o755);
const starts = (name) => (existsSync(join(tmp, "starts.log")) ? readFileSync(join(tmp, "starts.log"), "utf8").split("\n") : [])
	.map((l) => l.match(/^(\S+) (\d+) ?(.*)$/)).filter((m) => m && m[1] === name).map((m) => m[3]);
const transcript = (uuid) => { const f = join(sessionsDir, `${uuid}.jsonl`); return existsSync(f) ? readFileSync(f, "utf8") : ""; };

const env = {
	...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("TERN_"))),
	TERN_CONFIG_DIR: join(tmp, "config"), TERN_DAEMON_SOCKET: join(tmp, "daemon.sock"), TERN_BLOB_DIR: join(tmp, "blobs"), STENCIL_LOG_DIR: join(tmp, "logs"),
	PARK_PROBE_OMP: omp, PARK_PROBE_REOPEN: "off",
};
// The loop's own env: started from a pane of another window (TERN_PANE 999, key 9), which no host call may follow.
const loopEnv = { ...env, TERN_PANE: "999", TERN_WINDOW_KEY: "9" };
const sleep = (ms) => Bun.sleepSync(ms);
const until = async (f, ms = 10_000) => { for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(100)) if (await f()) return true; return !!(await f()); };
// The probe's own tern calls (inspect, capture, send, the window's control), on the first window's sessions.
function tern(...args) {
	const r = Bun.spawnSync(["tern", ...args], { cwd: tmp, env, stdout: "pipe", stderr: "pipe", timeout: 30_000 });
	return { code: r.exitCode ?? -1, out: r.stdout.toString().trim(), err: r.stderr.toString().trim() || (r.exitCode == null ? "timed out after 30 s" : "") };
}
const inspect = () => { try { return JSON.parse(tern("inspect", "--json").out); } catch { return null; } };
const tabOf = (t, block) => t?.sessions?.find((s) => s.tabs.some((tab) => tab.blocks.some((b) => String(b.id) === String(block))))?.name ?? null;
const parkedIn = (t, block) => (t?.detached ?? []).some((b) => String(b.id) === String(block));
const results = [];
// ok: true PASS, false GAP (the host or Tern did something else), null N/A (a window never answered: nothing proven).
function record(name, ok, observed) {
	results.push({ case: name, ok, observed });
	console.log(`${ok === null ? "N/A " : ok ? "PASS" : "GAP "}  ${name}: ${typeof observed === "string" ? observed : JSON.stringify(observed)}`);
}

// One window on the temp daemon (park-probe.js's): its control endpoint and the probe package's request folder.
function openWindow(name, extra = []) {
	const dir = join(tmp, name), sock = join(tmp, `${name}.sock`);
	mkdirSync(dir, { recursive: true });
	const proc = Bun.spawn(["tern", "--control", sock, ...extra, tmp], { cwd: tmp, env: { ...env, PARK_PROBE_DIR: dir }, stdout: "ignore", stderr: "ignore" });
	let n = 0, key;
	for (let i = 0; i < 100 && tern("ctl", "--control", sock, "state").code; i++) sleep(100);
	const ctl = (...args) => tern("ctl", "--control", sock, ...args);
	// A window that isn't the key window runs its half's timers seconds apart: each poll makes it key again.
	const nudge = () => ctl("window-focus", "on");
	function probe(op, more = {}, ms = 15_000) {
		const req = { n: ++n, op, ...(key !== undefined && { key }), ...more }, answer = join(dir, `answer-${req.n}.json`);
		writeFileSync(join(dir, "request.tmp"), JSON.stringify(req));
		renameSync(join(dir, "request.tmp"), join(dir, "request.json"));
		for (const end = Date.now() + ms; Date.now() < end; sleep(100)) { nudge(); if (existsSync(answer)) return JSON.parse(readFileSync(answer, "utf8")); }
		return null;
	}
	return { ctl, probe, nudge, setKey: (k) => { key = k; }, quit: () => { ctl("quit"); proc.kill(); } };
}

// A loop's Tern host on window key window, with real commands; broke and alerts kept for the report.
const { must } = commands((cmd, o) => runCommand(cmd, { cwd: tmp, env: loopEnv, ...o }));
const run = (cmd, o) => runCommand(cmd, { cwd: tmp, env: loopEnv, ...o });
const broke = [], alerts = [];
function makeHost(window = "") {
	const cleanups = [];
	const host = makeTernHost({ session: "loop", window, platform: process.platform, tool: repo, root: tmp, env: loopEnv, run, must,
		spawn: (argv, o) => Bun.spawn(argv, o), time: { sleep: (ms) => Bun.sleep(ms) }, ms: (n) => n, after: (fn, ms) => setTimeout(fn, ms),
		gone: () => false, alert: (t) => alerts.push(t), broke: (w) => broke.push(w), cleanups });
	return Object.assign(host, { stop: () => { for (const c of cleanups) c(); } });
}
// An attempt as the loop makes one: its worktree, overlay, omp session and launch token, and the omp harness's argv.
function attempt(name, { ask = false, cwd } = {}) {
	const wt = cwd ?? join(tmp, `wt-${name}`), config = join(runsDir, `${name}.config.yml`), uuid = crypto.randomUUID(), token = crypto.randomUUID();
	mkdirSync(wt, { recursive: true });
	writeFileSync(config, "");
	return {
		name, wt, uuid, token, identity: { token, marks: [config, uuid] },
		launch: { cwd: wt, id: name, invocation: { argv: ["omp", "--config", config, "--session-id", uuid, ...(ask ? ["--ask"] : []), `/roundhouse-next generator ${name}`],
			vars: { PATH: `${bin}:${process.env.PATH}`, ROUNDHOUSE_SESSION: name, [LAUNCH_VAR]: token }, envFile: "" } },
	};
}
const stop = (a, status) => writeFileSync(join(tmp, `stop-${a.uuid}`), String(status));
const caught = async (p) => { try { return { value: await p }; } catch (e) { return { error: e.message, notReady: !!e.notReady, unknown: !!e.unknown }; } };

let daemon, w1, host;
const startDaemon = () => { daemon = Bun.spawn(["tern", "daemon", "--socket", env.TERN_DAEMON_SOCKET], { cwd: tmp, env, stdout: "ignore", stderr: "ignore" }); for (let i = 0; i < 100 && tern("inspect").code; i++) sleep(100); };
try {
	startDaemon();
	if (tern("plugin", "dir").out !== join(env.TERN_CONFIG_DIR, "plugins")) throw new Error("tern is not on the temp daemon");
	const exe = realpathSync(Bun.which("tern"));
	record("tern version", true, { version: tern("--version").out, exe, sha256: new Bun.CryptoHasher("sha256").update(readFileSync(exe)).digest("hex") });
	for (const p of [repo, join(repo, "test/tern/park-probe")]) if (tern("plugin", "link", p).code) throw new Error(`couldn't link ${p}`);
	w1 = openWindow("win1");
	w1.setKey("");
	host = makeHost();
	await host.start();

	// Launch: a visible tab in the loop's session, on the host's window however the loop's env names another.
	const a1 = attempt("a1", { ask: true });
	const tab = await host.launch(a1.launch);
	await until(() => starts(a1.uuid).length === 1);
	const t1 = inspect();
	record("launch: a visible tab in session loop, by the launch token", tabOf(t1, tab) === "loop" && starts(a1.uuid).length === 1 && (await host.presence(tab, a1.identity)) === "there" && (await host.carrying(a1.token)).join() === tab,
		{ tab, session: tabOf(t1, tab), instance: host.instance, args: starts(a1.uuid)[0] });
	record("label: the tab named", (await host.label(tab, "a1 · generator")) === null, inspect()?.sessions?.find((s) => s.name === "loop")?.tabs?.find((t) => t.blocks.some((b) => String(b.id) === tab))?.name ?? null);
	// Peek and transcript.
	await until(() => tern("capture", tab).out.includes("ready"));
	record("peek: the worker's screen (tern capture)", tern("capture", tab).out.includes(`omp stand-in ${a1.uuid} ready`), tern("capture", tab).out.split("\n").filter(Boolean).slice(-3));
	const pane = inspect()?.panes?.find((p) => String(p.pane) === tab);
	record("transcript: Tern names the worker's omp session file", pane?.omp_session_file === join(sessionsDir, `${a1.uuid}.jsonl`), { omp_session_file: pane?.omp_session_file ?? null });
	// A question, a steer and the native answer. What only a window does needs one that draws: a locked screen or a
	// window on no display never takes in the daemon's sessions, and those cases prove nothing (N/A).
	const sees = await until(() => w1.probe("sessions", {}, 3000)?.result?.some?.((s) => s.name === "loop"), 15_000);
	const windowCase = (ok) => (sees ? ok : null);
	const unseen = "the window shows none of the daemon's sessions (it doesn't draw: a locked screen?)";
	const inbox = (p) => JSON.parse(w1.ctl("state").out || "{}").inbox?.entries?.filter((e) => String(e.pane) === p) ?? null;
	const asked = sees && await until(() => { w1.nudge(); return inbox(tab)?.some((e) => e.kind === "waiting"); });
	record("question: the worker's question reaches the window's inbox", windowCase(asked), sees ? inbox(tab) : unseen);
	const sent = [tern("send", tab, "text", "steer-1"), tern("send", tab, "keys", "Enter")];
	record("steer: a line sent to the worker reaches its transcript", await until(() => transcript(a1.uuid).includes("steer-1")), sent.map((r) => (r.code ? r.err : "ok")));
	const focus = w1.probe("focus", { pane: Number(tab) });
	const typed = [w1.ctl("window-focus", "on"), w1.ctl("run", "answer-1")];
	const answeredNatively = await until(() => transcript(a1.uuid).includes("answer-1"));
	record("answer: typed natively in the window, it reaches the worker", windowCase(focus ? answeredNatively : null), sees ? { focus: focus?.ok ?? null, typed: typed.map((r) => (r.code ? r.err : "ok")), inboxAfter: inbox(tab) } : unseen);

	// Manual parking: the worker parked by hand is still the attempt's, followed, steered and revealed by a window.
	const parked = w1.probe("park", { pane: Number(tab) })?.result?.[0] === true;
	const t2 = inspect(), fresh = makeHost();
	await fresh.start();
	record("manual park: the parked worker is still its attempt's (a fresh host's view and presence)", windowCase(parked && parkedIn(t2, tab) && fresh.view().block(tab)?.session === null && (await fresh.presence(tab, a1.identity)) === "there"),
		sees ? { park: parked, detached: parkedIn(t2, tab), viewSession: fresh.view().block(tab)?.session, presence: await fresh.presence(tab, a1.identity) } : unseen);
	tern("send", tab, "text", "steer-2"); tern("send", tab, "keys", "Enter");
	record("manual park: steering a parked worker", parked ? await until(() => transcript(a1.uuid).includes("steer-2")) : null, parked ? "tern send" : "nothing was parked");
	const cliReveal = tern("focus", tab);
	record("reveal from the CLI is unavailable for a parked worker (explicit refusal)", parked ? cliReveal.code !== 0 : null, cliReveal.err || "ok");
	fresh.stop();

	// Window disconnect: the user closes the window. The worker runs on; the first window's sessions take launches.
	w1.quit(); w1 = null;
	await until(() => host.view().windows("") === 0);
	const b1 = attempt("b1");
	const bTab = await caught(host.launch(b1.launch));
	await until(() => starts(b1.uuid).length === 1);
	record("missing window (first window's key): the host sees none, the worker runs on, a launch still makes a tab", host.view().windows("") === 0 && typeof bTab.value === "string" && (await host.presence(tab, a1.identity)) === "there",
		{ windows: host.view().windows(""), launch: bTab, parkedStillThere: await host.presence(tab, a1.identity) });
	// Another window's key with no window: the host waits for it, and tern made nothing.
	const h9 = makeHost("9");
	await h9.start();
	const c9 = attempt("c9");
	const w9 = await caught(h9.launch(c9.launch));
	record("missing window (another key): launch waits for that window, nothing made", w9.notReady && faultOf(w9.error ?? "") === "window" && starts(c9.uuid).length === 0 && h9.waiting.what === "Tern window 9",
		{ launch: w9, waiting: h9.waiting, starts: starts(c9.uuid).length, ready: h9.ready() });
	h9.stop();
	// A window-assisted reveal: a window opened on roundhouse://focus/<pane> (the link Show tab opens), whose roundhouse
	// window half deals the parked worker into a tab of its own session.
	w1 = openWindow("win1b", ["--open-url", `roundhouse://focus/${tab}`]);
	w1.setKey("");
	const revealed = parked && await until(() => { w1.nudge(); return tabOf(inspect(), tab) === "loop"; }, 15_000);
	record("window-assisted reveal: the parked worker, opened from its roundhouse://focus link, is back in a tab of the loop's session", parked ? revealed : null,
		parked ? { session: tabOf(inspect(), tab), detached: parkedIn(inspect(), tab) } : "nothing was parked to reveal");

	// Never another attempt's process at the same worktree.
	const c2 = attempt("c2", { cwd: b1.wt });
	record("a different attempt in the same directory is never adopted", (await host.carrying(c2.token)).length === 0 && (await host.at([b1.wt])).includes(bTab.value) && (await host.presence(bTab.value, c2.identity)) === "other",
		{ carrying: await host.carrying(c2.token), at: await host.at([b1.wt]), presence: await host.presence(bTab.value, c2.identity) });

	// Exit and a dead pane.
	stop(a1, 5);
	record("exit: the worker's status", (await host.exit({ tab })) === 5, "tern wait");
	await host.close(bTab.value);
	const deadWait = tern("wait", bTab.value, "--until", "exit", "--json");
	const closeAgain = await caught(host.close(bTab.value));
	record("dead pane: gone, exit -1, closing again is done", (await host.presence(bTab.value, b1.identity)) === "gone" && (await host.exit({ tab: bTab.value })) === -1 && !closeAgain.error && faultOf(deadWait.err) === "pane",
		{ wait: deadWait.err, closeAgain });

	// Restart: a running worker, its daemon stopped and started again. Tern reopens it through roundhouse's reopen filter,
	// with no prompt and no --session-id; a fresh loop's host finds it by its token and waits on its real exit.
	const r1 = attempt("r1");
	const rTab = await host.launch(r1.launch);
	await until(() => starts(r1.uuid).length === 1);
	const brokeBefore = broke.length;
	w1.quit(); w1 = null;
	tern("daemon", "stop", "--socket", env.TERN_DAEMON_SOCKET);
	daemon.kill(); await daemon.exited;
	// Unavailable daemon: the host says so, and makes nothing.
	const d1 = attempt("d1");
	const down = await caught(host.launch(d1.launch));
	record("unavailable daemon: launch waits for Tern, nothing made; presence unknown, not gone", down.notReady && faultOf(down.error ?? "") === "daemon" && host.waiting.what === "Tern" && (await host.presence(rTab, r1.identity)) === "unknown" && starts(d1.uuid).length === 0,
		{ launch: down, waiting: host.waiting, presence: await host.presence(rTab, r1.identity), ready: host.ready() });
	startDaemon();
	const restored = await until(() => starts(r1.uuid).length >= 2, 20_000);
	await Bun.sleep(1500); // a third start, were one coming
	const args = starts(r1.uuid)[1] ?? "";
	record("restart without prompt replay: Tern reopens the worker once, resumed, with no prompt or --session-id", restored && starts(r1.uuid).length === 2 && /--(resume|restore) \S+\.jsonl/.test(args) && !args.includes("/roundhouse-next") && !args.includes("--session-id"),
		{ starts: starts(r1.uuid) });
	record("disconnect: the host's event stream ended with the daemon and follows Tern again", (await until(() => host.view().known(), 70_000)) && broke.length > brokeBefore && host.ready() === true, { broke: broke.slice(brokeBefore) });
	const next = makeHost();
	await next.start();
	const found = await next.carrying(r1.token);
	const nextPresence = await next.presence(rTab, r1.identity);
	const exited = next.exit({ tab: rTab });
	stop(r1, 3);
	record("restart: a fresh loop's host adopts the restored worker by its token, and its exit is the real one", found.join() === rTab && nextPresence === "there" && (await exited) === 3 && starts(r1.uuid).length === 2,
		{ carrying: found, presence: nextPresence, status: await exited, starts: starts(r1.uuid).length });
	next.stop();
	record("no alerts from the host", alerts.length === 0, alerts);
} catch (e) {
	record("probe", false, e.stack ?? String(e));
} finally {
	host?.stop(); w1?.quit();
	tern("daemon", "stop", "--socket", env.TERN_DAEMON_SOCKET);
	daemon?.kill();
	console.log(JSON.stringify({ tern: tern("--version").out, results }, null, 2));
	if (process.argv.includes("--keep")) console.log(`kept ${tmp}`);
	else rmSync(tmp, { recursive: true, force: true });
	process.exit(results.every((r) => r.ok !== false) ? 0 : 1);
}
