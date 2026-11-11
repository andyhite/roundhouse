// roundhouse --dry-run [--slots N] [--json]: what the loop would launch now and why every other open issue
// is skipped. It runs the loop's own admission (makeFill over roundhouse next, never --claim) against the
// saved state, with launches kept in memory. Read-only: no claims, no kata writes, nothing created or
// changed in .git/roundhouse, no lock, no model calls, no Tern. Pending replies (replied/) are applied to
// the counters in memory only, as a loop applies them before admitting; a running loop that --pause paused
// admits nothing. Clash detection, which needs the judge model, isn't shown: a generator listed here may
// still wait for a running one. With a route, neither is each launch's model tier: that needs its judge.
// --json prints the same as one object (the Tern block's Start preview): { slots, inUse: [{role, id}],
// main: { broken: sha | null }, paused, launch: [{role, id, title}], skipped: [{id, title, why}], notChecked },
// or { error } with exit 1.
import { join, resolve } from "node:path";
import { loadConfig, loadRecords, loggedSpend, lockOwner, makeChecks, makeCounters, makeFill, ownerAlive, parseArgs, pendingClears, readJson, skipReason, usage } from "./core.js";
import { runCommand } from "./command.js";

const args = parseArgs(process.argv.slice(2));
if (args.error || args.stop) { console.error(usage); process.exit(2); }
const tool = resolve(import.meta.dir, "..");

try {
	const common = await runCommand(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"]);
	if (common.code) throw new Error("Run roundhouse inside the project's git repository.");
	const root = resolve(common.out, ".."), dir = join(common.out, "roundhouse");
	const must = async (cmd) => {
		const r = await runCommand(cmd, { cwd: root });
		if (r.code) throw new Error(`${cmd.slice(0, 2).join(" ")} failed (${r.code}): ${r.err}`);
		return r.out;
	};
	const kata = async (...a) => JSON.parse(await must(["kata", ...a, "--json"]));
	const list = (v) => (Array.isArray(v) ? v : v?.issues ?? []);

	const config = loadConfig(root);
	// Corrupt state throws here and is reported; a missing file reads as empty and is not created.
	const counters = makeCounters(join(dir, "counters.json"), config.limits), checks = makeChecks(join(dir, "checks.json"));
	for (const id of pendingClears(dir)) counters.forget(id); // what the loop applies before it admits; nothing written
	// Paused only while the pause file names the running loop's run, as the loop itself reads it.
	const owner = lockOwner(join(dir, "loop.lock"));
	const pauseRun = (() => { try { return readJson(join(dir, "paused"), null)?.run; } catch { return undefined; } })();
	const paused = ownerAlive(owner) && owner.run != null && pauseRun === owner.run;
	const { records, unreadable } = loadRecords(join(dir, "runs"));
	if (unreadable.length) throw new Error(`Unreadable run records (the loop would refuse to start):\n  ${unreadable.join("\n  ")}`);
	const active = records.filter((r) => !["blocked", "recovery"].includes(r.state)); // what holds a slot
	const limit = (role, id) => {
		const cap = config.budget?.issue, spent = cap == null ? 0 : loggedSpend(join(dir, "log.jsonl"), { id });
		if (cap != null && spent >= cap) return `${id}'s sessions spent $${spent.toFixed(2)} of its $${cap.toFixed(2)} budget (budget.issue)`;
		return counters.state.escalated[id] ? null : counters.blockedReason(role, id); // escalated and back in ready: answered, the loop clears it
	};

	const launches = [];
	await makeFill({
		slots: () => args.slots,
		occupied: () => active.length + launches.length,
		busy: () => [...records.map((r) => r.id), ...launches.map((l) => l.id)],
		draining: () => paused,
		gate: () => checks.gate(),
		nextIssue: ({ exclude, only }) => must([join(tool, "libexec/next-issue"), ...exclude.flatMap((id) => ["--exclude", id]), ...(only ? ["--only", only] : [])]),
		reserve: (role, id) => ({ role, id }),
		unreserve() {},
		clash: () => null,
		onClash() {},
		allowed: (role, id) => !limit(role, id),
		launch(rec) { launches.push(rec); return true; },
	})();

	const open = list(await kata("list", "--limit", "0"));
	const ready = new Set(list(await kata("ready", "--limit", "0")).map((i) => i.short_id));
	const title = new Map(open.map((i) => [i.short_id, i.title]));
	const ctx = { open, ready, gate: checks.gate(), limit, slots: args.slots, inUse: active.length, paused };
	const picked = new Set(launches.map((l) => l.id));
	const skipped = open.filter((i) => !picked.has(i.short_id)).map((i) => ({ id: i.short_id, title: i.title ?? "", why: skipReason(i, ctx) }));
	const notChecked = "whether a generator would wait for a running one (clash detection needs the judge model)"
		+ (config.route ? "; each launch's model tier (routing asks the route's judge at launch)" : "");
	if (args.json) {
		console.log(JSON.stringify({
			slots: args.slots, inUse: active.map((r) => ({ role: r.role, id: r.id })), main: { broken: checks.state.broken?.sha ?? null }, paused,
			launch: launches.map((l) => ({ role: l.role, id: l.id, title: title.get(l.id) ?? "" })), skipped, notChecked,
		}));
	} else {
		const main = checks.state.broken ? `main fails the check at ${checks.state.broken.sha.slice(0, 8)}` : "main not failing";
		console.log(`Dry run: ${args.slots} slot${args.slots === 1 ? "" : "s"}, ${active.length} in use${active.length ? ` (${active.map((r) => `${r.role} ${r.id}`).join(", ")})` : ""}; ${main}. Nothing was claimed or changed.`);
		if (paused) console.log("The running loop is paused (roundhouse --resume resumes it): it launches nothing.");
		console.log(launches.length ? "Would launch:" : "Would launch nothing.");
		for (const l of launches) console.log(`  ${l.role.padEnd(9)} ${l.id}  ${title.get(l.id) ?? ""}`);
		if (skipped.length) console.log("Skipped:");
		for (const s of skipped) console.log(`  ${s.id}  ${s.why}`);
		console.log(`Not checked: ${notChecked}.`);
	}
} catch (e) {
	if (args.json) console.log(JSON.stringify({ error: e.message }));
	else console.error(e.message);
	process.exitCode = 1;
}
