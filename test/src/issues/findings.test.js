// Verification findings and their evidence (src/issues/findings.ts) and their CLI (roundhouse issue <id> findings|finding), on
// the in-memory kata (test/support/fake-finding-kata.js) with Docbank faked in memory and artifacts in a temp checkout's
// .evidence/: passing and failing rounds kept side by side, retried uploads that never duplicate, shared artifacts, no
// Docbank, unsafe paths, the writer's guards, and the cleanup rules (the loop keeps a worktree while uploads are outstanding).
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findingKata } from "../../support/fake-finding-kata.js";
import { FINDINGS_KEY, LEDGER_KEY, findingsView, recordFinding } from "../../../src/issues/findings.ts";
import { FindingError } from "../../../src/issues/findings.ts";
import { normalizeShow } from "../../../src/issues/status.ts";
import { makeEvidence } from "../../../src/loop/evidence.ts";
import { main } from "../../../src/issues/issue.ts";

const ENV = { ROUNDHOUSE_MANAGED: "1", ROUNDHOUSE_SESSION: "a1-eval-1", KATA_AUTHOR: "evaluator", ROUNDHOUSE_ISSUE: "a1" }; // the managed evaluator's env, as the issue CLI sees it
const SHA = "a".repeat(40), SHA2 = "b".repeat(40);
const dirs = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function world() {
	const w = findingKata();
	w.add({ short_id: "a1", title: "Support passwordless login", owner: "evaluator", metadata: { "work.run": "eval-1" } });
	w.add({ short_id: "c1", title: "A valid link signs in", parent: "a1", labels: ["acceptance"] });
	w.add({ short_id: "c2", title: "A link can't be reused", parent: "a1", labels: ["acceptance"] });
	w.add({ short_id: "c3", title: "An old requirement", parent: "a1", labels: ["acceptance"], status: "closed", closed_reason: "wontfix" });
	w.add({ short_id: "b1", title: "Another issue" });
	w.add({ short_id: "cx", title: "A foreign criterion", parent: "b1", labels: ["acceptance"] });
	const root = mkdtempSync(join(tmpdir(), "rh-findings-"));
	dirs.push(root);
	mkdirSync(join(root, ".evidence", "a1"), { recursive: true });
	const file = (name, text) => { writeFileSync(join(root, ".evidence", "a1", name), text); return `.evidence/a1/${name}`; };
	const record = (op, req) => recordFinding(w.kata, "a1", { attempt: "eval-1", op, round: 1, criterion: "c1", result: "passed", reason: "signs in", commit: SHA, artifacts: [], commands: [], ...req }, { root, now: () => new Date("2026-12-17T00:00:00Z") });
	const meta = (id, key) => { const v = w.issues[id].metadata[key]; return v === undefined ? undefined : JSON.parse(v); };
	const view = async () => findingsView(normalizeShow(await w.kata("show", "a1")));
	const adds = () => w.calls.filter((c) => c[0] === "docbank");
	return { w, root, file, record, meta, view, adds };
}
const refused = async (p) => { const e = await p.then(() => null, (x) => x); expect(e).toBeInstanceOf(FindingError); expect(e.code).toBe("refused"); return e; };

describe("findings", () => {
	test("a failing then a passing round are both kept on the criterion, with artifact and command evidence and what they reviewed", async () => {
		const { w, file, record, meta, view } = world();
		const shot = file("login.png", "\x89PNG first");
		const r1 = await record("f-1", { result: "failed", reason: "the link 500s", artifacts: [shot], commands: [{ command: "bun test test/auth.test.js", exit: 1 }] });
		expect(r1).toMatchObject({ applied: true, owner: "c1", round: 1 });
		const r2 = await record("f-2", { round: 2, commit: SHA2, reason: "signs in now", artifacts: [file("login-2.png", "\x89PNG second")], commands: [{ command: "bun test test/auth.test.js", exit: 0 }] });
		const rounds = meta("c1", FINDINGS_KEY).rounds;
		expect(rounds.map((f) => [f.round, f.result, f.commit, f.attempt, f.op])).toEqual([[1, "failed", SHA, "eval-1", "f-1"], [2, "passed", SHA2, "eval-1", "f-2"]]);
		expect(rounds[0].subject).toMatchObject({ kind: "criterion", id: "c1", uid: w.issues.c1.uid, digest: expect.stringMatching(/^sha256:/) });
		expect(rounds[0].requirementsDigest).toMatch(/^sha256:/);
		expect(rounds[0].evidence).toEqual([
			{ kind: "attachment", owner: w.issues.c1.uid, ownerId: "c1", attachment: "att0001", version: expect.any(String), sha256: expect.stringMatching(/^sha256:/), name: "login.png", size: 11 },
			{ kind: "command", command: "bun test test/auth.test.js", exit: 1 },
		]);
		expect(r2.evidence[0].attachment).toBe("att0002");
		// the attachment is on its owner, the ledger holds both receipts and nothing is pending
		expect(w.issues.c1.metadata["attachment.att0001"].name).toBe("login.png");
		expect(meta("a1", LEDGER_KEY)).toMatchObject({ pending: null, receipts: [{ attachment: "att0001" }, { attachment: "att0002" }] });
		// a recorded round is never replaced, nor a new one written below it
		await refused(record("f-3", { round: 2, commands: [{ command: "true", exit: 0 }] }));
		await refused(record("f-3", { round: 1, commands: [{ command: "true", exit: 0 }] }));
		// an edit to the criterion leaves the history readable and marks it stale
		w.issues.c1.body = "and the session lasts a day";
		const c1 = (await view()).owners.find((o) => o.id === "c1");
		expect(c1.rounds.map((f) => [f.round, f.stale])).toEqual([[1, true], [2, true]]);
	});

	test("a retried operation never uploads twice: after a crash past the upload, and after one before the finding", async () => {
		const { w, file, record, meta, adds, view } = world();
		const log = file("check.log", "1 pass\n");
		// crash right after the upload, before its receipt is written
		let crash = true;
		w.before = (args) => { if (crash && args[0] === "meta" && args[2] === "a1" && args[3] === LEDGER_KEY && JSON.parse(args[4]).receipts.length) { crash = false; throw new Error("connection lost"); } };
		const e = await record("f-1", { artifacts: [log] }).then(() => null, (x) => x);
		expect(e.code).toBe("interrupted");
		expect(meta("a1", LEDGER_KEY).pending).toEqual({ op: "f-1", attempt: "eval-1", files: ["check.log"] });
		expect((await view()).ledger.pending.op).toBe("f-1");
		expect(await record("f-1", { artifacts: [log] })).toMatchObject({ applied: true });
		expect(w.uploads).toBe(1); // --reuse-existing gave back the first id
		expect(adds().every((c) => c.includes("--reuse-existing"))).toBe(true);
		// crash after the receipt, before the finding: the retry reuses the receipt and uploads nothing
		const log2 = file("check-2.log", "2 pass\n");
		w.before = (args) => { if (args[0] === "meta" && args[3] === FINDINGS_KEY) { w.before = null; throw new Error("connection lost"); } };
		await record("f-2", { criterion: "c2", artifacts: [log2] }).then(() => null, (x) => x);
		const before = adds().length;
		expect(await record("f-2", { criterion: "c2", artifacts: [log2] })).toMatchObject({ applied: true });
		expect(adds().length).toBe(before);
		expect(w.uploads).toBe(2);
		expect(meta("a1", LEDGER_KEY).pending).toBeNull();
		// a retry of a finished operation answers what it wrote
		expect(await record("f-2", { criterion: "c2", artifacts: [log2] })).toMatchObject({ applied: false, owner: "c2", round: 1 });
		expect(meta("c2", FINDINGS_KEY).rounds.length).toBe(1);
	});

	test("cross-cutting proof stays on the issue and the criteria reference it without uploading it again", async () => {
		const { w, file, record, meta } = world();
		const check = file("check.txt", "check: 812 pass, 0 fail\n");
		const cmd = [{ command: "bun test/check.js", exit: 0 }];
		await record("i-1", { criterion: null, reason: "the full check passes", artifacts: [check], commands: cmd });
		await record("c1-1", { artifacts: [check] });
		await record("c2-1", { criterion: "c2", artifacts: [check, check] });
		expect(w.uploads).toBe(1);
		expect(Object.keys(w.issues.a1.metadata).filter((k) => k.startsWith("attachment."))).toEqual(["attachment.att0001"]);
		const ref = meta("a1", FINDINGS_KEY).rounds[0].evidence[0];
		expect(ref).toMatchObject({ owner: w.issues.a1.uid, ownerId: "a1", attachment: "att0001" });
		expect(meta("a1", FINDINGS_KEY).rounds[0].subject.kind).toBe("issue");
		expect(meta("c1", FINDINGS_KEY).rounds[0].evidence).toEqual([ref]);
		expect(meta("c2", FINDINGS_KEY).rounds[0].evidence).toEqual([ref]);
	});

	test("without Docbank an artifact is refused with nothing written, and command evidence still records", async () => {
		const { w, file, record, meta } = world();
		w.docbank = false;
		const e = await refused(record("f-1", { artifacts: [file("shot.png", "png")] }));
		expect(e.message).toContain("docbank_not_configured");
		expect(w.issues.c1.metadata[FINDINGS_KEY]).toBeUndefined();
		expect(meta("a1", LEDGER_KEY)?.pending ?? null).toBeNull();
		await record("f-2", { commands: [{ command: "bun test test/auth.test.js", exit: 0 }] });
		expect(meta("c1", FINDINGS_KEY).rounds[0].evidence).toEqual([{ kind: "command", command: "bun test test/auth.test.js", exit: 0 }]);
	});

	test("unsafe artifacts are refused before anything is written; a finding's words are redacted", async () => {
		const { w, root, file, record, meta } = world();
		writeFileSync(join(root, "outside.txt"), "x");
		symlinkSync(join(root, "outside.txt"), join(root, ".evidence", "a1", "link.txt"));
		const key = file("env.txt", "OPENAI=sk-abcdefghijklmnopqrstuvwx\n");
		for (const p of ["outside.txt", "../outside.txt", ".evidence/a1/link.txt", ".evidence/a1", ".evidence/a1/missing.png", key, "/etc/hosts"])
			await refused(record(`bad-${p.length}`, { artifacts: [p] }));
		await refused(record("none", {}));
		expect(w.calls.filter((c) => c[0] !== "show")).toEqual([]);
		await record("ok", { reason: "ran with Bearer abcdefghijklmnop", commands: [{ command: "curl -H 'Authorization: Bearer abcdefghijklmnop' x", exit: 0 }] });
		const f = meta("c1", FINDINGS_KEY).rounds[0];
		expect(JSON.stringify(f)).not.toContain("abcdefghijklmnop");
	});

	test("only the active evaluator writes, and only on an active criterion of the issue", async () => {
		const { w, record } = world();
		const cmd = { commands: [{ command: "true", exit: 0 }] };
		await refused(record("x", { ...cmd, criterion: "c3" })); // retired
		await refused(record("x", { ...cmd, criterion: "cx" })); // another issue's
		await refused(record("x", { ...cmd, criterion: "zz" }));
		await refused(record("x", { ...cmd, attempt: "eval-0" }));
		await refused(record("x", { ...cmd, commit: "abc" }));
		w.issues.a1.owner = "generator";
		await refused(record("x", cmd));
		expect(Object.values(w.issues).some((i) => i.metadata[FINDINGS_KEY] !== undefined)).toBe(false);
	});
});

describe("cleanup", () => {
	test("the loop keeps a worktree while a finding's upload is outstanding", async () => {
		const { w, file, record } = world();
		w.before = (args) => { if (args[0] === "docbank") { w.before = null; throw new Error("docbank: connection refused"); } };
		await record("f-1", { artifacts: [file("shot.png", "png")] }).then(() => null, (x) => x);
		const evidence = makeEvidence({ logFile: "/nonexistent/log.jsonl", show: async (id) => normalizeShow(await w.kata("show", id)), kata: async () => "{}", say: () => {}, clock: () => "", yellow: (s) => s });
		expect(await evidence.keep("a1", "/nonexistent", null)).toContain("f-1 still has evidence to upload (shot.png)");
		await record("f-1", { artifacts: [file("shot.png", "png")] });
		expect(await evidence.keep("a1", "/nonexistent", null)).toBeNull();
	});
});

describe("roundhouse issue <id> findings|finding", () => {
	test("records a round and reads it back; bad usage is 2 and a refusal 1 with nothing written", async () => {
		const { w, root } = world();
		const run = async (cmd) => {
			const r = await w.kata(...cmd.slice(1).filter((a) => a !== "--json")).then((v) => ({ code: 0, out: JSON.stringify(v), err: "" }), (e) => ({ code: e.status ?? 1, out: "", err: e.message }));
			return { ...r, signal: null, timedOut: false };
		};
		const cli = async (...argv) => { const out = [], err = []; const code = await main({ argv: ["issue", ...argv], cwd: root, env: ENV, run, stdout: (t) => out.push(t), stderr: (t) => err.push(t) }); return { code, out: out.join("\n"), err: err.join("\n") }; };
		const base = ["a1", "finding", "--criterion", "c1", "--result", "passed", "-m", "signs in", "--commit", SHA, "--round", "1", "--attempt", "eval-1", "--op", "f-1"];
		expect((await cli(...base, "--command", "bun test")).code).toBe(2); // a command needs its exit
		expect((await cli(...base, "--issue", "--command", "true", "--exit", "0")).code).toBe(2);
		expect((await cli(...base.map((v) => v === "eval-1" ? "other" : v), "--command", "true", "--exit", "0")).err).toContain("only a1's evaluator session");
		const bad = await cli(...base, "--artifact", "../x");
		expect(bad.code).toBe(1);
		expect(bad.err).toContain("nothing written");
		const ok = await cli(...base, "--command", "bun test", "--exit", "0", "--json");
		expect(ok.code).toBe(0);
		expect(JSON.parse(ok.out)).toMatchObject({ applied: true, owner: "c1", round: 1 });
		const read = await cli("a1", "findings", "--json");
		const owners = JSON.parse(read.out).owners;
		expect(owners.map((o) => [o.kind, o.id, o.rounds.length])).toEqual([["issue", "a1", 0], ["criterion", "c1", 1], ["criterion", "c2", 0], ["criterion", "c3", 0]]);
	});
});
