// roundhouse supervise --projects JSON: what the Tern plugin (host.luau) does about each project it keeps
// running, by supervision() in src/loop/core.js, which says why, and bookkeeping(), which says how. JSON: [{ dir (the main
// checkout), slots, session, name, own, exit, since, restart, and what the plugin keeps from the last answer's keep: backoff,
// quick, due, retrying }] (see supervision(); session: the one a Restart keeps, else none; name: the project's name in the block, else none). Reads each repo's loop lock, stopped.json and
// start-error.json; a failure it finds on stderr is saved as start-error.json, so `status --json` (and the
// block) show it like the loop's own. Prints { now (epoch ms), projects: [{ dir, act, delay?, error?, args?, keep, set?,
// wake?, launch?, warn? }] }: keep, set, wake, launch and warn are bookkeeping()'s, what the plugin applies; args are what
// follows bin/roundhouse for a start: run --session <the entry's session, else the Tern session holding a pane in the repo, else one named after the project (its name, else its folder's)> --slots N.
// act "retry": git couldn't say where the repo's state is (timed out, or failed other than "not a git
// repository"), so nothing is known; the plugin changes nothing and asks again next round. Also retry, with its
// error: an entry without a dir, a project whose state couldn't be read or written (the others are still answered),
// and a start while Tern's sessions couldn't be read (a start then would pick the wrong session). A missing folder,
// one git says isn't a checkout, or a git failure other than a timeout that has lasted RETRY_MS (dubious
// ownership, no permission, a broken .git: none of them go away by asking again) is "failed".
// main(deps) (argv as after `roundhouse`) returns the exit code, printing through stdout/stderr; its commands run with env
// through run, its clock is now(), a loop's liveness alive(pid) and platform the OS (process.platform's names), so tests run it in-process.
import { existsSync, mkdirSync } from "node:fs";
import { join, posix, win32 } from "node:path";
import { runCommand } from "../runtime/command.js";
import { atomicWrite, bookkeeping, lockOwner, ownerAlive, pathWithin, pidAlive, readJson, supervision } from "../loop/core.js";

const RETRY_MS = 60_000; // long enough for a busy index or a moving .git; a timeout alone retries forever (a live loop's git under load)
const safe = (f) => { try { return readJson(f); } catch { return null; } };
// A pane's cwd in dir: as given, or under /private, the path a macOS pane may report for /var or /tmp.
const inside = (cwd, dir, platform) => pathWithin(cwd, dir, platform) || (platform !== "win32" && pathWithin(cwd, `/private${dir}`, platform));

export async function main({ argv, env = process.env, run = runCommand, now: clock = Date.now, alive = pidAlive, stdout = console.log, stderr = console.error, platform = process.platform }) {
	let projects;
	try {
		const at = argv.indexOf("--projects");
		projects = JSON.parse(argv[at + 1]);
		if (at < 0 || !Array.isArray(projects)) throw new Error();
	} catch { stderr("usage: roundhouse supervise --projects JSON"); return 2; }

	const now = clock();
	let tern = null; // tern inspect's sessions, read once and only for a start; null when Tern couldn't be read
	const sessions = async () => (tern ??= run(["tern", "inspect", "--json"], { env, timeout: 5_000 }).then((r) => {
		try { const s = JSON.parse(r.out).sessions; if (!r.code && Array.isArray(s)) return s; } catch {}
		return null;
	}));

	const decide = async (p) => {
		if (typeof p?.dir !== "string") throw new Error(`a project entry without a dir: ${JSON.stringify(p)}`);
		const r = await run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: p.dir, env: { ...env, LC_ALL: "C" }, timeout: 5_000 });
		if (r.code) {
			const why = r.err || `git exited ${r.code}`;
			const gone = !existsSync(p.dir) || (r.code === 128 && /not a git repository/.test(r.err));
			if (gone) return { dir: p.dir, act: "failed", error: `${p.dir} isn't a git checkout: ${why}` };
			const error = `git rev-parse in ${p.dir} failed: ${why}`;
			return !r.timedOut && now - (p.retrying ?? now) >= RETRY_MS ? { dir: p.dir, act: "failed", error } : { dir: p.dir, act: "retry", error };
		}
		const state = join(r.out, "roundhouse");
		const owner = lockOwner(join(state, "loop.lock"));
		const d = supervision(p, { alive: ownerAlive(owner, alive), pid: owner?.pid ?? null, stopped: safe(join(state, "stopped.json")), startError: safe(join(state, "start-error.json")) });
		if (d.save) { mkdirSync(state, { recursive: true, mode: 0o700 }); atomicWrite(join(state, "start-error.json"), JSON.stringify({ at: now, error: d.error })); }
		const { save, ...answer } = d;
		if (d.act !== "start") return { dir: p.dir, ...answer };
		if (typeof p.session === "string" && p.session) return { dir: p.dir, ...answer, args: ["run", "--session", p.session, "--slots", String(p.slots ?? 2)] };
		const list = await sessions();
		if (!list) return { dir: p.dir, act: "retry", error: "couldn't read Tern's sessions (tern inspect failed or timed out)" };
		const held = list.find((s) => s.tabs?.some((t) => t.blocks?.some((b) => inside(b.cwd, p.dir, platform))));
		const named = typeof p.name === "string" && p.name.trim() ? p.name.trim() : (platform === "win32" ? win32 : posix).basename(p.dir);
		return { dir: p.dir, ...answer, args: ["run", "--session", held?.name ?? named, "--slots", String(p.slots ?? 2)] };
	};
	const out = await Promise.all(projects.map((p) => decide(p).catch((e) => ({ dir: p?.dir ?? null, act: "retry", error: e.message })).then((d) => bookkeeping(p, d, now))));
	stdout(JSON.stringify({ now, projects: out }));
	return 0;
}
