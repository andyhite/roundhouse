import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main, nextRun, picks, queue as listing } from "../../../src/loop/next.ts";
import { identify } from "../../support/identity.js";
import { main as replyMain } from "../../../src/issues/reply.ts";
import { all, children, malformed } from "../../support/kind-fixtures.js";

// roundhouse next (src/loop/next.ts) in this process against an in-memory fake kata answered through run: no process
// starts and no real time passes. Nothing touches the real tracker.

const result = (code = 0, out = "", err = "") => ({ code, out, err, signal: null, timedOut: false });

// fail: what fails: "claim <id>" (a kata error other than a conflict), "meta" (every meta set), "move" or "move <id>" (the
// work.status write), "attention" (the work.attention write) or "unassign".
// Like kata, `meta set --if-value`/`--if-absent` is refused with exit 5 when work.status isn't what the caller read.
function fixture() {
  const f = { ready: [], list: [], shown: {}, owner: new Map(), meta: {}, fail: new Set(), calls: [], onClaim: null };
  const current = (id, k) => f.meta[id]?.[k] ?? (Array.isArray(f.ready) ? f.ready : f.ready.issues).find((i) => i.short_id === id)?.metadata?.[k];
  f.run = async (cmd) => {
    if (cmd[0] !== "kata") throw new Error(`unexpected command: ${cmd.join(" ")}`);
    let a = cmd.slice(1), role = null;
    if (a[0] === "--as") { role = a[1]; a = a.slice(2); }
    f.calls.push(cmd.slice(1).join(" "));
    switch (a[0]) {
      case "ready": return result(0, JSON.stringify(f.ready));
      case "list": return result(0, JSON.stringify(f.list));
      case "show": return result(0, JSON.stringify({ issue: { short_id: a[1] }, children: f.shown[a[1]] ?? [] }));
      case "claim":
        if (f.fail.has(`claim ${a[1]}`)) return result(1, "", "kata: daemon unavailable");
        if (f.owner.has(a[1])) return result(5, "", "kata: issue is already assigned to someone");
        f.owner.set(a[1], role);
        f.onClaim?.(a[1]);
        return result();
      case "meta": {
        const [, , id, key] = a, rest = a.slice(4), at = rest.indexOf("--if-value");
        const value = rest.filter((x) => x !== "--").find((x, i, all) => x !== "--if-value" && all[i - 1] !== "--if-value" && x !== "--if-absent");
        const move = key === "work.status";
        if (f.fail.has("meta") || (move && (f.fail.has("move") || f.fail.has(`move ${id}`))) || (key === "work.attention" && f.fail.has("attention"))) return result(1, "", "kata: meta set failed\n");
        if (move && at >= 0 && current(id, key) !== rest[at + 1]) return result(5, "", "kata: work.status changed");
        if (rest.includes("--if-absent") && current(id, key) !== undefined) return result(5, "", `kata: ${key} changed`);
        (f.meta[id] ??= {})[key] = value;
        return result();
      }
      case "unassign":
        if (f.fail.has("unassign")) return result(1, "", "kata: unassign failed");
        f.owner.delete(a[1]);
        return result();
    }
    return result(1, "", `fake kata: no ${a[0]}`);
  };
  // { code, out, err } as the command prints them, a line each.
  f.next = async (...argv) => {
    const out = [], err = [];
    const code = await main({ argv: ["next", ...argv], cwd: "/nonexistent", env: {}, run: f.run, stdout: (t) => out.push(`${t}\n`), stderr: (t) => err.push(`${t}\n`) });
    return { code, out: out.join(""), err: err.join("") };
  };
  return f;
}

// status: the issue's work.status (null: none, as an acceptance or source issue has); metadata replaces the default whole.
const issue = (id, { status = "ready", ...o } = {}) => ({ short_id: id, owner: null, labels: [], priority: 1, created_at: `2026-01-0${o.n ?? 1}T00:00:00Z`, metadata: { "intake.done": "done", ...(status && { "work.status": status }) }, ...o });

// --- picks ---

test("selector: priority beats review; review wins within a priority; read-only", async () => {
  const f = fixture();
  f.ready = { issues: [
    issue("rev2", { priority: 2, status: "review" }),
    issue("gen1", { priority: 1, n: 3 }),
    issue("rev1", { priority: 1, status: "review", n: 4 }),
  ] };
  expect((await f.next()).out).toBe("evaluator rev1\n");
  expect((await f.next("--exclude", "rev1")).out).toBe("generator gen1\n");
  expect(f.calls.every((c) => c.startsWith("ready "))).toBe(true);
});

test("selector skips owned, building/reviewing, blocked, approved, acceptance and not yet intaken issues, --only included", async () => {
  const f = fixture();
  f.ready = [
    issue("owned", { owner: "generator", status: "review" }),
    issue("gen", { status: "building" }),
    issue("evl", { status: "reviewing" }),
    issue("blk", { status: "blocked" }),
    issue("apr", { status: "approved" }),
    issue("acc", { labels: ["acceptance"], status: null }),
    issue("new", { priority: 0, metadata: {} }),
    issue("bare", { priority: 0, metadata: null }),
    issue("rej", { status: "rejected", n: 4 }),
    issue("free", { n: 5 }),
  ];
  expect((await f.next()).out).toBe("generator rej\n");
  for (const id of ["owned", "gen", "evl", "blk", "apr", "acc", "new", "bare"]) expect((await f.next("--only", id)).out).toBe("");
  expect((await f.next("--only", "free")).out).toBe("generator free\n");
  // --only repeated (an epic Run's issues): the first pick among them, the issues outside never
  expect((await f.next("--only", "free", "--only", "gen", "--only", "rej")).out).toBe("generator rej\n");
  expect((await f.next("--only", "free", "--only", "gen")).out).toBe("generator free\n");
  expect((await f.next("--only", "owned", "--only", "gen")).out).toBe("");
});

test("within a priority and lane, the oldest created_at comes first, whatever the order kata lists them in", () => {
  const ready = [issue("young", { n: 3 }), issue("old", { n: 1 }), issue("mid", { n: 2 })];
  expect(picks(ready).map((p) => p.id)).toEqual(["old", "mid", "young"]);
  expect(picks(ready, { exclude: ["old"] })[0].id).toBe("mid");
});

test("a null priority sorts after every set one", () => {
  expect(picks([issue("none", { priority: null, n: 1 }), issue("low", { priority: 4, n: 2 })]).map((p) => p.id)).toEqual(["low", "none"]);
});

test("in-flight issues (review, rejected) come before untouched ones of equal priority, earliest started first", async () => {
  const f = fixture();
  const started = (id, at, o) => issue(id, { ...o, metadata: { "intake.done": "done", "work.status": o.status, ...(at && { "work.started_at": at }) } });
  const ready = [
    issue("fresh", { n: 1 }),
    started("rej", "2025-12-02T00:00:00Z", { status: "rejected", n: 5 }),
    started("rev", "2025-12-01T00:00:00Z", { status: "review", n: 6 }),
    started("legacy", null, { status: "rejected", n: 7 }), // no work.started_at: created_at
    issue("p0", { priority: 0, n: 9 }),
    started("low", "2026-01-01T00:00:00Z", { status: "review", priority: 3, n: 2 }),
  ];
  expect(picks(ready).map((p) => p.id)).toEqual(["p0", "rev", "rej", "legacy", "fresh", "low"]);
  f.ready = ready;
  expect(JSON.parse((await f.next("--queue")).out).ready.map((p) => p.id)).toEqual(["p0", "rev", "rej", "legacy", "fresh", "low"]);
});

test("--released picks an issue the caller already owns, as if its claim were given back", async () => {
  const f = fixture();
  f.ready = [issue("a1", { owner: "generator", status: "building" }), issue("b", { n: 2 })];
  expect((await f.next()).out).toBe("generator b\n");
  expect((await f.next("--released", "a1")).out).toBe("generator a1\n");
  expect(f.owner.size).toBe(0);
});

// --- --claim ---

test("--claim owns the issue as its role, moves its status on the condition that it is unchanged, attention ok", async () => {
  const f = fixture();
  f.ready = [issue("rev", { status: "review" })];
  const r = await f.next("--claim");
  expect(r).toEqual({ code: 0, out: "evaluator rev\n", err: "" });
  expect(f.owner.get("rev")).toBe("evaluator");
  expect(f.meta.rev["work.status"]).toBe("reviewing");
  expect(f.meta.rev["work.status_by"]).toBe("evaluator");
  expect(f.meta.rev["work.attention"]).toBe("ok");
  expect(f.meta.rev["work.run"]).toMatch(/^[0-9A-Fa-f-]{36}$/);
  expect(f.calls.slice(1)).toEqual([
    "--as evaluator claim rev --if-unowned",
    `--as evaluator meta set rev work.run ${f.meta.rev["work.run"]}`,
    `--as evaluator meta set rev work.started_at ${f.meta.rev["work.started_at"]} --if-absent`,
    "--as evaluator meta set rev work.status reviewing --if-value review",
    "--as evaluator meta set rev work.status_by -- evaluator",
    "--as evaluator meta set rev work.attention ok",
  ]);
});

test("--claim of a generator records the status it was claimed from", async () => {
  const f = fixture();
  f.ready = [issue("a", { status: "rejected" })];
  expect((await f.next("--claim")).out).toBe("generator a\n");
  expect(f.meta.a).toMatchObject({ "work.status": "building", "work.status_by": "generator", "work.status_before": "rejected", "work.attention": "ok" });
  expect(f.calls).toContain("--as generator meta set a work.status building --if-value rejected");
});

test("each claim of an issue gets a fresh work.run token", async () => {
  const f = fixture();
  f.ready = [issue("a")];
  expect((await f.next("--claim")).out).toBe("generator a\n");
  const first = f.meta.a["work.run"];
  f.owner.delete("a"); f.meta.a["work.status"] = "ready"; // released, e.g. after a crash
  expect((await f.next("--claim")).out).toBe("generator a\n");
  expect(f.meta.a["work.run"]).not.toBe(first);
});

test("work.started_at is set on the first claim and kept by every later claim", async () => {
  const f = fixture();
  f.ready = [issue("a")];
  expect((await f.next("--claim")).out).toBe("generator a\n");
  const first = f.meta.a["work.started_at"];
  expect(first).toMatch(/^\d{4}-\d\d-\d\dT/);
  f.owner.delete("a"); f.meta.a["work.status"] = "review"; f.ready = [issue("a", { status: "review" })]; // generator handed off
  expect((await f.next("--claim")).out).toBe("evaluator a\n"); // evaluator claim
  f.owner.delete("a"); f.meta.a["work.status"] = "rejected"; f.ready = [issue("a", { status: "rejected" })];
  expect((await f.next("--claim")).out).toBe("generator a\n"); // re-claim after a rejection
  expect(f.meta.a["work.started_at"]).toBe(first);
});

test("--claim conflict tries the next eligible issue, through every later pick", async () => {
  const f = fixture();
  f.ready = [issue("a"), issue("b", { n: 2 }), issue("c", { n: 3 })];
  f.owner.set("a", "someone");
  expect(await f.next("--claim")).toEqual({ code: 0, out: "generator b\n", err: "" });
  expect(await f.next("--claim")).toEqual({ code: 0, out: "generator c\n", err: "" });
  expect(f.owner.get("c")).toBe("generator");
});

test("--claim with every issue taken prints nothing", async () => {
  const f = fixture();
  f.ready = [issue("a")];
  f.owner.set("a", "someone");
  expect(await f.next("--claim")).toEqual({ code: 0, out: "", err: "" });
});

// Which caller wins is kata's (here the fake's owner map, as real kata's `claim --if-unowned`), not roundhouse's;
// roundhouse's part is that every loser reads its conflict (exit 5) as "taken" and skips cleanly: exit 0, nothing printed, no error.
test("concurrent --claim sessions: claim conflicts skip cleanly under parallel callers", async () => {
  const f = fixture();
  f.ready = [issue("a")];
  const outs = await Promise.all(Array.from({ length: 8 }, () => f.next("--claim")));
  expect(f.calls.filter((c) => c.endsWith("claim a --if-unowned")).length).toBe(8); // all eight asked; seven were refused
  expect(outs.filter((o) => o.out === "generator a\n")).toEqual([{ code: 0, out: "generator a\n", err: "" }]);
  expect(outs.filter((o) => o.out !== "generator a\n")).toEqual(Array(7).fill({ code: 0, out: "", err: "" }));
});

test("--claim reports non-conflict kata errors instead of skipping", async () => {
  const f = fixture();
  f.ready = [issue("a"), issue("b", { n: 2 })];
  f.fail.add("claim a");
  const r = await f.next("--claim");
  expect(r.code).toBe(1);
  expect(r.err).toBe("kata claim a failed (1): kata: daemon unavailable\n");
  expect(f.owner.has("b")).toBe(false);
});

test("--claim setup failure says kata's reason, then releases the claim", async () => {
  const f = fixture();
  f.ready = [issue("a")];
  f.fail.add("meta");
  const r = await f.next("--claim");
  expect(r.code).toBe(1);
  expect(r.out).toBe("");
  expect(r.err).toBe("kata: meta set failed\nSetup of a failed after claiming; released it.\n");
  expect(f.owner.has("a")).toBe(false);
  expect(f.meta.a).toBeUndefined();
});

test("--claim setup failure that can't release says how to recover", async () => {
  const f = fixture();
  f.ready = [issue("a")];
  f.fail.add("move");
  f.fail.add("unassign");
  const r = await f.next("--claim");
  expect(r.code).toBe(1);
  expect(r.err).toBe("kata: meta set failed\nClaimed a as generator but could not finish setup or release it; run: kata --as generator unassign a --expect-owner generator\n");
  expect(f.owner.get("a")).toBe("generator");
});

test("--claim whose status write alone fails releases the claim, the status untouched", async () => {
  const f = fixture();
  f.ready = [issue("a")];
  f.fail.add("move");
  const r = await f.next("--claim");
  expect(r.code).toBe(1);
  expect(r.out).toBe("");
  expect(r.err).toBe("kata: meta set failed\nSetup of a failed after claiming; released it.\n");
  expect(f.owner.has("a")).toBe(false);
  expect(f.meta.a["work.status"]).toBeUndefined();
});

test("--claim whose attention write fails after the move puts the status back and releases the claim", async () => {
  const f = fixture();
  f.ready = [issue("a")];
  f.fail.add("attention");
  const r = await f.next("--claim");
  expect(r).toEqual({ code: 1, out: "", err: "kata: meta set failed\nSetup of a failed after claiming; released it.\n" });
  expect(f.owner.has("a")).toBe(false);
  expect(f.meta.a["work.status"]).toBe("ready");
});

test("--claim whose first issue's setup fails releases it and claims the next ready issue", async () => {
  const f = fixture();
  f.ready = [issue("a"), issue("b", { n: 2 })];
  f.fail.add("move a");
  const r = await f.next("--claim");
  expect(r).toEqual({ code: 0, out: "generator b\n", err: "kata: meta set failed\nSetup of a failed after claiming; released it.\n" });
  expect(f.owner.has("a")).toBe(false);
  expect(f.owner.get("b")).toBe("generator");
  expect(f.meta.b["work.status"]).toBe("building");
});

test("--claim whose release fails stops at once, without claiming the next issue", async () => {
  const f = fixture();
  f.ready = [issue("a"), issue("b", { n: 2 })];
  f.fail.add("move a");
  f.fail.add("unassign");
  const r = await f.next("--claim");
  expect(r.code).toBe(1);
  expect(r.out).toBe("");
  expect(r.err).toContain("run: kata --as generator unassign a --expect-owner generator");
  expect(f.owner.has("b")).toBe(false);
});

// Two claimers of one ready issue: kata's `claim --if-unowned` picks the winner, and the loser stops there. It
// never gets to the status move, so it writes nothing.
test("two claims racing for one ready issue: one prints the claim and the issue is building, the other prints nothing and writes nothing", async () => {
  const f = fixture();
  f.ready = [issue("a")];
  const [x, y] = await Promise.all([f.next("--claim"), f.next("--claim")]);
  expect([x, y].filter((r) => r.out === "generator a\n")).toEqual([{ code: 0, out: "generator a\n", err: "" }]);
  expect([x, y].filter((r) => r.out === "")).toEqual([{ code: 0, out: "", err: "" }]);
  expect(f.meta.a["work.status"]).toBe("building");
  expect(f.meta.a["work.attention"]).toBe("ok");
  expect(f.calls.filter((c) => c.includes("work.status ")).length).toBe(1);
  expect(f.calls.filter((c) => c.includes("work.attention")).length).toBe(1);
  expect(f.calls.filter((c) => c.includes("unassign")).length).toBe(0);
});

// The claim won, but the issue's status moved after kata ready (a session or the human changed it): the conditional
// move is refused with kata's 5, the claim is given back and nothing more is written.
test("--claim whose status moved after kata ready gives the claim back and writes nothing more", async () => {
  const f = fixture();
  f.ready = [issue("a")];
  f.onClaim = (id) => { (f.meta[id] ??= {})["work.status"] = "blocked"; };
  const r = await f.next("--claim");
  expect(r).toEqual({ code: 0, out: "", err: "a moved while it was being claimed: another session got there first; released it.\n" });
  expect(f.owner.has("a")).toBe(false);
  expect(f.meta.a["work.status"]).toBe("blocked");
  expect(f.meta.a["work.attention"]).toBeUndefined();
  expect(f.meta.a["work.status_by"]).toBeUndefined();
  expect(f.calls.slice(1)).toEqual([
    "--as generator claim a --if-unowned",
    expect.stringMatching(/^--as generator meta set a work.run /),
    expect.stringMatching(/^--as generator meta set a work.started_at /),
    "--as generator meta set a work.status building --if-value ready",
    "--as generator unassign a --expect-owner generator",
  ]);
});

test("--claim --run stamps the caller's token, which is how a loop recognises its own claim", async () => {
  const f = fixture();
  f.ready = [issue("a")];
  expect((await f.next("--claim", "--only", "a", "--role", "generator", "--run", "tok-123")).out).toBe("generator a\n");
  expect(f.meta.a["work.run"]).toBe("tok-123");
});

test("--role skips picks of the other role and claims nothing", async () => {
  const f = fixture();
  f.ready = [issue("rev", { status: "review" })];
  expect(await f.next("--claim", "--only", "rev", "--role", "generator", "--run", "t")).toEqual({ code: 0, out: "", err: "" });
  expect(f.owner.has("rev")).toBe(false);
  expect((await f.next("--claim", "--only", "rev", "--role", "evaluator", "--run", "t")).out).toBe("evaluator rev\n");
});

test("--claim --only on an issue someone else owns prints nothing, so the loop skips it", async () => {
  const f = fixture();
  f.ready = [issue("a")];
  f.owner.set("a", "someone");
  expect(await f.next("--claim", "--only", "a", "--role", "generator", "--run", "t")).toEqual({ code: 0, out: "", err: "" });
  expect(f.meta.a).toBeUndefined();
});

test("a kata call that hits its deadline marks nextRun's result timed out, so the loop treats the claim as unknown", async () => {
  const f = fixture();
  f.ready = [issue("a")];
  const run = async (cmd, opts) => (cmd.includes("claim") ? { ...result(124, "", "kata --as generator timed out after 60000ms"), timedOut: true } : f.run(cmd, opts));
  const r = await nextRun(["--claim", "--only", "a", "--role", "generator", "--run", "t"], { cwd: "/nonexistent", env: {}, run });
  expect(r).toMatchObject({ code: 1, out: "", timedOut: true });
  expect(r.err).toContain("kata claim a failed (124)");
  expect(await nextRun(["--only", "a"], { cwd: "/nonexistent", env: {}, run: f.run })).toMatchObject({ code: 0, out: "generator a", timedOut: false });
});

test("--claim in a loop's session (ROUNDHOUSE_MANAGED=1) claims nothing, says why on stderr and exits 1; the loop's nextRun still claims", async () => {
  const f = fixture();
  f.ready = [issue("a")];
  const env = { ROUNDHOUSE_MANAGED: "1" }, out = [], err = [];
  const code = await main({ argv: ["next", "--claim"], cwd: "/nonexistent", env, run: f.run, stdout: (t) => out.push(t), stderr: (t) => err.push(t) });
  expect([code, out, err]).toEqual([1, [], ["roundhouse next --claim is the loop's: a loop's session (ROUNDHOUSE_MANAGED=1) already holds its issue, so it claims no other. Nothing claimed."]]);
  expect([f.calls, f.owner.size, f.meta]).toEqual([[], 0, {}]);
  expect(await nextRun(["--claim", "--only", "a", "--role", "generator", "--run", "t"], { cwd: "/nonexistent", env, run: f.run })).toMatchObject({ code: 0, out: "generator a" });
  expect(f.owner.get("a")).toBe("generator");
});

// --- usage ---

test("--queue with --claim, --role or --run, and --role or --run without --claim, exit 2 with usage and claim nothing", async () => {
  const f = fixture();
  f.ready = [issue("a")];
  for (const args of [["--queue", "--claim"], ["--queue", "--role", "generator"], ["--queue", "--run", "t"], ["--role", "generator"], ["--run", "t"], ["--only", "a", "--role", "generator", "--run", "t"]]) {
    const r = await f.next(...args);
    expect([args, r.code]).toEqual([args, 2]);
    expect(r.err).toContain("usage: roundhouse next");
    expect(r.out).toBe("");
  }
  expect(f.calls).toEqual([]);
  for (const flag of ["--help", "-h"]) {
    const r = await f.next(flag);
    expect(r.code).toBe(0);
    expect(r.out).toStartWith("usage: roundhouse next");
    expect(r.err).toBe("");
  }
});

test("--role rejects anything but generator|evaluator with exit 2 and claims nothing", async () => {
  const f = fixture();
  f.ready = [issue("a")];
  for (const r of [await f.next("--role", "generater"), await f.next("--claim", "--role", "evaluater"), await f.next("--role")]) {
    expect(r.code).toBe(2);
    expect(r.err).toBe("--role needs generator or evaluator\n");
  }
  expect(f.calls).toEqual([]);
});

test("an option without its value, or an unknown one, exits 2 and asks kata nothing", async () => {
  const f = fixture();
  for (const [args, err] of [[["--exclude"], "--exclude needs an id"], [["--released"], "--released needs an id"], [["--only"], "--only needs an id"], [["--claim", "--run"], "--run needs a token"], [["--bogus"], "usage: roundhouse next"]]) {
    const r = await f.next(...args);
    expect([args, r.code]).toEqual([args, 2]);
    expect(r.err).toStartWith(err);
  }
  expect(f.calls).toEqual([]);
});

test("a failing kata ready exits 1 with kata's error", async () => {
  const f = fixture();
  const run = async (cmd) => (cmd[1] === "ready" ? result(1, "", "kata: no project bound here") : f.run(cmd));
  for (const args of [[], ["--queue"], ["--claim"]]) {
    const out = [], err = [];
    expect(await main({ argv: ["next", ...args], env: {}, run, stdout: (t) => out.push(t), stderr: (t) => err.push(t) })).toBe(1);
    expect([out, err]).toEqual([[], ["kata: no project bound here"]]);
  }
});

// --- --queue ---

// The picks one after another, as a loop with free slots takes them: each pick excludes the earlier ones.
const pickAll = async (f) => {
  const out = [];
  for (let p; (p = (await f.next(...out.flatMap(([, id]) => ["--exclude", id]))).out.trim()); ) out.push(p.split(" "));
  return out;
};
const queue = async (f) => JSON.parse((await f.next("--queue")).out);

test("--queue lists every pick in the order the picks come, with role, title and priority, and claims nothing", async () => {
  const f = fixture();
  f.ready = { issues: [
    issue("low", { priority: 3, title: "Low" }),
    issue("mid", { priority: 2, title: "Mid", n: 2 }),
    issue("top", { priority: 1, title: "Top", n: 3 }),
    issue("rev", { priority: 2, title: "Review me", status: "review", n: 4 }),
  ] };
  const q = await queue(f);
  expect(q.ready).toEqual([
    { role: "generator", id: "top", title: "Top", priority: 1 },
    { role: "evaluator", id: "rev", title: "Review me", priority: 2 },
    { role: "generator", id: "mid", title: "Mid", priority: 2 },
    { role: "generator", id: "low", title: "Low", priority: 3 },
  ]);
  expect(q.ready.map((i) => [i.role, i.id])).toEqual(await pickAll(f));
  expect(f.owner.size).toBe(0);
  expect(f.calls.slice(0, 2)).toEqual(["ready --limit 0 --json", "list --limit 0 --json"]);
});

test("--queue and the pick take ready, review and rejected issues, in-flight (review, rejected) first within a priority, and skip triage, blocked, building, reviewing and approved ones", async () => {
  const f = fixture();
  f.ready = [
    issue("tri", { priority: 0, metadata: {} }),
    issue("blk", { priority: 0, status: "blocked" }),
    issue("bld", { priority: 0, status: "building" }),
    issue("rvg", { priority: 0, status: "reviewing" }),
    issue("apr", { priority: 0, status: "approved" }),
    issue("rdy", { priority: 1 }),
    issue("rej", { priority: 1, status: "rejected", n: 2 }),
    issue("rev", { priority: 1, status: "review", n: 3 }),
  ];
  f.list = f.ready;
  const q = await queue(f);
  expect(q.ready.map((i) => [i.role, i.id])).toEqual([["generator", "rej"], ["evaluator", "rev"], ["generator", "rdy"]]);
  expect(q.ready.map((i) => [i.role, i.id])).toEqual(await pickAll(f));
  expect(q.notReady.map((i) => i.id)).toEqual(["tri"]);
});

test("one fixture: changing an issue's priority moves it in the queue and in the pick together", async () => {
  const f = fixture();
  f.ready = [issue("a", { priority: 1 }), issue("b", { priority: 2, n: 2 }), issue("c", { priority: 3, n: 3 })];
  expect((await queue(f)).ready.map((i) => i.id)).toEqual(["a", "b", "c"]);
  expect((await f.next()).out).toBe("generator a\n");
  f.ready[2].priority = 0;
  const q = await queue(f);
  expect(q.ready.map((i) => i.id)).toEqual(["c", "a", "b"]);
  expect(q.ready.map((i) => [i.role, i.id])).toEqual(await pickAll(f));
});

test("--queue's notReady: open issues no role picks yet, in pick order, with why", async () => {
  const f = fixture();
  f.ready = [issue("go", { title: "Go" }), issue("new", { title: "New", priority: 0, metadata: {} })];
  f.list = { issues: [
    ...f.ready,
    issue("blk", { title: "Blocked", priority: 2, blocked_by: [{ short_id: "go", status: "open" }, { short_id: "old", status: "closed" }] }),
    issue("later", { title: "Later", priority: 1, n: 2, scheduled_on: "2999-01-01T09:00:00Z" }),
    issue("idea", { title: "Idea", priority: 4, metadata: { someday: true } }),
    issue("plain", { title: "Plain", priority: 3, n: 3 }), // not ready, no blocker, schedule or someday: dry-run says "not ready: blocked" too
    issue("mine", { owner: "andy", priority: 0 }),
    issue("ask", { status: "blocked", priority: 0 }),
    issue("acc", { labels: ["acceptance"], status: null, priority: 0 }),
    issue("gen", { status: "building", priority: 0 }),
  ] };
  const q = await queue(f);
  expect(q.ready.map((i) => i.id)).toEqual(["go"]);
  expect(q.notReady).toEqual([
    { id: "new", title: "New", priority: 0, why: "waits for intake" },
    { id: "later", title: "Later", priority: 1, why: "scheduled for 2999-01-01" },
    { id: "blk", title: "Blocked", priority: 2, why: "blocked by go" },
    { id: "plain", title: "Plain", priority: 3, why: "blocked" },
    { id: "idea", title: "Idea", priority: 4, why: "someday" },
  ]);
});

test("a schedule that has come is no reason: today is the queue's to say", () => {
  const ready = [], open = [issue("s", { title: "S", scheduled_on: "2026-11-17T09:00:00Z" })];
  expect(listing(ready, open, { today: "2026-11-16" }).notReady[0].why).toBe("scheduled for 2026-11-17");
  expect(listing(ready, open, { today: "2026-11-17" }).notReady[0].why).toBe("blocked");
});

// --- source issues (a tracker ticket's mirror) ---

test("an issue labelled source is never picked, for either role, with or without --only", async () => {
  const f = fixture();
  f.ready = [issue("src", { priority: 0, labels: ["source"], status: null }), issue("rsrc", { priority: 0, labels: ["source"], status: "review" })];
  expect((await f.next()).out).toBe("");
  for (const id of ["src", "rsrc"]) {
    expect((await f.next("--only", id)).out).toBe("");
    expect((await f.next("--claim", "--only", id)).out).toBe("");
  }
  expect(f.owner.size).toBe(0);
});

test("a child of a source issue, filed by the human, is a generator pick", async () => {
  const f = fixture();
  f.ready = [issue("src", { priority: 0, labels: ["source"], status: null }), issue("kid", { author: "andy", n: 2 })];
  f.shown.src = [{ short_id: "kid", status: "open" }];
  expect((await f.next()).out).toBe("generator kid\n");
  expect((await queue(f)).ready).toEqual([{ role: "generator", id: "kid", title: null, priority: 1 }]);
});

test("--queue lists a source issue in notReady with why its children say", async () => {
  const f = fixture();
  f.ready = [issue("bare", { title: "Bare", labels: ["source"], status: null }), issue("busy", { title: "Busy", labels: ["source"], status: null, n: 2 }), issue("held", { title: "Held", labels: ["source"], status: null, n: 4, metadata: { "work.attention": "needs-human" } }), issue("done", { title: "Done", labels: ["source"], status: null, n: 3 })];
  f.list = f.ready;
  f.shown = {
    busy: [{ short_id: "a", status: "open" }, { short_id: "b", status: "closed" }, { short_id: "c", status: "open" }],
    done: [{ short_id: "d", status: "closed" }],
  };
  const q = await queue(f);
  expect(q.ready).toEqual([]);
  expect(q.notReady).toEqual([
    { id: "bare", title: "Bare", priority: 1, why: "source: needs planning" },
    { id: "busy", title: "Busy", priority: 1, why: "source: 2 open" },
    { id: "done", title: "Done", priority: 1, why: "source: all work closed" },
  ]);
});

// --- waiting on you, unknown statuses and replies ---

// The issue as kata now shows it: its ready row with the fake's meta writes over it.
const live = (f, id) => { const i = (Array.isArray(f.ready) ? f.ready : f.ready.issues).find((x) => x.short_id === id); return { ...i, owner: f.owner.get(id) ?? null, metadata: { ...i.metadata, ...f.meta[id] } }; };
// roundhouse reply <id> -m <text> (src/issues/reply.ts), as andy, on f's fake kata: whoami, show, comment and git answered here;
// afterWrite(args) runs after each of its kata meta writes.
async function reply(f, id, text, afterWrite = async () => {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "rh-next-reply-"))), err = [], env = { HOME: dir, XDG_STATE_HOME: join(dir, "xdg") };
  mkdirSync(join(dir, ".git"));
  identify(dir, env);
  const run = async (cmd) => {
    if (cmd[0] === "git") return result(0, cmd[1] === "ls-files" ? "" : join(dir, ".git"));
    const a = cmd.slice(1);
    if (a[0] === "whoami") return result(0, JSON.stringify({ actor: "andy" }));
    if (a[0] === "show") return result(0, JSON.stringify({ issue: { ...live(f, a[1]), status: "open" }, labels: [], comments: [], children: [] }));
    if (a[0] === "comment") return result();
    const r = await f.run(cmd);
    if (a[0] === "meta") await afterWrite(a);
    return r;
  };
  const code = await replyMain({ argv: ["reply", id, "-m", text], cwd: dir, env, run, stdout: () => {}, stderr: (t) => err.push(t), kill: () => {} });
  return { code, err: err.join("\n") };
}

test("an issue whose work.attention is stuck or needs-human is not picked, whatever its status; after roundhouse reply it is", async () => {
  const f = fixture();
  const rv = issue("rv", { status: "review" }), nh = issue("nh", { n: 2 });
  rv.metadata["work.attention"] = "stuck";
  nh.metadata["work.attention"] = "needs-human";
  f.ready = f.list = [rv, nh];
  expect((await f.next()).out).toBe("");
  expect((await f.next("--claim", "--only", "rv")).out).toBe("");
  expect((await queue(f)).notReady.map((i) => [i.id, i.why])).toEqual([["rv", "waiting on you"], ["nh", "waiting on you"]]);
  expect(await reply(f, "rv", "Go on.")).toEqual({ code: 0, err: "" });
  f.ready = [live(f, "rv"), nh];
  expect(f.ready[0].metadata).toMatchObject({ "work.status": "review", "work.attention": "ok" });
  expect((await f.next("--claim")).out).toBe("evaluator rv\n");
  expect(f.meta.rv["work.status"]).toBe("reviewing");
});

test("an issue with a work.status roundhouse doesn't know is claimed as ready, guarded by the value it holds", async () => {
  const f = fixture();
  f.ready = [issue("odd", { status: "needs-review" })];
  expect(await f.next("--claim")).toEqual({ code: 0, out: "generator odd\n", err: "" });
  expect(f.calls).toContain("--as generator meta set odd work.status building --if-value needs-review");
  expect(f.meta.odd).toMatchObject({ "work.status": "building", "work.status_before": "ready" });
  expect(f.owner.get("odd")).toBe("generator");
});

test("a claim made between a reply's writes keeps work.status_before rejected", async () => {
  const f = fixture();
  const held = issue("a", { status: "blocked" });
  Object.assign(held.metadata, { "work.status_before": "rejected", "work.attention": "needs-human", "work.attention_msg": "which name?" });
  f.ready = [held];
  let claimed = null;
  const r = await reply(f, "a", "Call it b.", async (w) => {
    if (claimed || w[3] !== "work.attention") return;
    f.ready = [live(f, "a")]; // rejected and answered now: a loop claims it before the reply's next write
    claimed = await f.next("--claim");
  });
  expect(r).toEqual({ code: 0, err: "" });
  expect(claimed.out).toBe("generator a\n");
  expect(f.owner.get("a")).toBe("generator");
  expect(f.meta.a["work.status"]).toBe("building");
  expect(f.meta.a["work.status_before"]).toBe("rejected");
});

// --- record kinds (src/issues/kind.ts): only deliverables are picked ---

test("criteria, tasks and malformed records that look ready are never picked or claimed, by either role, --only, --released or not", async () => {
  const f = fixture();
  f.ready = all;
  expect(picks(all).map((p) => p.id)).toEqual(["ep1", "is1"]);
  for (const c of children) {
    const dead = { ...c, owner: "generator", metadata: { ...c.metadata, "work.status": "building", "work.run": "t" } }; // a dead loop's claim recovery releases
    expect([c.short_id, picks([dead], { released: [c.short_id] })]).toEqual([c.short_id, []]);
    for (const role of ["generator", "evaluator"]) expect([c.short_id, (await f.next("--claim", "--only", c.short_id, "--role", role)).out]).toEqual([c.short_id, ""]);
    expect((await f.next("--claim", "--only", c.short_id)).out).toBe("");
  }
  expect([f.owner.size, f.meta]).toEqual([0, {}]);
  expect((await f.next("--claim")).out).toBe("generator ep1\n");
});

test("--queue lists each malformed record, owned or not, with what to repair; criteria and tasks aren't queue entries", async () => {
  const f = fixture();
  f.ready = all;
  f.list = [...all.filter((r) => r.short_id !== "ml2"), { ...malformed.metaOnly[0], owner: "generator" }];
  const q = await queue(f);
  expect(q.ready.map((p) => p.id)).toEqual(["ep1", "is1"]);
  const why = Object.fromEntries(q.notReady.map((n) => [n.id, n.why]));
  expect(Object.keys(why).sort()).toEqual(["ml1", "ml2", "ml3", "ml4", "ml5", "ml6", "ml7", "ml8", "ml9", "sm1"]);
  for (const [r, words] of Object.values(malformed)) expect([r.short_id, why[r.short_id].startsWith("malformed: "), why[r.short_id].includes(words)]).toEqual([r.short_id, true, true]);
});
