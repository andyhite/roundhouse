// Child-process tests of build-loop's shutdown glue: the real bin, loop, core, one-shot and
// next-issue run in a scratch git repo against fake kata, tern, omp and macOS commands.
// The fake agent is a finite shell that runs the loop's own typed command, so the real status
// file is written when it exits. Nothing here touches the live loop, kata, tern or defaults.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const toolBin = join(import.meta.dir, "../bin/build-loop");
const bun = process.execPath;
const fixtures = [];

// ── fake commands ───────────────────────────────────────────────────────────────────────────
// kata: state in $FAKE_DIR/kata.json, every call logged to kata.log. While hold-claim exists a
// claim blocks (and writes claim-started), so a test can stop the loop mid-claim.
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
	let s = load(), i = s.issues[sub];
	switch (a[0]) {
		case "ready": out(Object.values(s.issues).filter((x) => x.status === "open" && !x.labels.includes("needs-human"))); break;
		case "list": out({ issues: [] }); break;
		case "whoami": out({ actor: "human" }); break;
		case "show": out({ issue: i, labels: i.labels.map((label) => ({ label })), children: [], links: [], comments: [] }); break;
		case "claim":
			i = s.issues[a[1]];
			if (fs.existsSync(`${dir}/hold-claim`)) {
				fs.appendFileSync(`${dir}/claim-started`, `${a[1]}\n`);
				while (fs.existsSync(`${dir}/hold-claim`)) await Bun.sleep(50);
				s = load(); i = s.issues[a[1]];
			}
			if (i.owner) { console.error("already owned"); process.exit(5); }
			i.owner = role; save(s);
			break;
		case "unassign":
			i = s.issues[a[1]];
			if (i.owner !== a[a.indexOf("--expect-owner") + 1]) process.exit(4);
			i.owner = null; save(s);
			break;
		case "label":
			if (a[1] === "add") i.labels = [...new Set([...i.labels, a[3]])];
			else i.labels = i.labels.filter((l) => l !== a[3]);
			save(s);
			break;
		case "meta": i.metadata[a[3]] = a[4]; save(s); break;
	}
};
const fakeTern = `#!/bin/sh
echo "tern $*" >> "$FAKE_DIR/tern.log"
case $1 in
inspect)
	blocks='{"id":1,"exited":null}'
	for f in "$FAKE_DIR"/tabs/*; do
		[ -e "$f" ] || continue
		b=\${f##*/}; gone=null; [ -e "$FAKE_DIR/closed-$b" ] && gone=1
		blocks="$blocks,{\\"id\\":$b,\\"exited\\":$gone}"
	done
	printf '{"sessions":[{"id":7,"tabs":[{"blocks":[%s]}]}]}\\n' "$blocks" ;;
new)
	n=$(( $(ls "$FAKE_DIR/tabs" | wc -l) + 101 )); : > "$FAKE_DIR/tabs/$n"; echo "{\\"block\\":$n}" ;;
close) : > "$FAKE_DIR/closed-$2" ;;
run) shift 2; nohup sh -c "$1" >/dev/null 2>&1 </dev/null & ;;
esac
exit 0
`;
// omp: records itself, waits (at most 60 s) for release-<id>, hands the issue to review, exits 0.
const fakeOmp = `#!/bin/sh
for a; do last=$a; done
id=\${last##* }
echo "$$ $last" > "$FAKE_DIR/omp-$id.started"
echo "$(pwd) $BUILD_LOOP_MANAGED $BUILD_LOOP_SESSION" > "$FAKE_DIR/omp-$id.env"
i=0
while [ ! -e "$FAKE_DIR/release-$id" ] && [ $i -lt 600 ]; do sleep 0.1; i=$((i + 1)); done
[ -e "$FAKE_DIR/release-$id" ] || exit 99
kata label add "$id" needs-review >/dev/null
exit 0
`;

function fixture(config = {}) {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "build-loop-cli-")));
	const repo = join(dir, "repo"), bin = join(dir, "bin"), fake = join(dir, "fake");
	for (const d of [repo, bin, join(fake, "tabs"), join(dir, "home")]) mkdirSync(d, { recursive: true });
	const put = (path, text) => { writeFileSync(path, text); chmodSync(path, 0o755); };
	put(join(bin, "kata"), `#!${bun}\n(${fakeKata.toString()})();\n`);
	put(join(bin, "tern"), fakeTern);
	put(join(bin, "omp"), fakeOmp);
	for (const name of ["osascript", "caffeinate", "ioreg"]) put(join(bin, name), "#!/bin/sh\nexit 0\n");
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
		dir, repo, env, procs: [], loops: [],
		f: (name) => join(fake, name),
		lines: (name) => (existsSync(join(fake, name)) ? readFileSync(join(fake, name), "utf8").split("\n").filter(Boolean) : []),
		issue: () => JSON.parse(readFileSync(join(fake, "kata.json"), "utf8")).issues.g1,
		count: (name, re) => fx.lines(name).filter((l) => re.test(l)).length,
		records: () => { const d = join(repo, ".git/build-loop/runs"); return existsSync(d) ? readdirSync(d).filter((n) => n.endsWith(".json")) : []; },
		lockDir: join(repo, ".git/build-loop/loop.lock"),
		jsonl: () => { const f = join(repo, ".git/build-loop/log.jsonl"); return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []; },
		release: (id = "g1") => writeFileSync(join(fake, `release-${id}`), ""),
		spawn(args, stdin = "ignore") {
			const p = Bun.spawn([bun, toolBin, ...args], { cwd: repo, env, stdin, stdout: "pipe", stderr: "pipe" });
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
			const r = await fx.stop();
			expect(r).toMatchObject({ code: 0 });
			expect(r.out).toContain(`Asked build loop ${loop.p.pid} to drain`);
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
});

// ── --stop ──────────────────────────────────────────────────────────────────────────────────
describe("--stop", () => {
	test("says so when no loop runs", async () => {
		const fx = fixture();
		const r = await fx.stop();
		expect(r.code).toBe(1);
		expect(r.err).toContain("No build loop is running");
	}, 30_000);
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

		expect(fx.jsonl()).toMatchObject([{ id: "g1", runId: rec.runId, exit: 0 }]);
		expect(fx.count("kata.log", /\bclaim\b/)).toBe(1);
		expect(fx.count("kata.log", /\bunassign g1 --expect-owner generator/)).toBe(1);
		expect(fx.count("tern.log", /^tern run /)).toBe(1);
		expect(fx.issue()).toMatchObject({ owner: null, labels: ["needs-review"] });
		expect(fx.records()).toEqual([]);
		expect(existsSync(rec.statusFile)).toBe(false);
	}, 90_000);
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
		expect(readFileSync(join(fx.repo, ".git/info/exclude"), "utf8").split("\n")).toEqual([".check/", "/.evidence", ""]); // ../wt is outside the repo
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
