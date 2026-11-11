// The loop's test fixture: a scratch git repo and fake kata, tern, omp and macOS commands on PATH, for
// child-process tests that run the real bin/roundhouse (test/cli.test.js, test/tern-plugin.test.js).
// cleanup() kills what tests left running and removes their fixtures. concurrent() runs a test alongside
// others (each fixture is its own temp repo) and cleans up only the fixtures that test made.
import { test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { availableParallelism, loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { runCommand } from "../src/command.js";

const bun = process.execPath;
const fixtures = [];
// The fakes' names, failing, behind each fixture's bin on PATH: a process that outlives cleanup() (which
// removes that bin) must not fall through to the real kata, which starts a daemon in the dead fixture's
// repo (roundhouse#z9x8), or the real tern, omp or osascript. Shared and never removed, so no orphan outlives it.
const guard = join(tmpdir(), "roundhouse-test-guard");
mkdirSync(guard, { recursive: true });
for (const name of ["kata", "tern", "omp", "osascript", "caffeinate", "ioreg", "pgrep"]) {
	const tmp = join(guard, `${name}.${process.pid}`); // atomic: other test processes may be running it
	writeFileSync(tmp, `#!/bin/sh\necho "$0: this test fixture's fake ${name} is gone" >&2\nexit 127\n`);
	chmodSync(tmp, 0o755);
	renameSync(tmp, join(guard, name));
}
const mine = new AsyncLocalStorage(); // the fixtures the running concurrent test made
// slack(): this machine's CPU share, the 1-minute load per core, at least 1. A latency contract (the Tern block's
// 5 s update bound) stretches by it alone: no process keeps a wall-clock bound on 1/k of a core.
// ponytail: load average lags a sudden burst by up to a minute, and misses contention it doesn't count.
export const slack = () => Math.max(1, loadavg()[0] / availableParallelism());
// Harness deadlines (how long a test waits before calling something broken) aren't contracts: other sessions'
// agents, builds and Terns share the machine and slowed waits that take 2-3 s quiet past 20 s at a load
// average of 15 on 18 cores (roundhouse#v4da), which slack() can't see. Each gets 3x what it names, times
// slack() when it starts.
export const patient = (ms) => ms * 3 * slack();
// A test's own timeout only catches a hang, after its patient waits: 4x what it names, so a concurrent test
// gets 2 min by default. Tests naming none get the check's --timeout (60 s), not bun's 5 s.
export const backstop = (ms) => ms * 4;
export const concurrent = (name, fn, timeout = 30_000) =>
	test.concurrent(name, () => mine.run([], async () => { try { return await fn(); } finally { await cleanup(mine.getStore()); } }), backstop(timeout));
// Register any fixture's synchronous or asynchronous teardown with the active concurrent test.
export const onCleanup = (fn) => mine.getStore().push(fn);

// ── fake commands ───────────────────────────────────────────────────────────────────────────
// kata: state in $FAKE_DIR/kata.json, every call logged to kata.log. While hold-claim exists a
// claim blocks (and writes claim-started), so a test can stop the loop mid-claim. Calls run one
// at a time under kata.json.lock (taken after the holds): the loop and a test's own `kata` call
// write concurrently, and an unlocked load → save would drop the other's change.
const fakeKata = async () => {
	const fs = require("node:fs");
	const dir = process.env.FAKE_DIR, file = `${dir}/kata.json`;
	const argv = process.argv.slice(2);
	fs.appendFileSync(`${dir}/kata.log`, `${argv.join(" ")}\n`);
	let a = argv.filter((x) => x !== "--json"), role = null;
	if (a[0] === "--as") { role = a[1]; a = a.slice(2); }
	const load = () => JSON.parse(fs.readFileSync(file, "utf8"));
	const save = (s) => { const tmp = `${file}.${process.pid}`; fs.writeFileSync(tmp, JSON.stringify(s)); fs.renameSync(tmp, file); };
	const out = (v) => console.log(JSON.stringify(v));
	const sub = a[0] === "label" || a[0] === "meta" ? a[2] : a[1];
	if (a[0] === "show") while (fs.existsSync(`${dir}/hold-show-${a[1]}`)) await Bun.sleep(50);
	if (a[0] === "claim" && fs.existsSync(`${dir}/hold-claim`)) {
		fs.appendFileSync(`${dir}/claim-started`, `${a[1]}\n`);
		while (fs.existsSync(`${dir}/hold-claim`)) await Bun.sleep(50);
	}
	const lock = `${file}.lock`;
	for (;;) {
		try { fs.mkdirSync(lock); break; } catch { if (!fs.existsSync(dir)) process.exit(1); } // cleanup removed the fixture: never spin on it
		try { if (Date.now() - fs.statSync(lock).mtimeMs > 5000) fs.rmSync(lock, { recursive: true, force: true }); } catch {} // a killed holder
		await Bun.sleep(5);
	}
	process.on("exit", () => fs.rmSync(lock, { recursive: true, force: true }));
	const s = load(), i = s.issues[sub];
	switch (a[0]) {
		// ready: open issues nothing open blocks, without needs-human (what next-issue's --no-label asks for)
		case "ready": out(Object.values(s.issues).filter((x) => x.status === "open" && !x.labels.includes("needs-human") && !Object.values(s.issues).some((o) => o.status === "open" && o.blocks?.some((b) => b.short_id === x.short_id)))); break;
		case "list": { const l = a.includes("--label") ? a[a.indexOf("--label") + 1] : null; out({ issues: Object.values(s.issues).filter((x) => x.status === "open" && (!l || x.labels.includes(l))) }); break; }
		case "whoami": out({ actor: "human" }); break;
		case "show":
			if (!i) { console.error(JSON.stringify({ error: { kind: "not_found", code: "issue_not_found", message: "issue not found", exit_code: 4 } })); process.exit(4); }
			out({ issue: i, labels: i.labels.map((label) => ({ label, author: i.labelBy?.[label] ?? null })), children: i.children ?? [], links: [], comments: i.comments ?? [] }); break;
		case "comment": i.comments = [...(i.comments ?? []), { author: process.env.KATA_AUTHOR ?? "human", body: a[a.indexOf("-m") + 1], created_at: "2026-01-03T00:00:00Z" }]; save(s); break;
		case "create": out({ issue: { short_id: "fix1" } }); break;
		case "reopen": i.status = "open"; save(s); break;
		case "close": i.status = "closed"; save(s); break;
		case "claim":
			if (i.owner) { console.error("already owned"); process.exit(5); }
			i.owner = role; save(s);
			break;
		case "unassign":
			if (i.owner !== a[a.indexOf("--expect-owner") + 1]) process.exit(4);
			i.owner = null; save(s);
			break;
		case "label":
			if (a[1] === "rm" && fs.existsSync(`${dir}/fail-label-rm`)) { console.error("label rm failed"); process.exit(1); }
			if (a[1] === "add") { i.labels = [...new Set([...i.labels, a[3]])]; i.labelBy = { ...i.labelBy, [a[3]]: role ?? process.env.KATA_AUTHOR ?? "human" }; }
			else { i.labels = i.labels.filter((l) => l !== a[3]); delete i.labelBy?.[a[3]]; }
			if (a.includes("--comment")) i.comments = [...(i.comments ?? []), { author: role ?? process.env.KATA_AUTHOR ?? "human", body: a[a.indexOf("--comment") + 1], created_at: "2026-01-03T00:00:00Z" }];
			save(s);
			break;
		case "meta": i.metadata[a[3]] = a[4]; save(s); break;
	}
};
// Sessions: 7 is named "pane" (the session fixture loops open their tabs in) and holds block $TERN_PANE (1
// when unset) beside its tabs; `new session NAME` makes one more (named/NAME), and where/<block> says which
// session a tab is in. inspect lists a window among its clients unless no-window exists; refuse-new makes
// tern new fail before it makes anything. A tab is a zsh block until relaunched-<block> exists: then it runs
// `omp --restore <that file's text>`, as Tern relaunches an agent's tab after a restart.
const fakeTern = `#!/bin/sh
echo "tern $*" >> "$FAKE_DIR/tern.log"
case $1 in
inspect)
	out=
	for s in 7 $(ls "$FAKE_DIR/named" 2>/dev/null); do
		blocks=; [ "$s" = 7 ] && blocks="{\\"id\\":\${TERN_PANE:-1},\\"exited\\":null}"
		for f in "$FAKE_DIR"/tabs/*; do
			[ -e "$f" ] || continue
			b=\${f##*/}; w=7; [ -e "$FAKE_DIR/where/$b" ] && w=$(cat "$FAKE_DIR/where/$b"); [ "$w" = pane ] && w=7
			[ "$w" = "$s" ] || continue
			gone=null; [ -e "$FAKE_DIR/closed-$b" ] && gone=1
			run='"program":"/bin/zsh","args":[],"command":null'
			[ -e "$FAKE_DIR/relaunched-$b" ] && run="\\"program\\":\\"omp\\",\\"args\\":[\\"--restore\\",\\"$(cat "$FAKE_DIR/relaunched-$b")\\"],\\"command\\":null"
			blocks="$blocks\${blocks:+,}{\\"id\\":$b,\\"exited\\":$gone,\\"cwd\\":\\"$(cat "$f")\\",$run}"
		done
		name=pane; [ "$s" = 7 ] || name=$s
		out="$out\${out:+,}{\\"id\\":\\"$s\\",\\"name\\":\\"$name\\",\\"tabs\\":[{\\"blocks\\":[$blocks]}]}"
	done
	clients='{"kind":"cli"}'; [ -e "$FAKE_DIR/no-window" ] || clients="$clients,{\\"kind\\":\\"window\\"}"
	printf '{"sessions":[%s],"clients":[%s]}\\n' "$out" "$clients" ;;
new)
	[ -e "$FAKE_DIR/refuse-new" ] && { echo "no window to open a tab in" >&2; exit 1; }
	if [ "$2" = session ]; then
		[ -e "$FAKE_DIR/named/$3" ] && { echo "a session is already called $3" >&2; exit 1; }
		mkdir -p "$FAKE_DIR/named" && : > "$FAKE_DIR/named/$3"
	fi
	# fail-new: tern makes the tab, then fails before answering (as a timeout would)
	n=$(( $(ls "$FAKE_DIR/tabs" | wc -l) + 101 )); printf '%s' "$5" > "$FAKE_DIR/tabs/$n"
	mkdir -p "$FAKE_DIR/where" && printf '%s' "$3" > "$FAKE_DIR/where/$n"
	[ -e "$FAKE_DIR/fail-new" ] && { echo "timed out" >&2; exit 1; }
	echo "{\\"block\\":$n}" ;;
close) [ -e "$FAKE_DIR/fail-close" ] && { echo "no such block" >&2; exit 1; }; : > "$FAKE_DIR/closed-$2" ;;
run) shift 2; nohup sh -c "$1" >/dev/null 2>&1 </dev/null & ;;
esac
exit 0
`;
// omp: a model probe (omp -p ... "Reply with OK.") logs its --model in probe.log and fails bad/*
// selectors the way omp does. A judge call (any other omp -p) records its --model in judge.models, then
// prints judge.answer if it exists; otherwise it fails with a stderr line, so askModel answers null and the loop warns once.
// Otherwise: records itself, waits (at most 60 s) for release-<id>, hands the issue to review, exits 0.
// With cost-<id>, its transcript costs that many USD. With exit-<id>, it exits with that file's code
// at once and leaves the issue as it was. With vanish-<id>, it kills the shell that typed it, so the loop's
// command never writes its status (as when a restart ends it), and exits.
const fakeOmp = `#!/bin/sh
if [ "$1" = -p ]; then
	prev=; for a; do [ "$prev" = --model ] && model=$a; prev=$a; done
	if [ "$prev" = "Reply with OK." ]; then
		echo "$model" >> "$FAKE_DIR/probe.log"
		case $model in bad/*) printf 'Model "%s" not found\\n\\nRun \`omp models find <pattern>\` to search.\\n' "$model" >&2; exit 1;; esac
		echo OK; exit 0
	fi
	echo "$model" >> "$FAKE_DIR/judge.models"
	[ -e "$FAKE_DIR/judge.answer" ] && { cat "$FAKE_DIR/judge.answer"; exit 0; }
	echo "fake judge is down" >&2
	exit 1
fi
for a; do last=$a; done
id=\${last##* }
echo "$$ $last" > "$FAKE_DIR/omp-$id.started"
echo "$(pwd) $ROUNDHOUSE_MANAGED $ROUNDHOUSE_SESSION $(command -v roundhouse)" > "$FAKE_DIR/omp-$id.env"
printf '%s\n' "$@" > "$FAKE_DIR/omp-$id.argv.tmp"
mv "$FAKE_DIR/omp-$id.argv.tmp" "$FAKE_DIR/omp-$id.argv"
t="$FAKE_DIR/no-transcript.jsonl"
if [ -e "$FAKE_DIR/cost-$id" ]; then
	t="$FAKE_DIR/t-$id-$$.jsonl"
	printf '{"type":"message","message":{"role":"assistant","usage":{"cost":{"total":%s}}}}\\n' "$(cat "$FAKE_DIR/cost-$id")" > "$t"
fi
printf '{"id":"s-%s","file":"%s"}' "$id" "$t" > "$ROUNDHOUSE_OMP"
[ -e "$FAKE_DIR/exit-$id" ] && exit "$(cat "$FAKE_DIR/exit-$id")"
[ -e "$FAKE_DIR/vanish-$id" ] && { kill -9 $PPID; exit 0; }
i=0
while [ ! -e "$FAKE_DIR/release-$id" ] && [ -d "$FAKE_DIR" ] && [ $i -lt 600 ]; do sleep 0.1; i=$((i + 1)); done
[ -e "$FAKE_DIR/release-$id" ] || exit 99
kata label add "$id" needs-review >/dev/null
exit 0
`;

// Fixtures live under /tmp, not tmpdir(): bun lists every folder above its script and its working directory as it
// starts, and macOS's per-user tmpdir() gathers other tools' leftovers (190,000 entries here, roundhouse#jsrc). Each
// fake kata, loop and cli call in a fixture there took 0.1 s to start alone and 2 s under this file's load.
const base = `/tmp/roundhouse-cli-${process.getuid()}`;
mkdirSync(base, { recursive: true });

// ownTool: run a private copy of the tool, so a test can change its source under a running loop.
// name: the repo's folder name (the Tern block shows sections by it).
export function fixture(config = {}, { ownTool = false, name = "repo" } = {}) {
	const dir = realpathSync(mkdtempSync(join(base, "fx-")));
	const repo = join(dir, name), bin = join(dir, "bin"), fake = join(dir, "fake");
	for (const d of [repo, bin, join(fake, "tabs"), join(dir, "home")]) mkdirSync(d, { recursive: true });
	const put = (path, text) => { writeFileSync(path, text); chmodSync(path, 0o755); };
	const tool = ownTool ? join(dir, "tool") : join(import.meta.dir, "..");
	if (ownTool) for (const d of ["bin", "src", "libexec", "omp", "prompts"]) cpSync(join(import.meta.dir, "..", d), join(tool, d), { recursive: true });
	put(join(bin, "kata"), `#!${bun}\n(${fakeKata.toString()})();\n`);
	put(join(bin, "tern"), fakeTern);
	put(join(bin, "omp"), fakeOmp);
	for (const name of ["caffeinate", "ioreg"]) put(join(bin, name), "#!/bin/sh\nexit 0\n");
	put(join(bin, "osascript"), `#!/bin/sh\necho "$*" >> "$FAKE_DIR/osascript.log"\n`);
	put(join(bin, "pgrep"), "#!/bin/sh\nexit 1\n");
	writeFileSync(join(repo, ".roundhouse.json"), JSON.stringify({ check: "exit 0", ...config }));
	const issue = { short_id: "g1", title: "Issue one", status: "open", labels: [], owner: null, priority: 1, created_at: "2026-01-01T00:00:00Z", metadata: {} };
	writeFileSync(join(fake, "kata.json"), JSON.stringify({ issues: { g1: issue } }));

	const env = {
		PATH: `${bin}:${guard}:${process.env.PATH}`, HOME: join(dir, "home"), FAKE_DIR: fake,
		ROUNDHOUSE_TIME_SCALE: "0.05", // the loop's 1-5 s polls take 50-250 ms
		ROUNDHOUSE_ROUNDS: join(fake, "rounds.log"), // fx.rounds() waits on these
		GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
		GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t",
	};
	const git = (...args) => { const r = Bun.spawnSync(["git", ...args], { cwd: repo, env }); if (r.exitCode) throw new Error(`git ${args}: ${r.stderr}`); };
	git("init", "-q", "-b", "main");
	mkdirSync(join(repo, ".git/info"), { recursive: true });
	writeFileSync(join(repo, ".git/info/exclude"), ".check/\n");
	git("add", "-A");
	git("commit", "-q", "-m", "init");

	const fx = {
		dir, repo, env, tool, procs: [], loops: [],
		f: (name) => join(fake, name),
		lines: (name) => (existsSync(join(fake, name)) ? readFileSync(join(fake, name), "utf8").split("\n").filter(Boolean) : []),
		issue: () => JSON.parse(readFileSync(join(fake, "kata.json"), "utf8")).issues.g1,
		count: (name, re) => fx.lines(name).filter((l) => re.test(l)).length,
		records: () => { const d = join(repo, ".git/roundhouse/runs"); return existsSync(d) ? readdirSync(d).filter((n) => n.endsWith(".json") && !n.endsWith(".omp.json")) : []; },
		lockDir: join(repo, ".git/roundhouse/loop.lock"),
		loopPid: () => { try { return JSON.parse(readFileSync(join(repo, ".git/roundhouse/loop.lock/owner.json"), "utf8")).pid; } catch { return null; } },
		// bin/roundhouse is a wrapper: a hard kill has to reach the loop it runs, which holds the lock.
		kill9(loop) { try { process.kill(fx.loopPid(), "SIGKILL"); } catch {} loop.p.kill("SIGKILL"); },
		jsonl: () => { const f = join(repo, ".git/roundhouse/log.jsonl"); return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []; },
		// What shows something didn't happen, without a fixed sleep: n of the loop's rounds of `name` (src/loop.js
		// round(): admit, status, pause, window, restart, main) that started after `from` (a fx.mark()) have finished.
		mark: () => fx.lines("rounds.log").length,
		rounds: (name, n = 1, from = fx.mark()) => waitFor(fx, `${n} ${name} round(s) of the loop`, () => {
			let started = 0, done = 0;
			for (const l of fx.lines("rounds.log").slice(from)) if (l === name) started++; else if (l === `${name} done` && done < started) done++;
			return done >= n;
		}),
		release: (id = "g1") => writeFileSync(join(fake, `release-${id}`), ""),
		// detached: its own process group, which cleanup() kills whole, so a loop the wrapper started is gone
		// even if it was killed before writing loop.lock/owner.json (kill9 finds the loop only through that).
		spawn(args, stdin = "ignore", extraEnv = {}) {
			// --no-orphans: a loop whose test run was killed exits (and kills its children) rather than run on, and
			// once its fixture is removed find the real kata, tern and omp on PATH
			const p = Bun.spawn([bun, "--no-orphans", join(tool, "bin/roundhouse"), ...args], { cwd: repo, env: { ...env, ...extraEnv }, stdin, stdout: "pipe", stderr: "pipe", detached: true });
			const run = { p, out: "", err: "", send: (text) => { p.stdin.write(text); p.stdin.flush(); } };
			const pump = async (stream, key) => { const dec = new TextDecoder(); for await (const c of stream) run[key] += dec.decode(c, { stream: true }); };
			run.pumped = Promise.all([pump(p.stdout, "out"), pump(p.stderr, "err")]);
			fx.procs.push(p);
			return run;
		},
		// A loop as the plugin runs it, its tabs in session "pane". Its `out` is what it printed and then what it
		// fed to feed.jsonl from its start on, one entry's text per line; stop() drains it, as --stop does.
		loop(args = ["--slots", "1"]) {
			const file = join(repo, ".git/roundhouse/feed.jsonl"), from = existsSync(file) ? statSync(file).size : 0;
			const run = fx.spawn(["run", "--session", "pane", ...args]);
			let printed = run.out;
			const fed = () => (existsSync(file) ? readFileSync(file).subarray(from).toString().split("\n").filter(Boolean).map((l) => `${JSON.parse(l).text}\n`).join("") : "");
			Object.defineProperty(run, "out", { get: () => printed + fed(), set: (v) => { printed = v; } });
			run.stop = () => run.p.kill("SIGTERM");
			return run;
		},
		dump: () => `\n--- loop stdout/stderr ---\n${fx.loops.map((l) => `${l.out}${l.err}`).join("\n=====\n")}\n--- kata.log ---\n${fx.lines("kata.log").join("\n")}\n--- tern.log ---\n${fx.lines("tern.log").join("\n")}`,
	};
	fixtures.push(fx);
	mine.getStore()?.push(fx);
	return fx;
}
export const startLoop = (fx, args) => { const l = fx.loop(args); fx.loops.push(l); return l; };

export async function within(promise, ms, what) {
	ms = patient(ms);
	let timer;
	const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out after ${Math.round(ms)}ms: ${what}`)), ms); });
	try { return await Promise.race([promise, late]); } finally { clearTimeout(timer); }
}
// A finite command to completion: its exit code and raw output (trim where the text is compared). Live loops use fx.spawn and exited().
export async function cli(fx, args, ms = 15_000) {
	const r = fx.spawn(args);
	const code = await within(r.p.exited, ms, args.join(" "));
	await r.pumped;
	return { code, out: r.out, err: r.err };
}
export async function waitFor(fx, what, pred, ms = 20_000) {
	const end = Date.now() + patient(ms);
	while (!pred()) {
		if (Date.now() > end) throw new Error(`timed out waiting for ${what}${fx.dump()}`);
		await Bun.sleep(50);
	}
}
export const exited = async (fx, loop, what, ms = 25_000) => {
	try { return await within(loop.p.exited, ms, what); } catch (e) { throw new Error(`${e.message}${fx.dump()}`); } finally { await Promise.race([loop.pumped, Bun.sleep(500)]); }
};

// SIGKILLs roots and everything under them, from one ps snapshot taken before any dies (an orphan is reparented
// and lost to the tree): a killed loop's kata, tern or check children would otherwise run on, and once the
// fixture is removed find the real kata, tern and omp on PATH. Roots are only this fixture's live spawns, never a
// pid read from a file, which may since belong to another test's process. runCommand, not Bun.spawnSync, which
// misbehaves under load (roundhouse#3rn5); its deadline keeps a stuck ps or pkill from holding up the run.
async function killTrees(roots) {
	const kids = new Map();
	for (const line of (await runCommand(["/bin/ps", "-axo", "pid=,ppid="], { timeout: 10_000 })).out.split("\n")) {
		const [pid, ppid] = line.trim().split(/\s+/).map(Number);
		kids.set(ppid, [...(kids.get(ppid) ?? []), pid]);
	}
	for (const q = [...roots]; q.length; ) { const pid = q.shift(); try { process.kill(pid, "SIGKILL"); } catch {} q.push(...(kids.get(pid) ?? [])); }
}
export async function cleanup(list = fixtures) {
	for (const fx of list.splice(0)) {
		if (typeof fx === "function") { await fx(); continue; }
		if (fixtures.includes(fx)) fixtures.splice(fixtures.indexOf(fx), 1);
		await killTrees(fx.procs.filter((p) => p.exitCode === null && p.signalCode === null).map((p) => p.pid));
		fx.kill9({ p: { kill() {} } }); // a loop the tree missed: its wrapper is gone, or it was never a spawn's
		for (const p of fx.procs) { try { process.kill(-p.pid, "SIGKILL"); } catch {} } // what left the tree but kept the spawn's group
		if (existsSync(fx.f(".")))
			for (const n of readdirSync(fx.f(".")).filter((n) => /^(omp-.*\.started|check\.pid)$/.test(n))) { try { process.kill(Number(readFileSync(fx.f(n), "utf8").split(" ")[0]), "SIGKILL"); } catch {} }
		await runCommand(["pkill", "-9", "-f", `${fx.dir}/`], { timeout: 10_000 }); // detached ones that name the fixture: a session's sh, a test's sh -c
		rmSync(fx.dir, { recursive: true, force: true });
	}
}
