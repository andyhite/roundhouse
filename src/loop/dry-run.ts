// roundhouse --dry-run [--slots N] [--json]: what the loop would launch now and why every other open issue
// is skipped, with N slots (default: the running loop's own count, from its lock's owner.json; with no loop, 2). It runs the loop's own admission (makeFill over roundhouse next, never --claim) against the
// saved state, with launches kept in memory. Read-only: no claims, no kata writes, nothing created or
// changed in the state dir, no lock, no model calls (with judgeType systemone it starts the route's omp gateway to read its model list, never a chat call), no Tern. Pending replies (replied/) are applied to
// the counters in memory only, as a loop applies them before admitting; a running loop that --pause paused
// admits nothing. Clash detection, which needs the judge model, isn't shown: a generator listed here may
// still wait for a running one. With a route, neither is each launch's model tier: that needs its judge; with judgeType systemone, each tier's selector is looked up in the gateway's model list. An issue for
// review whose branch main already has, published by roundhouse merge, is skipped: the loop settles it without an
// evaluator (publishedWork in src/publish/published.ts); so is one whose branch head roundhouse merge submitted as a pull request (publish "merge-request"):
// the loop moves it to approved. An approved issue is skipped with its pull request: the loop follows it, in no slot.
// With no loop running, leftover run records count as the next loop's startup recovery will leave them
// (src/loop/loop.ts): claiming as blocked (no slot, issue not launched), claimed or launching before its tab opened as
// gone, with the claim released when it is still theirs.
// --checkout <uuid> (the Dashboard's Start preview): refused, before any of the project's config, state or queue is read,
// unless the checkout cwd is in holds that identity now (another project may have taken the listed path).
// --json prints the same as one object (the Tern block's Start preview): { slots, inUse: [{role, id}],
// main: { broken: sha | null }, paused, launch: [{role, id, title, preset (the omp preset its role starts on, when one is configured)}], skipped: [{id, title, why}], notChecked, tiers (with judgeType systemone): [{tier, selector, listed: found | not found | not checked}],
// source (with one configured): the last sync pass (src/issues/sources.ts sourceState) },
// or { error } with exit 1 (paths under HOME in it with ~: the block shows it), with refused: "checkout" for a --checkout
// mismatch. It never runs the source command.
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs, usage } from "../cli/args.ts";
import { loadConfig, judgeTypeOf, TIERS } from "../config/load.ts";
import { presetRefusal, readOmpModels, resolvePresets } from "../config/models.ts";
import { gatewayModels, makeGateway, selectorListed } from "../integrations/gateway.ts";
import { issueStatus, releasedRow } from "../issues/status.ts";
import { claimState, makeFill, skipReason } from "./admission.ts";
import { budgetReason, readBudgets } from "./budget.ts";
import { makeCounters, pendingClears } from "./counters.ts";
import { makeChecks } from "./main-check.ts";
import { loadRecords } from "./records.ts";
import { trunkRefusal } from "../projects/setup.ts";
import { publishedWork, submittedWork } from "../publish/published.ts";
import { readJson } from "../runtime/files.ts";
import { lockOwner, ownerAlive } from "../runtime/owner-lock.ts";
import { homeText } from "../runtime/platform.ts";
import { checkoutOf, projectState } from "../runtime/project-state.ts";
import { runCommand, commandOut, commands } from "../runtime/command.ts";
import { nextRun } from "./next.ts";
import { sourceState } from "../issues/sources.ts";
import { isObject } from "../config/load.ts";
import type { RouteConfig } from "../config/load.ts";
import type { LoopArgs } from "../cli/args.ts";
import type { CommandOptions } from "../runtime/command.ts";
import { issuesOf } from "../issues/status.ts";
import type { KataIssue } from "../issues/status.ts";
import type { RunRecord } from "./records.ts";
import { messageOf } from "./types.ts";
import type { Role, Run } from "./types.ts";
import { bunSpawn } from "./loop.ts";
import type { LoopSpawn } from "./loop.ts";

// With model.judgeType systemone, each tier's selector against the model list of the route's omp gateway (GET /v1/models, no model
// call): "found", "not found", or "not checked" (the list can't decide it, or the gateway couldn't start or answer).
async function tierLookup(route: RouteConfig, { spawn, env }: { spawn: LoopSpawn; env: NodeJS.ProcessEnv }) {
	const selectors: Record<string, string> = route.tiers;
	let models: Awaited<ReturnType<typeof gatewayModels>> | null = null;
	const gateway = makeGateway({ spawn, env, cwd: tmpdir(), after: () => {} }); // one try: no restart
	try { models = await gatewayModels(gateway); } catch {} finally { gateway.close(); }
	return TIERS.map((tier) => {
		const listed = models && selectorListed(models, selectors[tier]);
		return { tier, selector: selectors[tier], listed: listed == null ? "not checked" : listed ? "found" : "not found" };
	});
}

// argv as after `roundhouse` (--dry-run [--slots N] [--json] [--checkout <uuid>]); returns the exit code. Its commands run in cwd with env
// through run, and it prints through stdout/stderr, so tests run it in-process (test/support/loop-harness.js).
export interface DryRunDeps {
	argv: string[];
	cwd?: string;
	env?: NodeJS.ProcessEnv;
	run?: Run;
	spawn?: LoopSpawn;
	stdout?: (text: string) => void;
	stderr?: (text: string) => void;
}
export async function main({ argv, cwd = process.cwd(), env = process.env, run = runCommand, spawn = bunSpawn, stdout = console.log, stderr = console.error }: DryRunDeps): Promise<number> {
	const parsed = parseArgs(argv);
	if (parsed.error !== undefined) { stderr(parsed.error); return 2; }
	const args = parsed;
	if (args.help) { stdout(usage); return 0; }
	// A dry run only reads: a control beside it would be silently dropped.
	if (args.stop || args.pause || args.resume) { stderr(`--dry-run takes no --stop, --pause or --resume: it changes nothing.\n${usage}`); return 2; }
	try { await report({ args, cwd, env, run, spawn, stdout }); return 0; } catch (e) {
		if (args.json) stdout(JSON.stringify({ error: homeText(messageOf(e), env.HOME), ...(isObject(e) && e.refused === "checkout" && { refused: "checkout" }) }));
		else stderr(messageOf(e));
		return 1;
	}
}

async function report({ args, cwd, env, run, spawn, stdout }: { args: LoopArgs; cwd: string; env: NodeJS.ProcessEnv; run: Run; spawn: LoopSpawn; stdout: (text: string) => void }) {
	const checkout = await checkoutOf(run, cwd, env);
	if (!checkout) throw new Error("Run roundhouse inside the project's git repository.");
	// Read only: a repo with no usable state is one the loop refuses to start in, so say that instead of previewing a launch.
	const state = await projectState(checkout, { env, run });
	if (args.checkout && state.id !== args.checkout) throw Object.assign(new Error(state.ok || state.id
		? `${state.root} is project ${state.id} now, not ${args.checkout}: its checkout moved or was replaced. Nothing of it was read. Point ${args.checkout} at where its checkout is now (roundhouse projects set <project> --path <dir>), then try again.`
		: `${state.root} can't be confirmed as project ${args.checkout}: ${state.why}. ${state.next}`), { refused: "checkout" });
	if (!state.ok) throw new Error(`The loop would refuse to start: ${state.why}. ${state.next}`);
	const { root, dir } = state;
	const { kata } = commands(run, { cwd: root, env });

	const config = loadConfig(root, env);
	const refused = await trunkRefusal((cmd) => run(cmd, { cwd: root, env }));
	if (refused) throw new Error(refused);
	// A configured preset omp doesn't have refuses the loop's start (src/loop/loop.ts): the same read of omp's config, no model call.
	const presets = resolvePresets(config.model);
	if (Object.values(presets).some(Boolean)) {
		const why = presetRefusal(await readOmpModels((cmd: string[], o?: CommandOptions) => run(cmd, { ...o, env }), root), presets, () => "the config");
		if (why) throw new Error(`The loop would refuse to start: ${why}`);
	}
	// Corrupt state throws here and is reported; a missing file reads as empty and is not created.
	const counters = makeCounters(join(dir, "counters.json"), config.limits), checks = makeChecks(join(dir, "checks.json"));
	for (const id of pendingClears(dir)) counters.forget(id); // what the loop applies before it admits; nothing written
	// Paused only while the pause file names the running loop's run, as the loop itself reads it.
	const owner = lockOwner(join(dir, "loop.lock"));
	const pauseRun = (() => { try { const p = readJson(join(dir, "paused"), null); return isObject(p) ? p.run : undefined; } catch { return undefined; } })();
	const live = ownerAlive(owner), ownerRun = owner?.run, ownerSlots = owner?.slots;
	const paused = live && ownerRun != null && pauseRun === ownerRun;
	const slots = !args.slotsGiven && live && typeof ownerSlots === "number" && Number.isSafeInteger(ownerSlots) && ownerSlots >= 1 ? ownerSlots : args.slots;
	const loaded = loadRecords(join(dir, "runs"));
	if (loaded.unreadable.length) throw new Error(`Unreadable run records (the loop would refuse to start):\n  ${loaded.unreadable.join("\n  ")}`);
	const freed = (r: RunRecord) => !live && (r.state === "claimed" || (r.state === "launching" && !r.launch?.started)); // its tab never opened
	const records = loaded.records.filter((r) => !freed(r)).map((r) => (!live && r.state === "claiming" ? { ...r, state: "blocked" } : r));
	const active = records.filter((r) => !["blocked", "recovery"].includes(r.state)); // what holds a slot

	const open: KataIssue[] = issuesOf(await kata("list", "--limit", "0"));
	// Recovery gives a freed record's claim back only while it is still the record's (claimState); in memory here.
	const released: string[] = [];
	for (const [k, i] of open.entries()) {
		const r = loaded.records.find((r) => freed(r) && r.id === i.short_id);
		if (r && claimState({ issue: i }, r.role, r.token) === "ours") { open[k] = { ...i, ...releasedRow(i) }; released.push(r.id); }
	}
	// The loop settles these before an evaluator is planned (settlePublished): closed, or asked about their open acceptance;
	// or, submitted as a pull request at their branch's head, moved to approved.
	const settled = new Map<string, string>();
	const git = (cmd: string[]) => run(cmd, { cwd: root, env });
	const prOf = (sub: NonNullable<ReturnType<typeof submittedWork>>) => `pull request #${sub.pr.number}${sub.pr.url ? ` (${sub.pr.url})` : ""}`;
	for (const i of open.filter((i) => issueStatus(i) === "review")) {
		const meta = i.metadata?.["work.branch"], branch = typeof meta === "string" ? meta : "", id = i.short_id ?? "", p = await publishedWork(dir, branch, git);
		if (p) { settled.set(id, `${p.was}: the loop settles it without another evaluator`); continue; }
		const sub = submittedWork(dir, branch);
		if (sub && (await git(["git", "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).out === sub.sha) settled.set(id, `${branch} was submitted as ${prOf(sub)}: the loop moves it to approved and follows it, without another evaluator`);
	}
	// approved: the pull request the loop follows each round (src/loop/loop.ts followPulls), from roundhouse merge's record
	const merging = new Map<string, string>();
	for (const i of open.filter((i) => issueStatus(i) === "approved")) {
		const meta = i.metadata?.["work.branch"], sub = submittedWork(dir, typeof meta === "string" ? meta : "");
		if (sub) merging.set(i.short_id ?? "", `${prOf(sub)}, submitted ${sub.at}`);
	}
	const limit = (role: Role, id: string) => {
		if (role === "evaluator" && settled.has(id)) return settled.get(id) ?? null;
		const spent = budgetReason(config.budget, join(dir, "log.jsonl"), id, readBudgets(dir)[id]);
		if (spent) return spent;
		return counters.state.escalated[id] ? null : counters.blockedReason(role, id); // escalated and back in ready: answered, the loop clears it
	};

	const launches: { role: Role; id: string }[] = [];
	await makeFill<{ role: Role; id: string }, true>({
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
		onSkip() {},
		allowed: (role, id) => !limit(role, id),
		launch(rec) { launches.push(rec); return true; },
	})();

	const ready = new Set(issuesOf(await kata("ready", "--limit", "0")).map((i) => i.short_id));
	const title = new Map(open.map((i) => [i.short_id, i.title]));
	const children = new Map<string, { status?: unknown }[]>();
	for (const i of open.filter((i) => i.labels?.includes("source") && i.short_id)) { const shown = await kata("show", i.short_id ?? ""); if (isObject(shown) && Array.isArray(shown.children)) children.set(i.short_id ?? "", shown.children); }
	const ctx = { open, ready, gate: checks.gate(), limit, slots, inUse: active.length, paused, merging, children };
	const picked = new Set<string | undefined>(launches.map((l) => l.id));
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
		if (source) stdout(`Source: configured (${config.source?.command}); ${source.ok === null ? "not synced yet" : `last synced ${new Date(source.at ?? 0).toISOString()}${source.ok ? "" : `, failing: ${source.error}`}`}. The dry run runs no source command.`);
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
