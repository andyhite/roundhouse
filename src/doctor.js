// roundhouse doctor [--json]: a read-only report on whether this repo is ready for the loop and where a
// stalled one needs you. Each finding is { area, status, text, next, data }: status ok, fail (something
// to fix; next is one manual step) or unknown (couldn't be told from here). The human form prints the
// same findings as --json, failures first; exit 1 when any fails, 2 on a usage error.
// Strictly diagnostic: it writes nothing (git runs with optional locks off, so not even the index), never
// runs the project's check or lock or tern, and never fetches or pushes. Its outside
// calls are read-only: git, `kata projects show`, `kata list --status closed` (the leftovers of closed issues)
// and `omp config get modelRoles` (readModelRoles in src/core.js, for the models findings; it never starts an
// omp session), and for a publish "pr" project gh's reads (prFindings in src/core.js: auth status, repo view, two GETs;
// readCi: one GraphQL query for the CI status of main).
// Recovery steps are printed, never run.
// main(deps) (argv as after `roundhouse`) returns the exit code, printing through stdout/stderr; its commands run in
// cwd with env through run, HOME and PATH are env's, so tests run it in-process.
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { runCommand } from "./command.js";
import { CONFIG, KATA_EXT, TIERS, clearSteps, loadConfig, loadRecords, makeChecks, makeCounters, modelShown, ownerAlive, prFindings, readCi, readJson, readModelRoles, resolveModel, resolveModels, routeRoles, sameContent, stepLines, pidAlive, toolFindings, toolVersion, userConfigFile } from "./core.js";

const usage = `usage: roundhouse doctor [--json]
  Read-only report on this repo's loop setup and state: tools, config, models, kata binding, links,
  publish remote, loop and run records. Exits 1 when a finding needs fixing. Changes nothing.`;

export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, stdout = console.log, stderr = console.error, alive = pidAlive }) {
	const args = argv.slice(1);
	if (args.includes("--help") || args.includes("-h")) { stdout(usage); return 0; }
	if (args.some((a) => a !== "--json")) { stderr(usage); return 2; }
	const json = args.includes("--json");
	const which = (name) => Bun.which(name, { PATH: env.PATH ?? "" });
	const tool = resolve(import.meta.dir, "..");
	const genv = { ...env, GIT_OPTIONAL_LOCKS: "0" };
	const git = (cwd, ...a) => run(["git", ...a], { cwd, env: genv, timeout: 10_000 });
	const findings = [];
	const add = (area, status, text, next = null, data = null) => findings.push({ area, status, text, next, data });
	// One check's crash is its own unknown finding, never the end of the report.
	async function check(area, fn) { try { await fn(); } catch (e) { add(area, "unknown", `couldn't check: ${e.message}`); } }

	let here = null, root = null, common = null, config = null, hasMain = false;

	await check("tools", () => findings.push(...toolFindings({ version: Bun.version, path: process.execPath }, which)));

	await check("repo", async () => {
		const r = await git(cwd, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir");
		if (r.code) return add("repo", "fail", `not inside a git repository (${r.err || r.code}).`, "cd into the project's checkout and run roundhouse doctor again.");
		[here, common] = r.out.split("\n");
		root = dirname(common);
		const branch = (await git(here, "symbolic-ref", "--short", "-q", "HEAD")).out || null;
		const dirty = (await git(here, "status", "--porcelain")).out.split("\n").filter(Boolean).length;
		const data = { checkout: here, main: root, worktree: here !== root, branch, dirty };
		add("repo", "ok", `${here === root ? "main checkout" : `worktree of ${root}`}, ${branch ? `on ${branch}` : "detached HEAD"}${dirty ? `, ${dirty} uncommitted change${dirty === 1 ? "" : "s"}` : ", clean"}`, null, data);
		const main = await git(root, "rev-parse", "--verify", "--quiet", "refs/heads/main");
		if (main.code) add("repo", "fail", "there's no main branch: the loop publishes to main.", "Create main (git branch main <commit>) with .roundhouse.json committed on it.");
		else { hasMain = true; add("repo", "ok", `main at ${main.out.slice(0, 12)}`, null, { main: main.out }); }
		// roundhouse merge refuses to publish while the checkout holding main has uncommitted changes (src/merge.js).
		// That checkout is whichever worktree has main checked out, which needn't be the one doctor runs from.
		if (!main.code) {
			const mainWt = ((await git(root, "worktree", "list", "--porcelain")).out.split("\n\n").find((b) => b.split("\n").includes("branch refs/heads/main")) ?? "").split("\n")[0].replace(/^worktree /, "");
			const st = mainWt ? await git(mainWt, "status", "--porcelain") : null;
			const files = st && !st.code ? st.out.split("\n").filter(Boolean).map((l) => l.replace(/^\s?\S{1,2} /, "")) : []; // runCommand trims, so the first line may have lost its leading space
			if (files.length) add("repo", "fail", `${mainWt} has main checked out with uncommitted changes, so roundhouse merge refuses to publish: ${files.slice(0, 5).join(", ")}${files.length > 5 ? `, and ${files.length - 5} more` : ""}.`, `Commit, stash or discard them in ${mainWt}.`, { mainCheckout: mainWt, files });
		}
	});

	if (root) {
		await check("config", async () => {
			// The loop reads the main checkout's working copy; it judges main by the check committed on main.
			try { config = loadConfig(root, env); } catch (e) {
				add("config", "fail", `${join(root, CONFIG)}: ${e.message}`, existsSync(join(root, CONFIG)) ? `Fix ${join(root, CONFIG)} (the README's .roundhouse.json table lists every key), then start the loop again.` : `Run roundhouse init --check '<command>' in ${root}.`);
			}
			if (config) add("config", "ok", `${join(root, CONFIG)} is valid (what the loop reads at startup)`, null, { file: join(root, CONFIG), check: config.check, push: config.push, worktrees: config.worktrees, lock: config.lock });
			if (!hasMain) return; // the repo finding already says so; a second fail would double-report one cause
			const shown = await git(root, "show", `refs/heads/main:${CONFIG}`);
			let committed = null;
			try { committed = JSON.parse(shown.out)?.check; } catch {}
			if (shown.code || typeof committed !== "string" || !committed.trim())
				return add("config", "fail", shown.code ? `${CONFIG} isn't committed on main: main's check can never pass.` : `${CONFIG} on main has no valid check command: main's check can never pass.`, `Commit a valid ${CONFIG} on a branch and merge it to main.`);
			add("config", "ok", `main's committed check: ${committed}`, null, { committedCheck: committed });
			for (const dir of new Set([root, here])) {
				let wc;
				try { wc = readJson(join(dir, CONFIG), null)?.check; } catch { continue; } // the main checkout's broken file is reported above; a worktree's own isn't what anything runs
				if (typeof wc === "string" && wc !== committed)
					add("config", "ok", `the working copy in ${dir} says check ${JSON.stringify(wc)}, which differs from main's; the loop and roundhouse merge use main's committed ${JSON.stringify(committed)}.`, null, { checkout: dir, workingCheck: wc, committedCheck: committed });
			}
		});

		await check("models", async () => {
			if (!config) return add("models", "unknown", `the role models can't be resolved until ${CONFIG} is valid.`);
			const c = typeof config.model === "string" ? { default: config.model } : config.model ?? {};
			const models = resolveModels({}, config.model);
			// The file a value comes from: the project's wins, then the user's. A string where the path goes deeper
			// (route.roles: "heavy") sets everything below it. The project file reads as CONFIG, the user file by path.
			const projectFile = join(root, CONFIG), userFile = userConfigFile(env);
			const docs = [[CONFIG, readJson(projectFile, {})], [userFile, readJson(userFile, {})]];
			const isSet = (doc, path) => {
				let v = doc;
				for (const k of path) { if (v === null || v === undefined) return false; if (typeof v !== "object") return true; v = v[k]; }
				return v !== undefined;
			};
			const fileOf = (...path) => docs.find(([, doc]) => isSet(doc, path))?.[0] ?? null;
			const modelPath = (role) => role === "judge" ? (c.judge ? ["model", "judge"] : null)
				: c[role] ? ["model", role] : c.default ? (typeof config.model === "string" ? ["model"] : ["model", "default"]) : null;
			const routed = Boolean(config.route);
			const named = (path) => `${path.join(".")} in ${fileOf(...path)}`;
			const sourced = (path) => `${fileOf(...path)} ${path.join(".")}`;
			// The one omp call doctor makes (read-only: it reads omp's config, no model or provider). null: omp can't say.
			const roles = await readModelRoles((cmd, o) => run(cmd, { ...o, env }), root);
			for (const [role, selector] of Object.entries(models)) {
				const path = modelPath(role);
				const { modelRole, resolved } = resolveModel(selector, roles);
				const fallback = role === "judge" ? "roundhouse's default" : "omp's default role";
				// no selector: omp runs its default role; a role selector (pi/smol) names that role; either way the model is what omp maps it to
				const shown = modelRole === null ? selector : resolved ? `${selector ?? `@${modelRole}`} → ${resolved}` : `@${modelRole}${selector ? ` (${selector})` : ""}, which model that is can't be read from omp's modelRoles`;
				if (routed && role === "judge" && config.route.judge) {
					const p = ["route", "judge"];
					add("models", "ok", `judge: ${config.route.judge} (${named(p)}); it answers the tier, clash, question and intake checks, in place of pi/smol`, null, { role, selector: config.route.judge, source: sourced(p), routed: true });
					continue;
				}
				if (routed && role !== "judge") {
					const routing = routeRoles(config.route)[role], tier = routing === "auto" ? null : routing;
					const p = typeof config.route.roles === "string" ? ["route", "roles"] : ["route", "roles", role];
					const file = fileOf(...p); // null: left out, so "auto"
					const fallbackText = `${shown}${path ? ` (${named(path)})` : ""}`;
					const setting = file ? `${p.join(".")} in ${file}` : "route.roles default";
					add("models", "ok", tier
						? `${role}: pinned to the ${tier} tier, ${config.route.tiers[tier]} (${setting}); falls back to ${fallbackText} if routing fails`
						: `${role}: auto, the judge picks a tier (${setting}); falls back to ${fallbackText} if the judgment fails`,
						null, { role, routing, selector: tier ? config.route.tiers[tier] : null, fallback: selector, source: file ? `${file} ${p.join(".")}` : "default", routed: true });
					continue;
				}
				add("models", "ok", `${role}: ${shown}${path ? ` (${named(path)})` : selector ? ` (${fallback})` : ""}`, null, { role, selector, modelRole, resolved, source: path ? sourced(path) : fallback });
			}
			if (routed) for (const tier of TIERS) {
				const p = ["route", "tiers", tier];
				add("models", "ok", `${tier} tier: ${config.route.tiers[tier]} (${named(p)})`, null, { tier, selector: config.route.tiers[tier], source: sourced(p), routed: true });
			}
			add("models", "unknown", "selectors are as configured; --model flags to roundhouse run override them, and the loop probes each one when it starts. Provider credentials aren't tested here.");
		});

		await check("kata", async () => {
			const file = join(root, ".kata.toml");
			if (!existsSync(file)) return add("kata", "fail", `${file} is missing: the repo isn't bound to a kata project.`, `Run roundhouse init in ${root}.`);
			let name;
			try { name = Bun.TOML.parse(readFileSync(file, "utf8")).project?.name; } catch (e) { return add("kata", "fail", `${file} is unreadable: ${e.message}`, `Fix ${file}: it needs [project] name = "<kata project>".`); }
			if (!name) return add("kata", "fail", `${file} names no [project] name.`, `Add [project] name = "<kata project>" to ${file}.`);
			if (!which("kata")) return add("kata", "unknown", `bound to ${name} in .kata.toml; kata isn't on PATH to confirm it exists.`, null, { project: name });
			const r = await run(["kata", "projects", "show", name, "--json"], { cwd: root, env, timeout: 10_000 });
			let info = null;
			try { info = JSON.parse(r.out).project; } catch {}
			if (r.code) add("kata", "fail", `kata projects show ${name} failed: ${r.err || r.out || r.code}`, `Check the name in ${file} against kata projects list.`, { project: name });
			else if (!info?.uid) add("kata", "unknown", `bound to ${name}; kata projects show gave no project back.`, null, { project: name });
			else add("kata", "ok", `bound to kata project ${name}`, null, { project: name, uid: info.uid });
		});

		// A link init makes: ok when it resolves to this tool's file (or a copy with the same content), fail when missing, dangling, a plain file or another content.
		const link = (area, dest, want, fix, aside) => {
			let st = null;
			try { st = lstatSync(dest); } catch {}
			if (!st) return add(area, "fail", `${dest} is missing.`, fix, { path: dest, target: null });
			if (!st.isSymbolicLink()) return add(area, "fail", `${dest} is a file, not roundhouse's link: it doesn't follow tool updates.`, `${aside}, then ${fix[0].toLowerCase()}${fix.slice(1)}`, { path: dest, target: null });
			const target = readlinkSync(dest);
			if (!existsSync(dest)) return add(area, "fail", `${dest} points to ${target}, which doesn't exist.`, fix, { path: dest, target });
			const resolved = realpathSync(dest), same = resolved === realpathSync(want);
			if (!same && !sameContent(dest, want)) return add(area, "fail", `${dest} → ${target} resolves to ${resolved}, which differs from this tool's ${want}: it serves other content than the tool's.`, fix, { path: dest, target, resolved, thisTool: false });
			add(area, "ok", `${dest} → ${target}${same ? "" : ` (a copy of this tool's ${want})`}`, null, { path: dest, target, thisTool: true });
		};
		await check("links", () => {
			const relink = `Run roundhouse init in ${root}: it relinks a link that points nowhere or to other content and never overwrites a file.`;
			link("links", join(root, KATA_EXT), join(tool, "omp/kata.js"), relink, "git rm it (or move it aside)");
			for (const name of readdirSync(join(tool, "prompts")).filter((n) => n.endsWith(".md")).sort()) {
				const own = join(root, ".omp/commands", name);
				if (existsSync(own)) add("links", "ok", `${own} overrides /${name.slice(0, -3)} for this project`, null, { path: own, override: true });
				else link("links", join(env.HOME || homedir(), ".omp/agent/prompts", name), join(tool, "prompts", name), relink, "Move it aside");
			}
		});

		await check("publish", async () => {
			if (config && !config.push) return add("publish", "ok", `push is false in ${CONFIG}: roundhouse merge publishes to main without pushing.`, null, { push: false });
			const remote = (await git(root, "config", "branch.main.remote")).out || "origin";
			const url = await git(root, "remote", "get-url", "--push", remote);
			if (url.code) return add("publish", "fail", `main pushes to ${remote}, which isn't a configured remote: every publish would record a failed push.`, `Add it (git remote add ${remote} <url>), or set "push": false in ${CONFIG}.`, { remote, url: null });
			// Userinfo (a password or token) never reaches the report, in URL form (scheme://user:token@host/…) or scp form (user:token@host:path).
			const shown = url.out.replace(/^([a-z][a-z0-9+.-]*:\/\/)?[^/@\s]*@/i, "$1");
			add("publish", "ok", `main pushes to ${remote} (${shown})`, null, { remote, url: shown });
			add("publish", "unknown", "push access isn't tested: a configured remote doesn't prove credentials or permission to push.");
			if (config?.publish === "pr") findings.push(...await prFindings({ run, cwd: root, env, which }));
		});
		// publish "pr": CI is main's check, so a main with no CI status at all can't be told green or red (the loop treats it as unknown).
		await check("main CI", async () => {
			if (config?.publish !== "pr" || !which("gh")) return;
			let ci;
			try { ci = await readCi({ run, cwd: root, env }, "main"); } catch (e) { return add("main CI", "unknown", `couldn't read the CI status of main on GitHub: ${e.message}`); }
			const at = ci.sha?.slice(0, 12), data = { sha: ci.sha, kind: ci.kind };
			if (ci.kind === "none") add("main CI", "unknown", `main (${at}) has no CI status on GitHub: no check run or status is reported for it, so whether it is green isn't known. The loop treats main as unchecked, not as failing.`, "Make a workflow run on pushes to main (on: push, not only pull_request), or add the commit status your checks report.", data);
			else if (ci.kind === "failed") add("main CI", "fail", `CI fails on main (${at}): ${ci.checks.map((c) => c.name).join(", ") || ci.text}.`, "Fix main on a branch and merge it; a running loop files a repair issue.", { ...data, checks: ci.checks });
			else if (ci.kind === "ok") add("main CI", "ok", `CI passes on main (${at})`, null, data);
			else if (ci.kind === "pending") add("main CI", "ok", `CI is still running on main (${at})`, null, data);
			else add("main CI", "unknown", `couldn't read the CI status of main on GitHub: ${ci.text}.`, null, data);
		});

		await check("lock", () => {
			if (!config?.lock) return;
			const path = resolve(root, config.lock);
			let st = null;
			try { st = statSync(path); } catch {}
			if (!st) add("lock", "fail", `${CONFIG} names lock ${config.lock}, which doesn't exist.`, `Create ${path} (an executable taking acquire, release, recover or holder), or remove lock from ${CONFIG}.`);
			else if (!(st.mode & 0o111)) add("lock", "fail", `lock ${path} isn't executable.`, `chmod +x ${path}`);
			else add("lock", "ok", `lock ${path} exists; its holder isn't asked (that runs project code).`, null, { path });
		});

		const dir = join(common, "roundhouse");
		await check("loop", () => {
			const ownerFile = join(dir, "loop.lock/owner.json");
			let owner;
			try { owner = readJson(ownerFile, null); } catch (e) { return add("loop", "unknown", `${ownerFile} is unreadable (${e.message}): can't tell whether a loop runs.`, null, { running: null }); }
			const running = ownerAlive(owner, alive);
			if (running) return add("loop", "ok", `running (pid ${owner.pid}${owner.slots ? `, ${owner.slots} slots` : ""}${owner.session ? `, Tern session ${owner.session}` : ""})`, null, { running, pid: owner.pid, session: owner.session ?? null });
			add("loop", "ok", "stopped", null, { running: false });
			let err = null;
			try { err = readJson(join(dir, "start-error.json"), null); } catch {}
			if (err?.error) add("loop", "fail", `its last start failed: ${err.error}`, "Fix that, then Start the loop in the Roundhouse block.", { startError: err });
		});

		await check("state", () => {
			// Corrupt durable state stops the loop at startup; its own wording says what to do.
			for (const [file, make] of [["counters.json", makeCounters], ["checks.json", makeChecks]]) {
				try { make(join(dir, file)); } catch (e) { add("state", "fail", `${join(dir, file)} is unreadable (${e.message}): the loop refuses to start.`, "Left untouched: fix or delete it, then start again.", { file: join(dir, file) }); }
			}
		});

		await check("main check", async () => {
			const sha = (await git(root, "rev-parse", "--verify", "--quiet", "refs/heads/main")).out;
			if (!sha) return;
			let checks = {};
			try { checks = readJson(join(dir, "checks.json"), {}) ?? {}; } catch { return; } // reported under state
			const status = checks.results?.[sha]?.status ?? null; // the loop records ok | fail | unknown (core.js makeChecks)
			if (status === "fail") add("main check", "fail", `main ${sha.slice(0, 12)} fails its check${checks.repair ? `: the loop admits only repair issue ${checks.repair.issue} until it passes` : ""}.`, checks.repair ? `kata show ${checks.repair.issue}` : "Fix main's check on a branch and merge it.", { sha, status, repair: checks.repair ?? null });
			else if (status === "ok") add("main check", "ok", `main ${sha.slice(0, 12)} passes its check`, null, { sha, status });
			else if (status === "unknown") add("main check", "unknown", `main ${sha.slice(0, 12)}'s last check was inconclusive (interrupted or couldn't run); a running loop checks it again.`, null, { sha, status });
			else add("main check", "unknown", `main ${sha.slice(0, 12)} hasn't been checked by a loop yet (the doctor never runs it).`, null, { sha, status });
		});

		await check("runs", () => {
			const runs = join(dir, "runs");
			const { records, unreadable } = loadRecords(runs);
			for (const file of unreadable) add("runs", "fail", `unreadable run record ${file}: the loop refuses to start (it can't tell which issue or process is live).`, "Left untouched: check it, then fix or delete it and start again.", { file });
			for (const r of records) {
				const data = { runId: r.runId, id: r.id, role: r.role, state: r.state, model: r.model ?? null, ...(r.modelRole !== undefined && { modelRole: r.modelRole, resolved: r.resolved ?? null }) };
				if (r.state === "blocked") add("runs", "fail", `${r.role} ${r.id} (run ${r.runId}) is blocked${r.reason ? `: ${r.reason}` : ""}`, stepLines(clearSteps(r, join(runs, `${r.runId}.json`))).join("\n"), data);
				else if (r.state === "recovery") add("runs", "unknown", `${r.role} ${r.id} (run ${r.runId}) waits on lock recovery (${r.lockPending}); a running loop retries it.`, null, data);
				else add("runs", "ok", `${r.state} ${r.role} ${r.id}${r.model === undefined ? "" : `, model ${modelShown(r, { bare: false })} (recorded at launch)`}`, null, data);
			}
			if (!records.length && !unreadable.length) add("runs", "ok", "no saved runs");
		});

		// What closed issues left behind: worktrees, branches and stashes. Never a fail: they don't stop the loop, and
		// removing one is the user's call, so each is an unknown with the command that would (or the one that looks first).
		await check("leftovers", async () => {
			if (!config) return add("leftovers", "unknown", `worktrees, branches and stashes of closed issues can't be listed until ${CONFIG} is valid.`);
			if (!hasMain) return; // "safe" means in main; the repo finding already says there's none
			if (!which("kata")) return add("leftovers", "unknown", "kata isn't on PATH: which issues are closed can't be read, so leftovers can't be listed.");
			const r = await run(["kata", "list", "--status", "closed", "--limit", "0", "--json"], { cwd: root, env, timeout: 30_000 });
			let issues = null;
			try { issues = JSON.parse(r.out).issues; } catch {}
			if (r.code || !Array.isArray(issues)) return add("leftovers", "unknown", `kata list --status closed failed, so leftovers can't be listed: ${r.err || r.out || r.code}`);
			// A closed issue's id names its worktree folder; its branch is work.branch, or the name a session makes (roundhouse/<id>; build-loop/<id> from before the rename)
			const ids = new Set(), byBranch = new Map();
			for (const i of issues) {
				ids.add(i.short_id);
				for (const b of [`roundhouse/${i.short_id}`, `build-loop/${i.short_id}`, i.metadata?.["work.branch"]]) if (b && b !== "main") byBranch.set(b, i.short_id);
			}
			const q = (s) => (/^[\w@%+=:,./{}-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);
			const inMain = async (ref) => (await git(root, "merge-base", "--is-ancestor", ref, "main")).code; // 0 in main, 1 not, else couldn't tell
			const before = findings.length;
			const leftover = (text, next, data) => add("leftovers", "unknown", text, next, data);

			const wtDir = resolve(root, config.worktrees);
			const listed = (await git(root, "worktree", "list", "--porcelain")).out.split("\n\n").filter(Boolean).map((b) => {
				const l = b.split("\n");
				return { path: l[0].replace(/^worktree /, ""), head: l.find((x) => x.startsWith("HEAD "))?.slice(5) ?? null, branch: l.find((x) => x.startsWith("branch refs/heads/"))?.slice(18) ?? null };
			});
			for (const w of listed) {
				const id = dirname(w.path) === wtDir ? basename(w.path) : null;
				if (!id || !ids.has(id)) continue; // not a session's worktree, or its issue is open: the next session reuses it
				const data = { kind: "worktree", issue: id, path: w.path, branch: w.branch, head: w.head };
				const gone = `${w.path} is the worktree of closed issue ${id}`;
				if (!existsSync(w.path)) { leftover(`${gone}, but its folder is gone and git still lists it.`, "git worktree prune", { ...data, safe: true }); continue; }
				const anc = await inMain(w.head), dirty = (await git(w.path, "status", "--porcelain")).out;
				if (anc === 0 && !dirty) leftover(`${gone}: safe to remove, its HEAD ${w.head.slice(0, 12)} is in main and nothing is uncommitted.`, `git worktree remove ${q(w.path)}`, { ...data, safe: true });
				else if (anc === 1) leftover(`${gone}: not safe to remove, its HEAD ${w.head.slice(0, 12)} has commits main lacks.`, `See them: git -C ${q(w.path)} log --oneline main..HEAD\nWhen they're merged or not wanted: git worktree remove ${q(w.path)}`, { ...data, safe: false, reason: "commits" });
				else if (anc === 0) leftover(`${gone}: not safe to remove, it has uncommitted changes.`, `See them: git -C ${q(w.path)} status`, { ...data, safe: false, reason: "uncommitted" });
				else leftover(`${gone}: couldn't tell whether its HEAD is in main.`, null, { ...data, safe: null });
			}
			// Folders under the worktrees path that git doesn't list: what an older tool left, or a worktree git already pruned.
			const known = new Set(listed.map((w) => w.path));
			for (const e of existsSync(wtDir) ? readdirSync(wtDir, { withFileTypes: true }) : []) {
				const path = join(wtDir, e.name);
				if (e.isDirectory() && !known.has(path)) leftover(`${path} is a folder git doesn't know as a worktree${ids.has(e.name) ? `; its issue ${e.name} is closed` : ""}.`, `Look inside, and when nothing in it is wanted: rm -r ${q(path)}`, { kind: "folder", path, issue: ids.has(e.name) ? e.name : null });
			}

			// Local branches and the publish remote's remote-tracking branches (as of the last fetch: doctor never fetches).
			const remote = (await git(root, "config", "branch.main.remote")).out || "origin";
			const prefix = `refs/remotes/${remote}/`;
			const refs = await git(root, "for-each-ref", "--format=%(objectname) %(refname)", "refs/heads", `${prefix}roundhouse`);
			if (refs.code) add("leftovers", "unknown", `couldn't list branches: ${refs.err || refs.code}`);
			for (const line of refs.code ? [] : refs.out.split("\n").filter(Boolean)) {
				const [sha, ref] = line.split(" ");
				const isRemote = ref.startsWith(prefix), name = ref.slice(isRemote ? prefix.length : "refs/heads/".length), id = byBranch.get(name);
				if (!id) continue;
				const shown = isRemote ? `${remote}/${name}` : name, data = { kind: "branch", issue: id, name, remote: isRemote ? remote : null, sha };
				const had = `${isRemote ? "remote branch" : "branch"} ${shown} belongs to closed issue ${id}`, anc = await inMain(sha);
				if (anc === 0) leftover(`${had}: safe to delete, it is in main.`, isRemote ? `git push ${q(remote)} --delete ${q(name)}` : `git branch -d ${q(name)}`, { ...data, safe: true });
				else if (anc === 1) leftover(`${had}: not safe to delete, it has commits main lacks.`, `See them: git log --oneline main..${q(shown)}`, { ...data, safe: false });
				else leftover(`${had}: couldn't tell whether it is in main.`, null, { ...data, safe: null });
			}

			// A stash a session left (finalize names it for the run); one for a closed issue is stale.
			for (const line of (await git(root, "stash", "list", "--format=%gd %gs")).out.split("\n")) {
				const m = /^(stash@\{\d+\}) .*roundhouse: (?:generator|evaluator) (\S+) left these on /.exec(line);
				if (m && ids.has(m[2])) leftover(`${m[1]} holds uncommitted changes a session left for closed issue ${m[2]}.`, `See them: git stash show -p ${m[1]}\nWhen not wanted: git stash drop ${m[1]}`, { kind: "stash", issue: m[2], ref: m[1] });
			}
			if (findings.length === before) add("leftovers", "ok", "no worktree, branch or stash of a closed issue is left behind", null, { count: 0 });
		});
	}

	await check("tool", async () => {
		const version = toolVersion(tool);
		const sha = (await git(tool, "rev-parse", "--verify", "--quiet", "HEAD")).out || null;
		add("tool", "ok", `roundhouse ${version ?? "version unknown"} at ${tool}${sha ? ` (git ${sha.slice(0, 12)})` : ""}`, null, { path: tool, version, sha });
		const onPath = which("roundhouse");
		let real = null;
		try { real = onPath && realpathSync(onPath); } catch {}
		if (!onPath) add("tool", "unknown", "roundhouse isn't on PATH in this shell; the loop's sessions get its bin/ anyway.", null, { onPath: null });
		else add("tool", "ok", `roundhouse on PATH: ${onPath}${real === join(tool, "bin/roundhouse") ? "" : ` → ${real ?? "nowhere"} (a different copy from this one)`}`, null, { onPath, real });
		add("tool", "unknown", "the Tern plugin's installed copy isn't checked: asking tern could start its daemon. tern plugin list shows it.");
	});

	const rank = { fail: 0, unknown: 1, ok: 2 };
	findings.sort((a, b) => rank[a.status] - rank[b.status]); // stable: areas keep their order within a status
	const failed = findings.filter((f) => f.status === "fail").length;
	if (json) stdout(JSON.stringify({ ok: !failed, failed, findings }, null, 2));
	else {
		const mark = { fail: "✗", unknown: "?", ok: "✓" };
		stdout([failed ? `${failed} problem${failed === 1 ? "" : "s"} to fix:` : "Nothing to fix.",
			...findings.flatMap((f) => [`${mark[f.status]} ${f.area}: ${f.text}`, ...(f.next ? f.next.split("\n").map((l, i) => `    ${i ? "" : "next: "}${l}`) : [])])].join("\n"));
	}
	return failed ? 1 : 0;
}
