// A session's proposed change to the guarded files, after its handoff saved it (test/omp/extensions/roundhouse-handoff.test.js covers that):
// `roundhouse waiting` lists it with its diff, `roundhouse approve` applies it to main or drops it. In-process on the
// loop harness (test/support/loop-harness.js), on a realGit fixture: kata is the fake's, git is real in the fixture's temp
// repo, since whether a patch applies is git's own behaviour.
import { afterAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cli, fixture } from "../../support/loop-harness.js";
import { cleanup, concurrent as test, setKata } from "../../support/loop-fixture.js";
import { gitIn } from "../../support/git.js";
import { patchDigest } from "../../../src/publish/patch.ts";

afterAll(() => cleanup());

const AGENTS = "# repo\n\none\ntwo\nthree\n";
// main has AGENTS.md; branch g1-work (one commit past main) is g1's; g1's proposal adds a line to AGENTS.md, as the
// handoff tool saves it.
async function proposed() {
	const fx = await fixture({}, { realGit: true });
	const git = (...a) => gitIn(fx, ...a);
	writeFileSync(join(fx.repo, "AGENTS.md"), AGENTS);
	writeFileSync(join(fx.repo, ".kata.toml"), 'version = 1\n\n[project]\nname = "alpha"\n');
	await git("add", "AGENTS.md", ".kata.toml");
	await git("commit", "-q", "-m", "agents");
	await git("branch", "g1-work");
	await git("worktree", "add", "-q", join(fx.dir, "wt"), "g1-work");
	writeFileSync(join(fx.dir, "wt", "a.js"), "a\n");
	await gitIn({ ...fx, repo: join(fx.dir, "wt") }, "add", "a.js");
	await gitIn({ ...fx, repo: join(fx.dir, "wt") }, "commit", "-q", "-m", "g1 work");
	const tip = await git("rev-parse", "g1-work");
	writeFileSync(join(fx.repo, "AGENTS.md"), AGENTS.replace("two\n", "two\n- roundhouse approve <id>\n"));
	const patch = `${await git("diff", "--", "AGENTS.md")}\n`;
	await git("checkout", "--", "AGENTS.md");
	const file = join(fx.state, "proposals/g1.json");
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, JSON.stringify({ id: "g1", branch: "g1-work", commit: tip, by: "generator", at: "2026-01-02T00:00:00.000Z", files: ["AGENTS.md"], patch }));
	const main = () => git("rev-parse", "main");
	const records = () => (existsSync(join(fx.state, "approvals.jsonl")) ? readFileSync(join(fx.state, "approvals.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
	return { fx, git, file, patch, tip, main, records, before: await main() };
}

describe("roundhouse waiting with a proposal", () => {
	test("an issue with a pending proposal is listed with its files and diff, beside the questions; without one the output is as before", async () => {
		const { fx, file, patch, tip } = await proposed();
		setKata(fx, (s) => { s.issues.h1 = { short_id: "h1", title: "Question", status: "open", labels: [], owner: null, priority: 1, created_at: "2026-01-03T00:00:00Z", metadata: { "work.attention": "needs-human", "work.attention_msg": "pick a name" }, comments: [] }; });
		const r = await cli(fx, ["waiting"]);
		expect(r.code).toBe(0);
		expect(JSON.parse(r.out)).toEqual([
			{ id: "g1", uid: null, title: "Issue one", why: "proposes a change to AGENTS.md: roundhouse approve g1 applies it to main, --reject -m <why> drops it", question: null, reason: null, ask: null, proposal: { files: ["AGENTS.md"], diff: patch, branch: "g1-work", by: "generator", at: "2026-01-02T00:00:00.000Z",
				commit: tip, digest: patchDigest(patch), path: file, bytes: Buffer.byteLength(patch), lines: patch.split("\n").length - 1, truncated: false, stats: [{ path: "AGENTS.md", from: null, status: "modified", binary: false, adds: 1, dels: 0 }] } },
			{ id: "h1", uid: null, title: "Question", why: "pick a name", question: null, reason: null, ask: null, hold: expect.stringMatching(/^[0-9a-f]{16}$/) },
		]);
		expect(JSON.parse(r.out)[0].proposal.diff).toContain("+- roundhouse approve <id>");
		// an issue that also waits on a question keeps its entry, with the proposal on it
		setKata(fx, (s) => { s.issues.g1.metadata["work.attention"] = "needs-human"; s.issues.g1.metadata["work.attention_msg"] = "which wording?"; });
		const both = JSON.parse((await cli(fx, ["waiting"])).out);
		expect(both.map((e) => [e.id, e.why, e.proposal?.files])).toEqual([["g1", "which wording?", ["AGENTS.md"]], ["h1", "pick a name", undefined]]);
		// gone: as before
		rmSync(file);
		const hold = expect.stringMatching(/^[0-9a-f]{16}$/);
		expect(JSON.parse((await cli(fx, ["waiting"])).out)).toEqual([{ id: "g1", uid: null, title: "Issue one", why: "which wording?", question: null, reason: null, ask: null, hold }, { id: "h1", uid: null, title: "Question", why: "pick a name", question: null, reason: null, ask: null, hold }]);
	});

	test("an oversized patch is listed cut at a line with its whole size and every file's stats; a proposal file with no patch text is listed with digest null", async () => {
		const { fx, file } = await proposed();
		const big = `diff --git a/AGENTS.md b/AGENTS.md\n--- a/AGENTS.md\n+++ b/AGENTS.md\n@@ -1 +1,3000 @@\n ${"x".repeat(10)}\n${Array.from({ length: 2999 }, (_, i) => `+line ${i}`).join("\n")}\ndiff --git a/new.txt b/new.txt\nnew file mode 100644\n--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1 @@\n+hi\n`;
		writeFileSync(file, JSON.stringify({ id: "g1", branch: "g1-work", by: "generator", at: "2026-01-02T00:00:00.000Z", files: ["AGENTS.md", "new.txt"], patch: big }));
		const proposal = JSON.parse((await cli(fx, ["waiting"])).out)[0].proposal;
		expect(proposal).toMatchObject({ truncated: true, bytes: Buffer.byteLength(big), lines: big.split("\n").length - 1, digest: patchDigest(big) });
		expect(proposal.diff.split("\n").length - 1).toBe(1500);
		expect(big.startsWith(proposal.diff)).toBe(true);
		expect(proposal.stats).toEqual([{ path: "AGENTS.md", from: null, status: "modified", binary: false, adds: 2999, dels: 0 }, { path: "new.txt", from: null, status: "added", binary: false, adds: 1, dels: 0 }]);
		writeFileSync(file, JSON.stringify({ id: "g1", branch: "g1-work", files: ["AGENTS.md"] }));
		expect(JSON.parse((await cli(fx, ["waiting"])).out)[0].proposal).toMatchObject({ diff: "", digest: null, truncated: false, stats: [] });
	});
});

describe("roundhouse approve", () => {
	test("before the issue's branch is in main it refuses and changes nothing; with --now main gets one commit naming the issue, touching only the proposal's files, and the approval is recorded", async () => {
		const { fx, git, file, tip, main, records, before } = await proposed();
		let r = await cli(fx, ["approve", "g1"]);
		expect(r.code).toBe(1);
		expect(r.err).toContain("g1's branch g1-work isn't in main yet, so its proposal (AGENTS.md) waits: approve it once the branch has landed, or now with --now. Nothing changed.");
		expect(await main()).toBe(before);
		expect(existsSync(file)).toBe(true);
		expect(records()).toEqual([]);

		r = await cli(fx, ["approve", "g1", "--now"]);
		expect(r.code).toBe(0);
		const after = await main();
		expect(r.out).toContain(`Applied g1's proposal to main as ${after.slice(0, 12)} (AGENTS.md)`);
		expect(await git("rev-parse", `${after}^`)).toBe(before);
		expect(await git("diff", "--name-only", before, after)).toBe("AGENTS.md");
		expect(await git("log", "-1", "--format=%B", after)).toBe(`chore: apply the approved change to AGENTS.md\n\nProposed in g1's handoff on g1-work (${tip}); approved by human before the branch was in main (--now).\n\nRefs: alpha#g1`);
		expect(await git("log", "-1", "--format=%(trailers:key=Refs)", after)).toBe("Refs: alpha#g1");
		expect(readFileSync(join(fx.repo, "AGENTS.md"), "utf8")).toContain("- roundhouse approve <id>"); // main's checkout moved with it
		expect(await git("status", "--porcelain")).toBe("");
		expect(records()).toMatchObject([{ id: "g1", decision: "approved", by: "human", commit: after, files: ["AGENTS.md"], branch: "g1-work", now: true }]);
		expect(existsSync(file)).toBe(false);
		expect((await cli(fx, ["approve", "g1"])).err).toContain("No proposal pending for g1. Nothing changed.");
	});

	test("with an uncommitted change to AGENTS.md in main's checkout, git refuses the fast-forward: it says main couldn't move, and main, the change, the proposal and the records stay as they were", async () => {
		const { fx, file, main, records, before } = await proposed();
		writeFileSync(join(fx.repo, "AGENTS.md"), `${AGENTS}mine, not committed\n`);
		const r = await cli(fx, ["approve", "g1", "--now"]);
		expect(r.code).toBe(1);
		expect(r.err).toContain("couldn't move main to the approved commit (");
		expect(r.err).toContain("AGENTS.md");
		expect(r.err).toContain("Main and the proposal are untouched; run it again.");
		expect(await main()).toBe(before);
		expect(readFileSync(join(fx.repo, "AGENTS.md"), "utf8")).toBe(`${AGENTS}mine, not committed\n`);
		expect(existsSync(file)).toBe(true);
		expect(records()).toEqual([]);
	});

	test("run from a subfolder of the repo it applies the proposal's change to AGENTS.md at the root", async () => {
		const { fx, git, file, records, before } = await proposed();
		mkdirSync(join(fx.repo, "sub"));
		const r = await cli(fx, ["approve", "g1", "--now"], 15_000, join(fx.repo, "sub"));
		expect([r.code, r.err]).toEqual([0, ""]);
		expect(await git("diff", "--name-only", before, "main")).toBe("AGENTS.md");
		expect(readFileSync(join(fx.repo, "AGENTS.md"), "utf8")).toContain("- roundhouse approve <id>");
		expect(records()).toMatchObject([{ id: "g1", decision: "approved", files: ["AGENTS.md"] }]);
		expect(existsSync(file)).toBe(false);
	});

	test("once the branch is in main it applies without --now; with the branch gone, a closed issue counts as landed and an open one does not", async () => {
		const landed = await proposed();
		await landed.git("merge", "-q", "--no-edit", "g1-work");
		const r = await cli(landed.fx, ["approve", "g1"]);
		expect(r.code).toBe(0);
		expect(await landed.git("diff", "--name-only", "main~1", "main")).toBe("AGENTS.md");
		expect(landed.records()).toMatchObject([{ id: "g1", decision: "approved", now: false }]);

		const gone = await proposed();
		await gone.git("worktree", "remove", "--force", join(gone.fx.dir, "wt"));
		await gone.git("branch", "-D", "g1-work");
		expect((await cli(gone.fx, ["approve", "g1"])).code).toBe(1);
		expect(await gone.main()).toBe(gone.before);
		setKata(gone.fx, (s) => { s.issues.g1.status = "closed"; });
		expect((await cli(gone.fx, ["approve", "g1"])).code).toBe(0);
		expect(await gone.main()).not.toBe(gone.before);
	});

	test("a proposal that no longer applies to main changes nothing and names the file and hunk", async () => {
		const { fx, git, file, main, records } = await proposed();
		writeFileSync(join(fx.repo, "AGENTS.md"), AGENTS.replace("two\n", "2\n"));
		await git("commit", "-q", "-am", "main moved");
		const before = await main(), saved = readFileSync(file, "utf8");
		const r = await cli(fx, ["approve", "g1", "--now"]);
		expect(r.code).toBe(1);
		expect(r.err).toContain(`g1's proposal doesn't apply to main (${before.slice(0, 12)}): AGENTS.md, hunk @@ -2,4 +2,5 @@. Main and the proposal are untouched`);
		expect(await main()).toBe(before);
		expect(await git("status", "--porcelain")).toBe("");
		expect(readFileSync(file, "utf8")).toBe(saved);
		expect(records()).toEqual([]);
	});

	// Swaps g1's saved patch for the one `make` leaves in the working tree (cleaned up after); files stays "AGENTS.md", as a lying proposal would.
	async function repatch(p, make) {
		await make(p);
		await p.git("add", "-A");
		const patch = `${await p.git("diff", "--cached", "-M")}\n`;
		await p.git("reset", "-q", "--hard");
		writeFileSync(p.file, JSON.stringify({ ...JSON.parse(readFileSync(p.file, "utf8")), files: ["AGENTS.md"], patch }));
	}

	test("a patch that also touches a path outside the guarded list is refused, with or without --now, naming it; main and the proposal are untouched", async () => {
		const p = await proposed();
		await repatch(p, ({ fx }) => {
			writeFileSync(join(fx.repo, "AGENTS.md"), AGENTS.replace("two\n", "2\n"));
			mkdirSync(join(fx.repo, "src"), { recursive: true });
			writeFileSync(join(fx.repo, "src/x.js"), "x\n");
		});
		const saved = readFileSync(p.file, "utf8");
		for (const args of [["approve", "g1"], ["approve", "g1", "--now"]]) {
			const r = await cli(p.fx, args);
			expect(r.code).toBe(1);
			expect(r.err).toContain("g1's proposal changes src/x.js, not a guarded path");
			expect(r.err).not.toContain("proposal changes AGENTS.md");
			expect(await p.main()).toBe(p.before);
			expect(readFileSync(p.file, "utf8")).toBe(saved);
			expect(p.records()).toEqual([]);
		}
	});

	test("a patch naming an outside path with backslashes (src\\x.js, .omp\\..\\src\\y.js) is refused naming it, told it runs on Windows or Linux; main and the proposal are untouched", async () => {
		const p = await proposed();
		const added = (path) => `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+x\n`;
		for (const path of ["src\\x.js", ".omp\\..\\src\\y.js"]) {
			writeFileSync(p.file, JSON.stringify({ ...JSON.parse(readFileSync(p.file, "utf8")), patch: p.patch + added(path) }));
			const saved = readFileSync(p.file, "utf8");
			for (const platform of ["win32", "linux"]) {
				const r = await cli(p.fx, ["approve", "g1", "--now"], undefined, undefined, platform);
				expect([path, platform, r.code]).toEqual([path, platform, 1]);
				expect(r.err).toContain(`g1's proposal changes ${path}, not a guarded path`);
				expect(r.err).not.toContain("proposal changes AGENTS.md");
				expect(await p.main()).toBe(p.before);
				expect(readFileSync(p.file, "utf8")).toBe(saved);
				expect(p.records()).toEqual([]);
			}
		}
	});

	test("a patch that renames AGENTS.md to notes.md is refused; so is one that renames an unguarded file into .omp, naming the old path", async () => {
		const p = await proposed();
		await repatch(p, ({ git }) => git("mv", "AGENTS.md", "notes.md"));
		expect(JSON.parse(readFileSync(p.file, "utf8")).patch).toContain("rename to notes.md");
		const r = await cli(p.fx, ["approve", "g1", "--now"]);
		expect(r.code).toBe(1);
		expect(r.err).toContain("g1's proposal changes notes.md, not a guarded path");
		expect(await p.main()).toBe(p.before);
		expect(existsSync(p.file)).toBe(true);

		const q = await proposed();
		writeFileSync(join(q.fx.repo, "a.txt"), "a\n");
		await q.git("add", "a.txt");
		await q.git("commit", "-q", "-m", "a");
		await repatch(q, async ({ fx, git }) => { mkdirSync(join(fx.repo, ".omp")); await git("mv", "a.txt", ".omp/a.txt"); });
		const s = await cli(q.fx, ["approve", "g1", "--now"]);
		expect(s.code).toBe(1);
		expect(s.err).toContain("g1's proposal changes a.txt, not a guarded path");
	});

	test("a patch touching only AGENTS.md, .roundhouse/config.json and .omp applies, and the commit and summary list those paths, not the proposal's files field", async () => {
		const p = await proposed();
		await repatch(p, ({ fx }) => {
			writeFileSync(join(fx.repo, "AGENTS.md"), AGENTS.replace("two\n", "2\n"));
			writeFileSync(join(fx.repo, ".roundhouse/config.json"), "{}\n");
			mkdirSync(join(fx.repo, ".omp"), { recursive: true });
			writeFileSync(join(fx.repo, ".omp/x.md"), "x\n");
		});
		const r = await cli(p.fx, ["approve", "g1", "--now"]);
		expect(r.code).toBe(0);
		const after = await p.main();
		expect(r.out).toContain("(.omp/x.md, .roundhouse/config.json, AGENTS.md)");
		expect(await p.git("log", "-1", "--format=%s", after)).toBe("chore: apply the approved change to .omp/x.md, .roundhouse/config.json, AGENTS.md");
		expect(p.records()).toMatchObject([{ decision: "approved", files: [".omp/x.md", ".roundhouse/config.json", "AGENTS.md"] }]);
	});

	test("--patch applies or rejects only the patch it names: after the session proposed again it refuses, changing nothing and keeping the proposal; --show prints the stored patch and changes nothing", async () => {
		const { fx, file, patch, main, records, before } = await proposed();
		const stored = JSON.parse(readFileSync(file, "utf8"));
		const shown = patchDigest(patch);
		const next = patch.replace("+- roundhouse approve <id>", "+- roundhouse approve <id> --patch");
		writeFileSync(file, JSON.stringify({ ...stored, patch: next }));
		for (const args of [["approve", "g1", "--now", "--patch", shown], ["approve", "g1", "--reject", "-m", "no", "--patch", shown]]) {
			const r = await cli(fx, args);
			expect(r.code).toBe(1);
			expect(r.err).toContain(`g1's proposal changed since the patch you reviewed (sha256 ${shown.slice(0, 12)}, now ${patchDigest(next).slice(0, 12)}): nothing changed and the proposal is kept.`);
		}
		expect(await main()).toBe(before);
		expect(JSON.parse(readFileSync(file, "utf8")).patch).toBe(next);
		expect(records()).toEqual([]);
		expect(fx.issue().comments ?? []).toEqual([]);
		const shownNow = await cli(fx, ["approve", "g1", "--show"]);
		expect(shownNow).toMatchObject({ code: 0, out: next }); // the harness ends each printed line with a newline
		expect(records()).toEqual([]);
		const ok = await cli(fx, ["approve", "g1", "--now", "--patch", patchDigest(next)]);
		expect(ok.code).toBe(0);
		expect(records()).toMatchObject([{ id: "g1", decision: "approved" }]);
	});

	test("--checkout binds approve and reject to the checkout's identity: another project at this path is refused, changing nothing; its own applies", async () => {
		const { fx, file, patch, main, records, before } = await proposed();
		const own = JSON.parse(readFileSync(join(fx.repo, ".roundhouse/state.json"), "utf8")).id, other = "33333333-3333-4333-8333-333333333333";
		for (const args of [["approve", "g1", "--now", "--patch", patchDigest(patch), "--checkout", other], ["approve", "g1", "--reject", "-m", "no", "--checkout", other]]) {
			const r = await cli(fx, args);
			expect(r.code).toBe(1);
			expect(r.err).toContain(` is project ${own} now, not ${other}: its checkout moved or was replaced. Point ${other} at where its checkout is now (roundhouse projects set <project> --path <dir>), then try again. Nothing changed.`);
		}
		expect((await cli(fx, ["approve", "g1", "--now", "--checkout", "nope"])).code).toBe(2);
		expect(await main()).toBe(before);
		expect(existsSync(file)).toBe(true);
		expect(records()).toEqual([]);
		expect(fx.issue().comments ?? []).toEqual([]);
		expect((await cli(fx, ["approve", "g1", "--now", "--patch", patchDigest(patch), "--checkout", own])).code).toBe(0);
		expect(records()).toMatchObject([{ id: "g1", decision: "approved" }]);
	});

	test("a proposal file with no patch text can be rejected to clear it, but not approved or shown", async () => {
		const { fx, file } = await proposed();
		writeFileSync(file, JSON.stringify({ id: "g1", branch: "g1-work", files: ["AGENTS.md"] }));
		for (const args of [["approve", "g1", "--now"], ["approve", "g1", "--show"]]) {
			const r = await cli(fx, args);
			expect(r.code).toBe(1);
			expect(r.err).toContain("No proposal pending for g1. Nothing changed.");
		}
		expect((await cli(fx, ["approve", "g1", "--reject", "-m", "empty"])).code).toBe(0);
		expect(existsSync(file)).toBe(false);
	});
	test("--reject -m drops the proposal, comments the reason on the issue and records it; main is untouched", async () => {
		const { fx, file, main, records, before } = await proposed();
		expect((await cli(fx, ["approve", "g1", "--reject", "-m", " "])).code).toBe(2);
		const r = await cli(fx, ["approve", "g1", "--reject", "-m", "the README covers it"]);
		expect(r.code).toBe(0);
		expect(fx.issue().comments.at(-1)).toMatchObject({ author: "human", body: "Rejected the proposed change to AGENTS.md: the README covers it" });
		expect(existsSync(file)).toBe(false);
		expect(records()).toMatchObject([{ id: "g1", decision: "rejected", by: "human", reason: "the README covers it" }]);
		expect(await main()).toBe(before);
	});

	test("it refuses in a managed session and changes nothing; a bad command line is a usage error", async () => {
		const { fx, file, main, records, before } = await proposed();
		fx.env.ROUNDHOUSE_MANAGED = "1";
		for (const args of [["approve", "g1", "--now"], ["approve", "g1", "--reject", "-m", "no"]]) {
			const r = await cli(fx, args);
			expect(r.code).toBe(1);
			expect(r.err).toContain("roundhouse approve is the human's: it refuses in a loop's session (ROUNDHOUSE_MANAGED=1). Nothing changed.");
		}
		delete fx.env.ROUNDHOUSE_MANAGED;
		expect(await main()).toBe(before);
		expect(existsSync(file)).toBe(true);
		expect(records()).toEqual([]);
		expect(fx.issue().comments ?? []).toEqual([]);
		for (const args of [["approve"], ["approve", "g1", "--later"], ["approve", "g1", "--reject"], ["approve", "--now"]]) expect((await cli(fx, args)).code).toBe(2);
	});
});
