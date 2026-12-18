#!/usr/bin/env bun
// The agent-plan writers' proof on the real kata (roundhouse P09, docs/agent-plans.md#operations). Run by hand, never by
// the check: `bun test/probes/plans.js [--out <file.json>] [--keep]`. It drives this checkout's `bin/roundhouse issue <id>
// tasks|task` against the real `kata` on PATH, on state of its own in one temp root (HOME, KATA_HOME, DOCBANK_HOME), with
// every KATA_/TERN_/ROUNDHOUSE_/PI_/OMP_/DOCBANK_ variable of the caller dropped, from two git checkouts bound to one
// throwaway project: no user tracker, daemon or session is touched. Each step asserts what the plan writes guarantee
// (stable ids, role lineage, many-to-many links, revision fencing, idempotency, concurrent writers, a person's edits,
// recovery after a partial write, the gate); a failure exits 1 naming the step. test/src/issues/plans.test.js covers
// the same decisions in-process.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const outFile = args.includes("--out") ? args[args.indexOf("--out") + 1] : undefined;
const keep = args.includes("--keep");
const tool = resolve(import.meta.dir, "../../bin/roundhouse");
const root = realpathSync(mkdtempSync(join(tmpdir(), "rh-plans-")));
const home = join(root, "home");
mkdirSync(home);
const baseEnv = {};
for (const [k, v] of Object.entries(process.env)) if (!/^(KATA_|TERN_|ROUNDHOUSE_|PI_|OMP_|DOCBANK_|STENCIL_)/.test(k)) baseEnv[k] = v;
Object.assign(baseEnv, { HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_STATE_HOME: join(home, ".state"), XDG_DATA_HOME: join(home, ".local/share"),
	KATA_HOME: join(root, "kata"), DOCBANK_HOME: join(root, "docbank"), KATA_AUTHOR: "person" });
const WRITES = { ROUNDHOUSE_PLAN_WRITES: "isolated" };

const steps = [];
let failed = 0;
function step(id, claim, observed, holds) {
	steps.push({ id, claim, observed, holds });
	if (!holds) failed++;
	console.error(`${holds ? "ok  " : "FAIL"} ${id} ${claim}: ${JSON.stringify(observed)}`);
}
const decode = (r) => { const stdout = r.stdout.toString(), stderr = r.stderr.toString(); let json; try { json = JSON.parse(stdout); } catch {} return { code: r.exitCode, json, stdout: stdout.trim(), stderr: stderr.trim() }; };
const run = (cmd, argv, { cwd = root, env = {} } = {}) => decode(Bun.spawnSync([cmd, ...argv], { cwd, env: { ...baseEnv, ...env }, stdin: "ignore", stdout: "pipe", stderr: "pipe" }));
const kata = (argv, cwd, env) => run("kata", [...argv, "--json"], { cwd, env });
const a = join(root, "checkout-a"), b = join(root, "checkout-b");
// one roundhouse plan call from a checkout; async so two can race
const rh = async (cwd, argv, env = WRITES) => {
	const p = Bun.spawn([tool, "issue", ...argv], { cwd, env: { ...baseEnv, ...env }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
	const [stdout, stderr] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
	return decode({ exitCode: await p.exited, stdout, stderr });
};
let issue;
const lead = (role, attempt, op, rev) => ["--role", role, "--attempt", attempt, "--op", op, "--rev", String(rev), "--json"];
const plans = async (cwd = a) => (await rh(cwd, [issue, "tasks", "--json"])).json;
const children = () => (kata(["show", issue], a).json.children ?? []).filter((c) => (c.labels ?? []).includes("task"));
const setLead = (role, run_) => { kata(["claim", issue, "--force"], a, { KATA_AUTHOR: role }); kata(["meta", "set", issue, "work.run", run_], a); };

async function probe() {
	for (const d of [a, b]) {
		run("git", ["init", "-q", d]);
		const r = run("kata", ["init", "--project", "plans-probe", "--agent"], { cwd: d });
		if (r.code !== 0) throw new Error(`kata init in ${d}: ${r.stderr}`);
	}
	step("V0", "versions", { kata: run("kata", ["version"]).stdout.split("\n")[0] }, true);
	issue = kata(["create", "Support passwordless login", "--body", "deliverable"], a).json.issue.short_id;
	const c1 = kata(["create", "A valid link signs the user in", "--parent", issue, "--label", "acceptance"], a).json.issue;
	const c2 = kata(["create", "A redeemed link cannot sign in again", "--parent", issue, "--label", "acceptance"], a).json.issue;
	const other = kata(["create", "Another issue", "--body", "x"], a).json.issue.short_id;
	const foreign = kata(["create", "A foreign criterion", "--parent", other, "--label", "acceptance"], a).json.issue.short_id;
	setLead("generator", "run-1");

	// the gate: shared projects and managed sessions write nothing
	const off = await rh(a, [issue, "task", "append", "--title", "x", ...lead("generator", "run-1", "gate", 0)], {});
	const managed = await rh(a, [issue, "task", "append", "--title", "x", ...lead("generator", "run-1", "gate", 0)], { ...WRITES, ROUNDHOUSE_MANAGED: "1" });
	step("G1", "writes stay off without ROUNDHOUSE_PLAN_WRITES=isolated and in a managed session", { off: [off.code, off.stderr], managed: [managed.code, managed.stderr], tasks: children().length },
		off.code === 1 && managed.code === 1 && children().length === 0);

	// stable ids and many-to-many links, written from both checkouts
	const t1 = (await rh(a, [issue, "task", "append", "--title", "Store tokens", "--phase", "build", "--criterion", c1.short_id, "--criterion", c2.short_id, ...lead("generator", "run-1", "op-1", 0)])).json;
	const t2 = (await rh(b, [issue, "task", "append", "--title", "Redeem tokens", "--criterion", c2.short_id, ...lead("generator", "run-1", "op-2", 1)])).json;
	const uid1 = children().find((c) => c.short_id === t1.task)?.uid;
	const edits = [];
	edits.push(await rh(b, [issue, "task", "rename", t1.task, "--title", "Store hashed tokens", ...lead("generator", "run-1", "op-3", 2)]));
	edits.push(await rh(a, [issue, "task", "reorder", t1.task, "--order", "5", "--phase", "verify", ...lead("generator", "run-1", "op-4", 3)]));
	edits.push(await rh(b, [issue, "task", "start", t1.task, "--worker", "delegate-1", ...lead("generator", "run-1", "op-5", 4)]));
	edits.push(await rh(a, [issue, "task", "complete", t1.task, "-m", "hashed token storage written; bun test auth passes", "--evidence", "test:bun test auth", ...lead("generator", "run-1", "op-6", 5)]));
	edits.push(await rh(b, [issue, "task", "reopen", t1.task, "-m", "the reuse race reproduces again", ...lead("generator", "run-1", "op-7", 6)]));
	let p = await plans();
	const v1 = p.tasks.find((t) => t.id === t1.task);
	step("S1", "a Task keeps its id and uid through rename, reorder, start, complete and reopen, from either checkout",
		{ codes: edits.map((e) => e.code), id: v1?.id, uidKept: v1?.uid === uid1, title: v1?.title, order: v1?.order, phase: v1?.phase, state: v1?.state, worker: v1?.worker, rev: p.plans.generator.rev },
		edits.every((e) => e.code === 0) && v1?.uid === uid1 && v1.title === "Store hashed tokens" && v1.order === 5 && v1.phase === "verify" && v1.state === "active" && p.plans.generator.rev === 7);
	const linkedC2 = p.tasks.filter((t) => t.criteria.some((c) => c.id === c2.short_id)).map((t) => t.id).sort();
	const badLinks = await Promise.all([t2.task, foreign, "zz99"].map((ref, k) => rh(a, [issue, "task", "append", "--title", "Linked", "--criterion", ref, ...lead("generator", "run-1", `bad-${k}`, 7)])));
	step("L1", "links are many-to-many Criterion UIDs; a Task, a foreign or an unknown id is refused",
		{ t1: v1?.criteria, c2LinkedBy: linkedC2, refused: badLinks.map((r) => r.code) },
		v1?.criteria.length === 2 && v1.criteria.every((c) => c.uid === c1.uid || c.uid === c2.uid) && linkedC2.length === 2 && badLinks.every((r) => r.code === 1) && children().length === 2);

	// revision fencing and idempotency
	const stale = await rh(b, [issue, "task", "rename", t2.task, "--title", "stale", ...lead("generator", "run-1", "op-8", 3)]);
	const retry = await rh(b, [issue, "task", "append", "--title", "Redeem tokens", "--criterion", c2.short_id, ...lead("generator", "run-1", "op-2", 1)]);
	step("F1", "a stale expected revision conflicts (exit 3) with nothing written", { code: stale.code, stderr: stale.stderr, title: children().find((c) => c.short_id === t2.task)?.title },
		stale.code === 3 && children().find((c) => c.short_id === t2.task)?.title === "Redeem tokens");
	step("I1", "a retried operation id answers its receipt: no second Task", { code: retry.code, out: retry.json, tasks: children().length },
		retry.code === 0 && retry.json?.applied === false && retry.json.task === t2.task && children().length === 2);

	// two checkouts at one revision, at once
	const race = await Promise.all([rh(a, [issue, "task", "append", "--title", "From checkout A", ...lead("generator", "run-1", "race-a", 7)]),
		rh(b, [issue, "task", "append", "--title", "From checkout B", ...lead("generator", "run-1", "race-b", 7)])]);
	p = await plans();
	step("C1", "concurrent writers from two checkouts: one lands, the other conflicts", { codes: race.map((r) => r.code), rev: p.plans.generator.rev, tasks: children().length },
		race.map((r) => r.code).sort().join() === "0,3" && p.plans.generator.rev === 8 && children().length === 3);

	// role lineage
	const evalEarly = await rh(a, [issue, "task", "append", "--title", "Verify", ...lead("evaluator", "run-1", "e-0", 0)]);
	setLead("evaluator", "run-2");
	const e1 = await rh(b, [issue, "task", "append", "--title", "Reproduce the reuse race", "--criterion", c2.short_id, ...lead("evaluator", "run-2", "e-1", 0)]);
	const hijack = await rh(b, [issue, "task", "rename", t2.task, "--title", "hijacked", ...lead("evaluator", "run-2", "e-2", 1)]);
	const oldGen = await rh(a, [issue, "task", "rename", t2.task, "--title", "old worker", ...lead("generator", "run-1", "op-9", 8)]);
	setLead("generator", "run-3");
	const takeover = await rh(a, [issue, "task", "rename", t2.task, "--title", "Redeem tokens atomically", ...lead("generator", "run-3", "op-10", 8)]);
	p = await plans();
	step("R1", "each role writes only its own plan; a replacement generator continues the same plan and Tasks",
		{ evalBeforeLead: evalEarly.code, evaluator: e1.code, hijack: hijack.code, oldGenerator: oldGen.code, takeover: takeover.code, generator: p.plans.generator, evaluator: p.plans.evaluator,
			roles: p.tasks.map((t) => [t.id, t.role, t.lineage]) },
		evalEarly.code === 1 && e1.code === 0 && hijack.code === 1 && oldGen.code === 1 && takeover.code === 0 && p.plans.generator.writer === "run-3" && p.plans.generator.rev === 9
		&& p.plans.evaluator.rev === 1 && p.tasks.filter((t) => t.role === "generator").length === 3 && p.tasks.filter((t) => t.role === "evaluator").length === 1);

	// a person's edits in kata
	kata(["edit", t1.task, "--title", "Store tokens (renamed by hand)"], a);
	const byHand = kata(["create", "Added by hand", "--parent", issue, "--label", "task", "--meta", "roundhouse.kind=task", "--meta", "roundhouse.role=generator", "--meta", "roundhouse.version=1"], a).json.issue.short_id;
	kata(["label", "rm", t2.task, "task"], a);
	const keepTitle = await rh(a, [issue, "task", "reorder", t1.task, "--order", "1", ...lead("generator", "run-3", "op-11", 9)]);
	const onBroken = await rh(a, [issue, "task", "rename", t2.task, "--title", "x", ...lead("generator", "run-3", "op-12", 10)]);
	p = await plans();
	step("M1", "a person's rename and added Task are kept and read; a Task whose markers a person broke is shown and never written",
		{ reorder: keepTitle.code, onBroken: onBroken.code, t1: p.tasks.find((t) => t.id === t1.task)?.title, byHand: p.tasks.some((t) => t.id === byHand), problems: p.problems },
		keepTitle.code === 0 && onBroken.code === 1 && p.tasks.find((t) => t.id === t1.task)?.title === "Store tokens (renamed by hand)" && p.tasks.some((t) => t.id === byHand) && p.problems.some((x) => x.id === t2.task));
	kata(["label", "add", t2.task, "task"], a);

	// recovery: the state a writer leaves when it dies after recording its intent, and after its kata effect
	const rec = () => JSON.parse(kata(["show", issue], a).json.issue.metadata["roundhouse.plan.generator"]);
	const r0 = rec(), intent = { ...r0, writer: "run-3", pending: { op: "crash-1", attempt: "run-3", action: { kind: "append", title: "Interrupted step", body: "", phase: "", order: 9, criteria: [], lineage: 1 } } };
	kata(["meta", "set", issue, "roundhouse.plan.generator", JSON.stringify(intent), "--if-value", JSON.stringify(r0)], a);
	const finish1 = await rh(b, [issue, "task", "append", "--title", "Interrupted step", ...lead("generator", "run-3", "crash-1", r0.rev)]);
	const r1 = rec();
	const r1raw = JSON.stringify(r1), intent2 = { ...r1, pending: { op: "crash-2", attempt: "run-3", action: { kind: "rename", task: byHand, title: "Renamed before a crash" } } };
	kata(["meta", "set", issue, "roundhouse.plan.generator", JSON.stringify(intent2), "--if-value", r1raw], a);
	kata(["edit", byHand, "--title", "Renamed before a crash"], a); // its effect landed; its receipt did not
	const other2 = await rh(a, [issue, "task", "append", "--title", "Next step", ...lead("generator", "run-3", "op-13", r1.rev)]);
	const r2 = rec();
	const interrupted = children().filter((c) => c.title === "Interrupted step").length;
	step("P1", "a write interrupted after its intent or after its effect is finished once by the next write",
		{ finish1: [finish1.code, finish1.json], otherOp: [other2.code, other2.stderr], record: { rev: r2.rev, pending: r2.pending, last: r2.last }, interruptedCopies: interrupted },
		finish1.code === 0 && finish1.json?.applied === true && interrupted === 1 && other2.code === 3 && r2.pending === null && r2.last.op === "crash-2" && r2.rev === r1.rev + 1);
}

try { await probe(); } catch (e) { failed++; console.error(e); }
run("kata", ["daemon", "stop"], { cwd: a }); // the probe's own daemon, by its state root: never the caller's
if (outFile) writeFileSync(outFile, `${JSON.stringify({ root, steps }, null, "\t")}\n`);
if (keep) console.error(`kept ${root}`);
else rmSync(root, { recursive: true, force: true });
console.error(failed ? `${failed} step(s) failed` : `${steps.length} steps hold`);
process.exit(failed ? 1 : 0);
