// The headless stdio owner (src/integrations/headless/owner.ts) as a real process, with the real proc helper, a fake rpc-ui omp
// (test/support/fake-rpc-omp.js) and real child processes: how an attempt ends (finished, failed, replaceable), what is killed
// and what is kept, that the files are bounded, and that a killed owner leaves its attempt claimed. macOS only (process
// responsibility). Temp HOME and state dir; every process a test starts is killed in afterAll.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { connect } from "node:net";
import { makeHeadlessHost } from "../../src/integrations/headless-host.ts";
import { follow, request } from "../../src/integrations/headless/client.ts";
import { ensureHelper } from "../../src/integrations/headless/helper.ts";
import { workerDir, workerFiles } from "../../src/integrations/headless/worker.ts";
import { realSpawnOwner } from "../../src/loop/loop.ts";

const ROOT = join(import.meta.dir, "../..");
const OWNER = join(ROOT, "src/integrations/headless/owner.ts"), FAKE = join(ROOT, "test/support/fake-rpc-omp.js");
const TAG = String(Math.floor(Math.random() * 900000 + 100000)); // every sleep a test starts is `sleep <n>.TAG`, so afterAll finds it
const sleeping = (n) => spawnSync("pgrep", ["-f", `sleep ${n}\\.${TAG}`]).stdout.toString().split("\n").filter(Boolean).map(Number);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms, what) => { for (const end = Date.now() + ms; Date.now() < end; await pause(100)) { const v = await fn(); if (v) return v; } throw new Error(`timed out (${ms} ms) waiting for ${what}`); };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const readJson = (f) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } };

const d = process.platform === "darwin" ? describe : describe.skip;
d("the headless stdio owner", () => {
	let tmp, helper;
	const owners = [];
	beforeAll(() => {
		tmp = realpathSync(mkdtempSync("/var/tmp/rh-ho-"));
		helper = ensureHelper({ HOME: join(tmp, "home"), XDG_STATE_HOME: join(tmp, "state") }, "darwin");
	});
	afterAll(() => {
		spawnSync("pkill", ["-KILL", "-f", `sleep [0-9]+\\.${TAG}`]);
		for (const o of owners) {
			const r = readJson(o.files.record);
			for (const pid of [r?.owner?.pid, ...(r?.launches ?? []).map((l) => l.pid), o.child.pid]) if (pid && alive(pid)) try { process.kill(pid, "SIGKILL"); } catch {}
		}
		rmSync(tmp, { recursive: true, force: true });
	});

	// Starts an owner for a new attempt the way the host does (helper exec-disclaimed, a session of its own) and resolves its
	// handles; `over` adjusts the spec (argv, caps), `script` is the fake omp's, `ownerEnv` the owner's environment.
	function start(name, script, over = {}, ownerEnv = process.env) {
		const dir = over.dir ?? join(tmp, name), files = workerFiles(dir);
		mkdirSync(dir);
		writeFileSync(join(tmp, `${name}.script.json`), JSON.stringify(typeof script === "function" ? script(files) : script));
		const spec = {
			attempt: name, dir, socket: join(tmp, "s", `${name}.sock`), cwd: tmp, prompt: "go",
			argv: [process.execPath, FAKE, "--mode", "rpc-ui"], start: ["--session-id", name], resume: ["--resume", name],
			env: { PATH: process.env.PATH, HOME: tmp, FAKE_RPC: join(tmp, `${name}.script.json`) },
			helper, heartbeatMs: 200, sampleMs: 200, lingerMs: 0, stderrCap: 1 << 20, journalCap: 1 << 24, clientCap: 1 << 22, ...over,
		};
		writeFileSync(files.spec, JSON.stringify(spec));
		const run = () => spawn(helper, ["exec-disclaimed", process.execPath, OWNER, files.spec], { detached: true, stdio: ["ignore", "ignore", "ignore"], env: ownerEnv });
		const child = run();
		const exit = new Promise((r) => child.once("exit", (code) => r(code)));
		const o = { dir, files, spec, child, exit, record: () => readJson(files.record), run, journal: () => (existsSync(files.journal) ? readFileSync(files.journal, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []) };
		owners.push(o);
		return o;
	}

	test("a clean finish: finished, the lock removed, ended", async () => {
		const o = start("clean", { steps: [{ do: "sh", cmd: "true" }] });
		expect(await o.exit).toBe(0);
		const r = o.record();
		expect(r.status).toBe("finished");
		expect(r.ended).toBeTruthy();
		expect(r.launches).toHaveLength(1);
		expect(r.launches[0].exit).toMatchObject({ code: 0, signal: null, inTurn: false, toolsRunning: 0 });
		expect(existsSync(o.files.lock)).toBe(false);
		expect(statSync(join(tmp, "s")).mode & 0o077).toBe(0); // the socket's folder is the owner's alone
		expect(o.journal().filter((f) => f.owner === "prompt")).toHaveLength(1);
	}, 30_000);

	test("omp can't be started: failed, ended, nothing left running", async () => {
		const o = start("nobinary", {}, { argv: [join(tmp, "no-such-omp"), "--mode", "rpc-ui"] });
		expect(await o.exit).toBe(0);
		const r = o.record();
		expect(r.status).toBe("failed");
		expect(r.failed).toMatch(/couldn't be started/);
		expect(r.ended).toBeTruthy();
		expect(r.launches).toHaveLength(0);
		expect(existsSync(o.files.lock)).toBe(false);
		expect(alive(r.owner.pid)).toBe(false);
		expect(spawnSync("pgrep", ["-f", o.dir]).stdout.toString().trim()).toBe(""); // no process of the attempt's folder either
	}, 30_000);

	test("a crash mid-turn: its processes are killed, a registered service is kept, the attempt is replaceable", async () => {
		const o = start("crash", (files) => ({
			steps: [
				{ do: "sh", cmd: `nohup /bin/sleep 301.${TAG} >/dev/null 2>&1 & /usr/bin/perl -MPOSIX -e 'exit if fork; setsid; exec "/bin/sleep", "302.${TAG}"' >/dev/null 2>&1; /bin/sleep 303.${TAG} >/dev/null 2>&1 & echo "{\\"pid\\":$!}" >> ${files.services}` },
				{ do: "crash", code: 3 },
			],
		}));
		expect(await o.exit).toBe(0);
		const r = o.record();
		expect(r.launches[0].exit).toMatchObject({ code: 3, inTurn: true });
		expect(r.status).toBe("replaceable");
		expect(r.outcome).toBe("uncertain");
		expect(r.cleanup.proven).toBe(true);
		expect(r.cleanup.killed.map((k) => k.command).join("\n")).toMatch(/301\./);
		expect(r.cleanup.killed.map((k) => k.command).join("\n")).toMatch(/302\./);
		expect(r.cleanup.services.map((k) => k.command).join("\n")).toMatch(/303\./);
		expect(sleeping(301)).toEqual([]);
		expect(sleeping(302)).toEqual([]);
		expect(sleeping(303)).toHaveLength(1); // the service outlives the attempt
		expect(existsSync(o.files.lock)).toBe(false);
	}, 60_000);

	test("stderr and the journal are bounded; the rest is counted", async () => {
		const o = start("flood", { steps: [{ do: "stderr", bytes: 200_000 }] }, { stderrCap: 1000, journalCap: 400 });
		expect(await o.exit).toBe(0);
		const r = o.record();
		expect(r.status).toBe("finished");
		expect(statSync(o.files.stderr(0)).size).toBe(1000);
		expect(r.dropped.stderr).toBe(199_000);
		expect(r.dropped.journal).toBeGreaterThan(0);
		const events = o.journal();
		expect(events.at(-1)).toMatchObject({ owner: "end" }); // owner events are kept past the cap
		expect(events.filter((f) => f.omp).length).toBeLessThan(o.journal().length);
	}, 30_000);

	// A follower that stops reading (nc into a pipe nobody reads until `go` exists) next to a healthy one, on multibyte
	// output far past small caps: the owner holds the stalled one to clientCap, feeds it from the journal once it reads
	// again, names what the journal didn't keep as gaps, and neither follower changes anything for the worker.
	test("a stalled follower is held to clientCap and catches up with its gaps named; a healthy one gets every frame", async () => {
		// ~4 MB of frames (900 UTF-8 bytes of text each); clientCap well above one read of omp's stdout, far below the output.
		// The process sampler blocks the owner while it scans (ps), and omp's output meanwhile arrives as one burst: it is
		// held off here (sampleMs) so a healthy follower is never behind by more than its cap.
		const text = "é漢🙂".repeat(100), count = 4000, journalCap = 20_000, clientCap = 1_000_000;
		const go = join(tmp, "followers.go"), release = join(tmp, "followers.release");
		const o = start("followers", { steps: [{ do: "sleep", ms: 1000 }, { do: "frames", count, text }, { do: "sh", cmd: `while [ ! -e ${release} ]; do sleep 0.1; done` }] }, { journalCap, clientCap, sampleMs: 60_000 });
		const socket = o.spec.socket;
		await waitFor(() => existsSync(socket), 10_000, "the owner's socket");
		const attach = JSON.stringify({ op: "attach", attempt: "followers", from: 0 });
		const framesOf = (file) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").slice(0, -1).map((l) => JSON.parse(l)).filter((f) => f.reply !== true) : []); // the last piece may be torn
		const healthyOut = join(tmp, "followers.healthy"), stalledOut = join(tmp, "followers.stalled");
		const healthyNc = spawn("sh", ["-c", `(echo '${attach}'; sleep 60) | nc -U ${socket} > ${healthyOut}`], { detached: true, stdio: "ignore" });
		const stalled = spawn("sh", ["-c", `(echo '${attach}'; sleep 60) | nc -U ${socket} | (while [ ! -e ${go} ]; do sleep 0.1; done; cat > ${stalledOut})`], { detached: true, stdio: "ignore" });
		await waitFor(() => framesOf(healthyOut).some((f) => f.omp?.n === count - 1), 20_000, "the healthy follower to get the last frame");
		const status = await request(socket, "followers", { op: "status" });
		const queued = status.followers.map((f) => f.queued);
		expect(Math.max(...queued)).toBeGreaterThan(0); // the stalled one is behind ...
		expect(Math.max(...queued)).toBeLessThanOrEqual(clientCap); // ... by no more than its cap
		// A follower attaching now gets the journal paced, then a gap for what it no longer holds, then the live turn.
		const late = [];
		const l = follow(socket, "followers", 0, (f) => { if (f.reply !== true) late.push(f); });
		writeFileSync(go, "");
		const caughtUp = (fs) => fs.some((f) => f.omp?.type === "tool_execution_start");
		const stalledFrames = () => framesOf(stalledOut);
		try {
			await waitFor(() => caughtUp(stalledFrames()) && caughtUp(late), 20_000, "the stalled and late followers to catch up");
			writeFileSync(release, "");
			expect(await o.exit).toBe(0);
			await l.done;
			await waitFor(() => stalledFrames().at(-1)?.owner === "end" && framesOf(healthyOut).at(-1)?.owner === "end", 10_000, "the followers to get the end");
		} finally { for (const p of [stalled, healthyNc]) try { process.kill(-p.pid, "SIGKILL"); } catch {} }
		const healthy = framesOf(healthyOut);

		const r = o.record();
		expect(r).toMatchObject({ status: "finished", launches: [{ exit: { code: 0, inTurn: false } }] });
		expect(o.journal().filter((f) => f.owner === "prompt")).toHaveLength(1);
		expect(r.dropped.journal).toBeGreaterThan(0);
		// The healthy follower got every frame, every seq once, the text whole; it ends with the end.
		const last = healthy.at(-1);
		expect(last.owner).toBe("end");
		expect(healthy.map((f) => f.seq)).toEqual(Array.from({ length: last.seq }, (_, i) => i + 1));
		expect(healthy.filter((f) => f.omp?.type === "message_update" && f.omp.text === text)).toHaveLength(count);
		// The journal keeps omp's frames within journalCap in bytes, and the lifecycle events past it.
		const lines = readFileSync(o.files.journal, "utf8").split("\n").filter(Boolean);
		expect(lines.filter((l) => JSON.parse(l).omp && !JSON.parse(l).owner).reduce((n, l) => n + Buffer.byteLength(l) + 1, 0)).toBeLessThanOrEqual(journalCap);
		expect(o.journal().map((f) => f.owner).filter(Boolean)).toEqual(["start", "launch", "prompt", "journal-full", "exit", "end"]);
		// The stalled and late followers: every seq up to the end either arrived once, in order, or is inside a named gap.
		for (const frames of [stalledFrames(), late]) {
			const seen = new Set();
			let at = 0;
			for (const f of frames) {
				if (f.gap) { expect(f.gap.after).toBe(at); expect(f.gap.missed).toBe(f.gap.next - at - 1); for (let s = at + 1; s < f.gap.next; s++) seen.add(s); at = f.gap.next - 1; continue; }
				expect(f.seq).toBe(at + 1);
				seen.add(f.seq); at = f.seq;
			}
			expect(frames.some((f) => f.gap)).toBe(true);
			expect(at).toBe(last.seq);
			expect(seen.size).toBe(last.seq);
		}
	}, 60_000);

	// One frame many times clientCap (but inside journalCap), between bursts of small ones, on a stalled follower with a
	// partly full queue, a healthy one and a late attach: none ever has more than clientCap outstanding, each gets the big
	// frame whole (sent in pieces from the journal, never truncated) and every seq once, in order, and the end.
	test("a frame several times clientCap stays within it for stalled, late and healthy followers, whole and in order", async () => {
		const small = "é漢🙂".repeat(100), big = "é漢🙂".repeat(100_000), clientCap = 60_000, journalCap = 8 << 20; // big: 900 KB, 15x clientCap
		const go = join(tmp, "bigframe.go"), release = join(tmp, "bigframe.release");
		const o = start("bigframe", { steps: [{ do: "sleep", ms: 1000 }, { do: "frames", count: 1000, text: small }, { do: "frames", count: 1, text: big }, { do: "frames", count: 100, text: "tail" }, { do: "sh", cmd: `while [ ! -e ${release} ]; do sleep 0.1; done` }] }, { journalCap, clientCap, sampleMs: 60_000 });
		const socket = o.spec.socket;
		await waitFor(() => existsSync(socket), 10_000, "the owner's socket");
		const attach = JSON.stringify({ op: "attach", attempt: "bigframe", from: 0 });
		const framesOf = (file) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").slice(0, -1).map((l) => JSON.parse(l)).filter((f) => f.reply !== true) : []);
		const healthyOut = join(tmp, "bigframe.healthy"), stalledOut = join(tmp, "bigframe.stalled");
		const healthyNc = spawn("sh", ["-c", `(echo '${attach}'; sleep 60) | nc -U ${socket} > ${healthyOut}`], { detached: true, stdio: "ignore" });
		const stalled = spawn("sh", ["-c", `(echo '${attach}'; sleep 60) | nc -U ${socket} | (while [ ! -e ${go} ]; do sleep 0.1; done; cat > ${stalledOut})`], { detached: true, stdio: "ignore" });
		const done = (fs) => fs.some((f) => f.omp?.text === "tail" && f.omp.n === 99);
		const late = [];
		let l;
		try {
			await waitFor(() => done(framesOf(healthyOut)), 20_000, "the healthy follower to get the last frame");
			const behind = (await request(socket, "bigframe", { op: "status" })).followers;
			expect(Math.max(...behind.map((f) => f.queued))).toBeGreaterThan(0); // the stalled one has a partly full queue ...
			expect(Math.max(...behind.map((f) => f.peak))).toBeLessThanOrEqual(clientCap); // ... and nobody ever had more than the cap outstanding
			l = follow(socket, "bigframe", 0, (f) => { if (f.reply !== true) late.push(f); });
			writeFileSync(go, "");
			await waitFor(() => done(framesOf(stalledOut)) && done(late), 20_000, "the stalled and late followers to catch up");
			const after = (await request(socket, "bigframe", { op: "status" })).followers;
			expect(after.length).toBeGreaterThanOrEqual(3); // healthy, stalled, late (and this request)
			for (const f of after) expect(f.peak).toBeLessThanOrEqual(clientCap); // the late replay and the catch-up too
			writeFileSync(release, "");
			expect(await o.exit).toBe(0);
			await l.done;
			await waitFor(() => framesOf(stalledOut).at(-1)?.owner === "end" && framesOf(healthyOut).at(-1)?.owner === "end", 10_000, "the followers to get the end");
		} finally { l?.close(); for (const p of [stalled, healthyNc]) try { process.kill(-p.pid, "SIGKILL"); } catch {} }
		expect(o.record()).toMatchObject({ status: "finished", dropped: { journal: 0 }, launches: [{ exit: { code: 0, inTurn: false } }] });
		const journaled = o.journal();
		expect(journaled.filter((f) => f.omp?.text === big)).toHaveLength(1);
		for (const frames of [framesOf(healthyOut), framesOf(stalledOut), late]) {
			expect(frames.some((f) => f.gap)).toBe(false); // the journal holds them all: nothing to skip
			expect(frames.map((f) => f.seq)).toEqual(journaled.map((f) => f.seq));
			expect(frames.filter((f) => f.omp?.text === big)).toHaveLength(1);
			expect(frames.at(-1)).toMatchObject({ owner: "end", status: "finished" });
		}
	}, 60_000);

	// A follower that reads nothing asks for status while a frame many times clientCap is part way to it: its replies are held
	// behind the frame, and queued + held stays within clientCap (measured by the owner's own peak) and arrive whole, in order,
	// after the frame. One that asks for more than the replies' half is disconnected; a healthy follower never notices.
	test("replies held behind a large frame count against clientCap, and a flood of them is cut off", async () => {
		const small = "é漢🙂".repeat(100), big = "é漢🙂".repeat(100_000), clientCap = 60_000, half = clientCap / 2;
		const release = join(tmp, "held.release");
		const o = start("held", { steps: [{ do: "sleep", ms: 1000 }, { do: "frames", count: 200, text: small }, { do: "frames", count: 1, text: big }, { do: "frames", count: 100, text: "tail" }, { do: "sh", cmd: `while [ ! -e ${release} ]; do sleep 0.1; done` }] }, { journalCap: 8 << 20, clientCap, sampleMs: 60_000 });
		const socket = o.spec.socket;
		await waitFor(() => existsSync(socket), 10_000, "the owner's socket");
		const done = (fs) => fs.some((f) => f.omp?.text === "tail" && f.omp.n === 99);
		const healthy = [];
		const h = follow(socket, "held", 0, (f) => { if (f.reply !== true) healthy.push(f); });
		const status = async () => (await request(socket, "held", { op: "status" })).followers;
		const attachJustBefore = () => `${JSON.stringify({ op: "attach", attempt: "held", from: o.journal().find((f) => f.omp?.text === big).seq - 1 })}\n`; // the big frame is the first thing it is sent
		const statusLine = `${JSON.stringify({ op: "status" })}\n`;
		// A raw connection that reads nothing until read(): its socket is the only thing that holds the owner's bytes back.
		const raw = (first) => {
			const s = connect(socket), chunks = [];
			s.write(first);
			return { s, chunks, closed: new Promise((r) => s.once("close", r)), read: () => { s.on("data", (c) => chunks.push(c)); s.resume(); }, frames: () => Buffer.concat(chunks).toString().split("\n").slice(0, -1).map((l) => JSON.parse(l)) };
		};
		try {
			await waitFor(() => done(healthy), 20_000, "the healthy follower to get the last frame");
			const size = Buffer.byteLength(JSON.stringify({ reply: true, ...(await request(socket, "held", { op: "status" })) })) + 150; // a reply's size, with room for the followers listed
			const fit = Math.floor((half - 500) / size);
			expect(fit).toBeGreaterThan(1);

			// A few status requests, together within the replies' half: held, then delivered after the frame.
			const slow = raw(attachJustBefore());
			await waitFor(async () => (await status()).some((f) => f.queued > half - 5000), 10_000, "the big frame to fill the follower's queue");
			slow.s.write(statusLine.repeat(fit));
			await waitFor(async () => (await status()).some((f) => f.queued > half), 10_000, "replies held behind the frame (queued + held over the frames' half)");
			for (const f of await status()) { expect(f.queued).toBeLessThanOrEqual(clientCap); expect(f.peak).toBeLessThanOrEqual(clientCap); }
			slow.read();
			await waitFor(() => (Buffer.concat(slow.chunks).toString().match(/"op":"status"/g) ?? []).length >= fit, 20_000, "the held replies to arrive after the frame");
			for (const f of await status()) expect(f.peak).toBeLessThanOrEqual(clientCap); // moving the held replies into the queue counted them once
			writeFileSync(release, "");
			await Promise.race([slow.closed, pause(30_000)]);
			const got = slow.frames();
			const seqs = got.filter((f) => f.reply !== true).map((f) => f.seq);
			const all = o.journal().map((f) => f.seq);
			expect(seqs).toEqual(all.slice(all.length - seqs.length)); // every frame from the big one on, once, in order, the end last
			expect(got.filter((f) => f.omp?.text === big)).toHaveLength(1);
			expect(got.filter((f) => f.reply === true && f.op === "status" && f.ok)).toHaveLength(fit);
			expect(got.filter((f) => f.reply === true).map((f) => f.op)).toEqual(["attach", ...Array(fit).fill("status")]);
			expect(got.indexOf(got.find((f) => f.omp?.text === big))).toBeLessThan(got.findIndex((f) => f.reply === true && f.op === "status")); // never inside a frame
			expect(await o.exit).toBe(0);
		} finally { h.close(); }
		expect(healthy.map((f) => f.seq)).toEqual(o.journal().map((f) => f.seq)); // the healthy follower got every frame
	}, 60_000);

	test("a follower whose held replies pass the replies' half is disconnected; a healthy one is unaffected", async () => {
		const small = "é漢🙂".repeat(100), big = "é漢🙂".repeat(100_000), clientCap = 60_000, half = clientCap / 2;
		const release = join(tmp, "heldflood.release");
		const o = start("heldflood", { steps: [{ do: "sleep", ms: 1000 }, { do: "frames", count: 200, text: small }, { do: "frames", count: 1, text: big }, { do: "frames", count: 100, text: "tail" }, { do: "sh", cmd: `while [ ! -e ${release} ]; do sleep 0.1; done` }] }, { journalCap: 8 << 20, clientCap, sampleMs: 60_000 });
		const socket = o.spec.socket;
		await waitFor(() => existsSync(socket), 10_000, "the owner's socket");
		const healthy = [];
		const h = follow(socket, "heldflood", 0, (f) => { if (f.reply !== true) healthy.push(f); });
		const statusLine = `${JSON.stringify({ op: "status" })}\n`;
		const s = connect(socket);
		const closed = new Promise((r) => s.once("close", r));
		try {
			await waitFor(() => healthy.some((f) => f.omp?.text === "tail" && f.omp.n === 99), 20_000, "the healthy follower to get the last frame");
			s.write(`${JSON.stringify({ op: "attach", attempt: "heldflood", from: o.journal().find((f) => f.omp?.text === big).seq - 1 })}\n`);
			await waitFor(async () => (await request(socket, "heldflood", { op: "status" })).followers.some((f) => f.queued > half - 5000), 10_000, "the frame to fill the flooder's queue");
			s.write(statusLine.repeat(200)); // far more than the replies' half
			s.resume(); // reads what was sent, then sees the owner hang up
			await Promise.race([closed, pause(10_000)]);
			expect(s.destroyed || s.readyState === "closed").toBe(true);
			for (const f of (await request(socket, "heldflood", { op: "status" })).followers) expect(f.peak).toBeLessThanOrEqual(clientCap);
			writeFileSync(release, "");
			expect(await o.exit).toBe(0);
		} finally { h.close(); s.destroy(); }
		expect(healthy.map((f) => f.seq)).toEqual(o.journal().map((f) => f.seq));
	}, 60_000);

	test("a killed owner: the lock stays, omp exits, a second owner is refused", async () => {
		const o = start("killed", { steps: [{ do: "sh", cmd: `/bin/sleep 304.${TAG}` }] });
		await waitFor(() => sleeping(304).length, 20_000, "the command to run");
		const r = o.record();
		process.kill(r.owner.pid, "SIGKILL");
		await o.exit;
		await waitFor(() => !alive(r.launches[0].pid), 15_000, "omp to exit with its owner gone");
		expect(existsSync(o.files.lock)).toBe(true);
		const second = spawnSync(helper, ["exec-disclaimed", process.execPath, OWNER, o.files.spec], { encoding: "utf8" });
		expect(second.status).toBe(3);
		expect(second.stderr).toMatch(/lost its owner/);
		expect(readJson(o.files.record).ended).toBeUndefined(); // an owner that never ended says so
	}, 60_000);

	test("an owner killed by the omp it just spawned left its record first, and the host blocks the attempt as lost", async () => {
		const dir = join(tmp, "st", "workers", "early"), bin = join(tmp, "slow-ps");
		mkdirSync(dirname(dir), { recursive: true });
		mkdirSync(bin);
		// The owner asks ps for omp's start right after the spawn: a slow ps holds it there, so only a record saved
		// before the spawn can be on disk when omp starts.
		writeFileSync(join(bin, "ps"), "#!/bin/sh\n/bin/sleep 1\nexec /bin/ps \"$@\"\n", { mode: 0o755 });
		// omp's first act: copy what the owner had saved by then, and kill its owner (its parent) before anything else
		const o = start("early", {}, { dir, argv: ["/bin/sh", "-c", `/bin/cp "${join(dir, "owner.json")}" "${join(dir, "at-spawn.json")}"; kill -KILL $PPID; exec /bin/sleep 1`, "sh"] }, { ...process.env, PATH: `${bin}:${process.env.PATH}` });
		await o.exit;
		expect(readJson(join(dir, "at-spawn.json"))).toMatchObject({ attempt: "early", status: "starting", launches: [] });
		expect(o.record().ended).toBeUndefined();
		expect(existsSync(o.files.lock)).toBe(true);
		const host = makeHeadlessHost({
			statusDir: join(tmp, "st"), platform: "darwin", uid: process.getuid(), tool: ROOT, env: {}, helper: () => helper, spawnOwner: () => { throw new Error("no launch here"); },
			run: async (cmd) => { const r = spawnSync(cmd[0], cmd.slice(1)); return { code: r.status, out: r.stdout.toString(), err: "", signal: null, timedOut: false }; },
			time: { now: Date.now, sleep: (ms) => pause(ms) }, ms: (n) => n, alert: () => {},
		});
		const out = await host.exit({ tab: "early", statusFile: null });
		expect(out.blocked).toContain("owner was lost");
		expect(out.blocked).toContain(dir);
	}, 30_000);

	test("an unreadable spec starts nothing: exit 2", () => {
		const bad = join(tmp, "bad.json");
		writeFileSync(bad, JSON.stringify({ attempt: "x" }));
		const r = spawnSync(process.execPath, [OWNER, bad], { encoding: "utf8" });
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(/spec/);
	});

	// The loop's environment reaches omp by inheritance only: a synthetic secret in it never lands in a file of the attempt
	// or in what a failed launch says. The real host launch, spawnOwner, helper and owner, on a fake omp.
	describe("a secret in the loop's environment", () => {
		const SECRET = `rh-sentinel-${TAG}-not-a-real-secret`;
		const leaks = (dir) => readdirSync(dir, { recursive: true }).map(String).filter((n) => { try { return readFileSync(join(dir, n), "utf8").includes(SECRET); } catch { return false; } });
		function launch(name, script, { argv = [process.execPath, FAKE, "--mode", "rpc-ui"], spawnOwner = realSpawnOwner } = {}) {
			const statusDir = join(tmp, `hs-${name}`), token = `${name}${TAG}`, scriptFile = join(tmp, `${name}.script.json`);
			writeFileSync(scriptFile, JSON.stringify(script));
			const host = makeHeadlessHost({
				statusDir, platform: "darwin", uid: process.getuid(), tool: ROOT, helper: () => helper,
				env: { PATH: process.env.PATH, HOME: tmp, FAKE_RPC: scriptFile, RH_SENTINEL: SECRET },
				spawnOwner: (a, o) => { const r = spawnOwner(a, o); owners.push({ files: workerFiles(workerDir(statusDir, token)), child: { pid: r.pid } }); return r; },
				run: async (cmd) => { const r = spawnSync(cmd[0], cmd.slice(1)); return { code: r.status, out: r.stdout.toString() }; },
				time: { now: Date.now, sleep: pause }, ms: (n) => n, alert: () => {},
			});
			const invocation = { argv, vars: { ROUNDHOUSE_LAUNCH: token, KATA_AUTHOR: "generator" }, envFile: "", rpc: { prompt: "go", start: ["--session-id", token], resume: ["--resume", token] } };
			const dir = workerDir(statusDir, token);
			return { dir, files: workerFiles(dir), result: host.launch({ cwd: tmp, invocation, id: name }).catch((e) => e) };
		}

		test("a normal start: omp gets the secret and the overlay, no file keeps the secret", async () => {
			const got = join(tmp, "sentinel-got");
			const l = launch("sentok", { steps: [{ do: "sh", cmd: `printf '%s %s' "$RH_SENTINEL" "$KATA_AUTHOR" > ${got}` }] });
			expect(await l.result).toBe(`sentok${TAG}`);
			await waitFor(() => readJson(l.files.record)?.ended, 20_000, "the attempt to end");
			expect(readJson(l.files.record).status).toBe("finished");
			expect(readFileSync(got, "utf8")).toBe(`${SECRET} generator`);
			const spec = readJson(l.files.spec);
			expect(spec.env).toEqual({ ROUNDHOUSE_SERVICES: l.files.services, ROUNDHOUSE_LAUNCH: `sentok${TAG}`, KATA_AUTHOR: "generator" });
			expect(leaks(l.dir)).toEqual([]);
		}, 30_000);

		test("a failed start: the failure and the files hold no secret", async () => {
			const l = launch("sentfail", {}, { argv: [join(tmp, "no-such-omp"), "--mode", "rpc-ui"] });
			const e = await l.result;
			expect(e.message).toMatch(/couldn't start omp \(failed\)/);
			expect(e.message).not.toContain(SECRET);
			expect(leaks(l.dir)).toEqual([]);
		}, 30_000);

		test("an interrupted start (the owner killed before omp): the error and the files hold no secret", async () => {
			const l = launch("sentkill", {}, { spawnOwner: (a, o) => { const r = realSpawnOwner(a, o); process.kill(r.pid, "SIGKILL"); return r; } });
			const e = await l.result;
			expect(e.message).toMatch(/exited before omp started/);
			expect(e.message).not.toContain(SECRET);
			expect(leaks(l.dir)).toEqual([]);
		}, 30_000);
	});
});
