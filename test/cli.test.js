// Child-process tests of build-loop's shutdown glue: the real bin, loop, core, one-shot and
// next-issue run in a scratch git repo against fake kata, tern, omp and macOS commands.
// The fake agent is a finite shell that runs the loop's own typed command, so the real status
// file is written when it exits. Nothing here touches the live loop, kata, tern or defaults.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pidAlive } from "../src/core.js";

const bun = process.execPath;
const fixtures = [];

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
		try { fs.mkdirSync(lock); break; } catch {}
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
			out({ issue: i, labels: i.labels.map((label) => ({ label })), children: [], links: [], comments: i.comments ?? [] }); break;
		case "comment": i.comments = [...(i.comments ?? []), { author: process.env.KATA_AUTHOR ?? "human", body: a[a.indexOf("-m") + 1], created_at: "2026-01-03T00:00:00Z" }]; save(s); break;
		case "create": out({ issue: { short_id: "fix1" } }); break;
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
			if (a[1] === "add") i.labels = [...new Set([...i.labels, a[3]])];
			else i.labels = i.labels.filter((l) => l !== a[3]);
			save(s);
			break;
		case "meta": i.metadata[a[3]] = a[4]; save(s); break;
	}
};
// Sessions: 7 holds the pane ($TERN_PANE) and its tabs; `new session NAME` makes one more (named/NAME),
// and where/<block> says which session a tab is in. inspect lists a window among its clients unless
// no-window exists; refuse-new makes tern new fail before it makes anything.
const fakeTern = `#!/bin/sh
echo "tern $*" >> "$FAKE_DIR/tern.log"
case $1 in
inspect)
	out=
	for s in 7 $(ls "$FAKE_DIR/named" 2>/dev/null); do
		blocks=; [ "$s" = 7 ] && blocks="{\\"id\\":\${TERN_PANE:-1},\\"exited\\":null}"
		for f in "$FAKE_DIR"/tabs/*; do
			[ -e "$f" ] || continue
			b=\${f##*/}; w=7; [ -e "$FAKE_DIR/where/$b" ] && w=$(cat "$FAKE_DIR/where/$b")
			[ "$w" = "$s" ] || continue
			gone=null; [ -e "$FAKE_DIR/closed-$b" ] && gone=1
			blocks="$blocks\${blocks:+,}{\\"id\\":$b,\\"exited\\":$gone,\\"cwd\\":\\"$(cat "$f")\\"}"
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
// selectors the way omp does. A judge call (any other omp -p) only records its --model in
// judge.models and fails with a stderr line, so askModel answers null and the loop warns once.
// Otherwise: records itself, waits (at most 60 s) for release-<id>, hands the issue to review, exits 0.
// With cost-<id>, its transcript costs that many USD. With exit-<id>, it exits with that file's code
// at once and leaves the issue as it was.
const fakeOmp = `#!/bin/sh
if [ "$1" = -p ]; then
	prev=; for a; do [ "$prev" = --model ] && model=$a; prev=$a; done
	if [ "$prev" = "Reply with OK." ]; then
		echo "$model" >> "$FAKE_DIR/probe.log"
		case $model in bad/*) printf 'Model "%s" not found\\n\\nRun \`omp models find <pattern>\` to search.\\n' "$model" >&2; exit 1;; esac
		echo OK; exit 0
	fi
	echo "$model" >> "$FAKE_DIR/judge.models"
	echo "fake judge is down" >&2
	exit 1
fi
for a; do last=$a; done
id=\${last##* }
echo "$$ $last" > "$FAKE_DIR/omp-$id.started"
echo "$(pwd) $BUILD_LOOP_MANAGED $BUILD_LOOP_SESSION" > "$FAKE_DIR/omp-$id.env"
printf '%s\n' "$@" > "$FAKE_DIR/omp-$id.argv.tmp"
mv "$FAKE_DIR/omp-$id.argv.tmp" "$FAKE_DIR/omp-$id.argv"
t="$FAKE_DIR/no-transcript.jsonl"
if [ -e "$FAKE_DIR/cost-$id" ]; then
	t="$FAKE_DIR/t-$id-$$.jsonl"
	printf '{"type":"message","message":{"role":"assistant","usage":{"cost":{"total":%s}}}}\\n' "$(cat "$FAKE_DIR/cost-$id")" > "$t"
fi
printf '{"id":"s-%s","file":"%s"}' "$id" "$t" > "$BUILD_LOOP_OMP"
[ -e "$FAKE_DIR/exit-$id" ] && exit "$(cat "$FAKE_DIR/exit-$id")"
i=0
while [ ! -e "$FAKE_DIR/release-$id" ] && [ $i -lt 600 ]; do sleep 0.1; i=$((i + 1)); done
[ -e "$FAKE_DIR/release-$id" ] || exit 99
kata label add "$id" needs-review >/dev/null
exit 0
`;

// ownTool: run a private copy of the tool, so a test can change its source under a running loop.
function fixture(config = {}, { ownTool = false } = {}) {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "build-loop-cli-")));
	const repo = join(dir, "repo"), bin = join(dir, "bin"), fake = join(dir, "fake");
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
	writeFileSync(join(repo, ".build-loop.json"), JSON.stringify({ check: "exit 0", ...config }));
	const issue = { short_id: "g1", title: "Issue one", status: "open", labels: [], owner: null, priority: 1, created_at: "2026-01-01T00:00:00Z", metadata: {} };
	writeFileSync(join(fake, "kata.json"), JSON.stringify({ issues: { g1: issue } }));

	const env = {
		PATH: `${bin}:${process.env.PATH}`, HOME: join(dir, "home"), FAKE_DIR: fake, TERN_PANE: "1",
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
		records: () => { const d = join(repo, ".git/build-loop/runs"); return existsSync(d) ? readdirSync(d).filter((n) => n.endsWith(".json") && !n.endsWith(".omp.json")) : []; },
		lockDir: join(repo, ".git/build-loop/loop.lock"),
		loopPid: () => { try { return JSON.parse(readFileSync(join(repo, ".git/build-loop/loop.lock/owner.json"), "utf8")).pid; } catch { return null; } },
		// bin/build-loop is a wrapper: a hard kill has to reach the loop it runs, which holds the lock.
		kill9(loop) { try { process.kill(fx.loopPid(), "SIGKILL"); } catch {} loop.p.kill("SIGKILL"); },
		jsonl: () => { const f = join(repo, ".git/build-loop/log.jsonl"); return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []; },
		release: (id = "g1") => writeFileSync(join(fake, `release-${id}`), ""),
		spawn(args, stdin = "ignore") {
			const p = Bun.spawn([bun, join(tool, "bin/build-loop"), ...args], { cwd: repo, env, stdin, stdout: "pipe", stderr: "pipe" });
			const run = { p, out: "", err: "", send: (text) => { p.stdin.write(text); p.stdin.flush(); } };
			const pump = async (stream, key) => { const dec = new TextDecoder(); for await (const c of stream) run[key] += dec.decode(c, { stream: true }); };
			run.pumped = Promise.all([pump(p.stdout, "out"), pump(p.stderr, "err")]);
			fx.procs.push(p);
			return run;
		},
		loop: (args = ["--slots", "1"]) => fx.spawn(args, "pipe"),
		async stop() { const run = fx.spawn(["--stop"]); const code = await within(run.p.exited, 15_000, "--stop"); await run.pumped; return { code, out: run.out.trim(), err: run.err.trim() }; },
		dump: () => `\n--- loop stdout/stderr ---\n${fx.loops.map((l) => `${l.out}${l.err}`).join("\n=====\n")}\n--- kata.log ---\n${fx.lines("kata.log").join("\n")}\n--- tern.log ---\n${fx.lines("tern.log").join("\n")}`,
	};
	fixtures.push(fx);
	return fx;
}
const startLoop = (fx, args) => { const l = fx.loop(args); fx.loops.push(l); return l; };

async function within(promise, ms, what) {
	let timer;
	const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms: ${what}`)), ms); });
	try { return await Promise.race([promise, late]); } finally { clearTimeout(timer); }
}
async function waitFor(fx, what, pred, ms = 20_000) {
	const end = Date.now() + ms;
	while (!pred()) {
		if (Date.now() > end) throw new Error(`timed out waiting for ${what}${fx.dump()}`);
		await Bun.sleep(50);
	}
}
const exited = async (fx, loop, what, ms = 25_000) => {
	try { return await within(loop.p.exited, ms, what); } catch (e) { throw new Error(`${e.message}${fx.dump()}`); } finally { await Promise.race([loop.pumped, Bun.sleep(500)]); }
};

afterEach(() => {
	for (const fx of fixtures.splice(0)) {
		fx.kill9({ p: { kill() {} } });
		for (const p of fx.procs) { try { p.kill("SIGKILL"); } catch {} }
		if (existsSync(fx.f(".")))
			for (const n of readdirSync(fx.f(".")).filter((n) => /^omp-.*\.started$/.test(n))) { try { process.kill(Number(readFileSync(fx.f(n), "utf8").split(" ")[0]), "SIGKILL"); } catch {} }
		rmSync(fx.dir, { recursive: true, force: true });
	}
});

// ── drain: the loop outlives the running agent, then finalizes it and exits ─────────────────
describe("graceful shutdown", () => {
	const triggers = {
		"q on stdin": (fx, loop) => loop.send("q\n"),
		SIGTERM: (fx, loop) => loop.p.kill("SIGTERM"),
		"--stop": async (fx, loop) => {
			const pid = fx.loopPid(); // the loop under the bin/build-loop wrapper
			const r = await fx.stop();
			expect(r).toMatchObject({ code: 0 });
			expect(r.out).toContain(`Asked build loop ${pid} to drain`);
		},
	};
	for (const [name, trigger] of Object.entries(triggers)) {
		test(`${name} waits for the running agent and starts no evaluator`, async () => {
			const fx = fixture();
			const loop = startLoop(fx);
			await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
			expect(fx.issue()).toMatchObject({ owner: "generator" });

			await trigger(fx, loop);
			await waitFor(fx, "the drain notice", () => loop.out.includes("Draining"));
			await Bun.sleep(3500); // longer than the loop's 2 s status poll
			expect(loop.p.exitCode).toBeNull();
			expect(existsSync(fx.lockDir)).toBe(true);
			expect(fx.jsonl()).toHaveLength(0);

			fx.release(); // the agent ends: it marks g1 needs-review, which an undrained loop would hand to an evaluator
			expect(await exited(fx, loop, "the loop to exit after the agent ended")).toBe(0);

			expect(fx.jsonl()).toMatchObject([{ id: "g1", role: "generator", exit: 0, labels: ["needs-review"] }]);
			expect(fx.count("kata.log", /\bclaim\b/)).toBe(1);
			expect(fx.count("kata.log", /\bunassign g1 --expect-owner generator/)).toBe(1);
			expect(fx.count("tern.log", /^tern run /)).toBe(1);
			expect(existsSync(fx.f("omp-g1.started")) && !readdirSync(fx.f(".")).some((n) => /^omp-.*\.started$/.test(n) && n !== "omp-g1.started")).toBe(true);
			expect(fx.issue()).toMatchObject({ owner: null, labels: ["needs-review"] });
			expect(fx.records()).toEqual([]);
			expect(existsSync(fx.lockDir)).toBe(false);
		}, 60_000);
	}

	test("a stop that arrives during next-issue --claim releases the claim before the loop exits", async () => {
		const fx = fixture();
		writeFileSync(fx.f("hold-claim"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "kata claim to be pending", () => existsSync(fx.f("claim-started")));

		loop.p.kill("SIGTERM");
		await waitFor(fx, "the drain notice", () => loop.out.includes("Draining"));
		await Bun.sleep(1500);
		expect(loop.p.exitCode).toBeNull(); // the claim is still in flight: the loop must wait for it

		rmSync(fx.f("hold-claim")); // the claim lands
		expect(await exited(fx, loop, "the loop to exit after releasing the claim")).toBe(0);

		expect(fx.issue()).toMatchObject({ owner: null, labels: [] }); // no owner, no generating lane
		expect(fx.count("kata.log", /\bunassign g1 --expect-owner generator/)).toBe(1);
		expect(fx.count("tern.log", /^tern (new|run) /)).toBe(0);
		expect(fx.records()).toEqual([]);
		expect(fx.jsonl()).toEqual([]);
	}, 60_000);

	for (const [name, detach] of Object.entries({ q: (fx, loop) => loop.send("q\n"), "Ctrl-C": (fx) => process.kill(fx.loopPid(), "SIGINT") })) {
		test(`after a SIGTERM drain, a single ${name} detaches and leaves the session running`, async () => {
			const fx = fixture();
			const loop = startLoop(fx);
			await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
			loop.p.kill("SIGTERM");
			await waitFor(fx, "the drain notice", () => loop.out.includes("Draining"));
			await detach(fx, loop);
			expect(await exited(fx, loop, "the loop to detach")).toBe(0);
			expect(loop.out).toContain("Detaching: 1 session left running");
			const agent = Number(readFileSync(fx.f("omp-g1.started"), "utf8").split(" ")[0]);
			expect(pidAlive(agent)).toBe(true);
			expect(fx.records()).toHaveLength(1);
		}, 60_000);
	}

	test("a drain stops a hung main check and exits without it; the next loop runs that check again", async () => {
		const fx = fixture({ check: `sleep 600 & echo $! > "$FAKE_DIR/check.pid"; wait` });
		const sha = gitIn(fx, "rev-parse", "main");
		const loop = startLoop(fx);
		await waitFor(fx, "the main check to start", () => existsSync(fx.f("check.pid")));
		const check = Number(readFileSync(fx.f("check.pid"), "utf8"));
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		loop.send("q\n");
		await waitFor(fx, "the drain notice", () => loop.out.includes("Draining"));
		fx.release();
		expect(await exited(fx, loop, "the loop to exit with the check still hung")).toBe(0);
		expect(loop.out).toContain("stopped by the drain");
		expect(pidAlive(check)).toBe(false);
		expect(checksFile(fx)?.results?.[sha]).toBeUndefined(); // never ok, and nothing to delay the rerun

		rmSync(fx.f("check.pid"));
		startLoop(fx);
		await waitFor(fx, "the next loop to run the check again", () => existsSync(fx.f("check.pid")));
	}, 60_000);
});

describe("worker model", () => {
	const hostile = `x'; touch "$FAKE_DIR/pwned"; '$(touch "$FAKE_DIR/pwned")`;
	// [config, extra args, worker --model, selectors probed (each once)]
	const cases = {
		"unset adds no flag": [{}, [], null, ["pi/smol"]],
		"project config is passed": [{ model: "proj/model" }, [], "proj/model", ["pi/smol", "proj/model"]],
		"--model beats config and is shell-safe": [{ model: "proj/model" }, ["--model", hostile], hostile, ["pi/smol", hostile]],
		"a selector shared by every role is probed once": [{}, ["--model", "pi/smol"], "pi/smol", ["pi/smol"]],
	};
	for (const [name, [config, extra, want, probed]] of Object.entries(cases)) {
		test(name, async () => {
			const fx = fixture(config);
			const loop = startLoop(fx, ["--slots", "1", ...extra]);
			await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.argv")));
			const argv = fx.lines("omp-g1.argv");
			expect(argv.includes("--model")).toBe(want !== null);
			if (want !== null) expect(argv[argv.indexOf("--model") + 1]).toBe(want);
			expect(existsSync(fx.f("pwned"))).toBe(false);
			expect(fx.lines("probe.log").sort()).toEqual(probed.sort());
			loop.send("q\n");
			fx.release();
			expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		}, 60_000);
	}

	// [config, extra args, roles named, selectors probed]
	const refused = {
		"--model": [{}, ["--model", "bad/typo"], "generator, evaluator", ["bad/typo", "pi/smol"]],
		"config model": [{ model: "bad/typo" }, [], "generator, evaluator", ["bad/typo", "pi/smol"]],
		"--judge-model": [{}, ["--judge-model", "bad/typo"], "judge", ["bad/typo"]],
		"config model.evaluator": [{ model: { evaluator: "bad/typo", judge: "ok/j" } }, [], "evaluator", ["bad/typo", "ok/j"]],
	};
	for (const [name, [config, extra, roles, probed]] of Object.entries(refused)) {
		test(`an unknown ${name} selector exits non-zero before claiming anything, naming it and its roles`, async () => {
			const fx = fixture(config);
			const loop = startLoop(fx, ["--slots", "1", ...extra]);
			expect(await exited(fx, loop, "the loop to refuse")).not.toBe(0);
			expect(loop.err).toContain(`Model bad/typo (${roles}) failed its startup probe: Model "bad/typo" not found`);
			expect(fx.lines("probe.log").sort()).toEqual(probed);
			expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
			expect(fx.count("tern.log", /^tern /)).toBe(0);
			expect(fx.issue()).toMatchObject({ owner: null, labels: [] });
			expect(existsSync(fx.lockDir)).toBe(false);
		}, 30_000);
	}

	// The Tern block shows a stopped project's failed start from status --json; a lock held elsewhere is one too.
	test("a failed start leaves its error for status --json until a loop gets through startup", async () => {
		const fx = fixture({ model: "bad/typo" });
		const statusJson = async () => { const s = fx.spawn(["status", "--json"]); await s.p.exited; await s.pumped; return JSON.parse(s.out); };
		expect(await exited(fx, startLoop(fx), "the loop to refuse")).toBe(1);
		const failed = await statusJson();
		expect(failed.running).toBe(false);
		expect(failed.startError.error).toContain("Model bad/typo (generator, evaluator) failed its startup probe");
		const text = fx.spawn(["status"]);
		await text.p.exited; await text.pumped;
		expect(text.out).toContain("Last start failed: Model bad/typo (generator, evaluator) failed its startup probe");

		writeFileSync(join(fx.repo, ".build-loop.json"), JSON.stringify({ check: "exit 0" }));
		const loop = startLoop(fx);
		await waitFor(fx, "the loop to launch", () => existsSync(fx.f("omp-g1.argv")));
		expect(existsSync(join(fx.repo, ".git/build-loop/start-error.json"))).toBe(false);
		expect((await statusJson()).startError).toBe(null);
		const second = startLoop(fx);
		expect(await exited(fx, second, "the second loop to refuse")).toBe(1);
		expect(second.err).toContain("Another build loop is running");
		expect((await statusJson()).startError).toBe(null); // not shown while one runs
		loop.send("q\n");
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect((await statusJson()).startError).toBe(null); // the loop that ran took the second one's error with it
	}, 60_000);

	test("role flags pick each role's model, the judge keeps its own, and status and history show them", async () => {
		const fx = fixture({ model: { default: "cfg/default", judge: "cfg/judge" } });
		setKata(fx, (s) => { s.issues.g2 = { ...s.issues.g1, short_id: "g2", title: "Issue two", created_at: "2026-01-02T00:00:00Z" }; });
		const loop = startLoop(fx, ["--slots", "2", "--model", "cli/model", "--generator-model", "gen/A", "--evaluator-model", "eval/B"]);
		await waitFor(fx, "the generator", () => existsSync(fx.f("omp-g1.argv")));
		const argv = fx.lines("omp-g1.argv");
		expect(argv[argv.indexOf("--model") + 1]).toBe("gen/A");
		await waitFor(fx, "the clash check's judge call", () => fx.lines("judge.models").length > 0);
		expect(new Set(fx.lines("judge.models"))).toEqual(new Set(["cfg/judge"]));
		await waitFor(fx, "the judge failure warning", () => loop.out.includes("The judge model cfg/judge failed (fake judge is down)"));
		expect(fx.lines("probe.log").sort()).toEqual(["cfg/judge", "eval/B", "gen/A"]);
		const status = fx.spawn(["status"]);
		await status.p.exited; await status.pumped;
		expect(status.out).toMatch(/generator g1 .*model gen\/A/);

		fx.release(); // g1 goes to review: the evaluator takes it
		await waitFor(fx, "both sessions to finish", () => fx.jsonl().filter((r) => r.id === "g1").length >= 2);
		loop.send("q\n");
		fx.release("g2");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.jsonl().filter((r) => r.id === "g1").slice(0, 2)).toMatchObject([{ role: "generator", model: "gen/A" }, { role: "evaluator", model: "eval/B" }]);
		const history = fx.spawn(["history"]);
		await history.p.exited; await history.pumped;
		expect(history.out).toMatch(/evaluator g1 .*model eval\/B/);
		expect(history.out).toMatch(/generator g1 .*model gen\/A/);
		expect(loop.out.split("The judge model cfg/judge failed").length - 1).toBe(1);
	}, 60_000);

	test("a bad model shape stops the loop at startup", async () => {
		const fx = fixture({ model: { generator: "a/b", planner: "c/d" } });
		const loop = startLoop(fx, ["--slots", "1"]);
		expect(await exited(fx, loop, "the loop to refuse")).not.toBe(0);
		expect(loop.err + loop.out).toContain("model must be");
		expect(existsSync(fx.f("omp-g1.argv"))).toBe(false);
	}, 30_000);
});

// ── status --json: the running loop's board, saved for readers ─────────────────────────────
const status = async (fx) => { const r = fx.spawn(["status", "--json"]); await r.p.exited; await r.pumped; return JSON.parse(r.out); };
const until = async (fx, what, pred) => { const end = Date.now() + 20_000; let s; while (!pred(s = await status(fx))) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(s)}${fx.dump()}`); await Bun.sleep(100); } return s; };
describe("status --json", () => {
	const board = ["slots", "pane", "session", "draining", "paused", "idle", "waitingForWindow", "waits", "checking", "waitingOnYou"];

	test("reports slots, pane, waits, a main check, issues waiting on you and draining while running; null once stopped", async () => {
		const fx = fixture({ check: `while [ -e "$FAKE_DIR/hold-check" ]; do sleep 0.1; done` });
		writeFileSync(fx.f("hold-check"), "");
		fx.env.TERN_PANE = "42";
		setKata(fx, (s) => {
			s.issues.g2 = { ...s.issues.g1, short_id: "g2", title: "Issue two", created_at: "2026-01-02T00:00:00Z" };
			s.issues.h1 = { ...s.issues.g1, short_id: "h1", title: "Question", labels: ["needs-human"], metadata: { "work.attention_msg": "pick a name" } };
		});
		const sha = gitIn(fx, "rev-parse", "main");
		const loop = startLoop(fx, ["--slots", "3"]);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const s = await until(fx, "the board", (s) => s.waits?.length && s.idle?.slots === 2 && s.checking && s.waitingOnYou?.length); // once g2's claim is given back
		expect(s).toMatchObject({
			running: true, slots: 3, pane: 42, draining: false, paused: false, checking: sha,
			idle: { slots: 2, reason: null }, // g2 waits for g1, so two slots are free with something still to admit
			waits: [{ id: "g2", with: "g1", why: "no changed files to compare and the model didn't answer" }],
			waitingOnYou: [{ id: "h1", title: "Question", why: "pick a name" }],
		});
		expect(s.active.find((a) => a.id === "g1")).toMatchObject({ alert: null }); // g2's record may still be on disk while its claim is given back

		loop.send("q\n");
		const d = await until(fx, "draining", (s) => s.draining);
		expect(d).toMatchObject({ draining: true, idle: null });
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		const after = await status(fx);
		expect(after.running).toBe(false);
		for (const k of board) expect(after[k]).toBeNull();
	}, 60_000);

	test("says free slots are idle because nothing is ready", async () => {
		const fx = fixture();
		setKata(fx, (s) => { s.issues.g1.labels = ["needs-human"]; });
		const loop = startLoop(fx, ["--slots", "2"]);
		const s = await until(fx, "nothing ready", (s) => s.idle?.reason && !s.checking && s.waitingOnYou?.length); // the startup main check and the waiting list settle on their own schedule
		expect(s).toMatchObject({ running: true, slots: 2, pane: 1, idle: { slots: 2, reason: "nothing is ready" }, waits: [], checking: null, waitingOnYou: [{ id: "g1" }] });
		loop.send("q\n");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 30_000);
});

// ── headless: build-loop run, as a supervisor starts it ─────────────────────────────────────
describe("build-loop run (no terminal)", () => {
	// Piped stdout and stderr, no stdin and no TERN_PANE: what a supervisor gives it.
	const headless = (fx, args = []) => { delete fx.env.TERN_PANE; const l = fx.spawn(["run", "--session", "T", ...args]); fx.loops.push(l); return l; };
	const feed = (fx) => { const f = join(fx.repo, ".git/build-loop/feed.jsonl"); return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []; };
	const sessionOf = (fx) => (existsSync(fx.f("where")) ? readdirSync(fx.f("where")).map((b) => readFileSync(fx.f(`where/${b}`), "utf8")) : []);

	test("takes the lock, launches the ready issues in Tern session T (made by the first launch) and feeds feed.jsonl, never stdout", async () => {
		const fx = fixture();
		writeFileSync(fx.f("no-window"), ""); // no Tern window: tern still opens tabs, so it launches as usual
		setKata(fx, (s) => { s.issues.e1 = { ...s.issues.g1, short_id: "e1", title: "Issue e", labels: ["needs-review"] }; });
		const loop = headless(fx, ["--slots", "2"]);
		await waitFor(fx, "both agents to start", () => existsSync(fx.f("omp-g1.started")) && existsSync(fx.f("omp-e1.started")));
		expect(await status(fx)).toMatchObject({ running: true, slots: 2, pane: null, session: "T", waitingForWindow: false });
		expect(fx.lines("tern.log").filter((l) => /^tern new /.test(l))).toEqual([expect.stringMatching(/^tern new session T --cwd .*\/e1 --json$/), expect.stringMatching(/^tern new tab T --cwd .*\/g1 --json$/)]);
		expect(sessionOf(fx)).toEqual(["T", "T"]); // no other session got a tab
		await waitFor(fx, "both launches in the feed", () => ["g1", "e1"].every((id) => feed(fx).some((e) => e.issue === id && e.text.includes("▶"))));
		fx.release("g1");
		fx.release("e1");
		await waitFor(fx, "both outcomes in the feed", () => ["g1", "e1"].every((id) => feed(fx).some((e) => e.issue === id && e.text.includes("→ review"))));
		expect((await fx.stop()).code).toBe(0);
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		const entries = feed(fx);
		for (const e of entries) expect(Object.keys(e)).toEqual(["time", "level", "issue", "text"]);
		expect(entries.some((e) => e.text.includes("Draining") && e.level === "warn")).toBe(true);
		expect(entries.some((e) => /\x1b\[/.test(e.text))).toBe(false);
		expect(loop.out).toBe("");
		expect(loop.err).toBe("");
	}, 60_000);

	test("an alert goes to the feed, the macOS notification and the notify hook", async () => {
		const fx = fixture({ check: "exit 1", notify: `printf '%s\\n' "$1" >> "$FAKE_DIR/hook.log"` });
		setKata(fx, (s) => { delete s.issues.g1; });
		const loop = headless(fx);
		await waitFor(fx, "the alert in the feed", () => feed(fx).some((e) => e.level === "alert" && e.text.startsWith("main fails the check")));
		await waitFor(fx, "the hook", () => fx.lines("hook.log").some((l) => l.startsWith("main fails the check")));
		expect(fx.lines("osascript.log").some((l) => l.includes("main fails the check"))).toBe(true);
		expect((await fx.stop()).code).toBe(0);
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(loop.out).toBe("");
	}, 30_000);

	test("when Tern can't open a tab with no window open it waits, counting no infrastructure failure, and launches once a window opens", async () => {
		const fx = fixture({ limits: { infra: 1 } }); // one counted failure would drain it
		writeFileSync(fx.f("no-window"), "");
		writeFileSync(fx.f("refuse-new"), "");
		const loop = headless(fx, ["--slots", "1"]);
		const s = await until(fx, "waiting for a window", (s) => s.waitingForWindow && s.idle?.slots === 1); // once the claim is given back
		expect(s).toMatchObject({ running: true, draining: false, idle: { slots: 1, reason: "waiting for a Tern window" } });
		await waitFor(fx, "the claim given back", () => fx.issue().owner === null && !fx.issue().labels.includes("generating"));
		expect(feed(fx).some((e) => e.text.includes("Waiting for a Tern window"))).toBe(true);
		await Bun.sleep(3000); // a few window checks: still nothing launched or claimed again
		expect(existsSync(fx.f("omp-g1.started"))).toBe(false);
		expect(fx.count("tern.log", /^tern new /)).toBe(1);
		const counters = join(fx.repo, ".git/build-loop/counters.json");
		expect(existsSync(counters) ? JSON.parse(readFileSync(counters, "utf8")).infra : 0).toBe(0);
		rmSync(fx.f("refuse-new"));
		rmSync(fx.f("no-window"));
		await waitFor(fx, "the agent to start once a window opens", () => existsSync(fx.f("omp-g1.started")));
		expect((await status(fx)).waitingForWindow).toBe(false);
		expect(sessionOf(fx)).toEqual(["T"]);
		fx.release();
		expect((await fx.stop()).code).toBe(0);
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(loop.out).toBe("");
	}, 60_000);
});

// ── control from another terminal: --stop [--now], --pause, --resume ────────────────────────
describe("--stop, --pause and --resume", () => {
	const ctl = async (fx, ...args) => { const r = fx.spawn(args); const code = await within(r.p.exited, 15_000, args.join(" ")); await r.pumped; return { code, out: r.out.trim(), err: r.err.trim() }; };
	const runs = (fx) => fx.lines("tern.log").filter((l) => /^tern run /.test(l));
	const pauseFile = (fx) => join(fx.repo, ".git/build-loop/paused");

	test("say so when no loop runs; --now goes only with --stop", async () => {
		const fx = fixture();
		for (const args of [["--stop"], ["--stop", "--now"], ["--pause"], ["--resume"]]) {
			const r = await ctl(fx, ...args);
			expect(r.code).toBe(1);
			expect(r.err).toContain("No build loop is running");
		}
		expect((await ctl(fx, "--now")).code).toBe(2);
	}, 30_000);

	test("a paused loop finalizes its running generator but launches neither its evaluator nor another ready issue until --resume", async () => {
		const fx = fixture();
		const loop = startLoop(fx, ["--slots", "2"]);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const pid = fx.loopPid();
		const r = await ctl(fx, "--pause");
		expect(r.code).toBe(0);
		expect(r.out).toContain(`Paused build loop ${pid}`);
		await waitFor(fx, "the pause notice", () => loop.out.includes("⏸ Paused"));
		setKata(fx, (s) => { s.issues.g2 = { short_id: "g2", title: "Issue two", status: "open", labels: [], owner: null, priority: 1, created_at: "2026-01-02T00:00:00Z", metadata: {} }; }); // ready, with a slot free
		fx.release(); // g1 ends: it marks itself needs-review, which an unpaused loop hands to an evaluator
		await waitFor(fx, "g1 to be finalized", () => fx.jsonl().length === 1);
		await Bun.sleep(3000);
		expect(runs(fx)).toHaveLength(1);
		expect(fx.issue()).toMatchObject({ owner: null, labels: ["needs-review"] });
		expect(await status(fx)).toMatchObject({ running: true, paused: true, idle: { slots: 2, reason: "paused" } });

		expect(await ctl(fx, "--resume")).toMatchObject({ code: 0, out: `Resumed build loop ${pid}.` });
		const launched = () => runs(fx).slice(1).map((l) => /build-loop-next (\w+ \w+)/.exec(l)[1]);
		await waitFor(fx, "both to launch", () => launched().includes("evaluator g1") && launched().includes("generator g2")); // the fake evaluator may run again: it leaves g1 in review
		expect(loop.out).toContain("▶ Resumed");
		expect((await status(fx)).paused).toBe(false);
		loop.send("q\n");
		fx.release("g2");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a pause survives a self-restart and a loop started after the paused one stops starts unpaused", async () => {
		const fx = fixture({}, { ownTool: true });
		setKata(fx, (s) => { s.issues.g1.labels = ["needs-human"]; }); // nothing ready yet
		const loop = startLoop(fx);
		await until(fx, "the loop to run", (s) => s.running && s.paused === false);
		expect((await ctl(fx, "--pause")).code).toBe(0);
		await until(fx, "paused", (s) => s.paused);
		setKata(fx, (s) => { s.issues.g1.labels = []; }); // ready: a loop that isn't paused launches it
		const pid = fx.loopPid();
		const f = join(fx.tool, "src/loop.js");
		writeFileSync(f, `${readFileSync(f, "utf8")}\n`);
		await waitFor(fx, "the loop to restart", () => loop.out.includes("↻ restarting") && fx.loopPid() && fx.loopPid() !== pid);
		await waitFor(fx, "the restarted loop to say it's paused", () => loop.out.split("⏸ Paused").length === 3);
		const s = await until(fx, "the restarted loop's board", (s) => s.running && s.pid !== pid && s.paused !== null);
		expect(s).toMatchObject({ paused: true });
		await Bun.sleep(3000);
		expect(runs(fx)).toHaveLength(0);
		loop.send("q\n");
		expect(await exited(fx, loop, "the paused loop to exit")).toBe(0);
		expect(existsSync(pauseFile(fx))).toBe(true); // what a later loop must not obey

		const next = startLoop(fx);
		await waitFor(fx, "the next loop to launch g1", () => existsSync(fx.f("omp-g1.started")));
		expect((await status(fx)).paused).toBe(false);
		expect(existsSync(pauseFile(fx))).toBe(false);
		next.send("q\n");
		fx.release();
		expect(await exited(fx, next, "the next loop to exit")).toBe(0);
	}, 90_000);

	test("--stop --now exits at once, leaving the running session for the next loop", async () => {
		const fx = fixture();
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const pid = fx.loopPid();
		const r = await ctl(fx, "--stop", "--now");
		expect(r.code).toBe(0);
		expect(r.out).toContain(`Asked build loop ${pid} to exit now`);
		expect(await exited(fx, loop, "the loop to exit now", 10_000)).toBe(0);
		expect(loop.out).toContain("Detaching: 1 session left running");
		expect(pidAlive(Number(readFileSync(fx.f("omp-g1.started"), "utf8").split(" ")[0]))).toBe(true);
		expect(fx.records().map((n) => readRecord(fx, n))).toMatchObject([{ id: "g1", state: "running" }]);
		expect(existsSync(fx.lockDir)).toBe(false);

		const next = startLoop(fx);
		await waitFor(fx, "the next loop to pick the session up", () => next.out.includes("picked up from the last run"));
		next.send("q\n");
		fx.release();
		expect(await exited(fx, next, "the next loop to finalize and exit")).toBe(0);
		expect(fx.jsonl()).toMatchObject([{ id: "g1", exit: 0 }]);
		expect(runs(fx)).toHaveLength(1);
	}, 60_000);

	test("--stop --now during a claim waits for the claim to be recorded, then exits", async () => {
		const fx = fixture();
		writeFileSync(fx.f("hold-claim"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "kata claim to be pending", () => existsSync(fx.f("claim-started")));
		expect((await ctl(fx, "--stop", "--now")).code).toBe(0);
		await waitFor(fx, "the deferred exit notice", () => loop.out.includes("Asked to exit now"));
		await Bun.sleep(1500);
		expect(loop.p.exitCode).toBeNull(); // the claim is still in flight
		rmSync(fx.f("hold-claim")); // the claim lands
		expect(await exited(fx, loop, "the loop to exit after the claim")).toBe(0);
		expect(loop.out).not.toContain("is blocked");
		expect(fx.issue()).toMatchObject({ owner: "generator" });
		expect(fx.records().map((n) => readRecord(fx, n))).toMatchObject([{ id: "g1", state: "running" }]);
	}, 60_000);
});

// ── restart ─────────────────────────────────────────────────────────────────────────────────
describe("restart", () => {
	test("a run that finished while no loop ran is finalized once", async () => {
		const fx = fixture();
		const first = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		first.send("q\nq\n"); // drain, then detach: leaves the agent running
		expect(await exited(fx, first, "the first loop to detach", 15_000)).toBe(0);
		expect(fx.records()).toHaveLength(1);
		const rec = JSON.parse(readFileSync(join(fx.repo, ".git/build-loop/runs", fx.records()[0]), "utf8"));
		expect(rec.state).toBe("running");
		expect(fx.jsonl()).toEqual([]);

		fx.release();
		await waitFor(fx, "the agent's status file", () => existsSync(rec.statusFile), 15_000);

		const second = startLoop(fx);
		await waitFor(fx, "the second loop to pick the run up", () => second.out.includes("picked up from the last run"));
		second.send("q\n");
		expect(await exited(fx, second, "the second loop to finalize and exit")).toBe(0);

		expect(fx.jsonl()).toMatchObject([{ id: "g1", runId: rec.runId, exit: 0, omp: { session: "s-g1" } }]); // the omp sidecar sat in runs/ across the restart
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(1);
		expect(fx.count("kata.log", /\bunassign g1 --expect-owner generator/)).toBe(1);
		expect(fx.count("tern.log", /^tern run /)).toBe(1);
		expect(fx.issue()).toMatchObject({ owner: null, labels: ["needs-review"] });
		expect(fx.records()).toEqual([]);
		expect(existsSync(rec.statusFile)).toBe(false);
	}, 90_000);
});

// ── self-restart: bin/build-loop restarts the loop when its own source changes ──────────────
describe("self-restart", () => {
	const change = (fx, code = "") => { const f = join(fx.tool, "src/loop.js"); writeFileSync(f, `${readFileSync(f, "utf8")}\n${code}\n`); };
	const noticed = (fx, loop) => waitFor(fx, "the change to be noticed", () => loop.out.includes("own files changed"));
	const restarted = (fx, loop, pid) => waitFor(fx, "the loop to restart", () => loop.out.includes("↻ restarting") && fx.loopPid() && fx.loopPid() !== pid);
	const runs = (fx) => fx.lines("tern.log").filter((l) => /^tern run /.test(l));
	const issue = (id) => ({ short_id: id, title: `Issue ${id}`, status: "open", labels: [], owner: null, priority: 1, created_at: "2026-01-02T00:00:00Z", metadata: {} });

	test("a source change restarts onto the new code; running sessions, --slots and --model carry over", async () => {
		const fx = fixture({ model: "proj/model" }, { ownTool: true });
		const loop = startLoop(fx, ["--slots", "1", "--model", "cli/model"]);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const pid = fx.loopPid();
		setKata(fx, (s) => { s.issues.g2 = issue("g2"); });
		change(fx, `console.log("new code running");`);
		await restarted(fx, loop, pid);
		await waitFor(fx, "the new loop to pick the session up", () => loop.out.includes("picked up from the last run") && loop.out.includes("new code running"));
		expect(loop.p.exitCode).toBeNull();
		expect(loop.out).not.toContain("is blocked");
		expect(fx.records().map((n) => readRecord(fx, n))).toMatchObject([{ id: "g1", state: "running" }]);
		await Bun.sleep(3000);
		expect(runs(fx)).toHaveLength(1); // --slots 1 kept: g2 waits for g1's slot
		fx.release();
		await waitFor(fx, "the next session", () => runs(fx).length === 2);
		expect(runs(fx)[1]).toContain("--model 'cli/model'");
		loop.send("q\n");
		fx.release("g2");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.jsonl().filter((r) => r.id === "g1" && r.role === "generator")).toHaveLength(1);
	}, 90_000);

	test("no restart while a claim is in flight", async () => {
		const fx = fixture({}, { ownTool: true });
		writeFileSync(fx.f("hold-claim"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "kata claim to be pending", () => existsSync(fx.f("claim-started")));
		const pid = fx.loopPid();
		change(fx);
		await noticed(fx, loop);
		await Bun.sleep(6000);
		expect(fx.loopPid()).toBe(pid);
		rmSync(fx.f("hold-claim"));
		await restarted(fx, loop, pid);
		await waitFor(fx, "the session to be picked up", () => loop.out.includes("picked up from the last run"));
		expect(runs(fx)).toHaveLength(1);
		expect(loop.out).not.toContain("is blocked");
		expect(fx.records().map((n) => readRecord(fx, n))).toMatchObject([{ id: "g1", state: "running" }]);
	}, 60_000);

	test("no restart while a session is finalizing", async () => {
		const fx = fixture({}, { ownTool: true });
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const pid = fx.loopPid();
		writeFileSync(fx.f("hold-show-g1"), ""); // finalizing reads the issue: it stays stuck until released
		fx.release();
		await waitFor(fx, "finalizing to start", () => fx.records().some((n) => readRecord(fx, n).state === "finalizing"));
		change(fx);
		await noticed(fx, loop);
		await Bun.sleep(6000);
		expect(fx.loopPid()).toBe(pid);
		rmSync(fx.f("hold-show-g1"));
		await restarted(fx, loop, pid);
		expect(fx.jsonl().filter((r) => r.id === "g1" && r.role === "generator")).toHaveLength(1);
		expect(fx.count("kata.log", /\bunassign g1 --expect-owner generator/)).toBe(1);
	}, 60_000);

	test("no restart while you're replying", async () => {
		const fx = fixture({}, { ownTool: true });
		setKata(fx, (s) => { s.issues.h1 = { ...issue("h1"), labels: ["needs-human"] }; });
		const loop = startLoop(fx);
		await waitFor(fx, "the waiting list", () => loop.out.includes("h1"));
		const pid = fx.loopPid();
		loop.send("1\n");
		await waitFor(fx, "the reply prompt", () => loop.out.includes("Your reply"));
		change(fx);
		await Bun.sleep(7000);
		expect(fx.loopPid()).toBe(pid);
		loop.send("an answer\n");
		await Bun.sleep(500); // each line answers its own prompt
		loop.send("\n");
		await restarted(fx, loop, pid);
		expect(fx.count("kata.log", /^comment h1 -m an answer/)).toBe(1);
		expect(fx.count("kata.log", /^label rm h1 needs-human/)).toBe(1);
	}, 60_000);

	test("a running main check finishes and is recorded before the restart", async () => {
		const fx = fixture({ check: `touch "$FAKE_DIR/check-started"; while [ -e "$FAKE_DIR/hold-check" ]; do sleep 0.1; done` }, { ownTool: true });
		writeFileSync(fx.f("hold-check"), "");
		const sha = gitIn(fx, "rev-parse", "main");
		const loop = startLoop(fx);
		await waitFor(fx, "the main check to start", () => existsSync(fx.f("check-started")));
		const pid = fx.loopPid();
		change(fx);
		await noticed(fx, loop);
		await Bun.sleep(6000);
		expect(fx.loopPid()).toBe(pid);
		expect(checksFile(fx)?.results?.[sha]).toBeUndefined();
		rmSync(fx.f("hold-check"));
		await restarted(fx, loop, pid);
		expect(checksFile(fx).results[sha].status).toBe("ok");
		expect(loop.out.indexOf("main passes the check")).toBeLessThan(loop.out.indexOf("↻ restarting"));
	}, 60_000);

	test("a restarted loop that fails at startup isn't restarted again; sessions are left alone", async () => {
		const fx = fixture({}, { ownTool: true });
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		const [rec] = fx.records();
		change(fx, "this is not javascript (");
		expect(await exited(fx, loop, "the wrapper to give up", 30_000)).not.toBe(0);
		expect(loop.err).toContain("failed at startup");
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(1);
		expect(readRecord(fx, rec)).toMatchObject({ id: "g1", state: "running" });
		expect(fx.issue()).toMatchObject({ owner: "generator", labels: ["generating"] });
		expect(() => process.kill(Number(readFileSync(fx.f("omp-g1.started"), "utf8").split(" ")[0]), 0)).not.toThrow(); // the agent still runs
	}, 60_000);

	test("a draining loop exits as before even though its source changed", async () => {
		const fx = fixture({}, { ownTool: true });
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
		loop.send("q\n");
		await waitFor(fx, "the drain notice", () => loop.out.includes("Draining"));
		change(fx);
		await Bun.sleep(6500);
		expect(loop.p.exitCode).toBeNull();
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(loop.out).not.toContain("own files changed");
		expect(fx.jsonl()).toMatchObject([{ id: "g1", exit: 0 }]);
	}, 60_000);
});

test("a run's id is the claim's work.run token", async () => {
	const fx = fixture();
	const loop = startLoop(fx);
	await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.started")));
	const token = fx.issue().metadata["work.run"];
	expect(token).toMatch(/^[0-9A-Fa-f-]{36}$/);
	expect(fx.records()).toEqual([`${token}.json`]);
	loop.send("q\n");
	fx.release();
	expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	expect(fx.jsonl()).toMatchObject([{ runId: token }]);
}, 60_000);

// ── config ──────────────────────────────────────────────────────────────────────────────────
describe("config", () => {
	test("sessions start in the configured worktrees folder with the session's identity", async () => {
		const fx = fixture({ worktrees: "../wt", shared: [".evidence"] });
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		const token = fx.issue().metadata["work.run"];
		expect(readFileSync(fx.f("omp-g1.env"), "utf8").trim()).toBe(`${join(fx.dir, "wt/g1")} 1 g1-${token}`);
		expect(existsSync(join(fx.dir, "wt/g1/.evidence"))).toBe(true); // shared from the main checkout
		expect(readlinkSync(join(fx.dir, "wt/g1/.omp/extensions/kata.js"))).toBe(join(import.meta.dir, "../omp/kata.js"));
		expect(readFileSync(join(fx.repo, ".git/info/exclude"), "utf8").split("\n")).toEqual([".check/", "/.evidence", "/.omp/extensions/kata.js", ""]); // ../wt is outside the repo
		loop.send("q\n");
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a dangling shared link in an existing worktree is relinked on launch", async () => {
		const fx = fixture({ shared: [".evidence"] });
		const wt = join(fx.repo, ".worktrees/g1");
		gitIn(fx, "worktree", "add", "-q", "--detach", wt, "main");
		symlinkSync(join(fx.dir, "gone"), join(wt, ".evidence")); // its target was removed
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		expect(readlinkSync(join(wt, ".evidence"))).toBe(join(fx.repo, ".evidence"));
		expect(existsSync(join(wt, ".evidence"))).toBe(true);
		expect(loop.out + loop.err).not.toContain("EEXIST");
		loop.send("q\n");
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	for (const [name, shared, link, setup] of [
		["a nested shared path under an untracked folder links into a new worktree", ["bench/repos"], "bench/repos", () => {}],
		["a glob shared path whose matches sit in untracked folders links into a new worktree", ["spikes/*/.work"], "spikes/a/.work",
			(fx) => mkdirSync(join(fx.repo, "spikes/a/.work"), { recursive: true })], // only in the main checkout
	]) {
		test(name, async () => {
			const fx = fixture({ shared });
			setup(fx);
			const loop = startLoop(fx);
			await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
			expect(readlinkSync(join(fx.repo, ".worktrees/g1", link))).toBe(join(fx.repo, link));
			expect(existsSync(join(fx.repo, ".worktrees/g1", link))).toBe(true);
			loop.send("q\n");
			fx.release();
			expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		}, 60_000);
	}

	test("a cache copy that fails leaves no partial cache in the new worktree", async () => {
		const fx = fixture({ caches: [".build"], busy: "xcodebuild" }); // fake pgrep: nothing busy, so the main checkout is a source
		mkdirSync(join(fx.repo, ".build"));
		writeFileSync(join(fx.repo, ".build/object"), "");
		const cp = join(fx.dir, "bin/cp"); // copies part of the cache, then fails
		writeFileSync(cp, `#!/bin/sh\necho "$*" >> "$FAKE_DIR/cp.log"\nfor last; do :; done\nmkdir -p "$last" && : > "$last/partial"\nexit 1\n`);
		chmodSync(cp, 0o755);
		const wt = join(fx.repo, ".worktrees/g1");
		const loop = startLoop(fx);
		await waitFor(fx, "the fake agent to start", () => existsSync(fx.f("omp-g1.env")));
		expect(fx.lines("cp.log").some((l) => l.endsWith(` ${join(wt, ".build")}`))).toBe(true); // seeded from the main checkout or .main-check
		expect(existsSync(join(wt, ".build"))).toBe(false);
		loop.send("q\n");
		fx.release();
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a missing config refuses to start and points at init", async () => {
		const fx = fixture();
		rmSync(join(fx.repo, ".build-loop.json"));
		const loop = startLoop(fx);
		expect(await exited(fx, loop, "the loop to refuse")).toBe(1);
		expect(loop.err).toContain("run build-loop init");
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
	}, 30_000);
});

// ── claims, recovery and main checks ───────────────────────────────────────────────────────
const runsDir = (fx) => join(fx.repo, ".git/build-loop/runs");
const setKata = (fx, change) => { const s = JSON.parse(readFileSync(fx.f("kata.json"), "utf8")); change(s); writeFileSync(fx.f("kata.json"), JSON.stringify(s)); };
const readRecord = (fx, name) => JSON.parse(readFileSync(join(runsDir(fx), name), "utf8"));
const gitIn = (fx, ...args) => { const r = Bun.spawnSync(["git", ...args], { cwd: fx.repo, env: fx.env }); if (r.exitCode) throw new Error(`git ${args}: ${r.stderr}`); return r.stdout.toString().trim(); };
const checksFile = (fx) => { try { return JSON.parse(readFileSync(join(fx.repo, ".git/build-loop/checks.json"), "utf8")); } catch { return null; } };
const owned = (token, labels = ["generating"]) => ({ owner: "generator", labels, metadata: { "work.run": token } });
const claimRecord = (fx, over) => ({ runId: "t1", id: "g1", title: "Issue one", role: "generator", token: "t1", session: "g1-t1", state: "claiming", start: Date.now(), wt: join(fx.repo, ".worktrees/g1"), tab: null, statusFile: join(runsDir(fx), "t1.status"), done: {}, notes: [], launch: {}, ...over });

describe("claiming", () => {
	test("the token is on disk before kata claims; a loop killed mid-claim leaves a blocked record that names how to clear it, never an orphan", async () => {
		const fx = fixture();
		writeFileSync(fx.f("hold-claim"), "");
		const first = startLoop(fx);
		await waitFor(fx, "kata claim to be pending", () => existsSync(fx.f("claim-started")));
		expect(fx.records()).toHaveLength(1);
		const name = fx.records()[0], rec = readRecord(fx, name);
		expect(rec).toMatchObject({ state: "claiming", id: "g1", role: "generator" });
		expect(rec.token).toBe(rec.runId);
		expect(name).toBe(`${rec.token}.json`);
		expect(fx.issue().owner).toBeNull();
		fx.kill9(first);
		rmSync(fx.f("hold-claim")); // next-issue outlives its loop and finishes the claim
		await waitFor(fx, "the orphaned claim to finish", () => fx.issue().metadata["work.attention"] === "ok");
		expect(fx.issue()).toMatchObject({ owner: "generator", metadata: { "work.run": rec.token } });

		const second = startLoop(fx);
		await waitFor(fx, "the restart to report the interrupted claim", () => second.out.includes("is blocked"));
		expect(readRecord(fx, name)).toMatchObject({ state: "blocked" });
		expect(fx.issue().owner).toBe("generator"); // not stolen, not released
		expect(fx.count("kata.log", /\bunassign\b/)).toBe(0);
		expect(fx.count("tern.log", /^tern (new|run) /)).toBe(0);
	}, 60_000);

	test("a claim lost to someone else drops the intent and leaves their ownership alone", async () => {
		const fx = fixture();
		writeFileSync(fx.f("hold-claim"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "kata claim to be pending", () => existsSync(fx.f("claim-started")));
		expect(fx.records()).toHaveLength(1);
		setKata(fx, (s) => Object.assign(s.issues.g1, owned("theirs", [])));
		rmSync(fx.f("hold-claim"));
		await waitFor(fx, "the record to be dropped", () => fx.records().length === 0);
		await Bun.sleep(1500);
		expect(fx.issue()).toMatchObject({ owner: "generator", metadata: { "work.run": "theirs" } });
		expect(fx.count("kata.log", /\bunassign\b/)).toBe(0);
		expect(fx.count("tern.log", /^tern (new|run) /)).toBe(0);
		expect(loop.p.exitCode).toBeNull();
	}, 60_000);

	test("a restart blocks an unfinished claiming intent whatever the issue says", async () => {
		for (const state of [{ owner: null, labels: [], metadata: {} }, { owner: "generator", labels: [], metadata: {} }, owned("newer", [])]) {
			const fx = fixture();
			setKata(fx, (s) => Object.assign(s.issues.g1, state));
			mkdirSync(runsDir(fx), { recursive: true });
			writeFileSync(join(runsDir(fx), "t1.json"), JSON.stringify(claimRecord(fx)));
			const loop = startLoop(fx);
			await waitFor(fx, "the claiming intent to be reported", () => loop.out.includes("is blocked"));
			expect(readRecord(fx, "t1.json")).toMatchObject({ state: "blocked" });
			expect(fx.count("kata.log", /\bunassign\b/)).toBe(0);
			expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
			fx.kill9(loop);
		}
	}, 90_000);

	test("a launching record whose tab is gone is blocked, visible in the record, and leaves the claim untouched", async () => {
		const fx = fixture();
		setKata(fx, (s) => Object.assign(s.issues.g1, owned("t1")));
		mkdirSync(runsDir(fx), { recursive: true });
		writeFileSync(join(runsDir(fx), "t1.json"), JSON.stringify(claimRecord(fx, { state: "launching", launch: { typing: true } })));
		const loop = startLoop(fx);
		await waitFor(fx, "the block alert", () => loop.out.includes("is blocked"));
		expect(readRecord(fx, "t1.json")).toMatchObject({ state: "blocked" });
		expect(fx.issue()).toMatchObject({ owner: "generator", labels: ["generating"], metadata: { "work.run": "t1" } });
		expect(fx.count("kata.log", /\b(unassign|label rm)\b/)).toBe(0);
	}, 30_000);
});

describe("startup recovery", () => {
	test("no admission while earlier records are still being registered, even when one finishes finalizing first", async () => {
		const fx = fixture();
		setKata(fx, (s) => {
			Object.assign(s.issues.g1, owned("tok1"));
			s.issues.g2 = { ...s.issues.g1, short_id: "g2", title: "Issue two", ...owned("tok2") };
		});
		mkdirSync(runsDir(fx), { recursive: true });
		for (const n of ["x1", "x2"]) writeFileSync(join(runsDir(fx), `${n}.json`), "{}");
		const [firstName, secondName] = readdirSync(runsDir(fx)); // the order the loop will meet them in
		const fin = firstName.replace(".json", ""), held = secondName.replace(".json", "");
		writeFileSync(join(runsDir(fx), firstName), JSON.stringify(claimRecord(fx, { runId: fin, token: "tok1", session: "g1-tok1", state: "finalizing", exit: 0, tab: "55", wt: fx.repo, statusFile: join(runsDir(fx), `${fin}.status`), launch: { typing: true } })));
		writeFileSync(join(runsDir(fx), secondName), JSON.stringify(claimRecord(fx, { runId: held, id: "g2", title: "Issue two", token: "tok2", session: "g2-tok2", state: "claimed", statusFile: join(runsDir(fx), `${held}.status`), wt: join(fx.repo, ".worktrees/g2") })));
		writeFileSync(fx.f("hold-show-g2"), ""); // registering the second record stays stuck until released
		const loop = startLoop(fx, ["--slots", "2"]);
		await waitFor(fx, "the finalizing record to finish", () => fx.jsonl().some((r) => r.runId === fin));
		await Bun.sleep(2500);
		expect(fx.count("kata.log", /^ready\b/)).toBe(0); // nothing was picked
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(0);
		expect(fx.count("tern.log", /^tern (new|run) /)).toBe(0);
		rmSync(fx.f("hold-show-g2"));
		await waitFor(fx, "the held record to be released", () => fx.count("kata.log", /\bunassign g2 --expect-owner generator/) >= 1);
		expect(loop.p.exitCode).toBeNull();
	}, 60_000);
});

describe("main check", () => {
	const commit = (fx, message) => { gitIn(fx, "add", "-A"); gitIn(fx, "commit", "-q", "-m", message); return gitIn(fx, "rev-parse", "main"); };
	const verdict = async (fx, sha) => { await waitFor(fx, "the main verdict", () => checksFile(fx)?.results?.[sha]); return checksFile(fx); };

	test("a dirty .main-check is refreshed to the exact commit before the check, so it can't turn a failing main green", async () => {
		const fx = fixture({ check: "test ! -e bad" });
		writeFileSync(join(fx.repo, "bad"), "");
		const sha = commit(fx, "break main");
		const mc = join(fx.repo, ".worktrees/.main-check");
		gitIn(fx, "worktree", "add", "--detach", mc, "main");
		rmSync(join(mc, "bad")); // a tracked change here would make the check pass on a failing main
		writeFileSync(join(mc, "stray"), ""); // an untracked file, cleaned too
		const loop = startLoop(fx);
		const state = await verdict(fx, sha);
		expect(state.results[sha].status).toBe("fail");
		expect(state.broken).toMatchObject({ sha, check: "test ! -e bad" });
		expect(loop.out).not.toContain("main passes the check");
		await waitFor(fx, "the repair issue", () => fx.count("kata.log", /^create .*test ! -e bad/) >= 1);
		expect(gitIn(fx, "-C", mc, "rev-parse", "HEAD")).toBe(sha);
		expect(existsSync(join(mc, "stray"))).toBe(false);
	}, 60_000);

	test("main is judged by the check committed at that SHA, not the checkout's current config", async () => {
		const fx = fixture({ check: "exit 1" });
		const sha = gitIn(fx, "rev-parse", "main");
		writeFileSync(join(fx.repo, ".build-loop.json"), JSON.stringify({ check: "exit 0" })); // uncommitted edit of the root config
		startLoop(fx);
		const state = await verdict(fx, sha);
		expect(state.results[sha].status).toBe("fail");
		expect(state.broken.check).toBe("exit 1");
	}, 60_000);

	test("a committed config with no valid check is unknown, never a pass", async () => {
		const fx = fixture();
		writeFileSync(join(fx.repo, ".build-loop.json"), JSON.stringify({ check: "" }));
		const sha = commit(fx, "invalid committed policy");
		writeFileSync(join(fx.repo, ".build-loop.json"), JSON.stringify({ check: "exit 0" })); // the checkout itself is valid
		const loop = startLoop(fx);
		const state = await verdict(fx, sha);
		expect(state.results[sha].status).toBe("unknown");
		expect(state.broken).toBeNull();
		expect(loop.out).not.toContain("main passes the check");
		expect(loop.out).toContain("has no check command");
	}, 60_000);

	test("a check that leaves the tree dirty isn't recorded as ok", async () => {
		const fx = fixture({ check: "touch litter" });
		const sha = gitIn(fx, "rev-parse", "main");
		const loop = startLoop(fx);
		const state = await verdict(fx, sha);
		expect(state.results[sha].status).toBe("unknown");
		expect(loop.out).toContain("it has uncommitted or untracked files");
	}, 60_000);

	test("a deleted repair issue is replaced and admission narrows to the new one", async () => {
		const fx = fixture({ check: "exit 1" });
		const sha = gitIn(fx, "rev-parse", "main");
		mkdirSync(join(fx.repo, ".git/build-loop"), { recursive: true });
		writeFileSync(join(fx.repo, ".git/build-loop/checks.json"), JSON.stringify({ results: { [sha]: { status: "fail", at: 1 } }, broken: { sha, at: 1, check: "exit 1" }, repair: { sha, issue: "gone" } }));
		const loop = startLoop(fx);
		await waitFor(fx, "the replacement repair issue", () => checksFile(fx)?.repair?.issue === "fix1");
		expect(fx.lines("kata.log").join("\n")).toContain(`--idempotency-key main-fail-${sha}-after-gone`); // the body spans lines
		await waitFor(fx, "admission to narrow to it", () => loop.out.includes("fix1 is the only work admitted"));
		expect(fx.count("kata.log", /\bclaim g1\b/)).toBe(0);
	}, 60_000);
});

// ── failures while launching and replying ──────────────────────────────────────────────────
describe("launch and reply failures", () => {
	test("a tab tern made before tern new tab failed is found and closed", async () => {
		const fx = fixture();
		writeFileSync(fx.f("tabs/50"), "/somewhere/else"); // someone else's tab: never touched
		writeFileSync(fx.f("fail-new"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "the failed launch", () => loop.out.includes("can't start generator g1"));
		await waitFor(fx, "the stray tab to close", () => existsSync(fx.f("closed-102")));
		expect(existsSync(fx.f("closed-50"))).toBe(false);
		expect(fx.count("tern.log", /^tern run /)).toBe(0);
	}, 30_000);

	test("a tab that won't close while abandoning a launch is reported with its id and the error", async () => {
		const fx = fixture();
		writeFileSync(fx.f("fail-new"), "");
		writeFileSync(fx.f("fail-close"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "the close failure", () => loop.out.includes("couldn't close tab 101 (g1): no such block"));
	}, 30_000);

	test("a reply whose needs-human removal failed isn't posted again on retry, and says what failed", async () => {
		const fx = fixture();
		setKata(fx, (s) => {
			delete s.issues.g1; // nothing else to run: only the reply
			s.issues.h1 = { short_id: "h1", title: "Issue h1", status: "open", labels: ["needs-human"], owner: null, priority: 1, created_at: "2026-01-02T00:00:00Z", metadata: {},
				comments: [{ author: "generator", body: "which one?", created_at: "2026-01-02T00:00:00Z" }] };
		});
		writeFileSync(fx.f("fail-label-rm"), "");
		const loop = startLoop(fx);
		await waitFor(fx, "the waiting list", () => loop.out.includes("1 waiting on you"));
		loop.send("1\n");
		await waitFor(fx, "the reply prompt", () => loop.out.includes("Your reply"));
		loop.send("an answer\n");
		await Bun.sleep(500); // each line answers its own prompt
		loop.send("\n");
		await waitFor(fx, "the removal failure", () => loop.out.includes("Your reply on h1 is posted, but removing needs-human failed: kata label rm: label rm failed"));
		rmSync(fx.f("fail-label-rm"));
		loop.send("1\n");
		await waitFor(fx, "the retried removal", () => loop.out.includes("Replied on h1"));
		expect(loop.out).toContain("already posted; removing needs-human again");
		expect(fx.count("kata.log", /^comment h1 -m an answer/)).toBe(1);
		expect(fx.count("kata.log", /^label rm h1 needs-human/)).toBe(2);
		const h1 = JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues.h1;
		expect(h1.labels).toEqual([]);
		expect(h1.comments.map((c) => c.body)).toEqual(["which one?", "an answer"]);
	}, 30_000);
});

// ── waiting and reply: the pane's reply from another terminal ───────────────────────────────
describe("waiting and reply from another terminal", () => {
	const run = async (fx, args) => { const r = fx.spawn(args); const code = await within(r.p.exited, 15_000, args.join(" ")); await r.pumped; return { code, out: r.out, err: r.err }; };
	const asked = (id, comments, more = {}) => ({ short_id: id, title: `Issue ${id}`, status: "open", labels: ["needs-human"], owner: null, priority: 1, created_at: "2026-01-02T00:00:00Z", metadata: {}, comments, ...more });
	const c = (author, body, at) => ({ author, body, created_at: `2026-01-0${at}T00:00:00Z` });

	test("waiting lists every issue waiting on you, oldest first, with its question: the newest comment that isn't yours", async () => {
		const fx = fixture();
		setKata(fx, (s) => {
			s.issues.h2 = asked("h2", [c("build-loop", "build-loop: 3 generator sessions in a row left h2 where it was. Read their comments, then reply.", 4)], { created_at: "2026-01-03T00:00:00Z" });
			s.issues.h1 = asked("h1", [c("generator", "old question", 2), c("evaluator", "which one?", 3), c("human", "a note of mine", 4)], { metadata: { "work.attention_msg": "pick a name" } });
		});
		const r = await run(fx, ["waiting"]);
		expect(r.code).toBe(0);
		expect(JSON.parse(r.out)).toEqual([
			{ id: "h1", title: "Issue h1", why: "pick a name", question: { author: "evaluator", at: "2026-01-03T00:00:00Z", body: "which one?" } },
			{ id: "h2", title: "Issue h2", why: null, question: { author: "build-loop", at: "2026-01-04T00:00:00Z", body: "build-loop: 3 generator sessions in a row left h2 where it was. Read their comments, then reply." } },
		]);
	});

	test("a reply to an issue the running loop stopped at the no-progress limit is posted as yours, and the loop launches it again", async () => {
		const fx = fixture({ limits: { noProgress: 1 } });
		writeFileSync(fx.f("exit-g1"), "0");
		const loop = startLoop(fx);
		await waitFor(fx, "the escalation", () => fx.issue().labels.includes("needs-human"));
		rmSync(fx.f("exit-g1")); // the next session waits for release
		const r = await run(fx, ["reply", "g1", "-m", "carry on"]);
		expect(r.code).toBe(0);
		expect(r.out).toContain("Posted your reply on g1; removed needs-human. It's back in the queue: the running loop picks it up now.");
		expect(fx.issue().comments.at(-1)).toMatchObject({ author: "human", body: "carry on" });
		expect(fx.issue().labels).not.toContain("needs-human");
		await waitFor(fx, "the issue launched again", () => fx.count("tern.log", /^tern run /) === 2, 15_000); // well inside the loop's 60 s tick: the reply woke it
		expect(JSON.parse(readFileSync(join(fx.repo, ".git/build-loop/counters.json"), "utf8")).noProgress).toEqual({});
		fx.release();
		loop.send("q\n");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("a retried reply whose needs-human removal failed posts nothing, says so, and the next loop launches the issue", async () => {
		const fx = fixture();
		setKata(fx, (s) => { delete s.issues.g1; s.issues.h1 = asked("h1", [c("generator", "which one?", 2)]); });
		mkdirSync(join(fx.repo, ".git/build-loop"), { recursive: true });
		writeFileSync(join(fx.repo, ".git/build-loop/counters.json"), JSON.stringify({ infra: 0, noProgress: { "generator h1": 3 }, rounds: {}, counted: [] }));
		writeFileSync(fx.f("fail-label-rm"), "");
		let r = await run(fx, ["reply", "h1", "-m", "an answer"]);
		expect(r.code).toBe(1);
		expect(r.err).toContain("Posted your reply on h1, but removing needs-human failed: kata label rm: label rm failed");
		rmSync(fx.f("fail-label-rm"));
		r = await run(fx, ["reply", "h1", "-m", "an answer"]);
		expect(r.code).toBe(0);
		expect(r.out).toContain("Your reply on h1 was already the newest comment, so nothing was posted again; removed needs-human. It's back in the queue: the next loop picks it up.");
		expect(fx.count("kata.log", /^comment h1 -m/)).toBe(1);
		expect(fx.count("kata.log", /^label rm h1 needs-human/)).toBe(2);
		const h1 = JSON.parse(readFileSync(fx.f("kata.json"), "utf8")).issues.h1;
		expect(h1.labels).toEqual([]);
		expect(h1.comments.map((x) => x.body)).toEqual(["which one?", "an answer"]);
		const loop = startLoop(fx); // no loop ran: the next one clears h1's counters before admitting it
		await waitFor(fx, "h1 launched", () => existsSync(fx.f("omp-h1.started")));
		expect(fx.count("kata.log", /^label add h1 needs-human/)).toBe(0);
		fx.release("h1");
		loop.send("q\n");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
	}, 60_000);

	test("reply refuses an issue that isn't waiting on you, and an empty reply", async () => {
		const fx = fixture();
		setKata(fx, (s) => { s.issues.h1 = asked("h1", [c("generator", "which one?", 2)]); });
		let r = await run(fx, ["reply", "g1", "-m", "hi"]);
		expect([r.code, r.err.trim()]).toEqual([1, "g1 isn't waiting on you (no needs-human label): nothing posted."]);
		r = await run(fx, ["reply", "h1", "-m", "  "]);
		expect([r.code, r.err.trim()]).toEqual([2, "Empty reply: nothing posted."]);
		expect(fx.count("kata.log", /^(comment|label)/)).toBe(0);
	});
});

// ── budget: spend comes from the omp costs the log recorded ─────────────────────────────────
describe("budget", () => {
	const logged = (fx, entries) => { mkdirSync(join(fx.repo, ".git/build-loop"), { recursive: true }); writeFileSync(join(fx.repo, ".git/build-loop/log.jsonl"), entries.map((e) => JSON.stringify(e)).join("\n") + "\n"); };

	test("an issue whose logged sessions reach budget.issue isn't launched again and asks you, stating its spend", async () => {
		const fx = fixture({ budget: { issue: 2 } });
		logged(fx, [{ runId: "old", id: "g1", role: "generator", end: "2026-01-01T00:00:00Z", omp: { session: "s0", cost: 0.75 } }]);
		writeFileSync(fx.f("cost-g1"), "1.5");
		const loop = startLoop(fx);
		await waitFor(fx, "the generator", () => existsSync(fx.f("omp-g1.started"))); // $0.75 of $2: it runs
		fx.release(); // $2.25 logged, and g1 goes to review
		await waitFor(fx, "the escalation", () => fx.issue().labels.includes("needs-human"));
		expect(fx.lines("kata.log").find((l) => /^label add g1 needs-human/.test(l))).toContain("g1's sessions spent $2.25 of its $2.00 budget (budget.issue), so it isn't launched again");
		expect(loop.out).toContain("g1's sessions spent $2.25 of its $2.00 budget");
		loop.send("q\n");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.count("tern.log", /^tern run /)).toBe(1); // no evaluator
		expect(fx.issue()).toMatchObject({ owner: null, labels: ["needs-review", "needs-human"] });
	}, 60_000);

	test("when the run's logged cost reaches budget.run the loop drains and notifies; earlier runs don't count", async () => {
		const fx = fixture({ budget: { run: 1 } });
		logged(fx, [{ runId: "old", id: "g0", role: "generator", end: "2026-01-01T00:00:00Z", omp: { session: "s0", cost: 50 } }]);
		writeFileSync(fx.f("cost-g1"), "1.25");
		const loop = startLoop(fx);
		await waitFor(fx, "the generator", () => existsSync(fx.f("omp-g1.started")));
		fx.release(); // g1 goes to review, which an undrained loop would hand to an evaluator
		expect(await exited(fx, loop, "the loop to drain and exit")).toBe(0);
		expect(loop.out).toContain("This run's sessions spent $1.25 of its $1.00 budget (budget.run). Draining");
		expect(fx.lines("osascript.log").some((l) => l.includes("draining: this run spent $1.25 of its $1.00 budget"))).toBe(true);
		expect(fx.count("tern.log", /^tern run /)).toBe(1);
		expect(fx.issue()).toMatchObject({ owner: null, labels: ["needs-review"] });
	}, 60_000);

	test("without budget, logged costs change nothing: the evaluator follows", async () => {
		const fx = fixture();
		logged(fx, [{ runId: "old", id: "g1", role: "generator", end: "2026-01-01T00:00:00Z", omp: { session: "s0", cost: 500 } }]);
		writeFileSync(fx.f("cost-g1"), "100");
		const loop = startLoop(fx);
		fx.release();
		await waitFor(fx, "both sessions", () => fx.jsonl().filter((r) => r.id === "g1").length >= 3);
		loop.send("q\n");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.jsonl().slice(1, 3)).toMatchObject([{ role: "generator", omp: { cost: 100 } }, { role: "evaluator", omp: { cost: 100 } }]);
		expect(fx.count("kata.log", /^label add g1 needs-human/)).toBe(0);
	}, 60_000);
});

// ── limits: the retry thresholds come from .build-loop.json ─────────────────────────────────
describe("limits", () => {
	test("limits.noProgress 1: one session that leaves the issue where it was asks you", async () => {
		const fx = fixture({ limits: { noProgress: 1 } });
		writeFileSync(fx.f("exit-g1"), "0");
		const loop = startLoop(fx);
		await waitFor(fx, "the escalation", () => fx.issue().labels.includes("needs-human"));
		expect(fx.lines("kata.log").find((l) => /^label add g1 needs-human/.test(l))).toContain("1 generator sessions in a row left g1 where it was");
		loop.send("q\n");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(fx.count("tern.log", /^tern run /)).toBe(1);
	}, 60_000);

	test("limits.infra 1: one crashed session drains the loop and notifies", async () => {
		const fx = fixture({ limits: { infra: 1 } });
		writeFileSync(fx.f("exit-g1"), "7");
		const loop = startLoop(fx);
		expect(await exited(fx, loop, "the loop to drain and exit")).toBe(0);
		expect(loop.out).toContain("1 infrastructure failures in a row");
		expect(fx.lines("osascript.log").some((l) => l.includes("repeated infrastructure failures"))).toBe(true);
		expect(fx.count("tern.log", /^tern run /)).toBe(1);
	}, 60_000);

	test("an invalid limits value stops the loop and --dry-run at startup, naming it", async () => {
		const fx = fixture({ limits: { rounds: 0 } });
		const loop = startLoop(fx, ["--slots", "1"]);
		expect(await exited(fx, loop, "the loop to refuse")).not.toBe(0);
		expect(loop.out + loop.err).toContain("limits must be an object with only noProgress, rounds and infra, each a positive integer");
		expect(existsSync(fx.f("omp-g1.argv"))).toBe(false);
		const p = Bun.spawn([bun, join(fx.tool, "bin/build-loop"), "--dry-run"], { cwd: fx.repo, env: fx.env, stdout: "pipe", stderr: "pipe" });
		const [code, out, err] = await Promise.all([within(p.exited, 30_000, "dry run"), new Response(p.stdout).text(), new Response(p.stderr).text()]);
		expect(code).not.toBe(0);
		expect(out + err).toContain("limits must be");
	}, 60_000);
});

// ── notify: the optional hook beside the macOS notification ─────────────────────────────────
describe("notify hook", () => {
	const title = `say "hi" $(touch "$FAKE_DIR/pwned") \`touch "$FAKE_DIR/pwned2"\`; touch "$FAKE_DIR/pwned3" 'x'`;
	const waitingOnYou = (fx) => setKata(fx, (s) => { delete s.issues.g1; s.issues.h1 = { short_id: "h1", title, status: "open", labels: ["needs-human"], owner: null, priority: 1, created_at: "2026-01-02T00:00:00Z", metadata: {} }; });

	test("runs for every notification with the message as one argument, never as shell text", async () => {
		const fx = fixture({ notify: `printf '%s\\n' "$1" >> "$FAKE_DIR/hook.log"` });
		waitingOnYou(fx);
		const loop = startLoop(fx);
		await waitFor(fx, "the waiting notification", () => fx.lines("hook.log").length >= 2);
		loop.send("q\n");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		await waitFor(fx, "the stop notification", () => fx.lines("hook.log").includes("The build loop stopped."));
		const hook = fx.lines("hook.log");
		expect(hook).toContain(`h1 needs you: ${title}`);
		expect(hook).toContain("Nothing is ready: waiting on you.");
		expect(fx.lines("osascript.log").length).toBe(hook.length); // alongside, not instead
		expect(["pwned", "pwned2", "pwned3"].filter((f) => existsSync(fx.f(f)))).toEqual([]);
	}, 30_000);

	test("a failing hook is reported once and the loop carries on", async () => {
		const fx = fixture({ notify: `echo x >> "$FAKE_DIR/hook.log"; exit 3` });
		waitingOnYou(fx);
		const loop = startLoop(fx);
		await waitFor(fx, "two hook runs", () => fx.lines("hook.log").length >= 2);
		await Bun.sleep(300);
		loop.send("q\n");
		expect(await exited(fx, loop, "the loop to exit")).toBe(0);
		expect(loop.out.split("The notify command failed (exit 3)").length - 1).toBe(1);
	}, 30_000);
});

describe("dry run", () => {
	const issue = (short_id, more = {}) => ({ short_id, title: `Issue ${short_id}`, status: "open", labels: [], owner: null, priority: 2, created_at: "2026-01-01T00:00:00Z", metadata: {}, ...more });
	const seed = (fx, list) => writeFileSync(fx.f("kata.json"), JSON.stringify({ issues: Object.fromEntries(list.map((i) => [i.short_id, i])) }));
	// Every file under .git/build-loop with its bytes (null when the folder doesn't exist).
	const stateOf = (fx) => {
		const d = join(fx.repo, ".git/build-loop");
		return existsSync(d) ? readdirSync(d, { recursive: true }).sort().map((f) => [f, existsSync(join(d, f)) && !statSync(join(d, f)).isDirectory() ? readFileSync(join(d, f), "utf8") : "dir"]) : null;
	};
	const dryRun = async (fx, args) => {
		const env = { ...fx.env };
		delete env.TERN_PANE; // outside a Tern pane
		const p = Bun.spawn([bun, join(fx.tool, "bin/build-loop"), "--dry-run", ...args], { cwd: fx.repo, env, stdout: "pipe", stderr: "pipe" });
		const [code, out, err] = await Promise.all([within(p.exited, 30_000, "dry run"), new Response(p.stdout).text(), new Response(p.stderr).text()]);
		return { code, out, err };
	};
	const readOnly = (fx) => {
		expect(fx.lines("kata.log").every((l) => /^(ready|list)\b/.test(l))).toBe(true); // no claim, label, meta or comment
		expect(fx.lines("tern.log")).toEqual([]);
		expect(existsSync(fx.f("judge.models")) || existsSync(fx.f("probe.log"))).toBe(false);
	};

	test("lists what would launch and why each other open issue is skipped, creating no state", async () => {
		const fx = fixture();
		seed(fx, [
			issue("g1", { priority: 1, blocks: [{ short_id: "b1" }] }),
			issue("r1", { labels: ["needs-review"] }),
			issue("g2", { priority: 3 }),
			issue("o1", { owner: "generator", labels: ["generating"] }),
			issue("w1", { labels: ["evaluating"] }),
			issue("h1", { labels: ["needs-human"] }),
			issue("a1", { labels: ["acceptance"] }),
			issue("b1"),
		]);
		const r = await dryRun(fx, ["--slots", "2"]);
		expect(r).toMatchObject({ code: 0, err: "" });
		expect(r.out).toContain("Dry run: 2 slots, 0 in use; main not failing. Nothing was claimed or changed.");
		expect(r.out).toContain("Would launch:\n  generator g1  Issue g1\n  evaluator r1  Issue r1\n");
		for (const line of [
			"g2  no free slot (2 slots, 0 in use)",
			"o1  owned by generator (generating)",
			"w1  labelled evaluating with no owner",
			"h1  needs-human: waiting on you",
			"a1  acceptance criterion: its parent's evaluator checks it",
			"b1  not ready: blocked by g1",
		]) expect(r.out).toContain(`  ${line}\n`);
		readOnly(fx);
		expect(stateOf(fx)).toBeNull(); // .git/build-loop isn't created
	}, 60_000);

	test("counts saved sessions' slots and shows the main-check gate and retry limits, changing nothing", async () => {
		const fx = fixture();
		seed(fx, [issue("g1", { priority: 1 }), issue("n1", { priority: 1 }), issue("fix1"), issue("o1", { owner: "generator", labels: ["generating"] })]);
		const dir = join(fx.repo, ".git/build-loop");
		mkdirSync(join(dir, "runs"), { recursive: true });
		writeFileSync(join(dir, "runs/x.json"), JSON.stringify({ runId: "x", id: "o1", role: "generator", state: "running" }));
		writeFileSync(join(dir, "counters.json"), JSON.stringify({ infra: 0, noProgress: { "generator n1": 3 }, rounds: {}, counted: [] }));
		const before = stateOf(fx);

		let r = await dryRun(fx, ["--slots", "3"]);
		expect(r).toMatchObject({ code: 0, err: "" });
		expect(r.out).toContain("Dry run: 3 slots, 1 in use (generator o1)");
		expect(r.out).toContain("Would launch:\n  generator g1  Issue g1\n  generator fix1  Issue fix1\n");
		expect(r.out).toContain("  n1  3 generator sessions in a row left n1 where it was\n");
		expect(stateOf(fx)).toEqual(before);

		writeFileSync(join(dir, "checks.json"), JSON.stringify({ results: {}, broken: { sha: "a".repeat(40), at: 1 }, repair: { sha: "a".repeat(40), issue: "fix1" } }));
		const broken = stateOf(fx);
		r = await dryRun(fx, ["--slots", "3"]);
		expect(r.out).toContain("main fails the check at aaaaaaaa");
		expect(r.out).toContain("Would launch:\n  generator fix1  Issue fix1\n");
		expect(r.out).toContain("  g1  main fails the check: only its repair issue fix1 is admitted\n");

		readOnly(fx);
		expect(stateOf(fx)).toEqual(broken);
	}, 60_000);

	test("--json gives the same as one object, and an error as { error }", async () => {
		const fx = fixture();
		seed(fx, [issue("g1", { priority: 1 }), issue("r1", { labels: ["needs-review"] }), issue("g2", { priority: 3 }), issue("h1", { labels: ["needs-human"] })]);
		let r = await dryRun(fx, ["--slots", "2", "--json"]);
		expect(r).toMatchObject({ code: 0, err: "" });
		expect(JSON.parse(r.out)).toEqual({
			slots: 2, inUse: [], main: { broken: null },
			launch: [{ role: "generator", id: "g1", title: "Issue g1" }, { role: "evaluator", id: "r1", title: "Issue r1" }],
			skipped: [{ id: "g2", title: "Issue g2", why: "no free slot (2 slots, 0 in use)" }, { id: "h1", title: "Issue h1", why: "needs-human: waiting on you" }],
			notChecked: "whether a generator would wait for a running one (clash detection needs the judge model)",
		});
		r = await dryRun(fx, ["--slots", "3", "--json"]);
		expect(JSON.parse(r.out).launch.map((l) => l.id)).toEqual(["g1", "r1", "g2"]);
		readOnly(fx);
		writeFileSync(join(fx.repo, ".build-loop.json"), "{ not json");
		r = await dryRun(fx, ["--json"]);
		expect(r.code).toBe(1);
		expect(JSON.parse(r.out).error).toBeTruthy();
	}, 60_000);
});
