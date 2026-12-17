// roundhouse push (src/publish/push.ts), in-process on test/support/merge-harness.js's fake git, remotes and clock.
import { expect } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { concurrent as test } from "../../support/loop-fixture.js";
import { identify } from "../../support/identity.js";
import { mergeWorld } from "../../support/merge-harness.js";

const mergeOf = (w) => ["feat", "--verified", w.sha];
// A world whose merge published feat but couldn't push it: origin refuses until origin.reject is cleared.
async function unpushed() {
	const w = mergeWorld(), origin = w.addRemote("origin", { reject: "denied" });
	const m = await w.publish(mergeOf(w));
	expect(m.code).toBe(0);
	expect(w.pub(w.sha).push).toBe("failed");
	return { w, origin };
}

test("with the remote reachable again it pushes main, marks the publication pushed and status drops the retry", async () => {
	const { w, origin } = await unpushed();
	origin.reject = null;
	const r = await w.pushRetry();
	expect(r.code).toBe(0);
	expect(r.stdout).toBe(`PUSHED: ${w.sha}\n`);
	expect(origin.main).toBe(w.refs.get("main"));
	expect(w.pub(w.sha)).toMatchObject({ sha: w.sha, branch: "feat", remote: "origin", push: "pushed", resolvedBy: w.sha });
	expect(w.pub(w.sha).error).toBeUndefined();
	expect(w.pub(w.sha).retry).toBeUndefined();
	expect((await w.json("status")).unpushed).toEqual([]);
	w.landed([w.sha]);
	expect((await w.cli("history")).out).toContain("on main, pushed to origin");
	expect((await w.cli("status")).out).not.toContain("roundhouse push");
});

test("with the remote still unreachable it prints UNPUSHED with the reason, exits 1 and leaves the record failed", async () => {
	const { w } = await unpushed();
	const before = w.pub(w.sha);
	const r = await w.pushRetry();
	expect(r.code).toBe(1);
	expect(r.stdout).toContain(`UNPUSHED: ${w.sha} (the push to origin failed: remote: denied`);
	expect(w.pub(w.sha)).toEqual(before);
	expect((await w.cli("status")).out).toContain("Retry: roundhouse push");
});

test("a hung push is stopped after ROUNDHOUSE_PUSH_TIMEOUT and reported UNPUSHED", async () => {
	const { w, origin } = await unpushed();
	origin.reject = null;
	origin.hang = true;
	const r = await w.pushRetry([], { env: { ROUNDHOUSE_PUSH_TIMEOUT: "1" } });
	expect(r.code).toBe(1);
	expect(r.stdout).toContain(`UNPUSHED: ${w.sha} (the push to origin failed: stopped after 1s (ROUNDHOUSE_PUSH_TIMEOUT))`);
	expect(r.pushes[0].env.GIT_TERMINAL_PROMPT).toBe("0");
	expect(w.pub(w.sha).push).toBe("failed");
});

test("with no failed or pending record it prints Nothing to push and pushes nothing", async () => {
	const w = mergeWorld();
	w.addRemote("origin");
	expect((await w.publish(mergeOf(w))).code).toBe(0);
	expect(w.pub(w.sha).push).toBe("pushed");
	const before = w.pushes.length;
	const r = await w.pushRetry();
	expect(r.code).toBe(0);
	expect(r.stdout).toBe("Nothing to push\n");
	expect(w.pushes.length).toBe(before);
	const bare = await mergeWorld().pushRetry(); // no published/ directory at all
	expect([bare.code, bare.stdout]).toEqual([0, "Nothing to push\n"]);
});

test("a submitted record is never changed, alone or beside one that is pushed", async () => {
	const { w, origin } = await unpushed();
	const submitted = { sha: "5".repeat(40), branch: "pr", at: "2026-01-01T00:00:00Z", remote: "origin", push: "submitted", pr: { number: 7, url: "https://github.com/o/r/pull/7", head: "5".repeat(40) } };
	writeFileSync(join(w.state, "published", `${submitted.sha}.json`), JSON.stringify(submitted));
	origin.reject = null;
	expect((await w.pushRetry()).code).toBe(0);
	expect(w.pub(w.sha).push).toBe("pushed");
	expect(w.pub(submitted.sha)).toEqual(submitted);
	// with only the submitted record left there is nothing to retry
	const before = w.pushes.length;
	expect((await w.pushRetry()).stdout).toBe("Nothing to push\n");
	expect(w.pushes.length).toBe(before);
});

test('with "push": false it says so, exits 0 and changes nothing', async () => {
	const w = mergeWorld({ config: { check: "scripts/check", push: false } });
	w.addRemote("origin");
	// a record from before push was switched off
	mkdirSync(join(w.state, "published"), { recursive: true });
	writeFileSync(join(w.state, "published", `${w.sha}.json`), JSON.stringify({ sha: w.sha, branch: "feat", at: "2026-01-01T00:00:00Z", remote: "origin", push: "failed", error: "x" }));
	const before = w.pub(w.sha), pushes = w.pushes.length;
	const r = await w.pushRetry();
	expect(r.code).toBe(0);
	expect(r.stdout).toContain('"push": false');
	expect(w.pushes.length).toBe(pushes);
	expect(w.pub(w.sha)).toEqual(before);
});

test("it refuses in a loop's session and pushes nothing", async () => {
	const { w, origin } = await unpushed();
	origin.reject = null;
	const pushes = w.pushes.length;
	const r = await w.pushRetry([], { env: { ROUNDHOUSE_MANAGED: "1" } });
	expect(r.code).toBe(1);
	expect(r.stderr).toContain("roundhouse merge");
	expect(w.pushes.length).toBe(pushes);
	expect(w.pub(w.sha).push).toBe("failed");
});

test("only records the pushed main contains, for the pushed remote, are marked pushed", async () => {
	const { w, origin } = await unpushed();
	const other = { sha: "6".repeat(40), branch: "x", at: "2026-01-01T00:00:00Z", remote: "elsewhere", push: "failed", error: "x", retry: "roundhouse push" };
	const outside = { ...other, sha: "7".repeat(40), remote: "origin", push: "pending" }; // not a commit of this repo
	for (const p of [other, outside]) writeFileSync(join(w.state, "published", `${p.sha}.json`), JSON.stringify(p));
	origin.reject = null;
	expect((await w.pushRetry()).code).toBe(0);
	expect(w.pub(w.sha).push).toBe("pushed");
	expect(w.pub(other.sha)).toEqual(other);
	expect(w.pub(outside.sha)).toEqual(outside);
});

test("it takes no arguments", async () => {
	const w = mergeWorld();
	const r = await w.pushRetry(["now"]);
	expect([r.code, r.stderr]).toEqual([2, "usage: roundhouse push\n"]);
});

test("in a copy carrying another checkout's identity it refuses with the reason and the next step, and pushes nothing", async () => {
	const { w, origin } = await unpushed();
	origin.reject = null;
	identify(join(dirname(w.root), "original"), w.env, basename(w.state)); // the state's record now names that checkout
	const pushes = w.pushes.length;
	const r = await w.pushRetry();
	expect(r.code).toBe(1);
	expect(r.stderr).toContain("it is a copy");
	expect(r.stderr).toContain(`roundhouse init --new in ${w.root}`);
	expect(r.stderr.trimEnd()).toEndWith("Nothing pushed.");
	expect(w.pushes.length).toBe(pushes);
	expect(w.pub(w.sha).push).toBe("failed");
});
