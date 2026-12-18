// The parked-worker lifecycle probe (roundhouse#mq3e, roundhouse#1csg, roundhouse#g0rq): whether Tern can launch, signal,
// reveal, steer, re-park and recover a managed worker kept in a session's parked deck, driven from outside a window as
// the loop drives it, checked on a real Tern, never on the fake SDK.
// Not a test file: it opens real Tern windows on the desktop, on a `tern daemon` of its own (config, socket, logs and
// blobs in a temp dir, every TERN_* variable of the user's dropped, so the user's Tern and its plugins are never
// touched), and prints one line per primitive (what it tried, what Tern did) and the JSON report to stdout. It starts
// no real omp: its workers are a stand-in (below). Run it by hand:
//
//   bun test/integration/park-probe.js [--keep]      # --keep leaves the temp dir (its logs) and prints its path
//
// What only a window can do (park, unpark, move a parked pane to a tab, the session's parked panes, its agents) goes
// through the probe package test/tern/park-probe, linked into the temp daemon; the loop's side (launch, wait, close,
// capture, inspect) is the `tern` CLI, as src/loop/tabs.ts and src/integrations/tern-view.ts use it, and its recovery
// after a restart is theirs, run here on the temp daemon.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { makeTernView } from "../../src/integrations/tern-view.ts";
import { makeTabs } from "../../src/loop/tabs.ts";

const repo = resolve(import.meta.dir, "../..");
const tmp = realpathSync(mkdtempSync("/var/tmp/roundhouse-park-probe-"));
// The worker fixture: a stand-in omp that costs nothing (no model, no network, no ~/.omp). It reports a session file
// the way omp does, with the `omp_session_file` user variable (OSC 1337 SetUserVar), so Tern takes it for an omp
// chat it can restore; logs each start (`<name> <pid> <args>`) to starts.log; appends each line typed or sent to it to
// its session file (its transcript) and echoes it; with --ask raises a question (OSC 9) a second in; and runs until
// stop-<name> appears, then exits with the status written in it. --name names it, else --session-id (as the loop
// starts omp); a restored one (`--restore|--resume <file>`) is named by its file.
const fakeOmp = join(tmp, "bin", "omp");
mkdirSync(join(tmp, "bin")); mkdirSync(join(tmp, "sessions"));
writeFileSync(fakeOmp, `#!/bin/bash
name=; prev=; ask=
for a in "$@"; do
	[ "$prev" = --name ] && name=$a
	[ "$prev" = --session-id ] && [ -z "$name" ] && name=$a
	{ [ "$prev" = --restore ] || [ "$prev" = --resume ]; } && name=$(basename "$a" .jsonl)
	[ "$a" = --ask ] && ask=1
	prev=$a
done
file=${tmp}/sessions/$name.jsonl
touch "$file"
echo "$name $$ $*" >> ${tmp}/starts.log
printf '\\033]1337;SetUserVar=omp_session_file=%s\\007' "$(printf %s "$file" | base64)"
[ -n "$ask" ] && { sleep 1; printf '\\033]9;%s asks: pick one\\007' "$name"; }
while [ ! -e ${tmp}/stop-$name ]; do
	if read -r -t 1 line; then printf '{"type":"user","text":"%s"}\\n' "$line" >> "$file"; echo "got: $line"; fi
done
exit "$(cat ${tmp}/stop-$name)"
`);
chmodSync(fakeOmp, 0o755);
const startsOf = (name) => (existsSync(join(tmp, "starts.log")) ? readFileSync(join(tmp, "starts.log"), "utf8").split("\n") : [])
	.map((l) => l.match(/^(\S+) (\d+) ?(.*)$/)).filter((m) => m && m[1] === name).map((m) => ({ pid: Number(m[2]), args: m[3] }));
// A file the probe package's host half writes under its plugin data, one JSON value per line.
const readJsonl = (name) => [...new Bun.Glob(`**/${name}`).scanSync({ cwd: tmp, absolute: true, dot: true })]
	.flatMap((f) => readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)));
const env = {
	...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("TERN_"))),
	TERN_CONFIG_DIR: join(tmp, "config"), TERN_DAEMON_SOCKET: join(tmp, "daemon.sock"), TERN_BLOB_DIR: join(tmp, "blobs"), STENCIL_LOG_DIR: join(tmp, "logs"),
	PARK_PROBE_OMP: fakeOmp,
};
const sleep = (ms) => Bun.sleepSync(ms);
// Each call is bounded: a window that isn't drawing (occluded, a locked screen) can hold a `tern ctl` call indefinitely.
function tern(...args) {
	const r = Bun.spawnSync(["tern", ...args], { cwd: tmp, env, stdout: "pipe", stderr: "pipe", timeout: 30_000 });
	return { code: r.exitCode ?? -1, out: r.stdout.toString().trim(), err: r.stderr.toString().trim() || (r.exitCode == null ? "timed out after 30 s" : "") };
}
const json = (...args) => { const r = tern(...args); try { return JSON.parse(r.out); } catch { return null; } };
const inspect = () => json("inspect", "--json");
const launch = (session, script) => json("new", "tab", session, "--keep-open", "--json", "--", "sh", "-c", script)?.block;
const results = [];
// ok: true PASS, false GAP (Tern did something else), null N/A (the window half never answered: nothing proven).
function record(primitive, ok, observed) {
	results.push({ primitive, ok, observed });
	console.log(`${ok === null ? "N/A " : ok ? "PASS" : "GAP "}  ${primitive}: ${typeof observed === "string" ? observed : JSON.stringify(observed)}`);
}

// One window on the temp daemon, with its control endpoint and the probe's request folder.
function openWindow(name) {
	const dir = join(tmp, name), sock = join(tmp, `${name}.sock`);
	mkdirSync(dir, { recursive: true });
	const proc = Bun.spawn(["tern", "--control", sock, tmp], { cwd: tmp, env: { ...env, PARK_PROBE_DIR: dir }, stdout: "ignore", stderr: "ignore" });
	let n = 0, key; // key: the window key requests name once set (setKey), so only that window answers
	for (let i = 0; i < 100 && tern("ctl", "--control", sock, "state").code; i++) sleep(100);
	const ctl = (...args) => tern("ctl", "--control", sock, ...args);
	// A frame: the window half's timers run only while its window draws (see "window timers" below).
	let h = 700;
	const nudge = () => ctl("resize", "1000", String((h = h === 700 ? 701 : 700)));
	// The probe's answer to one request, or null when none came within ms: nudged, a frame each 100 ms. A window
	// that's occluded or on another Space can take many seconds to tick, so the wait is long.
	function probe(op, extra = {}, { draw = true, ms = 15000 } = {}) {
		const req = { n: ++n, op, ...(key !== undefined && { key }), ...extra }, answer = join(dir, `answer-${req.n}.json`);
		writeFileSync(join(dir, "request.tmp"), JSON.stringify(req));
		renameSync(join(dir, "request.tmp"), join(dir, "request.json"));
		for (const end = Date.now() + ms; Date.now() < end;) {
			if (draw) nudge();
			if (existsSync(answer)) return JSON.parse(readFileSync(answer, "utf8"));
			sleep(100);
		}
		return null;
	}
	return { proc, ctl, probe, nudge, setKey: (k) => { key = k; }, quit: () => { ctl("quit"); proc.kill(); } };
}

const layoutOf = (w, name) => w.probe("layouts")?.result?.find((s) => s.name === name)?.tabs ?? null;
const deckCards = (w) => (JSON.parse(w.ctl("state").out || "{}").park?.cards ?? []).map((c) => c.pane);
const parked = (w) => { const r = w.probe("panes")?.result; return r ? r.filter((p) => p.parked).map((p) => p.pane) : null; };
const answered = (...xs) => xs.every((x) => x != null && x !== "null"); // a window step that got no answer proves nothing

let w1, w2, daemon;
try {
	daemon = Bun.spawn(["tern", "daemon", "--socket", env.TERN_DAEMON_SOCKET], { cwd: tmp, env, stdout: "ignore", stderr: "ignore" });
	for (let i = 0; i < 100 && !existsSync(env.TERN_DAEMON_SOCKET); i++) sleep(100);
	if (tern("plugin", "dir").out !== join(env.TERN_CONFIG_DIR, "plugins")) throw new Error("tern is not on the temp daemon");
	const exe = realpathSync(Bun.which("tern"));
	record("tern version", true, { version: tern("--version").out, exe, sha256: new Bun.CryptoHasher("sha256").update(readFileSync(exe)).digest("hex") });
	if (tern("plugin", "link", join(repo, "test/tern/park-probe")).code) throw new Error("couldn't link the probe package");

	w1 = openWindow("win1");
	// The user's Dojo: a session of its own with a split, shown in window 1.
	const dojoLeft = json("new", "session", "dojo", "--json", "--", "sh", "-c", "sleep 3600")?.block;
	json("split", String(dojoLeft), "right", "--json", "--", "sh", "-c", "sleep 3600");
	w1.probe("switch", { session: "dojo" });
	const dojo = JSON.stringify(layoutOf(w1, "dojo"));

	// Launch: the CLI and the host have no parked launch; `tern new` makes a tab, which only a window can park.
	const help = tern("new", "--help").out;
	record("launch parked from the CLI", /park/i.test(help), "`tern new` takes [--cwd] [--keep-open] [--end-on-success]: no parked launch; the host SDK has no layout API");
	const beforeSession = w1.probe("current")?.result?.name;
	json("new", "session", "loop", "--keep-open", "--json", "--", "sh", "-c", "sleep 3600");
	const afterSession = w1.probe("current")?.result?.name;
	w1.probe("switch", { session: "dojo" });
	const live = launch("loop", "sleep 3600");
	const afterTab = w1.probe("current")?.result?.name;
	record("a CLI launch leaves the shown session", answered(beforeSession, afterSession, afterTab) ? afterSession === beforeSession && afterTab === "dojo" : null, `showing ${beforeSession}: after \`tern new session loop\` the window shows ${afterSession}; showing dojo: after \`tern new tab loop\` it shows ${afterTab}`);
	w1.probe("switch", { session: "dojo" });
	const tabBefore = inspect().sessions.find((s) => s.name === "loop").tabs.some((t) => t.blocks.some((b) => b.id === live));
	const parkLive = w1.probe("park", { pane: live });
	record("park a launched worker from the window half", parkLive ? parkLive.result?.[0] === true : null, !parkLive ? "the window didn't answer" : tabBefore ? "the tab existed first (a flash in the loop's session), then parked" : "no tab seen");

	// Window timers: a request the window half isn't drawn for.
	const idle = w1.probe("current", {}, { draw: false, ms: 3000 });
	record("window half acts without a frame", idle !== null, idle ? "answered within 3 s undrawn" : "no answer in 3 s until the window drew a frame: a window-side parker stalls while its window is idle or occluded");
	w1.nudge(); sleep(300);

	// What the loop's CLI sees of a parked worker.
	const t = inspect();
	const inTabs = t.sessions.some((s) => s.tabs.some((tab) => tab.blocks.some((b) => b.id === live)));
	const detached = (t.detached ?? []).some((b) => b.id === live);
	record("CLI keeps a parked worker's session", inTabs, `in a session's tabs: ${inTabs}; in inspect's "detached" (no session named): ${detached}`);
	sleep(1000); // a host tick
	const hostFile = [...new Bun.Glob("**/host-panes.json").scanSync({ cwd: tmp, absolute: true, dot: true })][0];
	const hostPanes = hostFile ? JSON.parse(readFileSync(hostFile, "utf8")) : null;
	record("the host's pane list keeps a parked worker", !!hostPanes?.includes(live), hostPanes ? `tern.pane.list: ${JSON.stringify(hostPanes)}` : "the host half wrote nothing");

	// Discovery and a live question while parked.
	const asker = launch("loop", "sleep 2; printf '\\033]9;worker asks: pick one\\007'; sleep 3600");
	w1.probe("park", { pane: asker });
	sleep(3000);
	const agents = w1.probe("agents")?.result, agent = agents?.find((a) => a.pane === asker);
	record("agent discovery while parked", agents ? agent?.parked === true : null, agent ?? (agents ? "not listed" : "the window didn't answer"));
	const inbox = JSON.parse(w1.ctl("state").out || "{}").inbox?.entries?.find((e) => e.pane === asker);
	record("a parked worker's question reaches the inbox", inbox?.kind === "waiting", inbox ?? "no inbox entry");

	// Exit while parked: success, failure, its diagnostics, and cleanup.
	const ok0 = launch("loop", "sleep 2; exit 0"), fail = launch("loop", "sleep 2; echo diag-line; exit 7");
	w1.probe("park", { pane: ok0 }); w1.probe("park", { pane: fail });
	const s0 = json("wait", String(ok0), "--until", "exit", "--json")?.status, s7 = json("wait", String(fail), "--until", "exit", "--json")?.status;
	record("exit status of a parked worker (tern wait)", s0 === 0 && s7 === 7, { success: s0, failure: s7 });
	record("diagnostics of a parked failed worker (tern capture)", tern("capture", String(fail)).out.includes("diag-line"), "capture reads its screen");
	const failInbox = JSON.parse(w1.ctl("state").out || "{}").inbox?.entries?.some((e) => e.pane === fail && e.kind === "exited");
	record("a parked worker's failure in the inbox", !!failInbox, failInbox ? "listed" : "no exited entry for a parked pane (a tab's failure gets one)");
	tern("close", String(ok0));
	w1.nudge(); sleep(300);
	const ghost = parked(w1)?.includes(ok0) ?? null;
	record("CLI close of a parked worker reaches the window", ghost === null ? null : !ghost, ghost === null ? "the window didn't answer" : ghost ? "closed in the daemon, still listed parked in the window" : "gone");

	// Reveal and re-park against the Dojo arrangement.
	const cliFocus = tern("focus", String(live)), cliMove = tern("move", String(live), "new-tab");
	record("reveal from the CLI", !cliFocus.code || !cliMove.code, `focus: ${cliFocus.err || "ok"}; move new-tab: ${cliMove.err || "ok"}`);
	w1.probe("switch", { session: "dojo" });
	w1.probe("unpark", { pane: live });
	const dealt = JSON.stringify(layoutOf(w1, "dojo"));
	w1.probe("park", { pane: live });
	const back = JSON.stringify(layoutOf(w1, "dojo"));
	const inDojoDeck = deckCards(w1).includes(live); // the shown session's deck: the Dojo's
	record("unpark/re-park leaves the Dojo as it was", answered(dojo, dealt, back) ? dealt === dojo && back === dojo && !inDojoDeck : null,
		`unpark dealt it into the shown Dojo tab: ${dealt !== dojo}; after re-park the Dojo tree and focus match: ${back === dojo}; re-parked into the Dojo's deck, not the loop's: ${inDojoDeck}`);
	const other = launch("loop", "sleep 3600");
	w1.probe("park", { pane: other });
	const dojoBefore = JSON.stringify(layoutOf(w1, "dojo"));
	const moved = w1.probe("move_to_new_tab", { pane: other })?.result;
	const shown = w1.probe("current")?.result?.name;
	const dojoAfter = JSON.stringify(layoutOf(w1, "dojo"));
	w1.probe("park", { pane: other });
	const stays = w1.probe("current")?.result?.name;
	record("reveal into a tab of its own session (move_to_new_tab), re-park", answered(moved, dojoBefore, dojoAfter) ? Array.isArray(moved) && moved[0] != null && dojoAfter === dojoBefore : null,
		`revealed in a new tab of session ${shown}; Dojo unchanged: ${dojoAfter === dojoBefore}; after re-park the window stays on ${stays}`);
	w1.probe("switch", { session: "dojo" });

	// A second window: its own sessions.
	w2 = openWindow("win2");
	const seen = w2.probe("switch", { session: "loop" });
	const w2parked = parked(w2);
	record("a second window reveals the loop's parked worker", seen ? seen.ok === true && !!w2parked?.includes(other) : null, seen?.ok ? `parked panes it sees: ${JSON.stringify(w2parked)}` : `switch to loop: ${seen?.err?.split("\n")[0] ?? "no answer"}`);
	w2.quit(); w2 = null;

	// S03 (roundhouse#g0rq): parked execution driven from outside a window. Each worker is launched as the loop launches
	// one (src/loop/runs.ts launch): `tern new` from a process with no TERN_PANE or TERN_WINDOW_KEY, in the attempt's
	// worktree, running `env … omp --config <attempt>.config.yml --session-id <uuid> <prompt>`. Every transition is
	// then tied back to one attempt and one omp session from what the CLI alone shows (identify), never a window.
	const runsDir = join(tmp, "runs"); mkdirSync(runsDir);
	const sessionOf = new Map(); // attempt → the omp session id it was launched with
	const workerArgv = (attempt, extra = []) => {
		const wt = join(tmp, `wt-${attempt}`); mkdirSync(wt, { recursive: true });
		const uuid = crypto.randomUUID(); sessionOf.set(attempt, uuid);
		return ["new", "tab", "loop", "--cwd", wt, "--keep-open", "--json", "--", "env", `ROUNDHOUSE_SESSION=${attempt}`, fakeOmp,
			"--config", join(runsDir, `${attempt}.config.yml`), "--session-id", uuid, ...extra, `/roundhouse-next generator ${attempt}`];
	};
	const launchWorker = (attempt, extra) => json(...workerArgv(attempt, extra))?.block;
	// Every block inspect lists, in a tab (with its session) or parked (`detached`, no session).
	const allBlocks = (t) => [
		...(t?.sessions ?? []).flatMap((s) => s.tabs.flatMap((tab) => tab.blocks.map((b) => ({ ...b, session: s.name, parked: false })))),
		...(t?.detached ?? []).map((b) => ({ ...b, session: null, parked: true })),
	];
	// Which attempt and omp session a block runs: its overlay's name, and the id it started with or the transcript
	// Tern restored it from.
	const identify = (b) => {
		const a = [b.program, ...(b.args ?? [])].join(" ");
		return { attempt: a.match(/\/([\w-]+)\.config\.yml/)?.[1] ?? null, omp: a.match(/--session-id (\S+)/)?.[1] ?? a.match(/sessions\/([\w-]+)\.jsonl/)?.[1] ?? null };
	};
	const timeline = [];
	function transition(name, block, attempt) {
		const found = allBlocks(inspect()).filter((b) => b.id === block);
		const seen = found.length === 1 ? identify(found[0]) : null;
		timeline.push({ transition: name, block, attempt, omp: sessionOf.get(attempt), seen, where: found.length ? (found[0].parked ? "parked" : `tab of ${found[0].session}`) : "gone",
			ok: found.length === 1 && seen.attempt === attempt && seen.omp === sessionOf.get(attempt) });
	}
	const transcript = (attempt) => { const f = join(tmp, "sessions", `${sessionOf.get(attempt)}.jsonl`); return existsSync(f) ? readFileSync(f, "utf8") : ""; };
	const inboxOf = (w, pane) => JSON.parse(w.ctl("state").out || "{}").inbox?.entries?.filter((e) => e.pane === pane) ?? null;
	const until = (f, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; sleep(100)) if (f()) return true; return !!f(); };
	// What the daemon tells about each block, kept for the report: the loop's view follows the same stream.
	const eventsFile = join(tmp, "events.jsonl");
	const events = Bun.spawn(["tern", "events"], { cwd: tmp, env, stdout: Bun.file(eventsFile), stderr: "ignore" });

	const a1 = launchWorker("a1", ["--ask"]);
	until(() => startsOf(sessionOf.get("a1")).length > 0);
	transition("created (a tab: no parked launch)", a1, "a1");
	const parkA1 = w1.probe("park", { pane: a1 });
	transition("parked by the window half", a1, "a1");
	record("S03 park a daemon-launched worker", parkA1 ? parkA1.result?.[0] === true : null, parkA1?.result ?? "the window didn't answer");
	const asked = until(() => inboxOf(w1, a1)?.some((e) => e.kind === "waiting"));
	record("S03 a parked worker's question reaches the window", asked, inboxOf(w1, a1) ?? "the window didn't answer");
	transition("asked while parked", a1, "a1");
	// Steer while parked, from the CLI.
	const steer = [tern("send", String(a1), "text", "steer-1"), tern("send", String(a1), "keys", "Enter")];
	const steered = until(() => transcript("a1").includes("steer-1"));
	record("S03 steer a parked worker from the CLI (tern send)", steered, steer.map((r) => r.code ? r.err || `status ${r.code}` : "ok").join(", ") + `; transcript has it: ${steered}`);
	transition("steered while parked", a1, "a1");
	// Answer natively: reveal it into a tab of its own session, focused, and type into it as the user would.
	const revealA1 = w1.probe("move_to_new_tab", { pane: a1, reveal: { focus: true } });
	transition("revealed (move_to_new_tab)", a1, "a1");
	const focusedA1 = w1.probe("focused")?.result;
	const typed = [w1.ctl("window-focus", "on"), w1.ctl("run", "answer-1")]; // run: types a line and Enter into the focused pane
	const answeredA1 = until(() => transcript("a1").includes("answer-1"));
	record("S03 answer a revealed worker natively (window keys)", answeredA1, { revealed: revealA1?.result ?? null, focused: focusedA1?.pane ?? focusedA1 ?? null,
		typed: typed.map((r) => (r.code ? r.err || `status ${r.code}` : "ok")), screen: tern("capture", String(a1)).out.split("\n").filter(Boolean).slice(-4), inboxAfter: inboxOf(w1, a1) });
	// History: the screen from the CLI, and the transcript the session names.
	const screen = tern("capture", String(a1), "--scrollback").out;
	const blockA1 = allBlocks(inspect()).find((b) => b.id === a1);
	record("S03 read a worker's history from the CLI", screen.includes("got: steer-1"),
		{ captureHasSteer: screen.includes("got: steer-1"), captureTail: screen.split("\n").filter(Boolean).slice(-4), transcriptLines: transcript("a1").trim().split("\n").length,
			inspectNamesTranscript: JSON.stringify(blockA1 ?? {}).includes(sessionOf.get("a1") + ".jsonl") });
	const repark = w1.probe("park", { pane: a1 });
	transition("re-parked", a1, "a1");
	record("S03 re-park after the answer", repark ? repark.result?.[0] === true : null, { park: repark?.result ?? null, shown: w1.probe("current")?.result?.name ?? null });

	// A launch whose answer never came: tern made the worker, then the caller's deadline ended `tern new`.
	const beforeT = new Set(allBlocks(inspect()).map((b) => b.id));
	const late = Bun.spawn(["tern", ...workerArgv("t1")], { cwd: tmp, env, stdout: "pipe", stderr: "pipe" });
	until(() => startsOf(sessionOf.get("t1")).length > 0, 10000);
	const lateRunning = late.exitCode === null;
	late.kill("SIGKILL"); await late.exited;
	const lateOut = (await new Response(late.stdout).text()).trim();
	const orphans = allBlocks(inspect()).filter((b) => !beforeT.has(b.id) && identify(b).attempt === "t1");
	const byCwd = allBlocks(inspect()).filter((b) => !beforeT.has(b.id) && [join(tmp, "wt-t1"), realpathSync(join(tmp, "wt-t1"))].includes(b.cwd));
	record("S03 launch timeout after creation: the worker is found by its attempt", orphans.length === 1 && identify(orphans[0]).omp === sessionOf.get("t1"),
		{ cliStillRunningAtDeadline: lateRunning, cliPrinted: lateOut || null, foundByAttempt: orphans.map((b) => ({ id: b.id, ...identify(b) })), foundByWorktree: byCwd.map((b) => b.id) });
	if (orphans.length === 1) transition("created, its launch timed out", orphans[0].id, "t1");
	for (const b of orphans) tern("close", String(b.id));
	sleep(1500);
	record("S03 the timed-out launch settles once", startsOf(sessionOf.get("t1")).length === 1 && !allBlocks(inspect()).some((b) => identify(b).attempt === "t1"),
		{ starts: startsOf(sessionOf.get("t1")).length, left: allBlocks(inspect()).filter((b) => identify(b).attempt === "t1").map((b) => b.id) });

	// No window: the user closes it. What the loop's CLI can still do, and what it can tell.
	w1.quit(); w1 = null;
	sleep(1500);
	const noWin = tern("inspect", "--json"), noWinT = JSON.parse(noWin.out || "null");
	const windowsLeft = (noWinT?.clients ?? []).filter((c) => c.kind === "window").length;
	const missingWindow = { inspect: noWin.code, windows: windowsLeft, loopSession: (noWinT?.sessions ?? []).some((s) => s.name === "loop"), a1: allBlocks(noWinT).find((b) => b.id === a1)?.parked ?? null };
	record("S03 no window: the CLI tells a missing window", noWin.code === 0 && windowsLeft === 0 && missingWindow.loopSession, missingWindow);
	const b1 = launchWorker("b1");
	until(() => startsOf(sessionOf.get("b1") ?? "").length > 0);
	if (b1) transition("created with no window", b1, "b1");
	record("S03 no window: daemon-originated launch", !!b1 && startsOf(sessionOf.get("b1")).length === 1,
		{ block: b1 ?? null, where: allBlocks(inspect()).find((b) => b.id === b1)?.parked ? "parked" : "a tab (nothing can park it without a window)" });
	transition("parked, no window", a1, "a1");
	const sendNoWin = tern("send", String(a1), "text", "steer-2"); tern("send", String(a1), "keys", "Enter");
	record("S03 no window: steer a parked worker", until(() => transcript("a1").includes("steer-2")), sendNoWin.code ? sendNoWin.err : "ok");
	record("S03 no window: capture a parked worker", tern("capture", String(a1)).out.includes("got: steer-2"), "tern capture");
	const renameNoWin = tern("rename", String(b1), "b1 · generator"), renameParked = tern("rename", String(a1), "a1 · generator");
	record("S03 no window: name a worker's tab", !renameNoWin.code && !renameParked.code, { tab: renameNoWin.code ? renameNoWin.err : "ok", parked: renameParked.code ? renameParked.err : "ok" });
	const focusNoWin = tern("focus", String(a1)), moveNoWin = tern("move", String(a1), "new-tab");
	record("S03 no window: reveal from the CLI", !focusNoWin.code || !moveNoWin.code, { focus: focusNoWin.err || "ok", move: moveNoWin.err || "ok" });
	writeFileSync(join(tmp, `stop-${sessionOf.get("a1")}`), "5");
	const exitA1 = json("wait", String(a1), "--until", "exit", "--json");
	transition("exited (5), no window", a1, "a1");
	record("S03 no window: observe a parked worker's exit", exitA1?.status === 5, exitA1 ?? "tern wait printed nothing");
	// A dead pane: closed, then asked about.
	tern("close", String(b1));
	const deadWait = tern("wait", String(b1), "--until", "exit", "--json");
	const exitedWait = tern("wait", String(a1), "--until", "exit", "--json");
	const deadPane = { closed: { code: deadWait.code, err: deadWait.err, out: deadWait.out }, exitedKeptOpen: { code: exitedWait.code, out: exitedWait.out } };

	// The window comes back: what it shows of the worker parked while it was closed, and of the one closed meanwhile.
	// A new window process reopens every window key the daemon keeps (here "" and the second window's "2"), each
	// running the probe's window half: only the first window's ("") holds the loop's session.
	w1 = openWindow("win1b");
	const keysShown = (JSON.parse(tern("inspect", "--json").out || "{}").clients ?? []).filter((c) => c.kind === "window").map((c) => c.key ?? c.window);
	w1.setKey("");
	// The window half can tick before the reopened window has its sessions back ("Unknown session"): ask again a while.
	const firstSwitch = w1.probe("switch", { session: "loop" });
	let reopened = firstSwitch;
	until(() => (reopened = w1.probe("switch", { session: "loop" }))?.ok === true, 10000);
	const backParked = parked(w1);
	record("S03 a reopened window shows the worker parked while it was closed", reopened ? reopened.ok === true && !!backParked?.includes(a1) : null,
		{ firstSwitch: firstSwitch?.ok ? "ok" : firstSwitch?.err?.split("\n")[0] ?? null, switch: reopened?.ok ? "ok" : reopened?.err?.split("\n")[0] ?? null, parked: backParked, closedMeanwhileListed: backParked?.includes(b1) ?? null,
			windowKeys: keysShown, sessions: (w1.probe("sessions")?.result ?? []).map?.((s) => s.name) ?? null, shown: w1.probe("current")?.result ?? null });
	tern("close", String(a1));
	sleep(500);
	const ghostA1 = parked(w1)?.includes(a1) ?? null;
	record("S03 CLI close reaches the open window", ghostA1 === null ? null : !ghostA1, ghostA1 === null ? "the window didn't answer" : ghostA1 ? "closed in the daemon, still parked in the window" : "gone");
	events.kill(); await events.exited;
	const evs = existsSync(eventsFile) ? readFileSync(eventsFile, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : [];
	const evOf = (pane) => evs.filter((e) => [e.pane, e.block, e.id].includes(pane)).map((e) => e.event);
	record("S03 tern events names each worker's transitions", [a1, b1].every((p) => evOf(p).length > 0), { a1: evOf(a1), b1: evOf(b1), kinds: [...new Set(evs.map((e) => e.event))] });
	w1.probe("switch", { session: "dojo" });

	// Restart, with real workers: a shell running `sleep` says nothing about a restorable agent (Tern runs no script
	// again, only agent CLIs), so two stand-in omps (fixture above) run through it, one in a visible tab, one parked.
	// Each restore is checked: what Tern reopens it as (its reopen event, the stand-in's own start log), and what the
	// loop's own recovery (makeTernView's block, makeTabs' exitCode, as runs.ts's recover uses them) makes of it once
	// it ends: adopted once with its real status, or settled once as gone, never a second worker.
	const visible = launch("loop", `${fakeOmp} --name visible --session-id 1 '/roundhouse-next generator v1'`);
	const parkedW = launch("loop", `${fakeOmp} --name parked --session-id 2 '/roundhouse-next generator p1'`);
	for (let i = 0; i < 50 && startsOf("visible").length + startsOf("parked").length < 2; i++) sleep(100);
	// Parked through the probe package's window half, as a window-side parker would.
	const parkFixture = w1.probe("park", { pane: parkedW });
	// S03: a worker whose handle the loop never saved (a restart between tern making it and the record), parked too.
	const r1 = launchWorker("r1");
	until(() => startsOf(sessionOf.get("r1") ?? "").length > 0);
	transition("created, its handle never saved", r1, "r1");
	w1.probe("park", { pane: r1 });
	sleep(1500);
	const where = (t, pane) => ({ session: t?.sessions.find((s) => s.tabs.some((tab) => tab.blocks.some((b) => b.id === pane)))?.name ?? null, detached: (t?.detached ?? []).some((b) => b.id === pane) });
	const beforeRestart = inspect();
	const parkTook = where(beforeRestart, parkedW).detached;
	record("park the parked worker fixture (window half)", parkFixture ? parkTook : null,
		{ park: parkFixture?.result ?? null, inspect: where(beforeRestart, parkedW), r1: where(beforeRestart, r1), deck: deckCards(w1) });
	// what the second worker is called below: parked only if the park took
	const label = (name) => (name === "parked" && !parkTook ? "second visible (its park didn't take)" : name);
	const agentsList = w1.probe("agents")?.result, agentsBefore = Array.isArray(agentsList) ? agentsList : null;
	for (const [name, pane] of [["visible", visible], ["parked", parkedW]]) {
		const a = agentsBefore?.find((x) => x.pane === pane);
		record(`the ${name} worker fixture is a Tern agent`, agentsBefore ? !!a : null,
			a ? { state: a.state, parked: a.parked ?? false } : agentsBefore ? "not in cx.agents:list()" : "the window didn't answer");
	}
	w1.quit(); w1 = null;
	tern("daemon", "stop", "--socket", env.TERN_DAEMON_SOCKET);
	daemon.kill();
	sleep(1000);
	// S03: no daemon. What the loop's CLI calls answer, whether one starts a daemon of its own, and how that differs from
	// a missing window (above) and a dead pane.
	const downInspect = tern("inspect", "--json"), downWait = tern("wait", String(visible), "--until", "exit", "--json");
	const autoStarted = tern("inspect").code === 0;
	record("S03 missing window, unavailable daemon and dead pane are told apart", missingWindow.inspect === 0 && missingWindow.windows === 0 && downInspect.code !== 0 && deadPane.closed.code !== 0 && deadPane.closed.err !== downWait.err,
		{ missingWindow, deadPane, noDaemon: { inspect: { code: downInspect.code, err: downInspect.err }, wait: { code: downWait.code, err: downWait.err }, cliStartedADaemon: autoStarted } });
	if (!autoStarted) daemon = Bun.spawn(["tern", "daemon", "--socket", env.TERN_DAEMON_SOCKET], { cwd: tmp, env, stdout: "ignore", stderr: "ignore" });
	for (let i = 0; i < 100 && tern("inspect").code; i++) sleep(100);
	for (let i = 0; i < 150 && startsOf("visible").length + startsOf("parked").length < 4; i++) sleep(100);
	sleep(1000); // a second start, were one coming, has had time to log
	const after = inspect();
	const reopens = readJsonl("reopen.jsonl");
	for (const [name, pane] of [["visible", visible], ["parked", parkedW]]) {
		const ev = reopens.find((e) => e.pane === pane), runs = startsOf(name);
		record(`a daemon restart reopens the ${label(name)} worker as itself`, runs.length === 2 && !!ev && /--(restore|resume) \S+\.jsonl/.test(runs[1].args),
			{ reopen: ev ? { agent: ev.agent, how: ev.how, command: ev.command, session: ev.session, line: ev.line ?? null } : null, starts: runs.map((r) => r.args), before: where(beforeRestart, pane), after: where(after, pane) });
	}
	const wasParked = where(beforeRestart, parkedW).detached, staysParked = where(after, parkedW).detached;
	record("a parked worker stays parked across a daemon restart", wasParked ? staysParked : null,
		wasParked ? (staysParked ? "still in no tab" : `back in a tab of session ${where(after, parkedW).session}`) : "it wasn't parked before the restart: nothing proven");
	// S03: the worker whose handle was never saved, found again by its attempt alone after the restart.
	until(() => startsOf(sessionOf.get("r1")).length >= 2, 5000);
	const r1After = allBlocks(inspect()).filter((b) => identify(b).attempt === "r1");
	record("S03 restart between creation and handle persistence: found once by its attempt", r1After.length === 1 && identify(r1After[0]).omp === sessionOf.get("r1") && startsOf(sessionOf.get("r1")).length === 2,
		{ found: r1After.map((b) => ({ id: b.id, sameId: b.id === r1, parked: b.parked, session: b.session, ...identify(b) })), starts: startsOf(sessionOf.get("r1")).map((r) => r.args),
			reopen: readJsonl("reopen.jsonl").find((e) => e.pane === r1)?.command ?? null });
	if (r1After.length === 1) transition("restored after a daemon restart", r1After[0].id, "r1");
	// The loop's recovery on the restarted daemon: its Tern view and exitCode, as recover() runs them for a running record.
	const waits = [];
	let tabs = null;
	const view = makeTernView({ env, cwd: tmp, inspect: async () => inspect(), changed: (id) => tabs?.changed(id),
		spawn: (argv, o) => Bun.spawn(argv, { ...o, env, cwd: tmp }) });
	tabs = makeTabs({ session: "loop", view: () => view, root: tmp, env, ms: (n) => n, gone: () => false, cleanups: [],
		time: { sleep: (ms) => Bun.sleep(ms) }, alert: () => {}, run: null, must: null,
		spawn: (argv, o) => { if (argv[1] === "wait") waits.push(argv[2]); return Bun.spawn(argv, o); } });
	await view.ready;
	const settled = { visible: [], parked: [] }, known = { visible: view.block(visible), parked: view.block(parkedW) };
	tabs.exitCode({ tab: String(visible) }).then((s) => settled.visible.push(s));
	tabs.exitCode({ tab: String(parkedW) }).then((s) => settled.parked.push(s));
	await Bun.sleep(1000);
	writeFileSync(join(tmp, "stop-visible"), "0"); writeFileSync(join(tmp, "stop-parked"), "3");
	for (let i = 0; i < 150 && (!settled.visible.length || !settled.parked.length); i++) await Bun.sleep(100);
	await Bun.sleep(2500); // a duplicate settle or start would come within the waits' 2 s retry
	for (const [name, pane, status] of [["visible", visible, 0], ["parked", parkedW, 3]]) {
		const k = known[name];
		record(`the loop's recovery adopts the restored ${label(name)} worker once`, !!k && settled[name].length === 1 && settled[name][0] === status && startsOf(name).length === 2,
			{ viewBlock: k ? { session: k.session ?? null, program: k.program ?? null, args: k.args ?? null } : k, settled: settled[name], expected: status,
				ternWaits: waits.filter((t) => t === String(pane)).length, startsAfterRestart: startsOf(name).length - 1 });
	}
	view.close();
	if (r1After.length === 1) {
		writeFileSync(join(tmp, `stop-${sessionOf.get("r1")}`), "4");
		const exitR1 = json("wait", String(r1After[0].id), "--until", "exit", "--json");
		transition(`exited (${exitR1?.status ?? "no status"})`, r1After[0].id, "r1");
	}
	// Every S03 transition, tied from the CLI's view alone to the one attempt and omp session it belongs to.
	record("S03 each transition correlates to one attempt and omp session", timeline.length > 0 && timeline.every((t) => t.ok), timeline);
} catch (e) {
	record("probe", false, e.stack ?? String(e));
} finally {
	w2?.quit(); w1?.quit();
	tern("daemon", "stop", "--socket", env.TERN_DAEMON_SOCKET);
	daemon?.kill();
	console.log(JSON.stringify({ tern: tern("--version").out, results }, null, 2));
	if (process.argv.includes("--keep")) console.log(`kept ${tmp}`);
	else rmSync(tmp, { recursive: true, force: true });
}
