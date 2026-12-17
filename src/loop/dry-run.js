// roundhouse --dry-run [--slots N] [--json]: what the loop would launch now and why every other open issue
// is skipped, with N slots (default: the running loop's own count, from its lock's owner.json; with no loop, 2). It runs the loop's own admission (makeFill over roundhouse next, never --claim) against the
// saved state, with launches kept in memory. Read-only: no claims, no kata writes, nothing created or
// changed in .git/roundhouse, no lock, no model calls (with judgeType systemone it starts the route's omp gateway to read its model list, never a chat call), no Tern. Pending replies (replied/) are applied to
// the counters in memory only, as a loop applies them before admitting; a running loop that --pause paused
// admits nothing. Clash detection, which needs the judge model, isn't shown: a generator listed here may
// still wait for a running one. With a route, neither is each launch's model tier: that needs its judge; with judgeType systemone, each tier's selector is looked up in the gateway's model list. An issue for
// review whose branch main already has, published by roundhouse merge, is skipped: the loop settles it without an
// evaluator (publishedWork in src/publish/published.js); so is one whose branch head roundhouse merge submitted as a pull request (publish "merge-request"):
// the loop moves it to approved. An approved issue is skipped with its pull request: the loop follows it, in no slot.
// With no loop running, leftover run records count as the next loop's startup recovery will leave them
// (src/loop/loop.js): claiming as blocked (no slot, issue not launched), claimed or launching before its tab opened as
// gone, with the claim released when it is still theirs.
// --json prints the same as one object (the Tern block's Start preview): { slots, inUse: [{role, id}],
// main: { broken: sha | null }, paused, launch: [{role, id, title, preset (the omp preset its role starts on, when one is configured)}], skipped: [{id, title, why}], notChecked, tiers (with judgeType systemone): [{tier, selector, listed: found | not found | not checked}],
// source (with one configured): the last sync pass (src/issues/sources.js sourceState) },
// or { error } with exit 1 (paths under HOME in it with ~: the block shows it). It never runs the source command.
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs, usage } from "../cli/args.js";
import { loadConfig, judgeTypeOf, TIERS } from "../config/load.js";
import { presetRefusal, readOmpModels, resolvePresets } from "../config/models.js";
import { gatewayModels, makeGateway, selectorListed } from "../integrations/gateway.js";
import { issueStatus, releasedRow } from "../issues/status.js";
import { claimState, makeFill, skipReason } from "./admission.js";
import { budgetReason, readBudgets } from "./budget.js";
import { makeCounters, pendingClears } from "./counters.js";
import { makeChecks } from "./main-check.js";
import { loadRecords } from "./records.js";
import { trunkRefusal } from "../projects/setup.js";
import { publishedWork, submittedWork } from "../publish/published.js";
import { readJson } from "../runtime/files.js";
import { lockOwner, ownerAlive } from "../runtime/owner-lock.js";
import { homeText } from "../runtime/platform.js";
import { runCommand, commandOut, commands } from "../runtime/command.js";
import { nextRun } from "./next.js";
import { sourceState } from "../issues/sources.js";

// With model.judgeType systemone, each tier's selector against the model list of the route's omp gateway (GET /v1/models, no model
// call): "found", "not found", or "not checked" (the list can't decide it, or the gateway couldn't start or answer).
async function tierLookup(route, { spawn, env }) {
	let models = null;
	const gateway = makeGateway({ spawn, env, cwd: tmpdir(), after: () => {} }); // one try: no restart
	try { models = await gatewayModels(gateway); } catch {} finally { gateway.close(); }
	return TIERS.map((tier) => {
		const listed = models && selectorListed(models, route.tiers[tier]);
		return { tier, selector: route.tiers[tier], listed: listed == null ? "not checked" : listed ? "found" : "not found" };
	});
}

// argv as after `roundhouse` (--dry-run [--slots N] [--json]); returns the exit code. Its commands run in cwd with env
// through run, and it prints through stdout/stderr, so tests run it in-process (test/support/loop-harness.js).
export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, spawn = Bun.spawn, stdout = console.log, stderr = console.error }) {
	const args = parseArgs(argv);
	if (args.error) { stderr(args.error); return 2; }
	if (args.help) { stdout(usage); return 0; }
	// A dry run only reads: a control beside it would be silently dropped.
	if (args.stop || args.pause || args.resume) { stderr(`--dry-run takes no --stop, --pause or --resume: it changes nothing.\n${usage}`); return 2; }
	try { await report({ args, cwd, env, run, spawn, stdout }); return 0; } catch (e) {
		if (args.json) stdout(JSON.stringify({ error: homeText(e.message, env.HOME) }));
		else stderr(e.message);
		return 1;
	}
}

async function report({ args, cwd, env, run, spawn, stdout }) {
	const common = await run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, env });
	if (common.code) throw new Error("Run roundhouse inside the project's git repository.");
	const root = resolve(common.out, ".."), dir = join(common.out, "roundhouse");
	const { kata } = commands(run, { cwd: root, env });
	const list = (v) => (Array.isArray(v) ? v : v?.issues ?? []);

	const config = loadConfig(root, env);
	const refused = await trunkRefusal((cmd) => run(cmd, { cwd: root, env }));
	if (refused) throw new Error(refused);
	// A configured preset omp doesn't have refuses the loop's start (src/loop/loop.js): the same read of omp's config, no model call.
	const presets = resolvePresets(config.model);
	if (Object.values(presets).some(Boolean)) {
		const why = presetRefusal(await readOmpModels((cmd, o) => run(cmd, { ...o, env }), root), presets, () => "the config");
		if (why) throw new Error(`The loop would refuse to start: ${why}`);
	}
	// Corrupt state throws here and is reported; a missing file reads as empty and is not created.
	const counters = makeCounters(join(dir, "counters.json"), config.limits), checks = makeChecks(join(dir, "checks.json"));
	for (const id of pendingClears(dir)) counters.forget(id); // what the loop applies before it admits; nothing written
	// Paused only while the pause file names the running loop's run, as the loop itself reads it.
	const owner = lockOwner(join(dir, "loop.lock"));
	const pauseRun = (() => { try { return readJson(join(dir, "paused"), null)?.run; } catch { return undefined; } })();
	const live = ownerAlive(owner);
	const paused = live && owner.run != null && pauseRun === owner.run;
	const slots = !args.slotsGiven && live && Number.isSafeInteger(owner.slots) && owner.slots >= 1 ? owner.slots : args.slots;
	const loaded = loadRecords(join(dir, "runs"));
	if (loaded.unreadable.length) throw new Error(`Unreadable run records (the loop would refuse to start):\n  ${loaded.unreadable.join("\n  ")}`);
	const freed = (r) => !live && (r.state === "claimed" || (r.state === "launching" && !r.launch?.started)); // its tab never opened
	const records = loaded.records.filter((r) => !freed(r)).map((r) => (!live && r.state === "claiming" ? { ...r, state: "blocked" } : r));
	const active = records.filter((r) => !["blocked", "recovery"].includes(r.state)); // what holds a slot

	const open = list(await kata("list", "--limit", "0"));
	// Recovery gives a freed record's claim back only while it is still the record's (claimState); in memory here.
	const released = [];
	for (const [k, i] of open.entries()) {
		const r = loaded.records.find((r) => freed(r) && r.id === i.short_id);
		if (r && claimState({ issue: i }, r.role, r.token) === "ours") { open[k] = releasedRow(i); released.push(r.id); }
	}
	// The loop settles these before an evaluator is planned (settlePublished): closed, or asked about their open acceptance;
	// or, submitted as a pull request at their branch's head, moved to approved.
	const settled = new Map();
	const git = (cmd) => run(cmd, { cwd: root, env });
	const prOf = (sub) => `pull request #${sub.pr.number}${sub.pr.url ? ` (${sub.pr.url})` : ""}`;
	for (const i of open.filter((i) => issueStatus(i) === "review")) {
		const branch = i.metadata?.["work.branch"], p = await publishedWork(dir, branch, git);
		if (p) { settled.set(i.short_id, `${p.was}: the loop settles it without another evaluator`); continue; }
		const sub = submittedWork(dir, branch);
		if (sub && (await git(["git", "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).out === sub.sha) settled.set(i.short_id, `${branch} was submitted as ${prOf(sub)}: the loop moves it to approved and follows it, without another evaluator`);
	}
	// approved: the pull request the loop follows each round (src/loop/loop.js followPulls), from roundhouse merge's record
	const merging = new Map(open.filter((i) => issueStatus(i) === "approved").map((i) => [i.short_id, submittedWork(dir, i.metadata?.["work.branch"])])
		.filter(([, sub]) => sub).map(([id, sub]) => [id, `${prOf(sub)}, submitted ${sub.at}`]));
	const limit = (role, id) => {
		if (role === "evaluator" && settled.has(id)) return settled.get(id);
		const spent = budgetReason(config.budget, join(dir, "log.jsonl"), id, readBudgets(dir)[id]);
		if (spent) return spent;
		return counters.state.escalated[id] ? null : counters.blockedReason(role, id); // escalated and back in ready: answered, the loop clears it
	};

	const launches = [];
	await makeFill({
		slots: () => slots,
		occupied: () => active.length + launches.length,
		busy: () => [...records.map((r) => r.id), ...launches.map((l) => l.id)],
		draining: () => paused,
		gate: () => checks.gate(),
		nextIssue: async ({ exclude, only }) => {
			const a = [...exclude.flatMap((id) => ["--exclude", id]), ...released.flatMap((id) => ["--released", id]), ...(only ? ["--only", only] : [])];
			return commandOut(["roundhouse", "next"], await nextRun(a, { cwd: root, env, run }));
		},
		reserve: (role, id) => ({ role, id }),
		unreserve() {},
		clash: () => null,
		onClash() {},
		allowed: (role, id) => !limit(role, id),
		launch(rec) { launches.push(rec); return true; },
	})();

	const ready = new Set(list(await kata("ready", "--limit", "0")).map((i) => i.short_id));
	const title = new Map(open.map((i) => [i.short_id, i.title]));
	const children = new Map();
	for (const i of open.filter((i) => i.labels?.includes("source"))) children.set(i.short_id, (await kata("show", i.short_id)).children);
	const ctx = { open, ready, gate: checks.gate(), limit, slots, inUse: active.length, paused, merging, children };
	const picked = new Set(launches.map((l) => l.id));
	const skipped = open.filter((i) => !picked.has(i.short_id)).map((i) => ({ id: i.short_id, title: i.title ?? "", why: skipReason(i, ctx) }));
	const notChecked = "whether a generator would wait for a running one (clash detection needs the judge model)"
		+ (config.route ? "; each launch's model tier (routing asks the SystemOne judge at launch)" : "");
	const tiers = config.route && judgeTypeOf(config.model) === "systemone" ? await tierLookup(config.route, { spawn, env }) : null;
	const source = config.source ? sourceState(dir) : null; // read only: the dry run never runs the source command
	if (args.json) {
		stdout(JSON.stringify({
			slots, inUse: active.map((r) => ({ role: r.role, id: r.id })), main: { broken: checks.state.broken?.sha ?? null }, paused,
			launch: launches.map((l) => ({ role: l.role, id: l.id, title: title.get(l.id) ?? "", ...(presets[l.role] && { preset: presets[l.role] }) })), skipped, notChecked, ...(tiers && { tiers }), ...(source && { source }),
		}));
	} else {
		const main = checks.state.broken ? `main fails the check at ${checks.state.broken.sha.slice(0, 8)}` : "main not failing";
		stdout(`Dry run: ${slots} slot${slots === 1 ? "" : "s"}, ${active.length} in use${active.length ? ` (${active.map((r) => `${r.role} ${r.id}`).join(", ")})` : ""}; ${main}. Nothing was claimed or changed.`);
		if (paused) stdout("The running loop is paused (roundhouse --resume resumes it): it launches nothing.");
		if (source) stdout(`Source: configured (${config.source.command}); ${source.ok === null ? "not synced yet" : `last synced ${new Date(source.at).toISOString()}${source.ok ? "" : `, failing: ${source.error}`}`}. The dry run runs no source command.`);
		stdout(launches.length ? "Would launch:" : "Would launch nothing.");
		for (const l of launches) stdout(`  ${l.role.padEnd(9)} ${l.id}  ${title.get(l.id) ?? ""}${presets[l.role] ? `  (preset ${presets[l.role]})` : ""}`);
		if (skipped.length) stdout("Skipped:");
		for (const s of skipped) stdout(`  ${s.id}  ${s.why}`);
		if (tiers) {
			stdout("Tier models, in the route's gateway model list:");
			for (const t of tiers) stdout(`  ${t.tier.padEnd(9)} ${t.selector}  ${t.listed}`);
		}
		stdout(`Not checked: ${notChecked}.`);
	}
}
