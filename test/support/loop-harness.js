// The loop in-process: src/loop/loop.ts's startLoop with fake commands and a fake clock, for the tests of what the
// loop decides (test/src/loop/loop-*.test.js). It starts no process. A fixture is test/support/loop-fixture.js's (its temp repo and fake
// dir), its repo made in a git model (test/support/git-model.js) instead of by git, plus: fx.clock, the loop's fake clock;
// fx.loopRun and fx.loopSpawn, the loop's commands. kata runs
// test/support/fake-loop-kata.js on the fixture's files (so does roundhouse next, src/loop/next.ts, which the loop runs in-process);
// tern, omp, ioreg and caffeinate are answered here as the fixture's fake commands answer them, a tab's command running its fake agent in-process
// on the fake clock; `tern events` is a stream fx.event(e) writes to (the fake tern's new and close write theirs, and
// a pane_closed written there closes that tab) and fx.breakEvents() ends; each `tern wait` is a child that answers
// once the tab's agent has exited or the tab is closed. git is answered from the model (fx.model; fx.r is the repo,
// gitIn(fx, ...args) runs git there as a test would). `roundhouse verify` (the loop's main check, and fx.verify or
// cli(fx, ["verify", ...]) as a test's own) runs in-process in fx.vw, a verifyWorld on the loop's clock and the model,
// so a wait for a slot is time on that clock: its check runs fx.checks' effect for its command (`exit N` and `true`
// need none; see fx.runCheck). A project's lock and other programs are fx.programs' (path -> fn(args) -> result), a
// notify hook fx.hooks' (command -> fn(text) -> exit code; NOTIFY_LOG's appends to hook.log); anything else
// fails the test (cp and pgrep too: the loop runs neither). No real time passes for the loop: waitFor and exited
// (test/support/loop-fixture.js) move the clock (fx.step) to its next timer whenever the loop isn't waiting on a command, until
// what they wait for is true; fx.check fails them at once on a fake's failure or a loop that exited unasked.
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { runCommand } from "../../src/runtime/command.ts";
import { paneless, parseArgs } from "../../src/cli/args.ts";
import { questionWrites } from "../../src/issues/questions.ts";
import { statusWrites } from "../../src/issues/status.ts";
import { LANDING_PROMPT } from "../../src/loop/landings.ts";
import { pidAlive } from "../../src/runtime/process.ts";
import { main as dryMain } from "../../src/loop/dry-run.ts";
import { startLoop as start } from "../../src/loop/loop.ts";
import { main as nextMain } from "../../src/loop/next.ts";
import { main as replyMain } from "../../src/issues/reply.ts";
import { main as approveMain } from "../../src/publish/approve.ts";
import { main as configMain } from "../../src/config/config.ts";
import { main as statusMain } from "../../src/status/status.ts";
import { main as towerMain } from "../../src/tower/tower.ts";
import { main as unblockMain } from "../../src/issues/unblock.ts";
import { main as taskMain } from "../../src/loop/tasks.ts";
import { fakeGateway } from "./fake-gateway.js";
import { kataCall } from "./fake-loop-kata.js";
import { answer, gitModel } from "./git-model.js";
import { cli as processCli, fixture as base, patient, waitFor, within } from "./loop-fixture.js";
import { verifyWorld } from "./verify-harness.js";

// A notify hook fx.hooks answers (as sh would run it): its message, $1, goes on a line of hook.log.
export const NOTIFY_LOG = `printf '%s\\n' "$1" >> "$FAKE_DIR/hook.log"`;

// ── the fake clock ──────────────────────────────────────────────────────────────────────────
// Timers run only when next() runs the earliest one (setTimeout and setInterval in order of when they're due).
export function fakeClock(now = Date.now()) {
	let seq = 0;
	const timers = new Map(); // id -> { at, every, fn }
	const add = (fn, ms, every) => { const id = ++seq; timers.set(id, { at: now + Math.max(0, ms), every, fn, seq: id }); return id; };
	const clock = {
		now: () => now,
		setTimeout: (fn, ms = 0) => add(fn, ms, null),
		setInterval: (fn, ms) => add(fn, ms, Math.max(1, ms)),
		clearTimeout: (id) => timers.delete(id),
		clearInterval: (id) => timers.delete(id),
		sleep: (ms) => new Promise((r) => clock.setTimeout(r, ms)),
		// Runs the earliest timer, moving the clock to it; false when none is set.
		next() {
			let first = null;
			for (const [id, t] of timers) if (!first || t.at < first[1].at || (t.at === first[1].at && t.seq < first[1].seq)) first = [id, t];
			if (!first) return false;
			const [id, t] = first;
			now = Math.max(now, t.at);
			if (t.every) Object.assign(t, { at: now + t.every, seq: ++seq }); else timers.delete(id);
			t.fn();
			return true;
		},
		// ok, looked at once every promise chain that waits on no timer has run (a turn of the event loop), else the
		// clock moves to its next timer, until it holds: no real time passes, and with no timer left it fails at once.
		async until(what, ok) {
			for (let steps = 0; steps < 50_000; steps++) {
				await new Promise((r) => setImmediate(r));
				if (await ok()) return;
				if (!clock.next()) throw new Error(`waiting for ${what}: no timer is left that could bring it`);
			}
			throw new Error(`waiting for ${what}: not after 50000 steps of the clock`);
		},
	};
	return clock;
}

// ── the fake commands, in-process ───────────────────────────────────────────────────────────
const result = (code = 0, out = "", err = "") => ({ code, out: out.trim(), err: err.trim(), signal: null, timedOut: false });

// omp config list --json: omp-config.json as it is (omp's whole answer: modelRoles, modelPresets, modelPreset; omp before
// 19.6.1 has no modelPreset), else the roles in model-roles.json with no presets, else a failure (as the fixture's fake omp does).
function ompConfig(argv, dir) {
	const file = join(dir, "model-roles.json"), whole = join(dir, "omp-config.json");
	if (argv.join(" ") !== "config list --json") return result(1, "", "omp config is down");
	if (existsSync(whole)) return result(0, readFileSync(whole, "utf8"));
	if (!existsSync(file)) return result(1, "", "omp config is down");
	return result(0, `{"modelRoles":{"value":${readFileSync(file, "utf8")},"type":"record"},"modelPresets":{"type":"record"},"modelPreset":{"type":"string"}}`);
}
// omp -p (its prompt on stdin, as ompPrint sends it): a model probe logs its --model in
// probe.log and fails bad/* selectors the way omp does; a landing check (LANDING_PROMPT) appends its prompt to
// landing.prompts (one JSON string a line) and its --output-schema to landing.schemas ("null": none), and prints
// landing.answer if it exists, else fails with a stderr line (landing-timeout: it runs past its deadline; landing-breaks-schema:
// a structured call exits 4, as omp does when its answer breaks the schema; omp-no-schema: omp rejects --output-schema); a judge
// call records its --model in judge.models and prints judge.answer if it exists, else fails with a stderr line.
async function ompPrint(argv, prompt, dir) {
	const model = argv[argv.indexOf("--model") + 1];
	if (prompt === "Reply with OK.") {
		appendFileSync(join(dir, "probe.log"), `${model}\n`);
		if (model.startsWith("bad/")) return result(1, "", `Model "${model}" not found\n\nRun \`omp models find <pattern>\` to search.`);
		return result(0, "OK");
	}
	if (prompt.startsWith(LANDING_PROMPT)) {
		const schema = argv.includes("--output-schema") ? argv[argv.indexOf("--output-schema") + 1] : null;
		appendFileSync(join(dir, "landing.prompts"), `${JSON.stringify(prompt)}\n`);
		appendFileSync(join(dir, "landing.schemas"), `${schema}\n`);
		if (schema && existsSync(join(dir, "omp-no-schema"))) return result(2, "", "Error: unknown flag: --output-schema");
		while (existsSync(join(dir, "landing-hold"))) await Bun.sleep(5); // in real time, the clock stopped: a slow model
		if (existsSync(join(dir, "landing-timeout"))) return { ...result(1, "", "killed"), timedOut: true };
		if (schema && existsSync(join(dir, "landing-breaks-schema"))) return result(4, "", "yield data violates the schema");
		return existsSync(join(dir, "landing.answer")) ? result(0, readFileSync(join(dir, "landing.answer"), "utf8")) : result(1, "", "fake model is down");
	}
	appendFileSync(join(dir, "judge.models"), `${model}\n`);
	appendFileSync(join(dir, "judge.schemas"), `${argv[argv.indexOf("--output-schema") + 1]}\n`); // "undefined" when the call carried none
	return existsSync(join(dir, "judge.answer")) ? result(0, readFileSync(join(dir, "judge.answer"), "utf8")) : result(1, "", "fake judge is down");
}

// omp worktree, as the fixture's fake omp answers it: --help lists add (omp-no-worktree: an omp without it);
// `add -q --detach -C <source> <path> <commit>` is git worktree add -f --detach, then the source's ignored files
// copied in (never .git or a nested checkout's), as omp's clone carries them; clone-fallback: a plain checkout, with omp's
// warning on stderr. Each call goes on a line of omp-worktree.log.
async function ompWorktree(fx, git, argv) {
	appendFileSync(fx.f("omp-worktree.log"), `${argv.join(" ")}\n`);
	if (argv[0] === "--help") return result(0, existsSync(fx.f("omp-no-worktree")) ? "List or clear managed worktrees\n\nUSAGE\n  $ omp worktree [ACTION]" : "List or clear managed Git and ovnfs worktrees, or add a linked Git worktree at a path\n\nEXAMPLES\n  omp worktree add ../feature");
	const src = argv[argv.indexOf("-C") + 1], [path, commit] = argv.slice(-2);
	const r = await git(["worktree", "add", "-f", "--detach", path, commit], src);
	if (r.code) return r;
	if (existsSync(fx.f("clone-fallback"))) return result(0, "", "\x1b[2mwarning: worktree clone fell back to plain checkout: clonefile: Operation not supported\x1b[22m");
	for (const e of (await git(["status", "--porcelain", "--ignored", "--untracked-files=all"], src)).out.split("\n")) {
		if (!e.startsWith("!! ") || e.endsWith("/")) continue;
		mkdirSync(join(path, dirname(e.slice(3))), { recursive: true });
		cpSync(join(src, e.slice(3)), join(path, e.slice(3)), { verbatimSymlinks: true });
	}
	return result();
}

// The variables a tab's command sets and omp's own arguments: `env K=V … omp …`, or on Windows the launcher's
// `<bun> <tool>/src/runtime/launch.js <env file> omp …` (tabProgram in src/loop/sessions.ts), whose variables are that file's.
function tabEnv(command) {
	if (command[1]?.endsWith("src/runtime/launch.ts")) return { vars: JSON.parse(readFileSync(command[2], "utf8")), argv: command.slice(4) };
	const vars = {};
	let i = command[0] === "env" ? 1 : 0;
	for (; /^[A-Z_]+=/.test(command[i]); i++) { const [k, ...v] = command[i].split("="); vars[k] = v.join("="); }
	return { vars, argv: command.slice(i + 1) };
}
// The agent a tab's command starts (env PATH=… KATA_AUTHOR=… … omp … '/roundhouse-next <role> <id>', in cwd), as the
// fixture's fake omp: records itself, waits (at most 60 s of the clock) for release-<id>, hands the issue to review
// (a generator: work.status review) and exits 0 (evaluate-<id> sends it down the send-back path instead: see below). linger-<id>: it waits for release-<id> without that bound, a minute of the clock at a time. cost-<id>: its
// transcript costs that many USD. exit-<id>: it exits with that file's code at once, leaving the issue.
// Its sidecar names the --session-id it was started with, as omp's does (s-<id> without one); no-sidecar-<id>: it writes
// none, sidecar-id-<id>: it names that file's id instead (another omp's). omp-<id>.record: the run's record as it was
// on disk when the agent started.
// ask-<id>: first it asks you that file's text, as omp/prompts/roundhouse-next.md's decision rule says: with ROUNDHOUSE_ASK_TIMEOUT
// above 0 it reports waiting_input (omp/extensions/roundhouse.ts's state file, its ask tool running) and waits up to its --config overlay's
// ask.timeout seconds of the clock for answer-<id>. Answered, it saves the answer in omp-<id>.answer and goes on as above;
// unanswered, or at 0, it comments the question, blocks the issue (work.attention needs-human) and exits 0.
// Its exit is the tab's: exited-<block> holds the status, and tern events says pane_exited.
async function agent(fx, block, cwd, command) {
	const dir = fx.f("."), { vars, argv } = tabEnv(command), env = { ...fx.env, ...vars };
	const last = argv.at(-1), [, prompted, id] = last.split(" "); // /roundhouse-next <role> <id> [project [rejected]]
	writeFileSync(join(dir, `omp-${id}.started`), `in-process ${last}\n`); // no pid: nothing for cleanup() to kill
	writeFileSync(join(dir, `omp-${id}.env`), `${cwd} ${env.ROUNDHOUSE_MANAGED} ${env.ROUNDHOUSE_SESSION} ${join(env.PATH.split(/[:;]/)[0], "roundhouse")}\n`);
	writeFileSync(join(dir, `omp-${id}.argv`), argv.map((a) => `${a}\n`).join(""));
	if (argv.includes("--config")) writeFileSync(join(dir, `omp-${id}.overlay`), readFileSync(argv[argv.indexOf("--config") + 1])); // the run's, which finalize removes
	writeFileSync(join(dir, `omp-${id}.record`), readFileSync(env.ROUNDHOUSE_OMP.replace(/\.omp\.json$/, ".json"))); // <run>.omp.json's record, <run>.json
	let t = join(dir, "no-transcript.jsonl");
	if (existsSync(join(dir, `cost-${id}`))) {
		t = join(dir, `t-${id}-${randomUUID()}.jsonl`);
		writeFileSync(t, `{"type":"message","message":{"role":"assistant","usage":{"cost":{"total":${readFileSync(join(dir, `cost-${id}`), "utf8").trim()}}}}}\n`);
	}
	const sid = existsSync(join(dir, `sidecar-id-${id}`)) ? readFileSync(join(dir, `sidecar-id-${id}`), "utf8").trim() : argv.includes("--session-id") ? argv[argv.indexOf("--session-id") + 1] : `s-${id}`;
	if (!existsSync(join(dir, `no-sidecar-${id}`))) writeFileSync(env.ROUNDHOUSE_OMP, JSON.stringify({ id: sid, file: t }));
	// A closed tab ends its program (as tern's close does): once closed-<block> exists, or the fixture is gone, the agent
	// does nothing more, so it never moves the issue, writes exited-<block> or sends pane_exited for a tab nobody has.
	const open = () => existsSync(dir) && !existsSync(join(dir, `closed-${block}`));
	const exit = (code) => {
		if (!open()) return;
		writeFileSync(join(dir, `exited-${block}`), `${code}\n`);
		fx.event({ event: "pane_exited", pane: Number(block), status: code });
	};
	if (existsSync(join(dir, `exit-${id}`))) return exit(Number(readFileSync(join(dir, `exit-${id}`), "utf8")));
	if (existsSync(join(dir, `ask-${id}`))) {
		const answer = join(dir, `answer-${id}`);
		let answered = false;
		if (Number(env.ROUNDHOUSE_ASK_TIMEOUT) > 0) {
			const report = (state) => {
				const at = new Date(fx.clock.now()).toISOString();
				writeFileSync(env.ROUNDHOUSE_STATE, JSON.stringify({ state, since: at, activity: at, tool: state === "waiting_input" ? { name: "ask", since: at } : null, ...(state === "waiting_input" && { ask: { id: `ask-${id}`, since: at } }) }));
			};
			const end = fx.clock.now() + JSON.parse(readFileSync(argv[argv.indexOf("--config") + 1], "utf8")).ask.timeout * 1000;
			report("waiting_input");
			while (!(answered = existsSync(answer)) && fx.clock.now() < end && open()) await fx.clock.sleep(Math.min(10_000, end - fx.clock.now()));
			report("working");
		}
		if (!open()) return;
		if (answered) writeFileSync(join(dir, `omp-${id}.answer`), readFileSync(answer));
		else {
			// an ask-<id> holding a question's JSON (questionProblems in src/issues/questions.ts' shape) is left as the handoff tool leaves it,
			// stamped when the fake kata stamps every comment; any other text is a free-prose comment, as before. Either
			// blocks the issue as this role, returning where its claim would release it.
			const text = readFileSync(join(dir, `ask-${id}`), "utf8");
			let q = null;
			try { q = JSON.parse(text); } catch {}
			const shown = JSON.parse((await kataCall(["show", id, "--json"], env)).out);
			const writes = q?.decision ? questionWrites(env.KATA_AUTHOR, id, q, shown, "2026-01-03T00:00:00Z", { attention: "needs-human" })
				: [["comment", id, "-m", text], ...statusWrites(id, shown, undefined, "blocked", { by: env.KATA_AUTHOR, attention: "needs-human", cause: "question" })];
			for (const w of writes) await kataCall(w, env);
			return exit(0);
		}
	}
	const linger = existsSync(join(dir, `linger-${id}`));
	for (let n = 0; !existsSync(join(dir, `release-${id}`)) && open() && (linger || n < 600); n++) await fx.clock.sleep(linger ? 60_000 : 100);
	if (!open()) return;
	if (!existsSync(join(dir, `release-${id}`))) return exit(99);
	// evaluate-<id> (back or close): the send-back path. Its sessions consume release-<id> (one release lets one
	// session through), so a test steps the issue through generator, evaluator, generator… as the real handoff tool
	// moves them: an evaluator told back moves it to rejected, one told close closes the issue, and a generator moves it
	// to review. Without it a generator moves it to review and an evaluator leaves it (released back to review).
	const verdictFile = join(dir, `evaluate-${id}`), role = prompted;
	const move = (to, from) => kataCall(["meta", "set", id, "work.status", to, "--if-value", from], env);
	if (existsSync(verdictFile)) {
		rmSync(join(dir, `release-${id}`), { force: true });
		const verdict = readFileSync(verdictFile, "utf8").trim();
		if (role === "evaluator" && verdict === "close") {
			// as the prompt's evaluator: each open acceptance child, then the issue (kata refuses a parent with an open child)
			const { children = [] } = JSON.parse((await kataCall(["show", id, "--json"], env)).out);
			for (const c of children.filter((c) => c.status !== "closed" && (c.labels ?? []).includes("acceptance"))) await kataCall(["close", c.short_id, "--done", "-m", `The evaluator verified ${c.short_id} on ${id}'s published commit.`], env);
			await kataCall(["close", id, "--done", "-m", `The evaluator verified ${id}'s acceptance and closed it.`], env);
		} else if (role === "evaluator") await move("rejected", "reviewing");
		else await move("review", "building");
		return exit(0);
	}
	if (role === "generator") await move("review", "building");
	exit(0);
}

// tern: the fixture's fake tern (see test/support/loop-fixture.js) on the same files, its `new` starting agent() as the tab's
// program.
function tern(fx, argv) {
	const f = (n) => fx.f(n), ls = (d) => (existsSync(f(d)) ? readdirSync(f(d)) : []);
	// a block's command as tern inspect lists it: the words it was started with (none for a tab no launch made)
	const args = (b) => (existsSync(f(`cmd-${b}`)) ? readFileSync(f(`cmd-${b}`), "utf8").split("\n").filter(Boolean) : []);
	appendFileSync(f("tern.log"), `tern ${argv.join(" ")}\n`);
	switch (argv[0]) {
		case "inspect": {
			const sessions = ["7", ...ls("named")].map((s) => {
				const blocks = s === "7" ? [{ id: Number(fx.env.TERN_PANE ?? 1), exited: null }] : [];
				for (const b of ls("tabs").sort((x, y) => x - y)) {
					let w = existsSync(f(`where/${b}`)) ? readFileSync(f(`where/${b}`), "utf8") : "7";
					if (w === "pane") w = "7";
					if (w !== s || existsSync(f(`closed-${b}`)) || existsSync(f(`parked-${b}`))) continue;
					const exited = existsSync(f(`exited-${b}`)) ? Number(readFileSync(f(`exited-${b}`), "utf8")) : null;
					blocks.push({ id: Number(b), exited, cwd: readFileSync(f(`tabs/${b}`), "utf8"), program: "/bin/zsh", args: args(b) });
				}
				return { id: s, name: s === "7" ? "pane" : s, tabs: [{ blocks }] };
			});
			// parked-<block>: parked in Tern's deck, in no tab, listed under detached with no session (as tern inspect does)
			const detached = ls("tabs").filter((b) => existsSync(f(`parked-${b}`)) && !existsSync(f(`closed-${b}`))).map((b) => ({ id: Number(b), exited: null, cwd: readFileSync(f(`tabs/${b}`), "utf8"), program: "/bin/zsh", args: args(b) }));
			return result(0, JSON.stringify({ sessions, detached, clients: [{ kind: "cli", conn: 1 }, ...(existsSync(f("no-window")) ? [] : [{ kind: "window", conn: 2 }])] }));
		}
		case "new": {
			if (existsSync(f("refuse-new"))) return result(1, "", "no window to open a tab in");
			if (argv[1] === "session") {
				if (existsSync(f(`named/${argv[2]}`))) return result(1, "", `a session is already called ${argv[2]}`);
				mkdirSync(f("named"), { recursive: true });
				writeFileSync(f(`named/${argv[2]}`), "");
			}
			const n = ls("tabs").length + 101, cwd = argv[argv.indexOf("--cwd") + 1], dash = argv.indexOf("--");
			writeFileSync(f(`tabs/${n}`), cwd);
			mkdirSync(f("where"), { recursive: true });
			writeFileSync(f(`where/${n}`), argv[2]);
			if (dash >= 0) writeFileSync(f(`cmd-${n}`), argv.slice(dash + 1).map((a) => `${a}\n`).join("")); // the tab's program, a word a line, as the fake tern keeps it
			if (existsSync(f("fail-new"))) return result(1, "", "timed out"); // the tab exists (a stray one), but tern starts no program for a failed new
			// a loop session's omp is the fake agent; another program (roundhouse unblock's omp) is a tab nothing runs here
			if (dash >= 0 && tabEnv(argv.slice(dash + 1)).vars.ROUNDHOUSE_MANAGED === "1") void agent(fx, n, cwd, argv.slice(dash + 1)).catch((e) => fx.errors.push(e));
			fx.event({ event: "pane_spawned", pane: n, by: 3 });
			return result(0, JSON.stringify({ block: n }));
		}
		case "close":
			if (existsSync(f("fail-close"))) return result(1, "", "no such block");
			fx.event({ event: "pane_closed", pane: Number(argv[1]), by: 3 });
			return result();
		case "rename": { // as Tern's: exactly SESSION|BLOCK NAME (and the host's --window KEY), and a NAME starting with `-` (or a `--`) is a flag it doesn't know
			const a = argv.length === 5 && argv[3] === "--window" ? argv.slice(0, 3) : argv;
			if (a.length !== 3 || a[1].startsWith("-") || a[2].startsWith("-")) return result(1, "", "tern rename: rename takes other arguments");
			if (existsSync(f("fail-rename"))) return result(1, "", "tern rename: no such block");
			return result();
		}
		default: return result();
	}
}

// `tern wait <block> --until exit --json` for a loop in this process: a child with Bun.spawn's shape whose stdout
// says {"block","status"} and which exits with that status once exited-<block> exists, or exits 1 saying nothing once
// the block is closed or unknown. fx.step() looks at each one before it moves the clock: never a command in flight.
function ternWait(fx, cmd) {
	appendFileSync(fx.f("tern.log"), `${cmd.join(" ")}\n`);
	const b = cmd[2], enc = new TextEncoder(), has = (n) => existsSync(fx.f(n));
	let out, done, code = null;
	const end = (c, text) => {
		if (code !== null) return;
		code = c;
		fx.waits.delete(look);
		if (text) out.enqueue(enc.encode(text));
		out.close();
		done(c);
	};
	const look = () => {
		if (!has(`tabs/${b}`) || has(`closed-${b}`)) return end(1);
		if (has(`exited-${b}`)) { const s = Number(readFileSync(fx.f(`exited-${b}`), "utf8")); end(s, `{"block":${b},"status":${s}}\n`); }
	};
	const child = { pid: ++gatewayPids, stdout: new ReadableStream({ start(c) { out = c; } }), exited: new Promise((r) => { done = r; }), kill: () => end(143) };
	fx.waits.add(look);
	look();
	return child;
}

// `tern events` for a loop in this process: a child with Bun.spawn's shape that writes each fx.event(e) as a line
// until fx.breakEvents() ends it (as a Tern restart ends the real one) or the loop kills it. It is never a command in
// flight: the clock moves while it runs, as the real one runs for the loop's whole life.
function ternEvents(fx, cmd) {
	appendFileSync(fx.f("tern.log"), `${cmd.join(" ")}\n`);
	const enc = new TextEncoder();
	let out, done, code = null;
	const end = (c) => { if (code !== null) return; code = c; out.close(); done(c); };
	const child = {
		pid: ++gatewayPids,
		stdout: new ReadableStream({ start(c) { out = c; } }),
		stderr: new ReadableStream({ start(c) { c.close(); } }),
		exited: new Promise((r) => { done = r; }),
		kill: () => end(143),
		end,
		write: (e) => { if (code === null) out.enqueue(enc.encode(`${JSON.stringify(e)}\n`)); },
	};
	fx.ternEvents.push(child);
	return child;
}

// `omp auth-gateway stdio` as test/support/fake-gateway.js answers it, in this process: a child with Bun.spawn's shape
// (pid, stdin.write/flush, stdout and stderr streams, exited, kill) for src/integrations/gateway.ts's makeGateway. Each answer is a
// command in flight (track), so no time passes on the clock while the judge is asked, as for the other fakes.
// test/support/fake-gateway.test.js holds it to the spawned fake: the same request script gets the same lines and exit code.
let gatewayPids = 4_000_000; // above any real pid: nothing signals them
export function gateway(fx, env, track) {
	const enc = new TextEncoder();
	let out, err, done, code = null;
	const exited = new Promise((r) => { done = r; });
	const child = {
		pid: ++gatewayPids,
		stdout: new ReadableStream({ start(c) { out = c; } }),
		stderr: new ReadableStream({ start(c) { err = c; } }),
		exited,
		kill: (signal = "SIGTERM") => end(128 + (signal === "SIGKILL" ? 9 : 15)),
		stdin: { write(text) { for (const line of String(text).split("\n")) if (line.trim() && code === null) void track(gw.answer(line)); }, flush() {} },
	};
	const end = (c) => { if (code !== null) return; code = c; out.close(); err.close(); done(c); };
	const gw = fakeGateway({ dir: env.FAKE_DIR, systemone: env.FAKE_SYSTEMONE, pid: child.pid, reply: (m) => { if (code === null) out.enqueue(enc.encode(`${JSON.stringify(m)}\n`)); } });
	if (gw.down) { err.enqueue(enc.encode(`${gw.down}\n`)); end(1); }
	fx.gateways.push(child);
	return child;
}

// ── the fixture ─────────────────────────────────────────────────────────────────────────────
// realGit: the repo is a real git repo and the loop's git is the real command, for a test where git's own behaviour is
// the point (test/src/publish/approve.test.js: whether a patch applies); such a fixture starts processes.
export async function fixture(config, { realGit = false, ...opts } = {}) {
	const model = gitModel();
	const fx = await base(config, { ...opts, model: realGit ? null : model });
	// Polls at their real periods: on the fake clock a minute costs one step per timer that fires in it, so the spawned
	// loops' 0.05 time scale only multiplied the steps a test takes (20x), each slow under load (roundhouse#vjxh).
	fx.env.ROUNDHOUSE_TIME_SCALE = "1";
	// The tower's and project's read deadlines (toasts() runs `roundhouse tower`): a harness's, not a contract, so
	// a loaded machine can't turn a slow `status --json` into a repo with no notices.
	fx.env.ROUNDHOUSE_DEADLINE_SCALE = String(patient(1));
	fx.clock = fakeClock();
	fx.inflight = 0; // the loop's commands and processes still running: no time passes until they're done
	fx.errors = [];
	fx.inproc = [];
	if (!realGit) {
		fx.model = model;
		fx.r = Object.assign(model.find(fx.repo).r, { order: [], effect: null });
	}
	// roundhouse verify, in-process on the loop's clock: its pids are fake, so what reads the line is told which live.
	fx.vw = verifyWorld({ clock: fx.clock, model });
	fx.alive = (pid) => fx.vw.alive(pid) || pidAlive(pid);
	fx.loopPids = new Set(); // pids `ps` answers with a loop's command line (the "ps" case below)
	fx.checks = new Map(); // a check's command -> its effect, ({ cwd, env }) => exit code (or { code, out }; undefined: it keeps running)
	fx.runCheck = ({ command, cwd, env }) => {
		const exit = /^exit (\d+)$/.exec(command);
		if (exit) return Number(exit[1]);
		if (command === "true") return 0;
		if (fx.checks.has(command)) return fx.checks.get(command)({ cwd, env });
		fx.errors.push(new Error(`the harness has no in-process check for: ${command} (fx.checks)`));
		return 127;
	};
	fx.vw.effect = fx.runCheck;
	// roundhouse verify <args> as a test's own process would run it, in cwd: its v (verifyWorld's), at once.
	fx.verify = (args, { cwd = fx.repo, env = fx.env, effect = null } = {}) =>
		fx.vw.verify(fx.r, args.includes("--for") ? args[args.indexOf("--for") + 1] : basename(cwd), { args, cwd, env: { XDG_STATE_HOME: undefined, ...env }, effect }); // the world's own state home must not stand in for the fixture's
	fx.programs = new Map(); // a program's path -> fn(args, opts) -> result
	fx.hooks = new Map([[NOTIFY_LOG, (text) => { appendFileSync(fx.f("hook.log"), `${text}\n`); return 0; }]]);
	const unknown = (what) => { const e = new Error(`the loop harness runs no ${what}`); fx.errors.push(e); return e; };
	fx.activity = 0; // commands started and ended: fx.step settles until it stands still
	const track = async (p) => { fx.inflight++; fx.activity++; try { return await p; } finally { fx.inflight--; fx.activity++; } };
	fx.track = track;
	// The loop's main check: a verify that waits on the clock, so it is no command in flight; a drain's abort signals it.
	const verify = (args, opts) => new Promise((resolve) => {
		fx.activity++;
		const v = fx.verify(args, { cwd: opts.cwd, env: opts.env ?? fx.env });
		let aborted = false;
		const abort = () => { aborted = true; v.signal("SIGTERM"); };
		if (opts.signal?.aborted) abort(); else opts.signal?.addEventListener("abort", abort, { once: true });
		v.handle.exited.then((code) => { fx.activity++; resolve({ code, out: v.out.trim(), err: v.err.trim(), signal: aborted ? "SIGTERM" : null, timedOut: false }); });
	});
	fx.loopRun = (cmd, opts = {}) => (cmd[1]?.endsWith("bin/roundhouse") && cmd[2] === "verify" ? verify(cmd.slice(3), opts) : track((async () => {
		const env = opts.env ?? fx.env;
		if (fx.programs.has(cmd[0])) return fx.programs.get(cmd[0])(cmd.slice(1), opts);
		// a worktree task's publish (src/loop/tasks.ts): the real roundhouse merge, as cli's merge is, on a realGit fixture only
		if (realGit && cmd[1]?.endsWith("bin/roundhouse") && cmd[2] === "merge") return runCommand(cmd, opts);
		switch (basename(cmd[0])) {
			case "git": { // answered a turn later, as a spawned git's answer comes on an event of its own
				if (realGit) return runCommand(cmd, opts);
				await new Promise((r) => setImmediate(r));
				let r;
				try { r = model.git(cmd.slice(1), opts.cwd); } catch (e) { fx.errors.push(e); throw e; }
				return opts.trim === false ? r : { ...r, out: r.out.trim() };
			}
			case "kata": return kataCall(cmd.slice(1), env).then((r) => result(r.code, r.out, r.err));
			case "tern": return tern(fx, cmd.slice(1));
			case "omp":
				// an argument over Linux's 128 KiB per-argument limit: the spawn fails, as execve's E2BIG does
				if (cmd.some((a) => Buffer.byteLength(a) > 128 * 1024)) return result(127, "", "spawn E2BIG");
				// probe-hold: a model probe waits (in real time, the clock stopped) until the file goes, as a slow provider's does.
				while (opts.input === "Reply with OK." && existsSync(fx.f("probe-hold"))) await Bun.sleep(5);
				if (cmd[1] === "worktree") return ompWorktree(fx, async (a, cwd) => (realGit ? runCommand(["git", ...a], { cwd, env }) : model.git(a, cwd)), cmd.slice(2));
				// omp --version: omp-version's text, else a current omp's (omp-version-fails: it exits 1)
				if (cmd[1] === "--version") return existsSync(fx.f("omp-version-fails")) ? result(1, "", "omp crashed") : result(0, existsSync(fx.f("omp-version")) ? readFileSync(fx.f("omp-version"), "utf8") : "omp/19.6.1");
				return cmd[1] === "config" ? ompConfig(cmd.slice(1), fx.f(".")) : ompPrint(cmd.slice(1), opts.input, fx.f("."));
			// A command line: the in-process loops' lock names this process, read as the loop script it stands for while one
			// of them runs (reply and the loop's controls signal only a loop), else as what it is (bun test); a pid a test put
			// in fx.loopPids (a loop's lock it wrote) reads as a loop too. No verify of the harness has a real pid.
			case "ps": case "powershell": {
				const pid = Number(basename(cmd[0]) === "ps" ? cmd.at(-1) : /ProcessId=(\d+)/.exec(cmd.at(-1))?.[1]);
				const loop = `${process.execPath} ${join(import.meta.dir, "../../src/loop/loop.ts")} run --session pane`;
				if (fx.loopPids.has(pid)) return result(0, loop);
				if (pid !== process.pid) return result(1);
				return result(0, fx.inproc.some((l) => l.handle.code === undefined) ? loop : process.argv.join(" "));
			}
			case "ioreg": case "loginctl": // each watch reads one of them once (ioreg.log counts them); screen-locked: the screen is locked; lock-probe-fails: the probe exits 1
				appendFileSync(fx.f("ioreg.log"), "ioreg\n");
				if (existsSync(fx.f("lock-probe-fails"))) return result(1, "", "probe failed");
				if (basename(cmd[0]) === "loginctl") return result(0, `Remote=no\nLockedHint=${existsSync(fx.f("screen-locked")) ? "yes" : "no"}`);
				return result(0, `  "IOConsoleUsers" = ({"kCGSSessionOnConsoleKey"=Yes${existsSync(fx.f("screen-locked")) ? ',"CGSSessionScreenIsLocked"=Yes' : ""}})`);
			default: return answer(127, "", unknown(cmd.join(" ")).message);
		}
	})()));
	// The gateway (`omp auth-gateway stdio`) is test/support/fake-gateway.js in-process (gateway()): a spawned bun can take
	// longer than the loop's 30 s request timeout to start while other test processes start theirs (yk7r).
	fx.gateways = []; // every gateway child started, the last one live: kill() ends it as a signal would
	fx.ternEvents = []; // every `tern events` child started (ternEvents())
	// A pane_closed closes its tab, whoever writes it (the fake's close, or a test as if you closed it in Tern).
	fx.event = (e) => {
		if (e.event === "pane_closed" && existsSync(fx.f("."))) writeFileSync(fx.f(`closed-${e.pane}`), "");
		for (const c of fx.ternEvents) c.write(e);
	};
	fx.breakEvents = (code = 1) => { for (const c of fx.ternEvents) c.end(code); };
	fx.waits = new Set(); // each running `tern wait`'s look (ternWait())
	fx.loopSpawn = (cmd, opts = {}) => {
		if (cmd[0] === "caffeinate" || cmd[0] === "systemd-inhibit") return { exited: Promise.resolve(0), kill() {} };
		if (cmd.join(" ") === "omp auth-gateway stdio") return gateway(fx, opts.env ?? fx.env, track);
		if (cmd[0] === "tern" && cmd[1] === "events") return ternEvents(fx, cmd);
		if (cmd[0] === "tern" && cmd[1] === "wait") return ternWait(fx, cmd);
		if (/^sh(\.exe)?$/.test(basename(cmd[0])) && cmd[1] === "-c" && cmd[3] === "roundhouse-notify" && fx.hooks.has(cmd[2])) return { exited: Promise.resolve(fx.hooks.get(cmd[2])(cmd[4])) }; // Windows' sh is a path (findShell)
		throw unknown(cmd.join(" "));
	};
	// A loop's lock names this process: nothing of it is killed, the in-process loops just end (cleanup() calls this
	// before it removes the fixture, so none outlives it). A test that kills a loop has asked for its end, as for stop().
	fx.kill9 = () => { for (const l of fx.inproc) { l.asked = true; l.handle.end(137); } live.delete(fx); };
	live.add(fx);
	// What no wait will fix (waitFor runs it between looks): a fake's failure no wait saw, or a loop that exited unasked.
	fx.check = (what) => {
		if (fx.errors.length) throw fx.errors[0];
		const dead = fx.inproc.find((l) => l.handle.code !== undefined && !l.asked);
		if (dead) throw new Error(`${what}: the loop exited (${dead.handle.code}) though nothing stopped it${fx.dump()}`);
	};
	// A negative wait: `minutes` of the loop's fake time pass (fx.step, as waitFor moves it), quiet() holding at every
	// step (it fails the test with `what` the moment it doesn't), and the clock must have moved by then. waitFor alone
	// returns at once on a predicate that already holds, so "nothing happens" asserted through it can pass with no time passing.
	fx.assertQuiet = async (minutes, what = "something", quiet = () => true) => {
		const from = fx.clock.now();
		await waitFor(fx, `${minutes} quiet minute(s)`, async () => {
			if (!(await quiet())) throw new Error(`${what} happened ${(fx.clock.now() - from) / 1000} s into ${minutes} quiet minute(s)${fx.dump()}`);
			return fx.clock.now() - from >= minutes * 60_000;
		});
		if (!(fx.clock.now() > from)) throw new Error(`the loop's clock did not move in ${minutes} quiet minute(s): nothing was asserted`);
	};
	// One move: what's already due settles (a turn of the event loop), each `tern wait` looks at its tab; then, if no
	// command started or ended meanwhile (fx.activity) and none is running, the clock goes to its next timer. Otherwise
	// the caller looks again first, so a test sees each state the loop passes through, as it saw a spawned git's.
	fx.step = async () => {
		for (const look of [...fx.waits]) look();
		const before = fx.activity;
		await new Promise((r) => setImmediate(r));
		if (fx.activity !== before) return;
		if (fx.inflight || !fx.clock.next()) await Bun.sleep(1);
	};
	// pred, waited for over turns of the event loop with the clock standing still: for what a test sets up before its
	// loop starts (a verify taking its slot), when the next timer due could be anything's, a check's 20-minute timeout too.
	fx.settled = async (what, pred) => {
		for (let i = 0; i < 1000; i++) { if (await pred()) return; await new Promise((r) => setImmediate(r)); }
		throw new Error(`${what}: not with the clock standing still${fx.dump()}`);
	};
	return fx;
}

// A loop as the plugin runs it, its tabs in session "pane", in this process. Like a spawned loop's: out (what it
// fed to feed.jsonl from its start on, one entry's text per line, after what it printed), err, p.exited and
// p.kill(signal) (a signal to the loop), stop() (drains, as --stop does); and handle, startLoop's. asked: the test
// stopped, signalled or awaited its exit; waitFor fails at once on a loop that exited unasked, rather than time out.
// platform: the OS the loop is told it runs on; macOS by default, whose keep-awake and screen-lock tools the fixture fakes.
// headless: `run --host headless` (no Tern session); bare: `run` with args alone (neither --session nor --host, as a Run from the
// CLI starts); spawnOwner: the fake that starts a headless worker's owner.
// symlink: the loop's fs.symlinkSync, or a stand-in (refuseFileLinks: Windows without symlink rights).
// clock: the loop's own, for a loop that must start at another time than fx.clock says (a second loop's run id); fx.clock by default.
export function startLoop(fx, args = ["--slots", "1"], { flock: lock, platform = "darwin", symlink, bun, headless = false, bare = false, spawnOwner, clock = fx.clock } = {}) {
	const file = join(fx.state, "feed.jsonl"), from = existsSync(file) ? statSync(file).size : 0;
	const loop = { printed: "", err: "" };
	// The machine's startup lock (fileLock on a file) as the kernel keeps it: fx.locks, file → its holder; a test holds
	// one by setting it, or passes its own flock (lock).
	fx.locks ??= new Map();
	const flock = async (f) => {
		if (fx.locks.has(f)) return { code: 75 };
		fx.locks.set(f, loop);
		return { code: 0, release: () => { if (fx.locks.get(f) === loop) fx.locks.delete(f); } };
	};
	const handle = start({
		// loop.via(cmd, opts, run), when a test sets it, sees each of the loop's own commands (run: the fixture's)
		argv: bare ? ["run", ...args] : headless ? ["run", "--host", "headless", ...args] : ["run", "--session", "pane", ...args], cwd: fx.repo, env: fx.env, run: (cmd, opts) => (loop.via ? loop.via(cmd, opts, fx.loopRun) : fx.loopRun(cmd, opts)), spawn: fx.loopSpawn, clock, flock: lock ?? flock, exit: () => {}, platform, ...(symlink && { symlink }), ...(bun && { bun }), ...(spawnOwner && { spawnOwner }),
		stdout: (text) => { loop.printed += `${text}\n`; }, stderr: (text) => { loop.err += `${text?.stack ?? text}\n`; },
	});
	const fed = () => (existsSync(file) ? readFileSync(file).subarray(from).toString().split("\n").filter(Boolean).map((l) => `${JSON.parse(l).text}\n`).join("") : "");
	const ask = (signal) => { loop.asked = true; handle.signal(signal); };
	Object.assign(loop, { handle, p: { exited: handle.exited, kill: (signal = "SIGTERM") => ask(signal) }, stop: () => ask("SIGTERM") });
	Object.defineProperty(loop, "out", { get: () => loop.printed + fed() });
	fx.inproc.push(loop);
	fx.loops.push(loop);
	return loop;
}

// ── roundhouse's own commands, in-process ───────────────────────────────────────────────────
// cli(fx, args, ms, cwd, platform) and status(fx) as test/support/loop-fixture.js's, with the same result ({ code, out, err }: what the
// command printed, a line each) but run in this process, on the fixture's fake commands (fx.loopRun), env and fx.alive:
// next, status, history, tower, waiting, reply, approve, config, task and --dry-run as their mains, verify through fx.verify (its wait
// moves the clock, as waitFor does), and the loop's controls (--slots N, --pause, --resume, --stop, --boost: startLoop, as a
// script's `roundhouse` would start it). Each other is a command in flight, so the fake clock stands still under it, except
// --boost: it waits for the running loop's answer on the clock, so its wait moves the clock, as waitFor does.
// merge, init, doctor, project, supervise and run are the real bin/roundhouse process. A control's SIGTERM from --stop
// would reach this process (the lock names it): the loop tests drain their loops with loop.stop(). platform: the OS a main
// is told it runs on (unblock's tab program), else fx.platform, else this one's. fx.kill, when a test sets it, is the
// kill(pid, signal) reply and the loop's controls get (by default process.kill).
const mains = { next: nextMain, status: statusMain, history: statusMain, tower: towerMain, waiting: replyMain, reply: replyMain, unblock: unblockMain, approve: approveMain, config: configMain, task: taskMain };
export async function cli(fx, args, ms = 15_000, cwd, platform) {
	if (args[0] === "verify") {
		const v = fx.verify(args.slice(1), { cwd: cwd ?? fx.repo });
		await waitFor(fx, `roundhouse ${args.join(" ")}`, () => v.code !== undefined, ms);
		return { code: v.code, out: v.out, err: v.err };
	}
	const own = ["merge", "init", "doctor", "project", "supervise", "run"].includes(args[0]);
	if (own) return processCli(fx, args, ms, cwd);
	const dryRun = args.includes("--dry-run");
	const main = mains[args[0]] ?? (dryRun ? dryMain : null);
	const out = [], err = [];
	const deps = { argv: args, cwd: cwd ?? fx.repo, env: fx.env, run: fx.loopRun, spawn: fx.loopSpawn, alive: fx.alive, platform: platform ?? fx.platform, kill: fx.kill, stdout: (t) => out.push(`${t}\n`), stderr: (t) => err.push(`${t?.stack ?? t}\n`) };
	// roundhouse task run: the loop's clock, and a task's lock as the loops' startup lock is kept (fx.locks); config: its write lock so
	if (args[0] === "task") Object.assign(deps, { clock: fx.clock, flock: memLock(fx) });
	if (args[0] === "config") deps.flock = memLock(fx);
	let code;
	if (main) code = await fx.track(within(main(deps), ms, args.join(" ")));
	else {
		// bin/roundhouse refuses a bare `roundhouse` itself; src/loop/loop.ts takes everything else
		const a = parseArgs(args);
		if (!a.error && !a.help && !a.session && !a.stop && !a.pause && !a.resume && !a.slotsGiven && !a.runId && !a.boost) { err.push(`${paneless}\n`); code = 2; }
		else if (a.boost) {
			const h = start({ ...deps, spawn: fx.loopSpawn, clock: fx.clock, exit: () => {} });
			await waitFor(fx, `roundhouse ${args.join(" ")}`, () => h.code !== undefined, ms);
			code = h.code;
		} else code = await fx.track(within(start({ ...deps, spawn: fx.loopSpawn, clock: fx.clock, exit: () => {} }).exited, ms, args.join(" ")));
	}
	return { code, out: out.join(""), err: err.join("") };
}
// A file lock granted in-process, as fileLock answers: held in fx.locks until released, 75 while another holds it.
export const memLock = (fx) => async (f) => { fx.locks ??= new Map(); if (fx.locks.has(f)) return { code: 75 }; fx.locks.set(f, "cli"); return { code: 0, release: () => fx.locks.delete(f) }; };
export const status = async (fx) => { const r = await cli(fx, ["status", "--json"]); if (r.code) throw new Error(`status --json exit ${r.code}: ${r.err}`); return JSON.parse(r.out); };
// git <args> in the fixture's repo (or -C elsewhere), as a test's own git would run there: its output, trimmed.
export const gitIn = async (fx, ...args) => {
	const r = fx.model.git(args, fx.repo);
	if (r.code) throw new Error(`git ${args.join(" ")}: ${r.err}`);
	return r.out.trim();
};
// `roundhouse reply` signals the lock's pid, this process, with SIGUSR2, once it asked for a clear in the repo's
// replied/: the loops of a fixture with one waiting get it, as only that repo's spawned loop would, and only while
// one holds the lock (as reply reads its owner.json): a loop still starting up has no SIGUSR2 handler yet, so another
// test's reply would end it silently. (A test that wants a tick signals its own loop: loop.p.kill("SIGUSR2").)
const live = new Set();
process.on("SIGUSR2", () => {
	for (const fx of live) {
		const replied = join(fx.state, "replied");
		if (existsSync(replied) && readdirSync(replied).length && fx.loopPid() === process.pid) for (const l of fx.inproc) l.handle.signal("SIGUSR2");
	}
});
