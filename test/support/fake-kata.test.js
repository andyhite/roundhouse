// The fake kata CLIs (fakeKata and kataCall, both in test/support/fake-loop-kata.js) refuse what the real kata refuses and print JSON
// only when asked, so a src/ call with a wrong flag or a missing --json fails its test as it would fail for real.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeKata, kataCall } from "./fake-loop-kata.js";

const issue = (short_id, over = {}) => ({ short_id, title: `Issue ${short_id}`, status: "open", labels: [], owner: null, metadata: {}, comments: [], ...over });
const issues = { a1: issue("a1", { labels: ["x", "y"] }), b2: issue("b2", { labels: ["x"], owner: "generator" }), c3: issue("c3", { status: "closed", labels: ["x", "y"] }) };

// Each fake as a function of argv → { code, out, err }, on the same three issues.
const fakes = {
	// in-process, not a spawned bun per call: 40-odd spawns under the full check's load lost a refusal's stderr (33ns's merge check)
	fakeKata: () => {
		const dir = mkdtempSync("/tmp/roundhouse-fake-kata-");
		writeFileSync(join(dir, "fake-kata.json"), JSON.stringify({ issues }));
		return { dir, call: async (argv) => fakeKata(argv, { cwd: dir }) };
	},
	kataCall: () => {
		const dir = mkdtempSync("/tmp/roundhouse-fake-kata-");
		writeFileSync(join(dir, "kata.json"), JSON.stringify({ issues }));
		return { dir, call: (argv) => kataCall(argv, { FAKE_DIR: dir }) };
	},
};
const ids = (r) => JSON.parse(r.out).issues.map((i) => i.short_id).sort();

for (const [name, make] of Object.entries(fakes)) test(`${name}: refuses kata's unknown flags and ids, prints JSON only with --json and filters as kata does`, async () => {
	const { dir, call } = make();
	try {
		for (const argv of [["ready", "--bogus"], ["list", "--if-unowned"], ["show", "a1", "--limit", "1"], ["whoami", "--label", "x"], ["list", "--label"]]) {
			const r = await call(argv);
			expect([argv.join(" "), r.code]).toEqual([argv.join(" "), 2]);
			expect(r.err).toMatch(/^kata: /);
		}
		const missing = await call(["show", "zz9", "--json"]);
		expect(missing.code).toBe(4);
		expect(JSON.parse(missing.err)).toEqual({ error: { kind: "not_found", code: "issue_not_found", message: "issue not found", exit_code: 4 } });
		expect((await call(["show", "zz9"])).code).toBe(4);

		for (const argv of [["whoami"], ["ready"], ["list"], ["show", "a1"]]) {
			const text = await call(argv), asJson = await call([...argv, "--json"]);
			expect([argv.join(" "), text.code, asJson.code]).toEqual([argv.join(" "), 0, 0]);
			expect(() => JSON.parse(text.out)).toThrow();
			expect(() => JSON.parse(asJson.out)).not.toThrow();
		}

		expect(ids(await call(["list", "--json"]))).toEqual(["a1", "b2"]);
		expect(ids(await call(["list", "--label", "x", "--label", "y", "--json"]))).toEqual(["a1"]);
		expect(ids(await call(["list", "--label=x,y", "--status", "all", "--json"]))).toEqual(["a1", "c3"]);
		expect(ids(await call(["ready", "--no-label", "y", "--json"]))).toEqual(["b2"]);
		expect(ids(await call(["ready", "--label", "x", "--unowned", "--json"]))).toEqual(["a1"]);
		expect(ids(await call(["list", "--owner", "generator", "--json"]))).toEqual(["b2"]);
		expect(ids(await call(["list", "--limit", "1", "--json"]))).toHaveLength(1);
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test("fake-loop-kata.js: claim --if-unowned refuses an owned issue, even one's own", async () => {
	const dir = mkdtempSync("/tmp/roundhouse-fake-kata-");
	try {
		writeFileSync(join(dir, "kata.json"), JSON.stringify({ issues }));
		const env = { FAKE_DIR: dir };
		expect((await kataCall(["--as", "evaluator", "claim", "b2"], env)).code).toBe(5); // another's
		expect((await kataCall(["--as", "generator", "claim", "b2", "--if-unowned"], env)).code).toBe(5); // one's own
		expect((await kataCall(["--as", "generator", "claim", "b2"], env)).code).toBe(0);
		expect((await kataCall(["--as", "generator", "claim", "a1", "--if-unowned"], env)).code).toBe(0);
		expect(JSON.parse(readFileSync(join(dir, "kata.json"), "utf8")).issues.a1.owner).toBe("generator");
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

// A hold file a failed test left behind must end the call with an error naming it, not hang it until the test's timeout.
test("fake-loop-kata.js: a hold file that is never removed ends the call with an error naming it", async () => {
	const dir = mkdtempSync("/tmp/roundhouse-fake-kata-");
	try {
		writeFileSync(join(dir, "kata.json"), JSON.stringify({ issues }));
		const env = { FAKE_DIR: dir, FAKE_HOLD_MS: "200" };
		for (const [argv, hold] of [[["show", "a1"], "hold-show-a1"], [["comment", "a1", "-m", "x"], "hold-comment-a1"], [["claim", "a1"], "hold-claim"], [["label", "add", "a1", "l"], "hold-lock"]]) {
			writeFileSync(join(dir, hold), "");
			const r = await kataCall(argv, env);
			expect([argv[0], r.code]).toEqual([argv[0], 1]);
			expect(r.err).toContain(join(dir, hold));
			rmSync(join(dir, hold));
		}
		expect((await kataCall(["show", "a1"], env)).code).toBe(0);
	} finally { rmSync(dir, { recursive: true, force: true }); }
});
