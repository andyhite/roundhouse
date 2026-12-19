// roundhouse project: the Add project picker's candidates, typed paths and Set up, against temp repos, a
// temp HOME and TMPDIR, and the fake kata (fakeKata in test/support/fake-loop-kata.js), all in-process on test/support/repo-world.js; only the usage
// refusals run bin/roundhouse, which they reach before any command.
import { expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { main, tempFolders } from "../../../src/projects/project.ts";
import { REGISTRY_FILE } from "../../../src/projects/registry.ts";
import { stateDir } from "../../../src/runtime/platform.ts";
import { answer, repoWorld, TOOL_DIR } from "../../support/repo-world.js";
import { identify } from "../../support/identity.js";
import { concurrent as test, exitOf } from "../../support/loop-fixture.js";

function fixture() {
	// /var/tmp, not /tmp: `projects candidates` hides anything under /tmp (and TMPDIR, w.tmp) as a temp folder.
	const w = repoWorld({ prefix: "roundhouse-project-", root: "/var/tmp" });
	const code = join(w.base, "code");
	mkdirSync(code);
	// project({ VAR: … }, ...args) runs with those env overrides.
	const project = async (...args) => {
		const env = typeof args[0] === "object" ? args.shift() : {};
		const p = await w.main(main, ["projects", ...args], { cwd: w.base, env });
		return { code: p.code, json: JSON.parse(p.out || "null") };
	};
	return { w, home: w.home, temp: w.tmp, code, repo: (dir) => w.repo(dir), project };
}

test("candidates: each kata project's main checkouts, not its worktrees, missing or temp folders; then running loops; listed ones left out", async () => {
	const { home, code, temp, repo, project } = fixture();
	const A = repo(join(code, "alpha")), alpha = A.dir, beta = repo(join(code, "beta")).dir, gamma = repo(join(code, "gamma")).dir;
	A.worktree(join(alpha, ".worktrees/x"), "x");
	const scratch = repo(join(temp, "scratch")).dir; // a temp checkout that still exists
	const running = repo(join(code, "runner")).dir;
	writeFileSync(join(home, "fake-kata-projects.json"), JSON.stringify({
		alpha: [alpha, join(alpha, ".worktrees/x"), join(temp, "deleted-run/repo"), scratch, join(alpha, "sub-folder-gone")],
		beta: [beta],
		gamma: [gamma],
	}));
	let r = await project("candidates", "--listed", gamma, running, join(alpha, ".worktrees/x"));
	expect(r.code).toBe(0);
	expect(r.json.error).toBe(null);
	expect(r.json.items).toEqual([
		{ path: alpha, name: "alpha", group: "kata projects", detail: `alpha · ${alpha}` },
		{ path: beta, name: "beta", group: "kata projects", detail: `beta · ${beta}` },
		{ path: running, name: "runner", group: "Loops running", detail: running },
	]);
	// kata failing still offers the running loops, and says why kata's are missing
	writeFileSync(join(home, "fake-kata-projects.json"), "{");
	r = await project("candidates", running);
	expect(r.json.items.map((i) => i.path)).toEqual([running]);
	expect(r.json.error).toContain("JSON");
});

test("candidates skip the OS's temp folder: TMPDIR and /tmp on macOS and Linux, TEMP (else TMP) on Windows", async () => {
	expect(tempFolders({ TMPDIR: "/t" }, "darwin")).toEqual(["/t", "/tmp"]);
	expect(tempFolders({ TEMP: "C:\\Users\\me\\AppData\\Local\\Temp", TMP: "C:\\other", TMPDIR: "/t" }, "win32")).toEqual(["C:\\Users\\me\\AppData\\Local\\Temp"]);
	expect(tempFolders({ TMP: "C:\\other", TMPDIR: "/t" }, "win32")).toEqual(["C:\\other"]);
	const { home, code, temp, repo, w } = fixture();
	const alpha = repo(join(code, "alpha")).dir, scratch = repo(join(temp, "scratch")).dir;
	writeFileSync(join(home, "fake-kata-projects.json"), JSON.stringify({ alpha: [alpha, scratch] }));
	// told it runs on Windows: TEMP is the temp folder, TMPDIR means nothing
	const on = async (platform, env) => (await w.main(main, ["projects", "candidates"], { cwd: w.base, env, platform })).out;
	expect(JSON.parse(await on("win32", { TEMP: temp, TMPDIR: code })).items.map((i) => i.path)).toEqual([alpha]);
	expect(JSON.parse(await on("win32", { TEMP: code })).items.map((i) => i.path)).toEqual([scratch]);
	expect(JSON.parse(await on("linux", { TMPDIR: temp, TEMP: code })).items.map((i) => i.path)).toEqual([alpha]);
});

test("candidates: a project whose kata projects show fails is named in error; the others are still offered", async () => {
	const { w, home, code, repo, project } = fixture();
	const alpha = repo(join(code, "alpha")).dir;
	writeFileSync(join(home, "fake-kata-projects.json"), JSON.stringify({ alpha: [alpha], broken: [], gone: [] }));
	w.override((cmd) => cmd.join(" ") === "kata projects show broken --json" ? answer(1, "", "kata: project broken unavailable")
		: cmd.join(" ") === "kata projects show gone --json" ? answer(124, "", "kata projects show timed out after 5000ms", { timedOut: true }) : undefined);
	const r = await project("candidates");
	expect(r.code).toBe(0);
	expect(r.json.items.map((i) => i.path)).toEqual([alpha]);
	expect(r.json.error).toBe("kata projects show broken failed: kata: project broken unavailable; kata projects show gone failed: kata projects show timed out after 5000ms");
});

test("candidates: a project kata knows only by its remote is the main checkout beside a known folder with that remote", async () => {
	const { home, code, repo, project } = fixture();
	const near = join(code, "near"), M = repo(join(code, "moved")), P = repo(join(code, "plotroom")), O = repo(join(code, "other"));
	const moved = M.dir, plotroom = P.dir;
	M.remote("origin", "git@github.com:o/Moved.git");
	P.remote("upstream", "https://github.com/o/plotroom");
	O.remote("origin", "https://github.com/o/unrelated.git");
	P.worktree(join(code, "plotroom-wt"), "wt"); // beside it too, but a worktree
	writeFileSync(join(home, "fake-kata-projects.json"), JSON.stringify({
		moved: [near, "github.com/o/moved"], // its old folder is gone; its parent is still where to look
		plotroom: ["github.com/o/plotroom"],
		nowhere: ["github.com/o/nowhere"],
	}));
	const r = await project("candidates");
	expect(r.json.error).toBe(null);
	expect(r.json.items).toEqual([
		{ path: moved, name: "moved", group: "kata projects", detail: `moved · ${moved}` },
		{ path: plotroom, name: "plotroom", group: "kata projects", detail: `plotroom · ${plotroom}` },
	]);
});

test("prepare: a typed path, ~ or a worktree names its repo's main checkout; anything else says why", async () => {
	const { w, repo, project } = fixture();
	const D = repo(join(w.home, "delta")), delta = D.dir;
	D.worktree(join(delta, ".worktrees/y"), "y");
	mkdirSync(join(delta, "src"));
	for (const typed of [delta, " ~/delta ", join(delta, "src"), join(delta, ".worktrees/y")]) expect(await project("prepare", typed)).toMatchObject({ code: 0, json: { path: delta, name: "delta", warning: null } });
	mkdirSync(join(w.base, "plain"));
	const no = async (typed, why) => { const r = await project("prepare", typed); expect(r.code).toBe(1); expect(r.json.error).toContain(why); };
	await no(join(w.base, "plain"), "isn't in a git repository");
	await no(join(w.base, "nowhere"), "doesn't exist");
	await no("delta", "full path");
});

test("prepare: binds a repo with no .kata.toml to its folder's name in its main checkout, creates a missing project .kata.toml names, keeps a known one", async () => {
	const { home, code, repo, project } = fixture();
	writeFileSync(join(home, "fake-kata-strict"), "");
	const projects = () => JSON.parse(readFileSync(join(home, "fake-kata-projects.json"), "utf8"));
	const R = repo(join(code, "Rho")), rho = R.dir;
	R.worktree(join(rho, ".worktrees/y"), "y");
	expect(await project("prepare", join(rho, ".worktrees/y"))).toEqual({ code: 0, json: { path: rho, name: "Rho", kata: "bound kata project rho: commit .kata.toml and .gitignore", warning: null } });
	expect(Bun.TOML.parse(readFileSync(join(rho, ".kata.toml"), "utf8")).project.name).toBe("rho");
	expect(existsSync(join(rho, ".worktrees/y/.kata.toml"))).toBe(false);
	expect(projects().rho).toEqual([rho]);
	// added again: bound, and kata has it, so nothing to do
	expect(await project("prepare", rho)).toEqual({ code: 0, json: { path: rho, name: "Rho", kata: null, warning: null } });

	const clone = repo(join(code, "clone")).dir;
	writeFileSync(join(clone, ".kata.toml"), '[project]\nname = "upstream"\n');
	expect(await project("prepare", clone)).toEqual({ code: 0, json: { path: clone, name: "clone", kata: "created kata project upstream", warning: null } });
	expect(projects().upstream).toEqual([]);
	expect(Bun.TOML.parse(readFileSync(join(clone, ".kata.toml"), "utf8")).project.name).toBe("upstream"); // its binding kept
	expect(existsSync(join(clone, ".roundhouse/config.json"))).toBe(false); // kata only: the check is Set up's
});

test("prepare: a name another checkout uses, or kata init failing, still adds the repo, with a warning and nothing written", async () => {
	const { home, code, repo, project } = fixture();
	writeFileSync(join(home, "fake-kata-projects.json"), JSON.stringify({ api: ["/elsewhere/api"] }));
	const api = repo(join(code, "api")).dir;
	let r = await project("prepare", api);
	expect(r).toMatchObject({ code: 0, json: { path: api, name: "api", kata: null } });
	expect(r.json.warning).toBe("kata already has a project named api, used by /elsewhere/api. Sharing a name shares one issue queue. Set up asks for another name.");
	expect(existsSync(join(api, ".kata.toml"))).toBe(false);

	const zeta = repo(join(code, "zeta")).dir;
	writeFileSync(join(home, "fail-kata-init"), "");
	r = await project("prepare", zeta);
	expect(r).toMatchObject({ code: 0, json: { path: zeta, name: "zeta", kata: null, warning: "kata init failed: kata: init refused: no daemon" } });
	expect(existsSync(join(zeta, ".kata.toml"))).toBe(false);
});

test("prepare: a checkout still in the old layout is added with a warning naming roundhouse upgrade", async () => {
	const { code, repo, project } = fixture();
	const old = repo(join(code, "old")).dir;
	writeFileSync(join(old, ".kata.toml"), `[project]\nname = "old"\n`);
	writeFileSync(join(old, ".roundhouse.json"), JSON.stringify({ check: "true" }));
	const r = await project("prepare", old);
	expect(r.code).toBe(0);
	expect(r.json.warning).toContain("roundhouse upgrade");
	expect(r.json.warning).toContain(".roundhouse.json");
});

test("check-move: a loop alive in the project's state dir refuses the move, as one in the old store does", async () => {
	const { w, home, code, repo, project } = fixture();
	writeFileSync(join(home, "fake-kata-projects.json"), JSON.stringify({ rho: [] }));
	const old = repo(join(code, "old")).dir, dest = repo(join(home, "dest")).dir;
	for (const d of [old, dest]) writeFileSync(join(d, ".kata.toml"), `[project]\nname = "rho"\n`);
	const state = identify(old, w.env);
	mkdirSync(join(state, "loop.lock"));
	writeFileSync(join(state, "loop.lock/owner.json"), JSON.stringify({ protocol: 2, pid: process.pid }));
	const r = await project("check-move", old, dest);
	expect([r.code, r.json.field, r.json.error]).toEqual([1, "path", expect.stringContaining("stop its loop")]);
	rmSync(join(state, "loop.lock"), { recursive: true });
	expect((await project("check-move", old, dest)).code).toBe(0);
});

test("setup: runs roundhouse init with the check in the checkout and lists the files it wrote; init's failure is the error", async () => {
	const { home, code, repo, project } = fixture();
	const eps = repo(join(code, "epsilon")).dir;
	let r = await project("setup", eps, "--check", "bun test");
	expect(r.code).toBe(0);
	expect(r.json.ok).toBe(true);
	expect(r.json.wrote).toEqual([".kata.toml", ".roundhouse/.gitignore", ".roundhouse/config.json"]);
	expect(r.json.output).toContain("wrote .roundhouse/config.json (check: bun test)");
	expect(r.json.notes).toEqual(["budget: $10 per issue, $50 per run (change it in .roundhouse/config.json or the block's settings)", "push: off (this repo has no remote)"]);
	expect(r.json.error).toBe(null);
	expect(r.json.warnings).toEqual([]); // a clean setup: nothing wrong
	expect(r.json.next).toEqual([expect.stringMatching(/^Commit \.kata\.toml/), expect.stringMatching(/^Make sure AGENTS\.md/), expect.stringMatching(/^File work as kata issues/), expect.stringContaining(`roundhouse projects add ${eps}, then roundhouse start`)]);
	expect(r.json.output).toContain(`4. Start the loop: roundhouse projects add `); // the printed report is the same steps, numbered

	const zeta = repo(join(code, "zeta")).dir;
	writeFileSync(join(home, "fail-kata-init"), "");
	r = await project("setup", zeta, "--check", "make check");
	expect(r.code).toBe(1);
	expect(r.json.ok).toBe(false);
	expect(r.json.error).toContain("kata init failed: kata: init refused: no daemon");
	expect(r.json.field).toBe(null); // not the name's fault: the block shows it in the section
	expect(r.json.wrote).toEqual([]);
	expect(existsSync(join(zeta, ".roundhouse/config.json"))).toBe(false);
});

test("setup: --project names the kata project; init's refusal of a name another checkout uses comes back with field project", async () => {
	const { home, code, repo, project } = fixture();
	writeFileSync(join(home, "fake-kata-projects.json"), JSON.stringify({ api: ["/elsewhere/api"] }));
	const api = repo(join(code, "api")).dir;
	let r = await project("setup", api, "--check", "true");
	expect(r.code).toBe(1);
	expect(r.json).toMatchObject({ ok: false, field: "project", wrote: [] });
	expect(r.json.error).toStartWith("kata already has a project named api, used by /elsewhere/api. Sharing a name shares one issue queue.");
	r = await project("setup", api, "--check", "true", "--project", "api-two");
	expect(r.json).toMatchObject({ ok: true, field: null, error: null, wrote: [".kata.toml", ".roundhouse/.gitignore", ".roundhouse/config.json"] });
	expect(Bun.TOML.parse(readFileSync(join(api, ".kata.toml"), "utf8")).project.name).toBe("api-two");
});

test("setup: with omp off PATH the answer lists a warning naming omp, apart from the next steps; a failed init lists neither", async () => {
	const { w, home, code, repo, project } = fixture();
	rmSync(join(w.bin, "omp"));
	const mu = repo(join(code, "mu")).dir;
	let r = await project("setup", mu, "--check", "bun test");
	expect(r.code).toBe(0);
	expect(r.json.warnings).toEqual(["Install omp, or put it on PATH."]);
	expect(r.json.next).toHaveLength(4);
	expect(r.json.output).toContain("1. Install omp, or put it on PATH.\n2. Commit .kata.toml");

	const nu = repo(join(code, "nu")).dir;
	writeFileSync(join(home, "fail-kata-init"), "");
	r = await project("setup", nu, "--check", "bun test");
	expect([r.json.warnings, r.json.next]).toEqual([[], []]);
});

test("setup: lists a tracked .gitignore init changes by its exact path, already dirty or not; an untouched dirty file isn't listed", async () => {
	const { home, code, repo, project } = fixture();
	writeFileSync(join(home, "kata-init-gitignore"), "");
	const E = repo(join(code, "eta")), eta = E.dir;
	writeFileSync(join(eta, ".gitignore"), "node_modules/\n");
	E.commit();
	expect((await project("setup", eta, "--check", "bun test")).json.wrote).toEqual([".gitignore", ".kata.toml", ".roundhouse/.gitignore", ".roundhouse/config.json"]);

	const T = repo(join(code, "theta")), theta = T.dir;
	writeFileSync(join(theta, ".gitignore"), "node_modules/\n");
	writeFileSync(join(theta, "notes.md"), "a\n");
	T.commit();
	writeFileSync(join(theta, ".gitignore"), "node_modules/\ndist/\n"); // uncommitted edits before Set up
	writeFileSync(join(theta, "notes.md"), "b\n");
	expect((await project("setup", theta, "--check", "bun test")).json.wrote).toEqual([".gitignore", ".kata.toml", ".roundhouse/.gitignore", ".roundhouse/config.json"]);
});

test("setup: the git status deadline stretches with ROUNDHOUSE_DEADLINE_SCALE, so a slow git isn't read as no checkout", async () => {
	const { w, code, repo, project } = fixture();
	const iota = repo(join(code, "iota")).dir;
	// git status takes 1 s here: past the 10 s deadline scaled by 0.02 (200 ms), well within it unscaled or stretched.
	w.override((cmd, opts) => cmd[1] === "status" && opts.timeout < 1000 ? answer(124, "", "git status timed out", { timedOut: true }) : undefined);
	let r = await project({ ROUNDHOUSE_DEADLINE_SCALE: "0.02" }, "setup", iota, "--check", "bun test");
	expect(r.json.error).toBe(`${iota} isn't a git checkout.`);
	r = await project({ ROUNDHOUSE_DEADLINE_SCALE: "3" }, "setup", iota, "--check", "bun test");
	expect(r.json).toMatchObject({ ok: true, error: null, wrote: [".kata.toml", ".roundhouse/.gitignore", ".roundhouse/config.json"] });
});

test("setup --expect: a listed project's checkout that moved, was replaced, removed or isn't that folder is refused before any write; its own checkout sets up", async () => {
	const { w, home, code, repo, project } = fixture();
	const UA = "aaaaaaaa-0000-4000-8000-00000000000a", UB = "bbbbbbbb-0000-4000-8000-00000000000b";
	const list = (...ids) => { mkdirSync(stateDir(w.env), { recursive: true }); writeFileSync(join(stateDir(w.env), REGISTRY_FILE), JSON.stringify({ version: 1, revision: 1, projects: ids.map((id) => ({ id, name: null, slots: null, host: null, added: "x" })), intents: {}, imports: [] })); };
	// A moved to a-moved; its record (the registry's location) names where it was until something rewrites it
	const old = repo(join(code, "a")).dir, moved = repo(join(code, "a-moved")).dir;
	const record = (dir) => writeFileSync(join(identify(moved, w.env, UA), "project.json"), JSON.stringify({ id: UA, checkout: existsSync(dir) ? realpathSync(dir) : dir }));
	record(old);
	list(UA);
	writeFileSync(join(home, "fake-kata-projects.json"), JSON.stringify({ zeta: ["/elsewhere/zeta"] }));
	const snap = () => [readdirSync(old).sort(), existsSync(join(old, ".roundhouse")) && readdirSync(join(old, ".roundhouse")).sort(), readFileSync(join(home, "fake-kata-projects.json"), "utf8")];
	const refused = async (dir, why) => {
		const before = snap(), calls = w.calls.length;
		const r = await project("setup", dir, "--check", "true", "--expect", UA);
		expect([r.code, r.json]).toEqual([1, { ok: false, wrote: [], output: "", error: expect.stringContaining(why), field: null }]);
		expect(r.json.error).toEndWith("Nothing was written.");
		expect(w.calls.slice(calls).filter((c) => c.cmd[0] !== "git" || c.cmd[1] !== "rev-parse")).toEqual([]); // no kata, no git status, no init
		expect(snap()).toEqual(before);
	};
	// B, a plain checkout, now sits at A's old path; then B with an identity of its own
	await refused(old, "no longer holds this project's identity");
	identify(old, w.env, UB);
	await refused(old, "no longer holds this project's identity");
	// the record follows A to where it is now, but the form still names the old folder
	record(moved);
	await refused(old, `project ${UA} is at ${realpathSync(moved)} now, not ${old}.`);
	// A's folder gone, or A removed from the list
	record(join(code, "gone"));
	await refused(moved, "doesn't exist");
	record(moved);
	list(UB);
	await refused(moved, `project ${UA} isn't listed any more.`);
	// listed again, at its own checkout: a fresh setup still works
	list(UA);
	const r = await project("setup", moved, "--check", "true", "--project", "alpha", "--expect", UA);
	expect(r.json).toMatchObject({ ok: true, error: null, wrote: [".kata.toml", ".roundhouse/config.json"] });
	expect(existsSync(join(old, ".kata.toml"))).toBe(false);
});

test("setup --expect: a checkout swapped, or the project unlisted, while setup reads git status is refused under init's lock with nothing written", async () => {
	const { w, home, code, repo, project } = fixture();
	const UA = "aaaaaaaa-0000-4000-8000-00000000000a", UB = "bbbbbbbb-0000-4000-8000-00000000000b";
	const list = (...ids) => { mkdirSync(stateDir(w.env), { recursive: true }); writeFileSync(join(stateDir(w.env), REGISTRY_FILE), JSON.stringify({ version: 1, revision: 1, projects: ids.map((id) => ({ id, name: null, slots: null, host: null, added: "x" })), intents: {}, imports: [] })); };
	writeFileSync(join(home, "fake-kata-projects.json"), JSON.stringify({ zeta: ["/elsewhere/zeta"] }));
	const kataBefore = readFileSync(join(home, "fake-kata-projects.json"), "utf8");
	// during: what happens to the checkout at dir while setup's first git status runs (after the preflight passed); what
	// it leaves at dir must be all that's there after the refusal
	const tree = (d) => readdirSync(d, { recursive: true }).sort().map((f) => [f, existsSync(join(d, f, ".")) ? null : readFileSync(join(d, f), "utf8")]);
	const swapped = async (name, during, why) => {
		const dir = repo(join(code, name)).dir;
		identify(dir, w.env, UA);
		list(UA);
		let left = null;
		w.override((cmd, opts) => { if (!left && cmd[1] === "status" && opts.cwd === dir) { during(dir); left = tree(dir); } return undefined; });
		const r = await project("setup", dir, "--check", "true", "--project", name, "--expect", UA);
		expect(left).not.toBe(null);
		expect([r.code, r.json.ok, r.json.field]).toEqual([1, false, null]);
		expect(r.json.error).toContain(why);
		expect(r.json.error).toEndWith("Nothing changed.");
		expect(r.json.wrote).toEqual([]);
		expect(tree(dir)).toEqual(left); // no config, binding or identity
		expect(readFileSync(join(home, "fake-kata-projects.json"), "utf8")).toBe(kataBefore); // kata bound nothing
		expect(existsSync(join(home, ".omp"))).toBe(false); // no prompt links
	};
	// B, a plain checkout, replaces A at its path
	await swapped("plain", (d) => { rmSync(d, { recursive: true }); mkdirSync(join(d, ".git"), { recursive: true }); }, `isn't project ${UA}'s checkout any more`);
	// B with an identity of its own
	await swapped("other", (d) => { rmSync(d, { recursive: true }); mkdirSync(join(d, ".git"), { recursive: true }); identify(d, w.env, UB); }, `(it holds ${UB})`);
	// A stays, but it is removed from the list meanwhile
	await swapped("unlisted", () => list(UB), `project ${UA} isn't listed any more.`);
});

test("check-move: a checkout bound to the same kata project, by alias (~, symlink, trailing slash) or itself, answers its main checkout", async () => {
	const { w, home, code, repo, project } = fixture();
	writeFileSync(join(home, "fake-kata-strict"), "");
	const bind = (dir, name = "rho") => writeFileSync(join(dir, ".kata.toml"), `[project]\nname = "${name}"\n`);
	writeFileSync(join(home, "fake-kata-projects.json"), JSON.stringify({ rho: [] }));
	const old = repo(join(code, "old")).dir, fresh = repo(join(home, "fresh")).dir;
	bind(old); bind(fresh);
	symlinkSync(fresh, join(w.base, "link"));
	const ok = { code: 0, json: { path: fresh, name: "fresh", kata: "rho", same: false } };
	for (const typed of [fresh, `${fresh}/`, " ~/fresh ", join(w.base, "link"), join(w.base, "link/")]) expect(await project("check-move", old, typed, "--listed", old)).toEqual(ok);
	expect(await project("check-move", old, `${old}/`, "--listed", old)).toEqual({ code: 0, json: { path: old, name: "old", kata: "rho", same: true } });
	// the old checkout gone, or not bound, doesn't stop a move
	expect(await project("check-move", join(code, "gone"), fresh)).toEqual(ok);
});

test("check-move: each refusal names the path field and writes nothing in either checkout", async () => {
	const { w, home, code, repo, project } = fixture();
	writeFileSync(join(home, "fake-kata-strict"), "");
	writeFileSync(join(home, "fake-kata-projects.json"), JSON.stringify({ rho: [], sigma: [] }));
	const bind = (dir, name) => writeFileSync(join(dir, ".kata.toml"), `[project]\nname = "${name}"\n`);
	const old = repo(join(code, "old")).dir, dest = repo(join(home, "dest")).dir, other = repo(join(home, "other")).dir, bare = repo(join(home, "bare")).dir;
	bind(old, "rho"); bind(dest, "rho"); bind(other, "sigma");
	mkdirSync(join(w.base, "plain"));
	const snap = () => [old, dest, other, bare].map((d) => readdirSync(d).sort().concat(existsSync(join(d, ".kata.toml")) ? readFileSync(join(d, ".kata.toml"), "utf8") : "")).concat(readFileSync(join(home, "fake-kata-projects.json"), "utf8"));
	const before = snap();
	const no = async (why, ...args) => { const r = await project("check-move", old, ...args); expect([why, r.code, r.json.field, r.json.error]).toEqual([why, 1, "path", expect.stringContaining(why)]); };
	await no("full path", "");
	await no("full path", "dest");
	await no("doesn't exist", join(w.base, "nowhere"));
	await no("isn't in a git repository", join(w.base, "plain"));
	await no("already in the list", dest, "--listed", old, "--listed", `${dest}/`);
	await no("no .kata.toml", bare);
	await no("bound to kata project sigma, not rho", other);
	writeFileSync(join(home, "fake-kata-projects.json"), JSON.stringify({ sigma: [] }));
	await no("kata doesn't know project rho", dest);
	writeFileSync(join(home, "fake-kata-projects.json"), JSON.stringify({ rho: [], sigma: [] }));

	// a loop (its owner lock alive) or a live session at the old checkout, or a loop at the new one
	const lock = (dir) => { mkdirSync(join(dir, ".git/roundhouse/loop.lock"), { recursive: true }); writeFileSync(join(dir, ".git/roundhouse/loop.lock/owner.json"), JSON.stringify({ protocol: 2, pid: process.pid })); };
	const unlock = (dir) => rmSync(join(dir, ".git/roundhouse"), { recursive: true, force: true });
	lock(dest); await no("A loop is running", dest); unlock(dest);
	lock(old); await no("stop its loop", dest); unlock(old);
	mkdirSync(join(old, ".git/roundhouse/runs"), { recursive: true });
	const run = (state) => writeFileSync(join(old, `.git/roundhouse/runs/${state}.json`), JSON.stringify({ runId: state, id: "x-1", state }));
	run("running"); await no("stop its loop", dest); unlock(old);
	mkdirSync(join(old, ".git/roundhouse/runs"), { recursive: true });
	run("recovery"); await no("recovering or blocked sessions", dest); unlock(old);
	mkdirSync(join(old, ".git/roundhouse/runs"), { recursive: true });
	run("blocked"); await no("recovering or blocked sessions", dest); unlock(old); // its outcome is unknown: it isn't inert
	// with no loop alive: a record it can't read, or a saved Run (a paused one, one handed to a stopped loop, an epic
	// Run's member, one it can't read), at either end
	const put = (dir, rel, text) => { mkdirSync(dirname(join(dir, ".git/roundhouse", rel)), { recursive: true }); writeFileSync(join(dir, ".git/roundhouse", rel), text); };
	const scope = JSON.stringify({ id: "s1", kind: "issue", issue: "ab12", models: {}, plan: {}, at: "2026-01-01T00:00:00Z" });
	for (const [rel, text] of [["runs/torn.json", "{"], ["scopes/ab12.json", scope], ["scopes/cd34.json", JSON.stringify({ id: "s1", kind: "member", issue: "cd34", of: "ab12" })], ["scopes/ef56.json", "{"]]) {
		put(old, rel, text); await no("stop its loop and finish or clear them", dest); unlock(old);
		put(dest, rel, text); await no(`A loop is running at ${dest}, or it has live, recovering or blocked sessions, unreadable session records or saved Runs`, dest); unlock(dest);
	}
	put(old, "scopes/ab12.json", scope); put(old, "scopes/s1.control.1", JSON.stringify({ revision: 1, paused: true }));
	await no("saved Runs", dest); unlock(old);
	put(dest, "runs/r.json", JSON.stringify({ runId: "r", id: "x-1", state: "running" }));
	await no("live, recovering or blocked sessions", dest); unlock(dest);
	expect((await project("check-move", old, dest)).code).toBe(0); // all of it gone: the move is allowed again
	expect(snap()).toEqual(before);
});

// process: through bin/roundhouse, as the plugin calls it. Each refusal comes before any command runs.
test("usage: setup without a check or with a blank one, a --project without a name, and an unknown subcommand, exit 2 with the usage", async () => {
	const { w, code } = fixture();
	const cli = async (...args) => {
		const p = Bun.spawn([process.execPath, join(TOOL_DIR, "bin/roundhouse"), "projects", ...args], { cwd: w.base, env: { HOME: w.home, PATH: w.bin }, stdout: "pipe", stderr: "pipe" });
		const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
		return { code: await exitOf(p), out, err };
	};
	const setupUsage = { ok: false, error: "usage: roundhouse projects setup <dir> --check <command> [--project <name>] [--expect <uuid>]" };
	for (const args of [["setup", code], ["setup", code, "--check"], ["setup", code, "--check", ""], ["setup", code, "--check", "   "], ["setup", code, "--check", "true", "--project"], ["setup", code, "--check", "true", "--project", " "], ["setup", code, "--check", "true", "--nope", "x"],
		["setup", code, "--check", "true", "--expect", "not-a-uuid"], ["setup", code, "--check", "true", "--check", "make"], ["setup", code, "--project", "p"]]) {
		const r = await cli(...args);
		expect([args, r.code, JSON.parse(r.out), r.err]).toEqual([args, 2, setupUsage, ""]);
	}
	const r = await cli("bogus");
	expect([r.code, r.out, r.err]).toEqual([2, "", expect.stringMatching(/^usage: roundhouse projects list .*\| set <project> /)]); // an unknown verb is the projects namespace's
});
