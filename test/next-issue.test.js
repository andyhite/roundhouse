import { expect, test } from "bun:test";
import { main, nextRun, picks, queue as listing } from "../src/next.js";

// roundhouse next (src/next.js) in this process against an in-memory fake kata answered through run: no process
// starts and no real time passes. Nothing touches the real tracker.

const result = (code = 0, out = "", err = "") => ({ code, out, err, signal: null, timedOut: false });

// fail: what fails: "claim <id>" (a kata error other than a conflict), "meta", "label" or "label <id>" (label add), or "unassign".
function fixture() {
  const f = { ready: [], list: [], shown: {}, owner: new Map(), labels: {}, meta: {}, fail: new Set(), calls: [] };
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
        return result();
      case "label":
        if (a[1] === "add") { if (f.fail.has("label") || f.fail.has(`label ${a[2]}`)) return result(1, "", "kata: label add failed"); (f.labels[a[2]] ??= []).push(a[3]); }
        else delete f.labels[a[2]];
        return result();
      case "meta":
        if (f.fail.has("meta")) return result(1, "", "kata: meta set failed\n");
        (f.meta[a[2]] ??= {})[a[3]] = a[4];
        return result();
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

const issue = (id, o = {}) => ({ short_id: id, owner: null, labels: [], priority: 1, created_at: `2026-01-0${o.n ?? 1}T00:00:00Z`, metadata: { "intake.done": "done" }, ...o });

// --- picks ---

test("selector: priority beats review; review wins within a priority; read-only", async () => {
  const f = fixture();
  f.ready = { issues: [
    issue("rev2", { priority: 2, labels: ["needs-review"] }),
    issue("gen1", { priority: 1, n: 3 }),
    issue("rev1", { priority: 1, labels: ["needs-review"], n: 4 }),
  ] };
  expect((await f.next()).out).toBe("evaluator rev1\n");
  expect((await f.next("--exclude", "rev1")).out).toBe("generator gen1\n");
  expect(f.calls.every((c) => c.startsWith("ready "))).toBe(true);
});

test("selector skips owned, lane-labelled and not yet intaken issues, --only included", async () => {
  const f = fixture();
  f.ready = [
    issue("owned", { owner: "generator", labels: ["needs-review"] }),
    issue("gen", { labels: ["generating"] }),
    issue("evl", { labels: ["needs-review", "evaluating"] }),
    issue("acc", { labels: ["acceptance"] }),
    issue("new", { priority: 0, metadata: {} }),
    issue("bare", { priority: 0, metadata: null }),
    issue("free", { n: 5 }),
  ];
  expect((await f.next()).out).toBe("generator free\n");
  for (const id of ["owned", "gen", "evl", "new", "bare"]) expect((await f.next("--only", id)).out).toBe("");
  expect((await f.next("--only", "free")).out).toBe("generator free\n");
});

test("within a priority and lane, the oldest created_at comes first, whatever the order kata lists them in", () => {
  const ready = [issue("young", { n: 3 }), issue("old", { n: 1 }), issue("mid", { n: 2 })];
  expect(picks(ready).map((p) => p.id)).toEqual(["old", "mid", "young"]);
  expect(picks(ready, { exclude: ["old"] })[0].id).toBe("mid");
});

test("a null priority sorts after every set one", () => {
  expect(picks([issue("none", { priority: null, n: 1 }), issue("low", { priority: 4, n: 2 })]).map((p) => p.id)).toEqual(["low", "none"]);
});

test("--released picks an issue the caller already owns, as if its claim were given back", async () => {
  const f = fixture();
  f.ready = [issue("a1", { owner: "generator", labels: ["generating"] }), issue("b", { n: 2 })];
  expect((await f.next()).out).toBe("generator b\n");
  expect((await f.next("--released", "a1")).out).toBe("generator a1\n");
  expect(f.owner.size).toBe(0);
});

// --- --claim ---

test("--claim owns the issue as its role with lane label and attention ok", async () => {
  const f = fixture();
  f.ready = [issue("rev", { labels: ["needs-review"] })];
  const r = await f.next("--claim");
  expect(r).toEqual({ code: 0, out: "evaluator rev\n", err: "" });
  expect(f.owner.get("rev")).toBe("evaluator");
  expect(f.labels.rev).toEqual(["evaluating"]);
  expect(f.meta.rev["work.attention"]).toBe("ok");
  expect(f.meta.rev["work.run"]).toMatch(/^[0-9A-Fa-f-]{36}$/);
  // the same calls, in the same order, as libexec/next-issue made: the loop's kata.log reads the same
  expect(f.calls.slice(1)).toEqual([
    "--as evaluator claim rev --if-unowned",
    `--as evaluator meta set rev work.run ${f.meta.rev["work.run"]}`,
    "--as evaluator label add rev evaluating",
    "--as evaluator meta set rev work.attention ok",
  ]);
});

test("each claim of an issue gets a fresh work.run token", async () => {
  const f = fixture();
  f.ready = [issue("a")];
  expect((await f.next("--claim")).out).toBe("generator a\n");
  const first = f.meta.a["work.run"];
  f.owner.delete("a"); // released, e.g. after a crash
  expect((await f.next("--claim")).out).toBe("generator a\n");
  expect(f.meta.a["work.run"]).not.toBe(first);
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

test("--claim setup failure says kata's reason, then releases the claim and the lane label", async () => {
  const f = fixture();
  f.ready = [issue("a")];
  f.fail.add("meta");
  const r = await f.next("--claim");
  expect(r.code).toBe(1);
  expect(r.out).toBe("");
  expect(r.err).toBe("kata: meta set failed\nSetup of a failed after claiming; released it.\n");
  expect(f.owner.has("a")).toBe(false);
  expect(f.labels.a).toBeUndefined();
});

test("--claim setup failure that can't release says how to recover", async () => {
  const f = fixture();
  f.ready = [issue("a")];
  f.fail.add("label");
  f.fail.add("unassign");
  const r = await f.next("--claim");
  expect(r.code).toBe(1);
  expect(r.err).toBe("kata: label add failed\nClaimed a as generator but could not finish setup or release it; run: kata --as generator unassign a --expect-owner generator\n");
  expect(f.owner.get("a")).toBe("generator");
});

test("--claim whose lane label alone fails releases the claim, unlabelled", async () => {
  const f = fixture();
  f.ready = [issue("a")];
  f.fail.add("label");
  const r = await f.next("--claim");
  expect(r.code).toBe(1);
  expect(r.out).toBe("");
  expect(r.err).toBe("kata: label add failed\nSetup of a failed after claiming; released it.\n");
  expect(f.owner.has("a")).toBe(false);
  expect(f.labels.a).toBeUndefined();
});

test("--claim whose first issue's setup fails releases it and claims the next ready issue", async () => {
  const f = fixture();
  f.ready = [issue("a"), issue("b", { n: 2 })];
  f.fail.add("label a");
  const r = await f.next("--claim");
  expect(r).toEqual({ code: 0, out: "generator b\n", err: "kata: label add failed\nSetup of a failed after claiming; released it.\n" });
  expect(f.owner.has("a")).toBe(false);
  expect(f.labels.a).toBeUndefined();
  expect(f.owner.get("b")).toBe("generator");
  expect(f.labels.b).toEqual(["generating"]);
});

test("--claim whose release fails stops at once, without claiming the next issue", async () => {
  const f = fixture();
  f.ready = [issue("a"), issue("b", { n: 2 })];
  f.fail.add("label a");
  f.fail.add("unassign");
  const r = await f.next("--claim");
  expect(r.code).toBe(1);
  expect(r.out).toBe("");
  expect(r.err).toContain("run: kata --as generator unassign a --expect-owner generator");
  expect(f.owner.has("b")).toBe(false);
});

test("--claim --run stamps the caller's token, which is how a loop recognises its own claim", async () => {
  const f = fixture();
  f.ready = [issue("a")];
  expect((await f.next("--claim", "--only", "a", "--role", "generator", "--run", "tok-123")).out).toBe("generator a\n");
  expect(f.meta.a["work.run"]).toBe("tok-123");
});

test("--role skips picks of the other role and claims nothing", async () => {
  const f = fixture();
  f.ready = [issue("rev", { labels: ["needs-review"] })];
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
    issue("rev", { priority: 2, title: "Review me", labels: ["needs-review"], n: 4 }),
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
  expect(f.calls.slice(0, 2)).toEqual(["ready --no-label needs-human --limit 0 --json", "list --limit 0 --json"]);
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
    issue("ask", { labels: ["needs-human"], priority: 0 }),
    issue("acc", { labels: ["acceptance"], priority: 0 }),
    issue("gen", { labels: ["generating"], priority: 0 }),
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
  f.ready = [issue("src", { priority: 0, labels: ["source"] }), issue("rsrc", { priority: 0, labels: ["source", "needs-review"] })];
  expect((await f.next()).out).toBe("");
  for (const id of ["src", "rsrc"]) {
    expect((await f.next("--only", id)).out).toBe("");
    expect((await f.next("--claim", "--only", id)).out).toBe("");
  }
  expect(f.owner.size).toBe(0);
});

test("a child of a source issue, filed by the human, is a generator pick", async () => {
  const f = fixture();
  f.ready = [issue("src", { priority: 0, labels: ["source"] }), issue("kid", { author: "andy", n: 2 })];
  f.shown.src = [{ short_id: "kid", status: "open" }];
  expect((await f.next()).out).toBe("generator kid\n");
  expect((await queue(f)).ready).toEqual([{ role: "generator", id: "kid", title: null, priority: 1 }]);
});

test("--queue lists a source issue in notReady with why its children say", async () => {
  const f = fixture();
  f.ready = [issue("bare", { title: "Bare", labels: ["source"] }), issue("busy", { title: "Busy", labels: ["source", "needs-review"], n: 2 }), issue("done", { title: "Done", labels: ["source"], n: 3 })];
  f.list = f.ready;
  f.shown = {
    busy: [{ short_id: "a", status: "open" }, { short_id: "b", status: "closed" }, { short_id: "c", status: "open" }],
    done: [{ short_id: "d", status: "closed" }],
  };
  const q = await queue(f);
  expect(q.ready).toEqual([]);
  expect(q.notReady).toEqual([
    { id: "busy", title: "Busy", priority: 1, why: "source: 2 open" },
    { id: "bare", title: "Bare", priority: 1, why: "source: needs planning" },
    { id: "done", title: "Done", priority: 1, why: "source: all work closed" },
  ]);
});
