// cli/args.js: parseArgs, usage and the command-line docs.
import { describe, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs, usage } from "../../../src/cli/args.ts";
import { concurrent as test } from "../../support/loop-fixture.js";

describe("args", () => {
	// Each refusal is its own: a row refused for the wrong reason (say "unknown option" for a valid flag) fails.
	const refused = (rows) => { for (const [bad, why] of rows) expect([bad, parseArgs(bad).error]).toEqual([bad, expect.stringContaining(why)]); };
	test("slots, stop, help; junk is refused", () => {
		expect(parseArgs([])).toMatchObject({ slots: 2, stop: false, help: false });
		expect(parseArgs(["--slots", "3"]).slots).toBe(3);
		expect(parseArgs(["--stop"]).stop).toBe(true);
		expect(parseArgs(["--stop", "--now"])).toMatchObject({ stop: true, now: true });
		expect(parseArgs(["--pause"]).pause).toBe(true);
		expect(parseArgs(["--resume"]).resume).toBe(true);
		refused([[["--now"], "--now goes with --stop."], [["--pause", "--resume"], "one control at a time"], [["--stop", "--pause"], "one control at a time"], [["--pause", "--slots", "2"], "one control at a time"], [["--json"], "--json goes with --dry-run."]]);
		expect(parseArgs(["--dry-run", "--slots", "2"])).toMatchObject({ dryRun: true, slots: 2 });
		expect(parseArgs(["--dry-run", "--json"])).toMatchObject({ dryRun: true, json: true });
		expect(parseArgs(["--help"]).help).toBe(true);
		refused([[["--slots", "0"], '--slots takes a whole number, 1 or more, not "0".'], [["--slots", "x"], '--slots takes a whole number, 1 or more, not "x".'], [["--slots"], "--slots takes a whole number, 1 or more.\n"], [["--nope"], 'unknown option "--nope".']]);
		expect(parseArgs(["--model", "openai-codex/gpt-6-astra"]).model).toBe("openai-codex/gpt-6-astra");
		expect(parseArgs(["--generator-model", "g", "--evaluator-model", "e", "--judge-model", "j"])).toMatchObject({ generatorModel: "g", evaluatorModel: "e", judgeModel: "j" });
		for (const flag of ["--model", "--generator-model", "--evaluator-model", "--judge-model"])
			refused([[[flag], `${flag} takes a model selector.\n`], [[flag, ""], `${flag} takes a model selector, not "".`], [[flag, " "], `${flag} takes a model selector, not " ".`], [[flag, "--slots"], `${flag} takes a model selector, not "--slots".`], [[flag, "-x"], `${flag} takes a model selector, not "-x".`]]);
		expect(parseArgs(["run", "--session", "T", "--slots", "2"])).toMatchObject({ session: "T", slots: 2, paused: false });
		expect(parseArgs(["run", "--session", "T", "--pause"])).toMatchObject({ session: "T", paused: true, pause: false }); // starts paused: not the control
		expect(parseArgs(["run", "--session", "T", "--checkout", "0b1c2d3e-4f50-4617-8899-aabbccddeeff"]).checkout).toBe("0b1c2d3e-4f50-4617-8899-aabbccddeeff");
		expect(parseArgs(["run", "--session", "T", "--checkout", "0b1c2d3e-4f50-4617-8899-aabbccddeeff", "--launch", "1b1c2d3e-4f50-4617-8899-aabbccddeeff"]).launch).toBe("1b1c2d3e-4f50-4617-8899-aabbccddeeff");
		expect(parseArgs(["run", "--session", "T"]).launch).toBeNull();
		// a Run start, a Run's control and a boost may name the checkout they must run in (the Project view does)
		expect(parseArgs(["run", "--issue", "a1", "--checkout", "0b1c2d3e-4f50-4617-8899-aabbccddeeff"])).toMatchObject({ issue: "a1", host: "headless", checkout: "0b1c2d3e-4f50-4617-8899-aabbccddeeff" });
		expect(parseArgs(["--run", "r1", "--pause", "--checkout", "0b1c2d3e-4f50-4617-8899-aabbccddeeff"]).checkout).toBe("0b1c2d3e-4f50-4617-8899-aabbccddeeff");
		expect(parseArgs(["--boost", "--batch", "--expect", "a1", "--plan", "0123456789abcdef", "--checkout", "0b1c2d3e-4f50-4617-8899-aabbccddeeff"]).checkout).toBe("0b1c2d3e-4f50-4617-8899-aabbccddeeff");
		expect(parseArgs(["--slots", "2"]).session).toBeNull();
		refused([
			[["run", "--checkout", "0b1c2d3e-4f50-4617-8899-aabbccddeeff"], "--checkout goes with --launch"],
			[["run", "--session"], "--session takes a session name.\n"],
			[["run", "--session", "--slots"], '--session takes a session name, not "--slots".'],
			[["--session", "T"], "--session goes with run"],
			[["run", "--session", "T", "--stop"], "run takes no --stop, --resume or --dry-run."],
			[["run", "--session", "T", "--dry-run"], "run takes no --stop, --resume or --dry-run."],
			[["run", "--session", "T", "--runs", "--pause"], "run --pause starts the loop's own scheduling paused"],
			[["run", "--session", "T", "--issue", "a1", "--pause"], "run --pause starts the loop's own scheduling paused"],
			[["--slots", "1", "run", "--session", "T"], "run comes first"],
			[["run", "--session", "T", "--checkout", "nope"], '--checkout takes the checkout\'s uuid, not "nope".'],
			[["--checkout", "0b1c2d3e-4f50-4617-8899-aabbccddeeff"], "--checkout goes with run, --run <run id>, --boost or --dry-run"],
			[["--pause", "--checkout", "0b1c2d3e-4f50-4617-8899-aabbccddeeff"], "--checkout goes with run, --run <run id>, --boost or --dry-run"],
			[["run", "--session", "T", "--checkout", "0b1c2d3e-4f50-4617-8899-aabbccddeeff", "--launch", "7"], '--launch takes the daemon\'s launch id, a uuid, not "7".'],
			[["run", "--session", "T", "--launch", "1b1c2d3e-4f50-4617-8899-aabbccddeeff"], "--launch goes with --checkout"],
			[["--launch", "1b1c2d3e-4f50-4617-8899-aabbccddeeff"], "--launch goes with run"],
		]);
		// every refusal still ends with the usage
		expect(parseArgs(["--nope"]).error).toEndWith(usage);
	});
	test("--host: tern (default) or headless, only with run; headless needs no --session", () => {
		expect(parseArgs(["run", "--session", "T"]).host).toBe("tern");
		expect(parseArgs(["run", "--host", "tern", "--session", "T"]).host).toBe("tern");
		expect(parseArgs(["run", "--host", "headless", "--slots", "3"])).toMatchObject({ host: "headless", hostGiven: true, foreground: true, session: null, slots: 3, paused: false });
		expect(parseArgs(["run", "--host", "headless", "--checkout", "0b1c2d3e-4f50-4617-8899-aabbccddeeff", "--launch", "1b1c2d3e-4f50-4617-8899-aabbccddeeff"])).toMatchObject({ host: "headless", foreground: false, launch: "1b1c2d3e-4f50-4617-8899-aabbccddeeff" });
		expect(parseArgs(["run", "--host", "headless", "--session", "T", "--runs"])).toMatchObject({ host: "headless", session: "T", runs: true });
		expect(parseArgs(["--slots", "2"]).host).toBe("tern");
		refused([
			[["run", "--host", "tern", "--issue", "a1"], "run needs --session <name> (or --host headless)."],
			[["run", "--host", "docker", "--session", "T"], '--host takes tern or headless, not "docker".'],
			[["run", "--host"], "--host takes tern or headless.\n"],
			[["--host", "headless"], "--host goes with run"],
			[["--host", "headless", "--slots", "2"], "--host goes with run"],
		]);
	});
	test("run with no Tern session, daemon launch or Run is the foreground client; its host is explicit only when given", () => {
		expect(parseArgs(["run"])).toMatchObject({ foreground: true, hostGiven: false, session: null });
		expect(parseArgs(["run", "--host", "tern", "--pause"])).toMatchObject({ foreground: true, hostGiven: true, host: "tern", paused: true });
		expect(parseArgs(["run", "--runs", "--model", "m"])).toMatchObject({ foreground: true, runs: true, model: "m" });
		for (const argv of [["run", "--session", "T"], ["run", "--host", "headless", "--issue", "a1"], ["--slots", "2"]]) expect(parseArgs(argv).foreground).toBe(false);
	});
	test("a Run: --issue or --epic once, --workers only with --epic (default 1), neither with --slots", () => {
		expect(parseArgs(["run", "--session", "T", "--issue", "a1"])).toMatchObject({ issue: "a1", epic: false, workers: null });
		expect(parseArgs(["run", "--session", "T", "--epic", "w1"])).toMatchObject({ issue: "w1", epic: true, workers: 1 });
		expect(parseArgs(["run", "--session", "T", "--epic", "w1", "--workers", "2"])).toMatchObject({ issue: "w1", epic: true, workers: 2 });
		refused([
			[["run", "--session", "T", "--issue", "a1", "--workers", "2"], "--workers goes with --epic"],
			[["run", "--session", "T", "--epic", "w1", "--workers", "0"], '--workers takes a whole number, 1 or more, not "0".'],
			[["run", "--session", "T", "--epic", "w1", "--issue", "a1"], "one Run at a time"],
			[["run", "--session", "T", "--epic", "W-1"], '--epic takes an issue id, not "W-1".'],
			[["run", "--session", "T", "--epic", "w1", "--slots", "2"], "--epic takes no --slots"],
			[["--epic", "w1"], "--epic goes with run"],
		]);
	});
	test("a Run with neither --session nor --host is the CLI's: parsed headless, host not given, for the loop to check the project's saved host", () => {
		expect(parseArgs(["run", "--issue", "a1"])).toMatchObject({ issue: "a1", host: "headless", hostGiven: false, session: null, foreground: false });
		expect(parseArgs(["run", "--epic", "w1", "--workers", "2"])).toMatchObject({ issue: "w1", epic: true, workers: 2, host: "headless", hostGiven: false });
		expect(parseArgs(["run", "--host", "headless", "--issue", "a1"])).toMatchObject({ host: "headless", hostGiven: true });
		expect(parseArgs(["run", "--issue", "a1", "--owner", "17"])).toMatchObject({ issue: "a1", owner: "17" });
		refused([[["run", "--session", "T", "--owner", "17"], "--owner goes with --run <run id>, --boost or run --issue|--epic"]]);
	});
	test("a Run's control: --run <id> with exactly one of --pause, --resume, --workers N or --stop --confirm; --revision and --owner only with it; --runs alone with run", () => {
		expect(parseArgs(["--run", "ab12", "--workers", "3", "--revision", "2", "--owner", "none"])).toMatchObject({ runId: "ab12", workers: 3, revision: 2, owner: "none", epic: false });
		expect(parseArgs(["--run", "ab12", "--stop", "--confirm"])).toMatchObject({ runId: "ab12", stop: true, confirm: true });
		expect(parseArgs(["run", "--session", "T", "--runs"])).toMatchObject({ runs: true, issue: null });
		refused([
			[["--run", "ab12"], "one Run control at a time"],
			[["--run", "ab12", "--pause", "--resume"], "one Run control at a time"],
			[["--run", "ab12", "--pause", "--slots", "2"], "one Run control at a time"],
			[["--run", "ab12", "--stop"], "--stop needs --confirm"],
			[["--run", "ab12", "--stop", "--now", "--confirm"], "a Run's stop always lets its sessions finish"],
			[["--run", "Ab-1", "--pause"], "--run takes a Run's id"],
			[["--run", "ab12", "--pause", "--owner", "x"], "--owner takes the loop's run"],
			[["--pause", "--revision", "1"], "--confirm and --revision go with --run"],
			[["--pause", "--owner", "1"], "--owner goes with --run <run id>, --boost or run --issue|--epic"],
			[["run", "--session", "T", "--run", "ab12", "--pause"], "--run is a control"],
			[["run", "--session", "T", "--runs", "--issue", "a1"], "--runs runs the saved Runs alone"],
			[["--runs"], "--runs goes with run"],
		]);
	});
	test("a capacity boost: --boost with --batch or --keep, the exact --expect ids and the --plan key, --owner allowed, nothing else beside it", () => {
		const P = "0123456789abcdef";
		expect(parseArgs(["--boost", "--batch", "--expect", "a1,b2,d4", "--plan", P, "--owner", "17"])).toMatchObject({ boost: "batch", expect: ["a1", "b2", "d4"], plan: P, owner: "17" });
		expect(parseArgs(["--boost", "--keep", "--expect", "a1", "--plan", P])).toMatchObject({ boost: "keep", expect: ["a1"], plan: P, owner: null });
		refused([
			[["--boost", "--expect", "a1", "--plan", P], "--boost needs --batch"],
			[["--boost", "--batch", "--plan", P], "--boost needs --expect"],
			[["--boost", "--batch", "--expect", "a1"], "--boost needs --plan"],
			[["--boost", "--batch", "--expect", "a1", "--plan", "nope"], "--plan takes the offer's plan key"],
			[["--batch", "--expect", "a1"], "go with --boost"],
			[["--plan", P], "go with --boost"],
			[["--boost", "--batch", "--keep", "--expect", "a1"], "one boost at a time"],
			[["--boost", "--batch", "--expect", "a1,,b"], "--expect takes the proposed issue ids"],
			[["--boost", "--batch", "--expect", "a1", "--plan", P, "--slots", "4"], "--boost is a control of its own"],
			[["--run", "ab12", "--pause", "--boost", "--batch", "--expect", "a1"], "one Run control at a time"],
			[["--run", "ab12", "--pause", "--plan", P], "one Run control at a time"],
			[["run", "--session", "T", "--boost", "--batch", "--expect", "a1"], "go with --boost"],
		]);
	});
});

describe("help text and the command-line docs", () => {
	const doc = (name) => readFileSync(join(import.meta.dir, "../../../docs", name), "utf8");
	const cli = doc("cli.md");
	const files = doc("files.md");
	// an entry: its "  roundhouse <form>" line and the deeper-indented lines that wrap it
	const line = (form) => {
		const all = usage.split("\n");
		const at = all.findIndex((l) => l.startsWith(`  roundhouse ${form}`));
		let end = at + 1;
		while (end < all.length && all[end].startsWith("      ")) end++;
		return all.slice(at, end).join("\n");
	};
	const row = (cmd) => cli.split("\n").find((l) => l.startsWith(`| \`roundhouse ${cmd}`));
	test("usage lists each form's flags, the model flags' scope, three groups in order, and wraps every line at 100 columns", () => {
		for (const flag of ["--released <id>", "--queue", "--exclude <id>", "--only <id>"]) expect(line("next")).toContain(flag);
		expect(line("status")).toContain("--watch [--interval SECONDS]");
		for (const flag of ["--watch", "--outage WHY", "--forget DIR"]) expect(line("tower")).toContain(flag);
		for (const flag of ["--model", "--generator-model", "--evaluator-model", "--judge-model"]) expect(line("run")).toContain(flag);
		expect(line("run")).toMatch(/only run takes\s+them/);
		expect(line("history")).toContain("--sent-back");
		expect(line("config view")).toContain("config view [--checkout <uuid>] [<dir>...]");
		expect(line("config set")).toContain("--text");
		const at = (s) => usage.indexOf(s);
		expect(at("Everyday:")).toBeLessThan(at("Less often:"));
		expect(at("Less often:")).toBeLessThan(at("Used by the plugin and sessions:"));
		expect(at("roundhouse doctor")).toBeLessThan(at("roundhouse run "));
		expect(Math.max(...usage.split("\n").map((l) => l.length))).toBeLessThanOrEqual(100);
		expect(usage).toEndWith("Every command in full: docs/cli.md");
		// wrapped lines all sit at one indent
		const wrapped = usage.split("\n").filter((l) => l.startsWith(" ") && !l.startsWith("  roundhouse ")).map((l) => l.match(/^ */)[0].length);
		expect(new Set(wrapped).size).toBe(1);
	});
	test("docs/cli.md's run, next and status rows name the same flags", () => {
		for (const flag of ["--released <id>", "--queue", "--exclude <id>", "--only <id>"]) expect(row("next")).toContain(flag);
		expect(row("status")).toContain("--watch [--interval SECONDS]");
		for (const flag of ["--model <selector>", "--generator-model <selector>", "--evaluator-model <selector>", "--judge-model <selector>"]) expect(row("run")).toContain(flag);
		expect(cli).toContain("--outage WHY");
	});
	test("the docs name every environment variable, state file and the absolute-only XDG rule", () => {
		for (const name of ["ROUNDHOUSE_MANAGED", "ROUNDHOUSE_OMP", "ROUNDHOUSE_STATE", "ROUNDHOUSE_INBOX", "ROUNDHOUSE_NOW", "KATA_AUTHOR", "TERN_PLUGIN_DATA", "XDG_CONFIG_HOME"])
			expect(cli).toMatch(new RegExp(`^\\| \`${name}\``, "m"));
		expect(cli).toMatch(/`XDG_CONFIG_HOME`.*must be an absolute path/);
		for (const file of ["loop.lock/", "runs/", "replied/", "stopped.json", "start-error.json", "checks.json", "counters.json", "proposals/<id>.json", "approvals.jsonl"])
			expect(files).toMatch(new RegExp(`^\\| \`${file.replace(".", "\\.")}\``, "m"));
	});
});
