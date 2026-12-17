// roundhouse doctor [--json]: a read-only report on whether this repo is ready for the loop and where a
// stalled one needs you. Each finding is { area, status, text, next, data }: status ok, fail (something
// to fix; next is one manual step), unknown (couldn't be told from here) or note (an optional feature
// that is off or unavailable here: never a failure). The human form prints the
// same findings as --json, failures first; exit 1 when any fails, 2 on a usage error.
// Strictly diagnostic: it writes nothing (git runs with optional locks off, so not even the index), never
// runs the project's check or lock or tern's daemon, and never fetches or pushes. Its outside
// calls are read-only: git, `tern --version` (the Tern floor, MIN_TERN in src/runtime/platform.ts; it reaches no daemon), `kata projects show`, `kata list --status closed` (the leftovers of closed issues), `kata list --status all --limit 1` and a `kata docbank attachments link` of a path that doesn't exist (whether kata has a Docbank: it attaches nothing)
// and `omp config list --json` (readOmpModels in src/config/models.ts: model roles and presets, for the models findings; it never starts an
// omp session), `omp worktree --help` (whether omp can make the loop's worktrees), and for a publish "merge-request" project gh's reads (prFindings in src/publish/github.ts: auth status, repo view, two GETs;
// readCi: one GraphQL query for the CI status of main).
// Recovery steps are printed, never run.
// main(deps) (argv as after `roundhouse`) returns the exit code, printing through stdout/stderr; its commands run in
// cwd with env through run, HOME and PATH are env's, platform is the OS (process.platform's names) and tool the
// roundhouse folder it reports (this checkout's by default), so tests run it in-process.
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import type { Stats } from "node:fs";
import { join, relative, sep } from "node:path";
import { checkoutOf, projectState } from "../runtime/project-state.ts";
import { KATA_SOURCE, PROMPTS, TOOL, KATA_EXT, toolVersion } from "../runtime/tool-root.ts";
import { runCommand } from "../runtime/command.ts";
import type { CommandOptions } from "../runtime/command.ts";
import { CONFIG, TIERS, isObject, heldWithoutDetection, readConfig, judgeTypeOf, routeRoles, userConfigFile } from "../config/load.ts";
import type { Config, ConfigSources, ModelObject } from "../config/load.ts";
import { modelShown, readOmpModels, presetRefusal, presetRoles, resolvePresets, resolveModel, resolveModels } from "../config/models.ts";
import { MIN_OMP_MCP, ompAgentDir, ompWorktreeProblem } from "../integrations/omp.ts";
import { makeCounters } from "../loop/counters.ts";
import { makeChecks } from "../loop/main-check.ts";
import { clearSteps, loadRecords, stepLines } from "../loop/records.ts";
import { kataNotFound, messageOf, missingProject, noMain, tomlProjectName } from "./setup.ts";
import type { CliDeps } from "./setup.ts";
import { prFindings, readCi } from "../publish/github.ts";
import { readJson, sameContent } from "../runtime/files.ts";
import { ownerAlive } from "../runtime/owner-lock.ts";
import { lockLocation, platformFeatures, platformFindings, samePath, ternVersion, toolFindings } from "../runtime/platform.ts";
import { pidAlive } from "../runtime/process.ts";
import { listLeftovers } from "./leftovers.ts";
import { sourceLine, sourceState } from "../issues/sources.ts";
import { ownCopies, ownCopy } from "../integrations/links.ts";

const usage = `usage: roundhouse doctor [--json]
  Read-only report on this repo's loop setup and state: tools, config, models, kata binding, links,
  publish remote, loop and run records. Exits 1 when a finding needs fixing. Changes nothing.`;

// One thing doctor found: its area, a status (ok; fail: something to fix, `next` its one manual step; unknown: couldn't be
// told from here; note: an optional feature that is off), what it says, and the facts --json carries.
export interface Finding { area: string; status: "ok" | "fail" | "unknown" | "note"; text: string; next: string | null; data: object | null }
export interface DoctorDeps extends CliDeps { alive?: (pid: unknown) => boolean; tool?: string }

// What the repo check finds, for the checks that follow it: the checkout doctor runs from, the main checkout, and the git dir.
interface Repo { here: string; root: string; common: string }

export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, stdout = console.log, stderr = console.error, alive = pidAlive, platform = process.platform, tool = TOOL }: DoctorDeps): Promise<number> {
	const args = argv.slice(1);
	if (args.includes("--help") || args.includes("-h")) { stdout(usage); return 0; }
	if (args.some((a) => a !== "--json")) { stderr(usage); return 2; }
	const json = args.includes("--json");
	const which = (name: string) => Bun.which(name, { PATH: env.PATH ?? "" });
	const genv = { ...env, GIT_OPTIONAL_LOCKS: "0" };
	const git = (dir: string, ...a: string[]) => run(["git", ...a], { cwd: dir, env: genv, timeout: 10_000 });
	const findings: Finding[] = [];
	const add = (area: string, status: Finding["status"], text: string, next: string | null = null, data: object | null = null) => findings.push({ area, status, text, next, data });
	// One check's crash is its own unknown finding, never the end of the report.
	async function check(area: string, fn: () => unknown) { try { await fn(); } catch (e) { add(area, "unknown", `couldn't check: ${messageOf(e)}`); } }

	// Set by the checks below, read after them: a variable assigned in a callback would still read as its initial null here.
	const ctx: { repo: Repo | null; config: ReturnType<typeof readConfig>["config"] | null; sources: ReturnType<typeof readConfig>["sources"] | null } = { repo: null, config: null, sources: null };
	let hasMain = false;

	await check("tools", async () => findings.push(...toolFindings({ version: Bun.version, path: process.execPath }, which, await ternVersion(run, which, env))));

	await check("repo", async () => {
		const r = await git(cwd, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir");
		if (r.code) return add("repo", "fail", `not inside a git repository (${r.err || r.code}).`, "cd into the project's checkout and run roundhouse doctor again.");
		const [here] = r.out.split("\n");
		const checkout = await checkoutOf(run, cwd, genv);
		if (!checkout) return add("repo", "fail", `git printed no common dir for ${here}.`, "Run roundhouse doctor again.");
		const { common, root } = checkout;
		ctx.repo = { here, root, common };
		const branch = (await git(here, "symbolic-ref", "--short", "-q", "HEAD")).out || null;
		const hasCommits = !(await git(here, "rev-parse", "--verify", "--quiet", "HEAD")).code;
		const dirty = (await git(here, "status", "--porcelain")).out.split("\n").filter(Boolean).length;
		const data = { checkout: here, main: root, worktree: here !== root, branch, dirty };
		// an empty repo's HEAD names a branch that doesn't exist yet: don't claim to be on it
		add("repo", "ok", `${here === root ? "main checkout" : `worktree of ${root}`}, ${!hasCommits ? "no commits yet" : branch ? `on ${branch}` : "detached HEAD"}${dirty ? `, ${dirty} uncommitted change${dirty === 1 ? "" : "s"}` : ", clean"}`, null, data);
		const main = await git(root, "rev-parse", "--verify", "--quiet", "refs/heads/main");
		if (main.code) add("repo", "fail", ...noMain(branch, hasCommits));
		else { hasMain = true; add("repo", "ok", `main at ${main.out.slice(0, 12)}`, null, { main: main.out }); }
		// roundhouse merge refuses to publish while the checkout holding main has uncommitted changes to tracked files (src/publish/merge.ts).
		// That checkout is whichever worktree has main checked out, which needn't be the one doctor runs from.
		if (!main.code) {
			const mainWt = ((await git(root, "worktree", "list", "--porcelain")).out.split("\n\n").find((b) => b.split("\n").includes("branch refs/heads/main")) ?? "").split("\n")[0].replace(/^worktree /, "");
			const st = mainWt ? await git(mainWt, "status", "--porcelain", "--untracked-files=no") : null;
			const files = st && !st.code ? st.out.split("\n").filter(Boolean).map((l) => l.replace(/^\s?\S{1,2} /, "")) : []; // runCommand trims, so the first line may have lost its leading space
			if (files.length) add("repo", "fail", `${mainWt} has main checked out with uncommitted changes, so roundhouse merge refuses to publish: ${files.slice(0, 5).join(", ")}${files.length > 5 ? `, and ${files.length - 5} more` : ""}.`, `Commit, stash or discard them in ${mainWt}.`, { mainCheckout: mainWt, files });
		}
	});

	if (ctx.repo) {
		const { here, root, common } = ctx.repo;
		await check("config", async () => {
			// The loop reads the main checkout's working copy; it judges main by the check committed on main.
			try { ({ config: ctx.config, sources: ctx.sources } = readConfig(root, env)); } catch (e) { // the loop's own startup message, naming its file(s) once
				const files = e instanceof Error && "files" in e && Array.isArray(e.files) ? e.files : [];
				add("config", "fail", messageOf(e), files.length ? `Fix ${files.join(" and ")} (Roundhouse's docs/configuration.md lists every key), then start the loop again.` : "Run roundhouse init --check '<command>' there.");
			}
			const { config } = ctx;
			if (config) add("config", "ok", `${join(root, CONFIG)} is valid (what the loop reads at startup)`, null, { file: join(root, CONFIG), check: config.check, push: config.push, worktrees: config.worktrees, lock: config.lock });
			if (!hasMain) return; // the repo finding already says so; a second fail would double-report one cause
			const shown = await git(root, "show", `refs/heads/main:${CONFIG}`);
			let committed: unknown = null;
			try { const parsed: unknown = JSON.parse(shown.out); committed = isObject(parsed) ? parsed.check : null; } catch {}
			if (shown.code || typeof committed !== "string" || !committed.trim())
				return add("config", "fail", shown.code ? `${CONFIG} isn't committed on main: main's check can never pass.` : `${CONFIG} on main has no valid check command: main's check can never pass.`, `Commit a valid ${CONFIG} on a branch and merge it to main.`);
			add("config", "ok", `main's committed check: ${committed}`, null, { committedCheck: committed });
			for (const dir of new Set([root, here])) {
				let wc: unknown;
				try { const parsed: unknown = readJson(join(dir, CONFIG), null); wc = isObject(parsed) ? parsed.check : undefined; } catch { continue; } // the main checkout's broken file is reported above; a worktree's own isn't what anything runs
				if (typeof wc === "string" && wc !== committed)
					add("config", "ok", `the working copy in ${dir} says check ${JSON.stringify(wc)}, which differs from main's; the loop and roundhouse merge use main's committed ${JSON.stringify(committed)}.`, null, { checkout: dir, workingCheck: wc, committedCheck: committed });
			}
		});

		// The loop makes worktrees with omp worktree add unless clone is false; `omp worktree --help` only prints.
		const { config } = ctx;
		if (config?.clone && which("omp")) await check("tools", async () => {
			const why = await ompWorktreeProblem((cmd: string[], o?: CommandOptions) => run(cmd, { ...o, cwd: root, env }));
			if (why) add("tools", "fail", why, "Update omp (an omp with `omp worktree add`), or set \"clone\": false.");
			else add("tools", "ok", "omp has worktree add (the loop's worktrees are clones of the main checkout)");
		});

		await check("models", async () => {
			if (!config) return add("models", "unknown", `the role models can't be resolved until ${CONFIG} is valid.`);
			const c: ModelObject = typeof config.model === "string" ? { default: config.model } : config.model ?? {};
			const models = resolveModels({}, config.model);
			// The file a value comes from: the project's wins, then the user's. A string where the path goes deeper
			// (route.roles: "heavy") sets everything below it. The project file reads as CONFIG, the user file by path.
			const projectFile = join(root, CONFIG), userFile = userConfigFile(env);
			const docs: [string, unknown][] = [[CONFIG, readJson(projectFile, {})], [userFile, readJson(userFile, {})]];
			const isSet = (doc: unknown, path: string[]) => {
				let v = doc;
				for (const k of path) { if (v === null || v === undefined) return false; if (typeof v !== "object") return true; v = isObject(v) ? v[k] : undefined; }
				return v !== undefined;
			};
			const fileOf = (...path: string[]) => docs.find(([, doc]) => isSet(doc, path))?.[0] ?? null;
			const modelPath = (role: string) => role === "judge" ? (c.judge ? ["model", "judge"] : null)
				: (role === "generator" || role === "evaluator") && c[role] ? ["model", role] : c.default ? (typeof config.model === "string" ? ["model"] : ["model", "default"]) : null;
			const route = config.route, tiers: Record<string, string> = route?.tiers ?? {};
			const named = (path: string[]) => `${path.join(".")} in ${fileOf(...path)}`;
			const sourced = (path: string[]) => `${fileOf(...path)} ${path.join(".")}`;
			// The one omp call doctor makes (read-only: it reads omp's config, no model or provider). null: omp can't say.
			const omp = await readOmpModels((cmd, o) => run(cmd, { ...o, env }), root);
			// A role's preset (model.generatorPreset, model.evaluatorPreset) maps omp's roles for its sessions; none: omp's default preset.
			const presets: Record<string, string | null> = resolvePresets(config.model);
			const presetWhy = presetRefusal(omp, presets, (role) => fileOf("model", `${role}Preset`) ?? "its default");
			if (presetWhy) add("models", "fail", presetWhy.replace(/\n/g, " "), "Fix the preset name, or add the preset to omp's modelPresets; until then the loop refuses to start.", { presets });
			const presetText = (role: string) => presets[role] ? ` on preset ${presets[role]} (${named(["model", `${role}Preset`])})` : omp?.preset && omp.presets?.[omp.preset] ? ` on omp's default preset ${omp.preset}` : "";
			for (const [role, selector] of Object.entries(models)) {
				const path = modelPath(role);
				const preset = presets[role] ?? null;
				const { modelRole, resolved } = resolveModel(selector, presetRoles(omp, preset));
				const fallback = "omp's default role";
				// no selector: omp runs its default role; a role selector (@smol) names that role; either way the model is what omp maps it to
				const shown = modelRole === null ? selector : resolved ? `${selector ?? `@${modelRole}`} → ${resolved}` : `@${modelRole}${selector ? ` (${selector})` : ""}, which model that is can't be read from omp's modelRoles`;
				if (role === "judge") {
					const type = judgeTypeOf(config.model), tp = ["model", "judgeType"];
					add("models", "ok", `judge: ${shown}, ${type === "systemone" ? "SystemOne through omp's gateway; it answers the tier, clash, question and intake checks" : "asked through omp -p"} (${path ? named(path) : "roundhouse's default"}; judge type ${type}, ${fileOf(...tp) ? named(tp) : "default"})`, null,
						{ role, selector, modelRole, resolved, judgeType: type, source: path ? sourced(path) : "roundhouse's default", typeSource: fileOf(...tp) ? sourced(tp) : "default" });
					continue;
				}
				if (route && role !== "judge") {
					const roles: Record<string, string> = routeRoles(route), routing = roles[role], tier = routing === "auto" ? null : routing;
					const p = typeof route.roles === "string" ? ["route", "roles"] : ["route", "roles", role];
					const file = fileOf(...p); // null: left out, so "auto"
					const setting = file ? `${p.join(".")} in ${file}` : "route.roles default";
					add("models", "ok", (tier
						? `${role}: pinned to the ${tier} tier, ${tiers[tier]} (${setting})`
						: `${role}: auto, the judge picks a tier (${setting}); the standard tier if the judgment fails`) + presetText(role),
						null, { role, routing, selector: tier ? tiers[tier] : null, ...(preset && { preset }), fallback: tier ? null : route.tiers.standard, source: file ? `${file} ${p.join(".")}` : "default", routed: true });
					continue;
				}
				add("models", "ok", `${role}: ${shown}${path ? ` (${named(path)})` : selector ? ` (${fallback})` : ""}${presetText(role)}`, null, { role, selector, ...(preset && { preset }), modelRole, resolved, source: path ? sourced(path) : fallback });
			}
			if (route) for (const tier of TIERS) {
				const p = ["route", "tiers", tier];
				add("models", "ok", `${tier} tier: ${tiers[tier]} (${named(p)})`, null, { tier, selector: tiers[tier], source: sourced(p), routed: true });
			}
			add("models", "unknown", "selectors are as configured; --model flags to roundhouse run override them, and the loop probes each one when it starts. Provider credentials aren't tested here.");
		});

		await check("kata", async () => {
			const file = join(root, ".kata.toml");
			if (!existsSync(file)) return add("kata", "fail", `${file} is missing: the repo isn't bound to a kata project.`, `Run roundhouse init in ${root}.`);
			let name: string | null = null;
			try { name = tomlProjectName(readFileSync(file, "utf8")); } catch (e) { return add("kata", "fail", `${file} is unreadable: ${messageOf(e)}`, `Fix ${file}: it needs [project] name = "<kata project>".`); }
			if (!name) return add("kata", "fail", `${file} names no [project] name.`, `Add [project] name = "<kata project>" to ${file}.`);
			if (!which("kata")) return add("kata", "unknown", `bound to ${name} in .kata.toml; kata isn't on PATH to confirm it exists.`, null, { project: name });
			const r = await run(["kata", "projects", "show", name, "--json"], { cwd: root, env, timeout: 10_000 });
			let uid: unknown = null;
			try { const parsed: unknown = JSON.parse(r.out); const info = isObject(parsed) ? parsed.project : null; uid = isObject(info) ? info.uid : null; } catch {}
			if (r.code && kataNotFound(r)) { const m = missingProject(name); add("kata", "fail", m.text, m.next, { project: name }); }
			else if (r.code) add("kata", "fail", `kata projects show ${name} failed: ${r.err || r.out || r.code}`, `Check the name in ${file} against kata projects list.`, { project: name });
			else if (!uid) add("kata", "unknown", `bound to ${name}; kata projects show gave no project back.`, null, { project: name });
			else add("kata", "ok", `bound to kata project ${name}`, null, { project: name, uid });
		});

		// Whether kata's daemon has a Docbank, where the loop keeps a landed issue's cited evidence as attachments. kata has no
		// read for it, so doctor asks to link a Docbank path that isn't there to the project's first issue: not_configured says no
		// Docbank, not_found says there is one, and nothing is ever attached either way.
		await check("docbank", async () => {
			if (!existsSync(join(root, ".kata.toml")) || !which("kata")) return; // the kata finding says what is wrong
			const issues = await run(["kata", "list", "--status", "all", "--limit", "1", "--json"], { cwd: root, env, timeout: 10_000 });
			let ref: string | null = null;
			try { const parsed: unknown = JSON.parse(issues.out); const first = isObject(parsed) && Array.isArray(parsed.issues) ? parsed.issues[0] : null; ref = isObject(first) && typeof first.short_id === "string" ? first.short_id : null; } catch {}
			if (!ref) return add("docbank", "unknown", "whether kata has a Docbank can't be told: the project has no issue to ask about.");
			const r = await run(["kata", "docbank", "attachments", "link", ref, "/roundhouse-doctor/probe-no-such-file", "--json"], { cwd: root, env, timeout: 10_000 });
			const said = `${r.err}\n${r.out}`;
			if (said.includes("docbank_not_found")) add("docbank", "ok", "kata has a Docbank: the files an issue's handoffs cite of its .evidence/ are kept as the issue's attachments once it lands", null, { configured: true });
			else if (said.includes("docbank_not_configured")) add("docbank", "note", "kata has no Docbank: a landed issue's .evidence/ goes with its worktree, and the loop says so once per run", null, { configured: false });
			else add("docbank", "unknown", `whether kata has a Docbank can't be told: ${(r.err || r.out || `status ${r.code}`).slice(-300)}`);
		});

		// A link init makes: ok when it resolves to this tool's file (or a copy with the same content; on Windows a junction,
		// or roundhouse's own copy while it is up to date), fail when missing, dangling, a plain file, a stale copy or another content.
		const link = (area: string, dest: string, want: string, fix: string, aside: string) => {
			let st = null;
			try { st = lstatSync(dest); } catch {}
			if (!st) return add(area, "fail", `${dest} is missing.`, fix, { path: dest, target: null });
			if (!st.isSymbolicLink() && ownCopy(dest, env)) {
				if (!sameContent(dest, want)) return add(area, "fail", `${dest} is roundhouse's copy of ${want} (this system refuses symlinks), and that file has changed since: it serves the old content.`, fix, { path: dest, target: null, copy: true, thisTool: false });
				return add(area, "ok", `${dest} is a copy of this tool's ${want} (this system refuses symlinks)`, null, { path: dest, target: null, copy: true, thisTool: true });
			}
			if (!st.isSymbolicLink()) return add(area, "fail", `${dest} is a file, not roundhouse's link: it doesn't follow tool updates.`, `${aside}, then ${fix[0].toLowerCase()}${fix.slice(1)}`, { path: dest, target: null });
			const target = readlinkSync(dest);
			if (!existsSync(dest)) return add(area, "fail", `${dest} points to ${target}, which doesn't exist.`, fix, { path: dest, target });
			const resolved = realpathSync(dest), same = resolved === realpathSync(want);
			if (!same && !sameContent(dest, want)) return add(area, "fail", `${dest} → ${target} resolves to ${resolved}, which differs from this tool's ${want}: it serves other content than the tool's.`, fix, { path: dest, target, resolved, thisTool: false });
			add(area, "ok", `${dest} → ${target}${same ? "" : ` (a copy of this tool's ${want})`}`, null, { path: dest, target, thisTool: true });
		};
		await check("links", () => {
			const relink = `Run roundhouse init in ${root}: it relinks a link that points nowhere or to other content, refreshes a copy of its own and never overwrites a file.`;
			link("links", join(root, KATA_EXT), join(tool, KATA_SOURCE), relink, "git rm it (or move it aside)");
			for (const name of readdirSync(join(tool, PROMPTS)).filter((n) => n.endsWith(".md")).sort()) {
				const own = join(root, ".omp/commands", name);
				if (existsSync(own)) add("links", "ok", `${own} overrides /${name.slice(0, -3)} for this project`, null, { path: own, override: true });
				else link("links", join(ompAgentDir(env), "prompts", name), join(tool, PROMPTS, name), relink, "Move it aside");
			}
			// A shared file a worktree holds as a copy goes one way: from the main checkout, at each launch.
			const copies = ownCopies(env).filter((c) => c.kind === "shared" && c.source.startsWith(`${root}${sep}`));
			const files = [...new Set(copies.map((c) => relative(root, c.source)))];
			if (files.length) add("links", "note", `${files.length === 1 ? "a shared file is a copy" : `${files.length} shared files are copies`} in worktrees (this system refuses symlinks): ${files.join(", ")}. Edits to one in a worktree don't reach the main checkout; the main checkout's reach each worktree at its next launch.`, null, { files, copies: copies.map((c) => c.path) });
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
			if (config?.publish === "merge-request") findings.push(...await prFindings({ run, cwd: root, env, which, autoMerge: config.autoMerge }));
		});
		// publish "merge-request": CI is main's check, so a main with no CI status at all can't be told green or red (the loop treats it as unknown).
		await check("main CI", async () => {
			if (config?.publish !== "merge-request" || !which("gh")) return;
			let ci;
			try { ci = await readCi({ run, cwd: root, env }, "main"); } catch (e) { return add("main CI", "unknown", `couldn't read the CI status of main on GitHub: ${messageOf(e)}`); }
			const at = ci.sha?.slice(0, 12), data = { sha: ci.sha, kind: ci.kind };
			if (ci.kind === "none") add("main CI", "unknown", `main (${at}) has no CI status on GitHub: no check run or status is reported for it, so whether it is green isn't known. The loop treats main as unchecked, not as failing.`, "Make a workflow run on pushes to main (on: push, not only pull_request), or add the commit status your checks report.", data);
			else if (ci.kind === "failed") add("main CI", "fail", `CI fails on main (${at}): ${(ci.checks ?? []).map((c) => c.name).join(", ") || ci.text}.`, "Fix main on a branch and merge it; a running loop files a repair issue.", { ...data, checks: ci.checks });
			else if (ci.kind === "ok") add("main CI", "ok", `CI passes on main (${at})`, null, data);
			else if (ci.kind === "pending") add("main CI", "ok", `CI is still running on main (${at})`, null, data);
			else add("main CI", "unknown", `couldn't read the CI status of main on GitHub: ${ci.text}.`, null, data);
		});

		await check("lock", () => {
			if (!config?.lock) return;
			// The loop spawns it as given: a name with no path separator is looked up on PATH, any other path from the repo root.
			const { path, onPath } = lockLocation(config.lock, root, which, platform);
			if (onPath) {
				if (!path) add("lock", "fail", `${CONFIG} names lock ${config.lock}, which isn't on PATH (a lock with no / is looked up there).`, `Put ${config.lock} on PATH, name the file by its path (./${config.lock}), or remove lock from ${CONFIG}.`, { lock: config.lock, path: null });
				else add("lock", "ok", `lock ${config.lock} is on PATH at ${path}; its holder isn't asked (that runs project code).`, null, { path });
				return;
			}
			let st: Stats | null = null;
			if (path) try { st = statSync(path); } catch {}
			if (!st) add("lock", "fail", `${CONFIG} names lock ${config.lock}, which doesn't exist.`, `Create ${path} (an executable taking acquire, release, recover or holder), or remove lock from ${CONFIG}.`);
			else if (platform !== "win32" && !(st.mode & 0o111)) add("lock", "fail", `lock ${path} isn't executable.`, `chmod +x ${path}`); // Windows has no execute bits: its mode says nothing
			else add("lock", "ok", `lock ${path} exists; its holder isn't asked (that runs project code).`, null, { path });
		});

		// Identity and state dir: read only (projectState makes, moves and repairs nothing); every problem names its next step.
		const state: { dir: string | null } = { dir: null };
		await check("identity", async () => {
			const s = await projectState({ common, root }, { env, run: (cmd, o) => run(cmd, { ...o, env: genv }) });
			if (s.ok) { state.dir = s.dir; return add("identity", "ok", `identity ${s.id}, state in ${s.dir}${s.moved ? ` (this checkout moved from ${s.moved}; the next roundhouse command that writes state records it)` : ""}`, null, { id: s.id, dir: s.dir, moved: s.moved }); }
			const data = { kind: s.kind, id: s.id, candidates: s.candidates };
			if (s.kind === "absent") return add("identity", "note", `${s.why}: roundhouse init sets it up.`, s.next, data);
			add("identity", "fail", `${s.why}.`, s.next, data);
		});
		const { dir } = state; // null without usable state: the checks that read it are skipped (the identity finding says why)
		// The tracker source in one line, from the last pass's record (src/issues/sources.ts): never runs the command.
		if (config && dir) await check("source", () => {
			if (!config.source) return add("source", "note", "not configured: no tracker decides which tickets are yours (docs/sources.md)", null, { configured: false });
			const s = sourceState(dir), text = `configured (${config.source.command}, every ${config.source.every} s); last sync: ${sourceLine(s, Date.now())}`;
			if (s.ok === false) return add("source", "fail", text, `Run the command in ${root} to see its error, fix it or source.command in ${CONFIG}, then roundhouse sync.`, { configured: true, ...s });
			add("source", "ok", text, null, { configured: true, ...s });
		});
		// mcpServers as sessions get it; omp's version isn't asked (only bun's is): the loop's startup refuses an omp older
		// than MIN_OMP_MCP, or one whose version it can't read, with the limit set.
		if (config) await check("mcp", () => {
			if (!config.mcpServers) return add("mcp", "note", "not limited: sessions load every MCP server omp discovers (mcpServers in docs/configuration.md limits them)", null, { servers: null });
			add("mcp", "ok", `sessions and their subagents load only MCP servers ${config.mcpServers.join(", ")} (needs omp ${MIN_OMP_MCP} or newer; the loop's start refuses an older one). This limits MCP discovery, not what a session's shell can reach.`, null, { servers: config.mcpServers });
		});
		if (dir) await check("loop", () => {
			const ownerFile = join(dir, "loop.lock/owner.json");
			let owner: Record<string, unknown> | null = null;
			try { const parsed: unknown = readJson(ownerFile, null); owner = isObject(parsed) ? parsed : null; } catch (e) { return add("loop", "unknown", `${ownerFile} is unreadable (${messageOf(e)}): can't tell whether a loop runs.`, null, { running: null }); }
			const running = ownerAlive(owner, alive);
			if (running && owner) return add("loop", "ok", `running (pid ${owner.pid}${owner.slots ? `, ${owner.slots} slots` : ""}${owner.session ? `, Tern session ${owner.session}` : ""})`, null, { running, pid: owner.pid, session: owner.session ?? null });
			add("loop", "ok", "stopped", null, { running: false });
			let err: unknown = null;
			try { err = readJson(join(dir, "start-error.json"), null); } catch {}
			if (isObject(err) && err.error) add("loop", "fail", `its last start failed: ${err.error}`, "Fix that, then Start the loop in the Roundhouse block.", { startError: err });
		});

		if (dir) await check("state", () => {
			// Corrupt durable state stops the loop at startup; its own wording says what to do.
			const parts: [string, (file: string) => unknown][] = [["counters.json", makeCounters], ["checks.json", makeChecks]];
			for (const [file, make] of parts) {
				try { make(join(dir, file)); } catch (e) { add("state", "fail", `${join(dir, file)} is unreadable (${messageOf(e)}): the loop refuses to start.`, "Left untouched: fix or delete it, then start again.", { file: join(dir, file) }); }
			}
		});

		if (dir) await check("main check", async () => {
			const sha = (await git(root, "rev-parse", "--verify", "--quiet", "refs/heads/main")).out;
			if (!sha) return;
			let checks: Record<string, unknown> = {};
			try { const parsed: unknown = readJson(join(dir, "checks.json"), {}); checks = isObject(parsed) ? parsed : {}; } catch { return; } // reported under state
			const entry = isObject(checks.results) ? checks.results[sha] : undefined, repair = isObject(checks.repair) ? checks.repair : null;
			const status = isObject(entry) ? entry.status ?? null : null; // the loop records ok | fail | unknown (src/loop/main-check.ts makeChecks)
			if (status === "fail") add("main check", "fail", `main ${sha.slice(0, 12)} fails its check${repair ? `: the loop admits only repair issue ${repair.issue} until it passes` : ""}.`, repair ? `kata show ${repair.issue}` : "Fix main's check on a branch and merge it.", { sha, status, repair });
			else if (status === "ok") add("main check", "ok", `main ${sha.slice(0, 12)} passes its check`, null, { sha, status });
			else if (status === "unknown") add("main check", "unknown", `main ${sha.slice(0, 12)}'s last check was inconclusive (interrupted or couldn't run); a running loop checks it again.`, null, { sha, status });
			else add("main check", "unknown", `main ${sha.slice(0, 12)} hasn't been checked by a loop yet (the doctor never runs it).`, null, { sha, status });
		});

		if (dir) await check("runs", () => {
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

		// What closed issues left behind: worktrees, branches and stashes (src/projects/leftovers.ts, which roundhouse cleanup acts on).
		// Never a fail: they don't stop the loop, and removing one is the user's call, so each is an unknown with the
		// command that would (or the one that looks first).
		await check("leftovers", async () => {
			if (!config) return add("leftovers", "unknown", `worktrees, branches and stashes of closed issues can't be listed until ${CONFIG} is valid.`);
			if (!hasMain) return; // "safe" means in main; the repo finding already says there's none
			const found = await listLeftovers({ root, worktrees: config.worktrees, git, run, env, which });
			if (!found.items) return add("leftovers", "unknown", found.unknown);
			for (const i of found.items) add("leftovers", "unknown", i.text, i.next, i.data);
			if (!found.items.length) add("leftovers", "ok", "no worktree, branch or stash of a closed issue is left behind", null, { count: 0 });
		});
	}

	// After the config: the keep-awake finding states the level the config sets; holdWhenLocked needs screen-lock detection,
	// without which the loop refuses to start (src/loop/loop.ts), in the same words.
	await check("platform", () => {
		const { config, sources } = ctx;
		const features = platformFeatures({ platform, which, env });
		findings.push(...platformFindings(features, config?.keepAwake ?? null));
		const held = config && ctx.repo && heldWithoutDetection(config, sources, features.screenLock, ctx.repo.root, env);
		if (held) add("platform", "fail", held.text, `Set holdWhenLocked to false in ${held.file}.`, { holdWhenLocked: true, file: held.file });
	});

	await check("tool", async () => {
		const version = toolVersion(tool);
		// Only the tool's own checkout: in a copy with no .git, git would walk up to whatever repo holds the folder.
		const sha = existsSync(join(tool, ".git")) ? (await git(tool, "rev-parse", "--verify", "--quiet", "HEAD")).out || null : null;
		add("tool", "ok", `roundhouse ${version ?? "version unknown"} at ${tool}${sha ? ` (git ${sha.slice(0, 12)})` : ""}`, null, { path: tool, version, sha });
		const onPath = which("roundhouse");
		let real: string | null = null;
		try { real = onPath ? realpathSync(onPath) : null; } catch {}
		// one copy whatever the spelling: on Windows the launcher PATH finds is bin\roundhouse.cmd, in any case or separator
		const same = ["roundhouse", ...(platform === "win32" ? ["roundhouse.cmd"] : [])].some((n) => samePath(real, join(tool, "bin", n), platform));
		if (!onPath) add("tool", "unknown", "roundhouse isn't on PATH in this shell; the loop's sessions get its bin/ anyway.", null, { onPath: null });
		else add("tool", "ok", `roundhouse on PATH: ${onPath}${same ? "" : ` → ${real ?? "nowhere"} (a different copy from this one)`}`, null, { onPath, real });
		add("tool", "unknown", "the Tern plugin's installed copy isn't checked: asking tern could start its daemon. tern plugin list shows it.");
	});

	const rank: Record<Finding["status"], number> = { fail: 0, unknown: 1, note: 2, ok: 3 };
	findings.sort((a, b) => rank[a.status] - rank[b.status]); // stable: areas keep their order within a status
	const failed = findings.filter((f) => f.status === "fail").length;
	if (json) stdout(JSON.stringify({ ok: !failed, failed, findings }, null, 2));
	else {
		const mark: Record<Finding["status"], string> = { fail: "✗", unknown: "?", note: "·", ok: "✓" };
		stdout([failed ? `${failed} problem${failed === 1 ? "" : "s"} to fix:` : "Nothing to fix.",
			...findings.flatMap((f) => [`${mark[f.status]} ${f.area}: ${f.text}`, ...(f.next ? f.next.split("\n").map((l, i) => `    ${i ? "" : "next: "}${l}`) : [])])].join("\n"));
	}
	return failed ? 1 : 0;
}
