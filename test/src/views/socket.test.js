// The shared views over the daemon's real socket, in this process (the socket's framing and ordering are the point):
// two clients subscribed through src/daemon/client.ts see the same pushed changes; `roundhouse projects status`
// prints them; a client watching across a daemon replaced by another instance reports a new generation; a Project
// snapshot over the frame limit, at subscribe or at a fresh snapshot, frees its slot on a Dashboard's connection. The
// registry, loops and repo reads are fakes: what each decides is in test/src/views/service.test.js.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { connect } from "../../../src/daemon/client.ts";
import { startDaemon } from "../../../src/daemon/server.ts";
import { main as projects } from "../../../src/projects/projects.ts";
import { subscribe, watchViews } from "../../../src/views/client.ts";
import { issueTree } from "../../../src/tower/issues.ts";
import { ballastRepo, NOW, trimmedIssues } from "../../support/graph-fixture.js";
import { makeViews } from "../../../src/views/service.ts";

const A = "11111111-1111-4111-8111-111111111111", B = "22222222-2222-4222-8222-222222222222";
// B's repo: the Graph study's project, whose Project view is over the frame limit when big (an issue an epic offers as
// external carries its whole title) and small otherwise; its Dashboard view (no details) stays small either way.
function beta(big) {
	const t = trimmedIssues();
	t.open.find((i) => i.short_id === "q1").title = big ? "y".repeat(2_000_000) : "small";
	return { ...ballastRepo(issueTree), dir: "/x/beta", issues: issueTree(t.open, t.closed, t.queue, NOW, 3) };
}
let cleanup = [];
afterEach(async () => { for (const f of cleanup.reverse()) await f(); cleanup = []; });

function home() {
	const dir = mkdtempSync(join(process.platform === "win32" ? process.env.TEMP : "/tmp", "rhv-"));
	cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
	return { HOME: dir, XDG_STATE_HOME: dir, LOCALAPPDATA: dir, PATH: process.env.PATH };
}
const loop = { desired: { revision: 0, run: false, mode: "continuous", paused: false }, observed: { stale: false, act: null, alive: false } };
async function daemon(env, instance) {
	const views = makeViews({
		instance, env, poll: 3_600_000,
		list: async () => ({ revision: 1, projects: [{ id: A, name: "alpha", slots: 2, host: "tern", added: "x", shown: "alpha", path: "/x/alpha", status: "ok", why: null, intent: null }] }),
		loops: async () => ({ loops: [{ id: A, ...structuredClone(loop) }] }),
		read: async () => ({ dir: "/x/alpha", name: "alpha", listed: true, status: null, error: null, waiting: [] }),
		act: async () => ({}),
	});
	const d = await startDaemon({ env, release: "1.0.0", instance, methods: views.methods });
	expect(d.code).toBe(0);
	await views.start();
	const stop = async () => { views.close(); await d.stop(); };
	cleanup.push(stop);
	return { views, stop };
}
const client = (env) => connect({ env, release: "1.0.0", timeout: 2000 });
const until = async (ok) => { for (let i = 0; i < 200 && !ok(); i++) await Bun.sleep(10); expect(ok()).toBe(true); };

describe("shared views over the socket", () => {
	test("two clients get the same snapshot and each pushed change, in order; projects status prints the views", async () => {
		const env = home(), d = await daemon(env, "aaaaaaaa-0000-4000-8000-000000000001");
		const [c1, c2] = [await client(env), await client(env)];
		cleanup.push(() => { c1.close(); c2.close(); });
		const s1 = await subscribe(c1, { scope: "dashboard" }, () => {}), s2 = await subscribe(c2, { scope: "dashboard" }, () => {});
		expect(s1.state().projects[0].settings.name).toBe("alpha");
		for (const act of ["starting", "running"]) { loop.observed.act = act; await d.views.refresh(A); }
		await until(() => s1.state().projects[0].loop.observed.act === "running" && s2.state().projects[0].loop.observed.act === "running");
		expect([s1.state().seq, s2.state().seq]).toEqual([2, 2]);
		expect(s1.state().projects).toEqual(s2.state().projects);
		const out = [];
		expect(await projects({ argv: ["projects", "status", "--json"], env, connect: (o) => connect({ ...o, release: "1.0.0" }), stdout: (s) => out.push(s), stderr: (s) => out.push(s) })).toBe(0);
		const printed = JSON.parse(out[0]);
		expect([printed.instance, printed.generation, printed.projects.map((p) => [p.id, p.loop.observed.act])]).toEqual(["aaaaaaaa-0000-4000-8000-000000000001", false, [[A, "running"]]]);
		out.length = 0;
		expect(await projects({ argv: ["projects", "status", "nobody"], env, connect: (o) => connect({ ...o, release: "1.0.0" }), stdout: (s) => out.push(s), stderr: (s) => out.push(s) })).toBe(1);
		expect(out).toEqual(["roundhouse projects: no project is named nobody. Name it by its id (roundhouse projects list)."]);
		loop.observed.act = null;
	});

	test("projects status without a daemon says so and starts none", async () => {
		const env = home(), err = [];
		expect(await projects({ argv: ["projects", "status"], env, stdout: () => {}, stderr: (s) => err.push(s) })).toBe(1);
		expect(err[0]).toStartWith("roundhouse projects: no daemon has run for this user");
	});

	test("a watching client reconnects after the daemon is replaced and reports the new generation", async () => {
		const env = home();
		const first = await daemon(env, "aaaaaaaa-0000-4000-8000-000000000001");
		const seen = [], ac = new AbortController();
		const done = watchViews({ connect: () => client(env), scope: { scope: "project", id: A }, signal: ac.signal, sleep: (ms) => Bun.sleep(Math.min(ms, 20)), onState: (s, why) => seen.push([why, s.instance]) });
		await until(() => seen.length === 1);
		await first.stop();
		await daemon(env, "bbbbbbbb-0000-4000-8000-000000000002");
		await until(() => seen.length === 2);
		ac.abort();
		await done;
		expect(seen).toEqual([["snapshot", "aaaaaaaa-0000-4000-8000-000000000001"], ["generation", "bbbbbbbb-0000-4000-8000-000000000002"]]);
	});

	test("Project snapshots over the frame limit, at subscribe or at a fresh snapshot, free their slots on a Dashboard's connection", async () => {
		const env = home();
		let big = true;
		const member = (id, i) => ({ id, name: null, slots: 2, host: "tern", added: "x", shown: i ? "beta" : "alpha", path: i ? "/x/beta" : "/x/alpha", status: "ok", why: null, intent: null });
		const views = makeViews({
			instance: "aaaaaaaa-0000-4000-8000-000000000001", env, poll: 3_600_000,
			list: async () => ({ revision: 1, projects: [member(A, 0), member(B, 1)] }),
			loops: async () => ({ loops: [{ id: A, ...structuredClone(loop) }, { id: B, ...structuredClone(loop) }] }),
			read: async (path) => (path === "/x/beta" ? beta(big) : { dir: "/x/alpha", name: "alpha", listed: true, status: null, error: null, waiting: [] }),
			act: async () => ({}),
		});
		const d = await startDaemon({ env, release: "1.0.0", instance: "aaaaaaaa-0000-4000-8000-000000000001", methods: views.methods });
		expect(d.code).toBe(0);
		cleanup.push(async () => { views.close(); await d.stop(); });
		await views.start();
		await views.refreshAll();
		const c = await client(env);
		cleanup.push(() => c.close());
		let listeners = 0;
		const onNotify = c.onNotify;
		c.onNotify = (fn) => { listeners++; const off = onNotify(fn); return () => { listeners--; off(); }; };
		const dashboard = await subscribe(c, { scope: "dashboard" }, () => {});
		expect(dashboard.state().projects.map((p) => p.id)).toEqual([A, B]);
		// at subscribe: the too-large error each time, more times than a connection has slots
		for (let i = 0; i < 20; i++) {
			const e = await subscribe(c, { scope: "project", id: B }, () => {}).then(() => null, (x) => x);
			expect([e?.kind, e?.message, e?.next]).toEqual(["too-large", "the answer is over the frame limit", "Ask for a narrower scope."]);
		}
		expect([views.subscriptions(), listeners]).toEqual([1, 1]);
		// at a fresh snapshot: B grows while subscribed, its change is too large to push, so it reads afresh and is refused
		const failed = [];
		for (let i = 0; i < 20; i++) {
			big = false; await views.refresh(B);
			const q = await subscribe(c, { scope: "project", id: B }, () => {}, (e) => failed.push(e.kind)); // keeps the connection
			expect(q.state().projects.map((p) => p.id)).toEqual([B]);
			big = true; await views.refresh(B);
			await until(() => failed.length === i + 1);
		}
		expect(failed).toEqual(Array(20).fill("too-large"));
		await until(() => views.subscriptions() === 1);
		expect(listeners).toBe(1);
		// a valid Project still subscribes, and the Dashboard still follows
		const p = await subscribe(c, { scope: "project", id: A }, () => {});
		expect([p.state().projects.map((x) => x.id), views.subscriptions(), listeners]).toEqual([[A], 2, 2]);
		loop.observed.act = "running"; await views.refresh(A);
		await until(() => dashboard.state().projects.find((x) => x.id === A).loop.observed.act === "running");
		loop.observed.act = null;
	});
});
