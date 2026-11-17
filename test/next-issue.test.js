import { expect } from "bun:test";
import { mkdtempSync, writeFileSync, mkdirSync, chmodSync, readFileSync, existsSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { concurrent as test, onCleanup } from "./loop-fixture.js";

// Runs roundhouse next in a scratch git repo against a fake `kata`. Nothing touches the real tracker.

const toolBin = join(import.meta.dir, "../bin/roundhouse");
const iso = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const bin = (path, body) => { writeFileSync(path, `#!/bin/sh\n${body}\n`); chmodSync(path, 0o755); };

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), "next-")), procs = [];
  onCleanup(async () => {
    for (const p of procs) try { process.kill(-p.pid, "SIGKILL"); } catch {}
    await Promise.all(procs.map((p) => p.exited));
    rmSync(root, { recursive: true, force: true });
  });
  const repo = join(root, "repo"), fake = join(root, "fake"), fb = join(root, "bin"), home = join(root, "home");
  for (const d of [repo, fb, home, ...["claimed", "claimerr", "labels", "meta"].map((n) => join(fake, n))]) mkdirSync(d, { recursive: true });
  const env = { ...process.env, ...iso, HOME: home, PATH: `${fb}:${process.env.PATH}`, FAKE: fake };
  const sh = async (cmd) => {
    const p = Bun.spawn(cmd, { cwd: repo, env, stdin: "ignore", stdout: "pipe", stderr: "pipe", detached: true });
    procs.push(p);
    const [code, out, err] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]);
    return { code, out, err };
  };
  await sh(["git", "init", "-q", "-b", "main"]);
  writeFileSync(join(fake, "ready.json"), "[]");
  writeFileSync(join(fake, "list.json"), "[]");
  bin(join(fb, "kata"), `
[ "$1" = --as ] && { role=$2; shift 2; }
case $1 in
ready) cat "$FAKE/ready.json" ;;
list) cat "$FAKE/list.json" ;;
claim) [ -e "$FAKE/claimreads" ] && cat >/dev/null
       [ -e "$FAKE/claimerr/$2" ] && { echo "kata: daemon unavailable" >&2; exit 1; }
       mkdir "$FAKE/claimed/$2" 2>/dev/null || { echo "kata: issue is already assigned to someone" >&2; exit 5; }
       echo "$role" >"$FAKE/claimed/$2/owner" ;;
label) [ "$2" = add ] && { [ -e "$FAKE/labelfail" ] && exit 1; echo "$4" >>"$FAKE/labels/$3"; }
       [ "$2" = rm ] && rm -f "$FAKE/labels/$3"; exit 0 ;;
meta) [ -e "$FAKE/metafail" ] && exit 1; mkdir -p "$FAKE/meta/$3"; echo "$5" >"$FAKE/meta/$3/$4" ;;
unassign) [ -e "$FAKE/unassignfail" ] && exit 1; rm -rf "$FAKE/claimed/$2" ;;
esac`);
  return {
    repo, fake, env,
    set: (name, v = "") => { mkdirSync(join(fake, name, ".."), { recursive: true }); writeFileSync(join(fake, name), v); },
    read: (name) => readFileSync(join(fake, name), "utf8"),
    has: (name) => existsSync(join(fake, name)),
    next: (...a) => sh([toolBin, "next", ...a]),
  };
}

const issue = (id, o = {}) => ({ short_id: id, owner: null, labels: [], priority: 1, created_at: `2026-01-0${o.n ?? 1}T00:00:00Z`, metadata: { "intake.done": "done" }, ...o });

// --- next-issue ---

test("selector: priority beats review; review wins within a priority; read-only", async () => {
  const f = (await fixture());
  f.set("ready.json", JSON.stringify({ issues: [
    issue("rev2", { priority: 2, labels: ["needs-review"] }),
    issue("gen1", { priority: 1, n: 3 }),
    issue("rev1", { priority: 1, labels: ["needs-review"], n: 4 }),
  ] }));
  expect((await f.next()).out).toBe("evaluator rev1\n");
  expect((await f.next("--exclude", "rev1")).out).toBe("generator gen1\n");
  expect(readdirSync(join(f.fake, "claimed"))).toEqual([]);
});

test("selector skips owned, lane-labelled and not yet intaken issues, --only included", async () => {
  const f = (await fixture());
  f.set("ready.json", JSON.stringify([
    issue("owned", { owner: "generator", labels: ["needs-review"] }),
    issue("gen", { labels: ["generating"] }),
    issue("evl", { labels: ["needs-review", "evaluating"] }),
    issue("acc", { labels: ["acceptance"] }),
    issue("new", { priority: 0, metadata: {} }),
    issue("bare", { priority: 0, metadata: null }),
    issue("free", { n: 5 }),
  ]));
  expect((await f.next()).out).toBe("generator free\n");
  for (const id of ["owned", "gen", "evl", "new", "bare"]) expect((await f.next("--only", id)).out).toBe("");
  expect((await f.next("--only", "free")).out).toBe("generator free\n");
});

test("--claim owns the issue as its role with lane label and attention ok", async () => {
  const f = (await fixture());
  f.set("ready.json", JSON.stringify([issue("rev", { labels: ["needs-review"] })]));
  const r = (await f.next("--claim"));
  expect(r.code).toBe(0);
  expect(r.out).toBe("evaluator rev\n");
  expect(f.read("claimed/rev/owner")).toBe("evaluator\n");
  expect(f.read("labels/rev")).toBe("evaluating\n");
  expect(f.read("meta/rev/work.attention")).toBe("ok\n");
  expect(f.read("meta/rev/work.run")).toMatch(/^[0-9A-Fa-f-]{36}\n$/);
});

test("each claim of an issue gets a fresh work.run token", async () => {
  const f = (await fixture());
  f.set("ready.json", JSON.stringify([issue("a")]));
  expect((await f.next("--claim")).out).toBe("generator a\n");
  const first = f.read("meta/a/work.run");
  rmSync(join(f.fake, "claimed/a"), { recursive: true }); // released, e.g. after a crash
  expect((await f.next("--claim")).out).toBe("generator a\n");
  expect(f.read("meta/a/work.run")).not.toBe(first);
});

test("--claim conflict tries the next eligible issue", async () => {
  const f = (await fixture());
  f.set("ready.json", JSON.stringify([issue("a"), issue("b", { n: 2 })]));
  mkdirSync(join(f.fake, "claimed/a"));
  const r = (await f.next("--claim"));
  expect(r.out).toBe("generator b\n");
  expect(r.code).toBe(0);
});

test("--claim with every issue taken prints nothing", async () => {
  const f = (await fixture());
  f.set("ready.json", JSON.stringify([issue("a")]));
  mkdirSync(join(f.fake, "claimed/a"));
  const r = (await f.next("--claim"));
  expect(r.code).toBe(0);
  expect(r.out).toBe("");
});

test("concurrent --claim sessions: exactly one gets the issue", async () => {
  const f = (await fixture());
  f.set("ready.json", JSON.stringify([issue("a")]));
  const outs = await Promise.all(Array.from({ length: 8 }, async () => (await f.next("--claim"))));
  expect(outs.every((o) => o.code === 0)).toBe(true);
  expect(outs.filter((o) => o.out === "generator a\n").length).toBe(1);
  expect(outs.filter((o) => o.out === "").length).toBe(7);
});

test("--claim reports non-conflict kata errors instead of skipping", async () => {
  const f = (await fixture());
  f.set("ready.json", JSON.stringify([issue("a"), issue("b", { n: 2 })]));
  f.set("claimerr/a");
  const r = (await f.next("--claim"));
  expect(r.code).toBe(1);
  expect(r.err).toContain("daemon unavailable");
  expect(f.has("claimed/b")).toBe(false);
});

test("--claim setup failure releases the claim and the lane label", async () => {
  const f = (await fixture());
  f.set("ready.json", JSON.stringify([issue("a")]));
  f.set("metafail");
  const r = (await f.next("--claim"));
  expect(r.code).toBe(1);
  expect(r.out).toBe("");
  expect(f.has("claimed/a")).toBe(false);
  expect(f.has("labels/a")).toBe(false);
});

test("--claim setup failure that can't release says how to recover", async () => {
  const f = (await fixture());
  f.set("ready.json", JSON.stringify([issue("a")]));
  f.set("labelfail");
  f.set("unassignfail");
  const r = (await f.next("--claim"));
  expect(r.code).toBe(1);
  expect(r.err).toContain("unassign a --expect-owner generator");
  expect(f.has("claimed/a")).toBe(true);
});

test("--claim --run stamps the caller's token, which is how a loop recognises its own claim", async () => {
  const f = (await fixture());
  f.set("ready.json", JSON.stringify([issue("a")]));
  const r = (await f.next("--claim", "--only", "a", "--role", "generator", "--run", "tok-123"));
  expect(r.out).toBe("generator a\n");
  expect(f.read("meta/a/work.run")).toBe("tok-123\n");
});

test("--role skips picks of the other role and claims nothing", async () => {
  const f = (await fixture());
  f.set("ready.json", JSON.stringify([issue("rev", { labels: ["needs-review"] })]));
  const r = (await f.next("--claim", "--only", "rev", "--role", "generator", "--run", "t"));
  expect(r.code).toBe(0);
  expect(r.out).toBe("");
  expect(f.has("claimed/rev")).toBe(false);
  expect((await f.next("--claim", "--only", "rev", "--role", "evaluator", "--run", "t")).out).toBe("evaluator rev\n");
});

test("a kata claim that reads stdin doesn't swallow the remaining picks", async () => {
  const f = (await fixture());
  f.set("ready.json", JSON.stringify([issue("a"), issue("b", { n: 2 }), issue("c", { n: 3 })]));
  f.set("claimreads");
  mkdirSync(join(f.fake, "claimed/a")); // its claim reads stdin, then exits 5
  const r = (await f.next("--claim"));
  expect(r.code).toBe(0);
  expect(r.out).toBe("generator b\n");
  expect(f.read("claimed/b/owner")).toBe("generator\n");
});

test("--queue with --claim, --role or --run, and --role or --run without --claim, exit 2 with usage and claim nothing", async () => {
  const f = (await fixture());
  f.set("ready.json", JSON.stringify([issue("a")]));
  for (const args of [["--queue", "--claim"], ["--queue", "--role", "generator"], ["--queue", "--run", "t"], ["--role", "generator"], ["--run", "t"], ["--only", "a", "--role", "generator", "--run", "t"]]) {
    const r = await f.next(...args);
    expect([args, r.code]).toEqual([args, 2]);
    expect(r.err).toContain("usage: roundhouse next");
    expect(r.out).toBe("");
  }
  expect(f.has("claimed/a")).toBe(false);
  for (const flag of ["--help", "-h"]) {
    const r = await f.next(flag);
    expect(r.code).toBe(0);
    expect(r.out).toStartWith("usage: roundhouse next");
    expect(r.err).toBe("");
  }
});

test("--role rejects anything but generator|evaluator with exit 2 and claims nothing", async () => {
  const f = (await fixture());
  f.set("ready.json", JSON.stringify([issue("a")]));
  for (const r of [(await f.next("--role", "generater")), (await f.next("--claim", "--role", "evaluater")), (await f.next("--role"))]) {
    expect(r.code).toBe(2);
    expect(r.err).toContain("--role needs generator or evaluator");
  }
  expect(f.has("claimed/a")).toBe(false);
});

test("--claim --only on an issue someone else owns prints nothing, so the loop skips it", async () => {
  const f = (await fixture());
  f.set("ready.json", JSON.stringify([issue("a")]));
  mkdirSync(join(f.fake, "claimed/a"));
  const r = (await f.next("--claim", "--only", "a", "--role", "generator", "--run", "t"));
  expect(r.code).toBe(0);
  expect(r.out).toBe("");
  expect(f.has("meta/a/work.run")).toBe(false);
});

test("--released picks an issue the caller already owns, as if its claim were given back", async () => {
  const f = (await fixture());
  f.set("ready.json", JSON.stringify([issue("a1", { owner: "generator", labels: ["generating"] }), issue("b", { n: 2 })]));
  expect((await f.next()).out).toBe("generator b\n");
  expect((await f.next("--released", "a1")).out).toBe("generator a1\n");
  expect(readdirSync(join(f.fake, "claimed"))).toEqual([]);
});

test("within a priority and lane, the oldest created_at comes first, whatever the file order", async () => {
  const f = (await fixture());
  f.set("ready.json", JSON.stringify([issue("young", { n: 3 }), issue("old", { n: 1 }), issue("mid", { n: 2 })]));
  expect((await f.next()).out).toBe("generator old\n");
  expect((await f.next("--exclude", "old")).out).toBe("generator mid\n");
});

test("a null priority sorts after every set one", async () => {
  const f = (await fixture());
  f.set("ready.json", JSON.stringify([issue("none", { priority: null, n: 1 }), issue("low", { priority: 4, n: 2 })]));
  expect((await f.next()).out).toBe("generator low\n");
  expect((await f.next("--exclude", "low")).out).toBe("generator none\n");
});

test("--claim whose lane label alone fails releases the claim, unlabelled", async () => {
  const f = (await fixture());
  f.set("ready.json", JSON.stringify([issue("a")]));
  f.set("labelfail");
  const r = (await f.next("--claim"));
  expect(r.code).toBe(1);
  expect(r.out).toBe("");
  expect(r.err).toContain("Setup of a failed after claiming; released it.");
  expect(f.has("claimed/a")).toBe(false);
  expect(f.has("labels/a")).toBe(false);
});

// --- next-issue --queue ---

const queue = async (f) => JSON.parse((await f.next("--queue")).out);
// The picks one after another, as a loop with free slots takes them: each pick excludes the earlier ones.
const picks = async (f) => {
  const out = [];
  for (let p; (p = (await f.next(...out.flatMap(([, id]) => ["--exclude", id]))).out.trim()); ) out.push(p.split(" "));
  return out;
};

test("--queue lists every pick in the order the picks come, with role, title and priority, and claims nothing", async () => {
  const f = (await fixture());
  f.set("ready.json", JSON.stringify({ issues: [
    issue("low", { priority: 3, title: "Low" }),
    issue("mid", { priority: 2, title: "Mid", n: 2 }),
    issue("top", { priority: 1, title: "Top", n: 3 }),
    issue("rev", { priority: 2, title: "Review me", labels: ["needs-review"], n: 4 }),
  ] }));
  const q = await queue(f);
  expect(q.ready).toEqual([
    { role: "generator", id: "top", title: "Top", priority: 1 },
    { role: "evaluator", id: "rev", title: "Review me", priority: 2 },
    { role: "generator", id: "mid", title: "Mid", priority: 2 },
    { role: "generator", id: "low", title: "Low", priority: 3 },
  ]);
  expect(q.ready.map((i) => [i.role, i.id])).toEqual(await picks(f));
  expect(readdirSync(join(f.fake, "claimed"))).toEqual([]);
});

test("one fixture: changing an issue's priority moves it in the queue and in the pick together", async () => {
  const f = (await fixture());
  const issues = [issue("a", { priority: 1 }), issue("b", { priority: 2, n: 2 }), issue("c", { priority: 3, n: 3 })];
  f.set("ready.json", JSON.stringify(issues));
  expect((await queue(f)).ready.map((i) => i.id)).toEqual(["a", "b", "c"]);
  expect((await f.next()).out).toBe("generator a\n");
  issues[2].priority = 0;
  f.set("ready.json", JSON.stringify(issues));
  const q = await queue(f);
  expect(q.ready.map((i) => i.id)).toEqual(["c", "a", "b"]);
  expect(q.ready.map((i) => [i.role, i.id])).toEqual(await picks(f));
});

test("--queue's notReady: open issues no role picks yet, in pick order, with why", async () => {
  const f = (await fixture());
  const ready = [issue("go", { title: "Go" }), issue("new", { title: "New", priority: 0, metadata: {} })];
  f.set("ready.json", JSON.stringify(ready));
  f.set("list.json", JSON.stringify({ issues: [
    ...ready,
    issue("blk", { title: "Blocked", priority: 2, blocked_by: [{ short_id: "go", status: "open" }, { short_id: "old", status: "closed" }] }),
    issue("later", { title: "Later", priority: 1, n: 2, scheduled_on: "2999-01-01T09:00:00Z" }),
    issue("idea", { title: "Idea", priority: 4, metadata: { someday: true } }),
    issue("plain", { title: "Plain", priority: 3, n: 3 }), // not ready, no blocker, schedule or someday: dry-run says "not ready: blocked" too
    issue("mine", { owner: "andy", priority: 0 }),
    issue("ask", { labels: ["needs-human"], priority: 0 }),
    issue("acc", { labels: ["acceptance"], priority: 0 }),
    issue("gen", { labels: ["generating"], priority: 0 }),
  ] }));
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
