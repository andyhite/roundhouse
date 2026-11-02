import { test, expect, afterEach } from "bun:test";
import { mkdtempSync, writeFileSync, mkdirSync, copyFileSync, chmodSync, readFileSync, existsSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Runs scripts/app-lock and scripts/next-issue in a scratch git repo against fake `pgrep` and `kata`
// binaries and a scratch defaults domain. Nothing touches the real app, its defaults or the real tracker.

const dir = import.meta.dir;
const roots = [], domains = [];
afterEach(() => {
  while (roots.length) rmSync(roots.pop(), { recursive: true, force: true });
  while (domains.length) Bun.spawnSync(["/usr/bin/defaults", "delete", domains.pop()]);
});

const iso = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const sh = (cwd, cmd, env = {}) => {
  const p = Bun.spawnSync(cmd, { cwd, env: { ...process.env, ...iso, ...env } });
  return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
};
const bin = (path, body) => { writeFileSync(path, `#!/bin/sh\n${body}\n`); chmodSync(path, 0o755); };

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "locks-"));
  roots.push(root);
  const repo = join(root, "repo"), fake = join(root, "fake"), fb = join(root, "bin");
  for (const d of [join(repo, "scripts"), fb, ...["claimed", "claimerr", "labels", "meta"].map((n) => join(fake, n))]) mkdirSync(d, { recursive: true });
  sh(repo, ["git", "init", "-q", "-b", "main"]);
  for (const s of ["app-lock", "next-issue"]) { copyFileSync(join(dir, s), join(repo, "scripts", s)); chmodSync(join(repo, "scripts", s), 0o755); }
  writeFileSync(join(fake, "ready.json"), "[]");
  bin(join(fb, "pgrep"), `[ "$(cat "$FAKE/running" 2>/dev/null)" = yes ]`);
  // Real `defaults` on a scratch domain (its merge-on-import and missing-domain behavior is what
  // app-lock must handle), with failures injected in front of it.
  bin(join(fb, "defaults"), `
case $1 in
export) [ -e "$FAKE/readfail" ] && { echo "boom: permission denied" >&2; exit 1; } ;;
delete) [ -e "$FAKE/deletefail" ] && { echo "locked" >&2; exit 1; } ;;
esac
exec /usr/bin/defaults "$@"`);
  bin(join(fb, "kata"), `
[ "$1" = --as ] && { role=$2; shift 2; }
case $1 in
ready) cat "$FAKE/ready.json" ;;
claim) [ -e "$FAKE/claimerr/$2" ] && { echo "kata: daemon unavailable" >&2; exit 1; }
       mkdir "$FAKE/claimed/$2" 2>/dev/null || { echo "kata: issue is already assigned to someone" >&2; exit 5; }
       echo "$role" >"$FAKE/claimed/$2/owner" ;;
label) [ "$2" = add ] && { [ -e "$FAKE/labelfail" ] && exit 1; echo "$4" >>"$FAKE/labels/$3"; }
       [ "$2" = rm ] && rm -f "$FAKE/labels/$3"; exit 0 ;;
meta) [ -e "$FAKE/metafail" ] && exit 1; mkdir -p "$FAKE/meta/$3"; echo "$5" >"$FAKE/meta/$3/$4" ;;
unassign) [ -e "$FAKE/unassignfail" ] && exit 1; rm -rf "$FAKE/claimed/$2" ;;
esac`);
  const domain = `com.andyhite.Acme.test-${process.pid}-${roots.length}-${Date.now()}`;
  domains.push(domain);
  const env = { ...iso, PATH: `${fb}:${process.env.PATH}`, FAKE: fake, ACME_LOCK_SLEEP: "0", ACME_LOCK_TRIES: "2", ACME_DEFAULTS_DOMAIN: domain };
  const defaults = (...a) => Bun.spawnSync(["/usr/bin/defaults", ...a]);
  const lock = join(repo, ".git/acme-app.lock");
  return {
    repo, fake, lock, env,
    put: (k, v) => defaults("write", domain, k, "-string", v),
    drop: () => defaults("delete", domain),
    // The domain's keys and values; {} when absent or empty.
    dom: () => {
      const r = defaults("export", domain, "-");
      return JSON.parse(Bun.spawnSync(["plutil", "-convert", "json", "-o", "-", "-"], { stdin: r.stdout }).stdout.toString());
    },
    set: (name, v = "") => { mkdirSync(join(fake, name, ".."), { recursive: true }); writeFileSync(join(fake, name), v); },
    read: (name) => readFileSync(join(fake, name), "utf8"),
    has: (name) => existsSync(join(fake, name)),
    app: (cmd, session) => sh(repo, [join(repo, "scripts/app-lock"), cmd], { ...env, ACME_SESSION: session ?? "" }),
    nextPath: join(repo, "scripts/next-issue"),
    next: (...a) => sh(repo, [join(repo, "scripts/next-issue"), ...a], env),
  };
}

const issue = (id, o = {}) => ({ short_id: id, owner: null, labels: [], priority: 1, created_at: `2026-01-0${o.n ?? 1}T00:00:00Z`, ...o });

// --- next-issue ---

test("selector: priority beats review; review wins within a priority; read-only", () => {
  const f = fixture();
  f.set("ready.json", JSON.stringify({ issues: [
    issue("rev2", { priority: 2, labels: ["needs-review"] }),
    issue("gen1", { priority: 1, n: 3 }),
    issue("rev1", { priority: 1, labels: ["needs-review"], n: 4 }),
  ] }));
  expect(f.next().out).toBe("evaluator rev1\n");
  expect(f.next("--exclude", "rev1").out).toBe("generator gen1\n");
  expect(readdirSync(join(f.fake, "claimed"))).toEqual([]);
});

test("selector skips owned and lane-labelled issues, --only included", () => {
  const f = fixture();
  f.set("ready.json", JSON.stringify([
    issue("owned", { owner: "generator", labels: ["needs-review"] }),
    issue("gen", { labels: ["generating"] }),
    issue("evl", { labels: ["needs-review", "evaluating"] }),
    issue("acc", { labels: ["acceptance"] }),
    issue("free", { n: 5 }),
  ]));
  expect(f.next().out).toBe("generator free\n");
  for (const id of ["owned", "gen", "evl"]) expect(f.next("--only", id).out).toBe("");
  expect(f.next("--only", "free").out).toBe("generator free\n");
});

test("--claim owns the issue as its role with lane label and attention ok", () => {
  const f = fixture();
  f.set("ready.json", JSON.stringify([issue("rev", { labels: ["needs-review"] })]));
  const r = f.next("--claim");
  expect(r.code).toBe(0);
  expect(r.out).toBe("evaluator rev\n");
  expect(f.read("claimed/rev/owner")).toBe("evaluator\n");
  expect(f.read("labels/rev")).toBe("evaluating\n");
  expect(f.read("meta/rev/work.attention")).toBe("ok\n");
  expect(f.read("meta/rev/work.run")).toMatch(/^[0-9A-Fa-f-]{36}\n$/);
});

test("each claim of an issue gets a fresh work.run token", () => {
  const f = fixture();
  f.set("ready.json", JSON.stringify([issue("a")]));
  expect(f.next("--claim").out).toBe("generator a\n");
  const first = f.read("meta/a/work.run");
  rmSync(join(f.fake, "claimed/a"), { recursive: true }); // released, e.g. after a crash
  expect(f.next("--claim").out).toBe("generator a\n");
  expect(f.read("meta/a/work.run")).not.toBe(first);
});

test("--claim conflict tries the next eligible issue", () => {
  const f = fixture();
  f.set("ready.json", JSON.stringify([issue("a"), issue("b", { n: 2 })]));
  mkdirSync(join(f.fake, "claimed/a"));
  const r = f.next("--claim");
  expect(r.out).toBe("generator b\n");
  expect(r.code).toBe(0);
});

test("--claim with every issue taken prints nothing", () => {
  const f = fixture();
  f.set("ready.json", JSON.stringify([issue("a")]));
  mkdirSync(join(f.fake, "claimed/a"));
  const r = f.next("--claim");
  expect(r.code).toBe(0);
  expect(r.out).toBe("");
});

test("concurrent --claim sessions: exactly one gets the issue", async () => {
  const f = fixture();
  f.set("ready.json", JSON.stringify([issue("a")]));
  const procs = Array.from({ length: 8 }, () => Bun.spawn([f.nextPath, "--claim"], { cwd: f.repo, env: { ...process.env, ...f.env }, stdout: "pipe", stderr: "pipe" }));
  const outs = await Promise.all(procs.map(async (p) => ({ code: await p.exited, out: await new Response(p.stdout).text() })));
  expect(outs.every((o) => o.code === 0)).toBe(true);
  expect(outs.filter((o) => o.out === "generator a\n").length).toBe(1);
  expect(outs.filter((o) => o.out === "").length).toBe(7);
});

test("--claim reports non-conflict kata errors instead of skipping", () => {
  const f = fixture();
  f.set("ready.json", JSON.stringify([issue("a"), issue("b", { n: 2 })]));
  f.set("claimerr/a");
  const r = f.next("--claim");
  expect(r.code).toBe(1);
  expect(r.err).toContain("daemon unavailable");
  expect(f.has("claimed/b")).toBe(false);
});

test("--claim setup failure releases the claim and the lane label", () => {
  const f = fixture();
  f.set("ready.json", JSON.stringify([issue("a")]));
  f.set("metafail");
  const r = f.next("--claim");
  expect(r.code).toBe(1);
  expect(r.out).toBe("");
  expect(f.has("claimed/a")).toBe(false);
  expect(f.has("labels/a")).toBe(false);
});

test("--claim setup failure that can't release says how to recover", () => {
  const f = fixture();
  f.set("ready.json", JSON.stringify([issue("a")]));
  f.set("labelfail");
  f.set("unassignfail");
  const r = f.next("--claim");
  expect(r.code).toBe(1);
  expect(r.err).toContain("unassign a --expect-owner generator");
  expect(f.has("claimed/a")).toBe(true);
});

// --- app-lock ---

test("a session id is required and 'manual' is refused", () => {
  const f = fixture();
  expect(f.app("acquire", "").code).toBe(2);
  expect(f.app("acquire", "manual").code).toBe(2);
  expect(existsSync(f.lock)).toBe(false);
});

test("acquire records the baseline; release restores it and frees the lock", () => {
  const f = fixture();
  f.put("v", "orig");
  expect(f.app("acquire", "s1").code).toBe(0);
  expect(f.app("holder").out).toBe("s1\n");
  expect(f.app("acquire", "s1").code).toBe(0); // idempotent
  f.put("v", "changed by walk");
  expect(f.app("release", "s1").code).toBe(0);
  expect(f.dom()).toEqual({ v: "orig" });
  expect(existsSync(f.lock)).toBe(false);
});

test("release removes keys the walk added (defaults import alone would merge them)", () => {
  const f = fixture();
  f.put("v", "orig");
  f.app("acquire", "s1");
  f.put("modelsFolder", "/tmp/acme-models");
  f.put("setupFinished", "1");
  expect(f.app("release", "s1").code).toBe(0);
  expect(f.dom()).toEqual({ v: "orig" });
  expect(existsSync(f.lock)).toBe(false);
});

test("absent baseline is restored by deleting the domain", () => {
  const f = fixture();
  expect(f.app("acquire", "s1").code).toBe(0);
  f.put("modelsFolder", "walk wrote this");
  expect(f.app("release", "s1").code).toBe(0);
  expect(f.dom()).toEqual({});
  expect(existsSync(f.lock)).toBe(false);
});

test("a domain deleted during the walk equals an absent baseline", () => {
  const f = fixture();
  f.app("acquire", "s1");
  f.put("v", "x");
  f.drop(); // reads back as {} with rc 0, not as missing
  expect(f.app("recover", "s1").code).toBe(0);
});

test("a defaults read error fails acquire and frees the lock", () => {
  const f = fixture();
  f.set("readfail");
  const r = f.app("acquire", "s1");
  expect(r.code).toBe(1);
  expect(r.err).toContain("permission denied");
  expect(existsSync(f.lock)).toBe(false);
});

test("acquire refuses while the app runs and leaves nothing behind", () => {
  const f = fixture();
  f.set("running", "yes");
  expect(f.app("acquire", "s1").code).toBe(3);
  expect(existsSync(f.lock)).toBe(false);
});

test("another session is told who holds it and how to recover; it cannot release", () => {
  const f = fixture();
  expect(f.app("acquire", "s1").code).toBe(0);
  const r = f.app("acquire", "s2");
  expect(r.code).toBe(1);
  expect(r.err).toContain("s1");
  expect(r.err).toContain("recover");
  expect(f.app("release", "s2").code).toBe(1);
  expect(f.app("holder").out).toBe("s1\n");
});

test("release with the app running keeps the lock and leaves the defaults alone", () => {
  const f = fixture();
  f.put("v", "orig");
  f.app("acquire", "s1");
  f.put("v", "walk");
  f.set("running", "yes");
  expect(f.app("release", "s1").code).toBe(1);
  expect(existsSync(f.lock)).toBe(true);
  expect(f.dom()).toEqual({ v: "walk" });
  f.set("running", "no");
  expect(f.app("release", "s1").code).toBe(0);
  expect(f.dom()).toEqual({ v: "orig" });
});

test("recover frees the lock only when the defaults already equal the baseline", () => {
  const f = fixture();
  f.put("v", "orig");
  f.app("acquire", "s1");
  expect(f.app("recover", "s1").code).toBe(0);
  expect(existsSync(f.lock)).toBe(false);
});

test("recover never overwrites changed defaults: it holds for the owner's release", () => {
  const f = fixture();
  f.put("v", "orig");
  f.app("acquire", "s1");
  f.put("v", "changed outside");
  const r = f.app("recover", "s1");
  expect(r.code).toBe(1);
  expect(existsSync(f.lock)).toBe(true);
  expect(f.dom()).toEqual({ v: "changed outside" });
  expect(f.app("release", "s1").code).toBe(0);
  expect(f.dom()).toEqual({ v: "orig" });
});

test("recover with the app running or an unreadable domain keeps the lock", () => {
  const f = fixture();
  f.app("acquire", "s1");
  f.set("running", "yes");
  expect(f.app("recover", "s1").code).toBe(1);
  f.set("running", "no");
  f.set("readfail");
  expect(f.app("recover", "s1").code).toBe(1);
  expect(existsSync(f.lock)).toBe(true);
});

test("a restore that doesn't take (or that can't be verified) keeps the lock", () => {
  const f = fixture();
  f.app("acquire", "s1");
  f.put("v", "walk");
  f.set("deletefail");
  expect(f.app("release", "s1").code).toBe(1);
  expect(existsSync(f.lock)).toBe(true);
  rmSync(join(f.fake, "deletefail"));
  f.set("readfail");
  expect(f.app("release", "s1").code).toBe(1);
  expect(existsSync(f.lock)).toBe(true);
  rmSync(join(f.fake, "readfail"));
  expect(f.app("release", "s1").code).toBe(0);
  expect(f.dom()).toEqual({});
});

test("release after a manual restore frees the lock; later edits are not hidden by an old marker", () => {
  const f = fixture();
  f.put("v", "orig");
  f.app("acquire", "s1");
  f.put("v", "orig"); // agent already put it back
  expect(f.app("release", "s1").code).toBe(0);
  expect(existsSync(f.lock)).toBe(false);
  // new walk, defaults edited after a failed release: the failed one must not have left a "done" marker
  f.app("acquire", "s2");
  f.put("v", "walk");
  f.set("running", "yes");
  f.app("release", "s2");
  f.set("running", "no");
  expect(f.app("recover", "s2").code).toBe(1);
  expect(f.dom()).toEqual({ v: "walk" });
});

test("recover with no lock succeeds; a lock owned by another session is untouched", () => {
  const f = fixture();
  expect(f.app("recover", "s1").code).toBe(0);
  f.app("acquire", "s1");
  expect(f.app("recover", "s2").code).toBe(1);
  expect(existsSync(f.lock)).toBe(true);
});

test("a lock still starting is never released, reaped or taken, however old", () => {
  const f = fixture();
  mkdirSync(f.lock);
  writeFileSync(join(f.lock, "holder"), "s1\n");
  expect(f.app("release", "s2").code).toBe(1);
  expect(f.app("recover", "s1").code).toBe(1);
  const r = f.app("acquire", "s2");
  expect(r.code).toBe(1);
  expect(r.err).toContain("s1");
  expect(readFileSync(join(f.lock, "holder"), "utf8")).toBe("s1\n");
});

test("concurrent acquirers: exactly one wins and the loser doesn't disturb the lock", async () => {
  const f = fixture();
  const run = (s) => Bun.spawn([join(f.repo, "scripts/app-lock"), "acquire"], { cwd: f.repo, env: { ...process.env, ...f.env, ACME_SESSION: s }, stdout: "pipe", stderr: "pipe" });
  const codes = await Promise.all(["a", "b", "c", "d"].map((s) => run(s).exited));
  expect(codes.filter((c) => c === 0).length).toBe(1);
  const h = f.app("holder").out.trim();
  expect(["a", "b", "c", "d"]).toContain(h);
  expect(existsSync(join(f.lock, "ready"))).toBe(true);
});
