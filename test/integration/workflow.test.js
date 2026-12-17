// The CI workflow (.github/workflows/test.yml) is what the issue's acceptance says it is: three OS jobs, three triggers,
// read-only permissions, no secrets, macOS and Linux required to pass, Windows informational, and the precheck's own command.
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MIN_BUN } from "../../src/runtime/platform.ts";

const root = join(import.meta.dir, "../..");
const text = (path) => readFileSync(join(root, path), "utf8");
const raw = text(".github/workflows/test.yml");
const wf = Bun.YAML.parse(raw);
const steps = (job) => wf.jobs[job].steps.map((s) => s.run).filter(Boolean);

test("the workflow runs on push, pull requests and manual dispatch, one job per OS, reading contents only", () => {
	expect(Object.keys(wf.on).sort()).toEqual(["pull_request", "push", "workflow_dispatch"]);
	expect(Object.keys(wf.jobs).sort()).toEqual(["linux", "macos", "windows"]);
	expect(wf.jobs.macos["runs-on"]).toMatch(/^macos-/);
	expect(wf.jobs.linux["runs-on"]).toMatch(/^ubuntu-/);
	expect(wf.jobs.windows["runs-on"]).toMatch(/^windows-/);
	expect(wf.permissions).toEqual({ contents: "read" });
	expect(raw).not.toMatch(/secrets/i);
});

test("macOS and Linux may not fail; the Windows job is named experimental and can't fail the workflow", () => {
	expect(Object.keys(wf.jobs).filter((j) => "continue-on-error" in wf.jobs[j])).toEqual(["windows"]);
	expect(wf.jobs.windows["continue-on-error"]).toBe(true);
	expect(wf.jobs.windows.name).toBe("windows (experimental)");
	// its check times out as a failed step, inside the job's limit: a job past its own limit is cancelled, not failed
	const check = wf.jobs.windows.steps.find((s) => s.run?.startsWith("bun test/check.js"));
	expect(check["timeout-minutes"]).toBeLessThan(wf.jobs.windows["timeout-minutes"]);
});

test("every job runs a Bun at or above the minimum and the precheck's command; macOS and Linux add the Luau cases", () => {
	// shortcut: this repo's own config moves to .roundhouse/config.json only at its human cutover (roundhouse upgrade on
	// main); read the old .roundhouse.json until then, and drop that once main has the new file.
	const precheck = JSON.parse(existsSync(join(root, ".roundhouse/config.json")) ? text(".roundhouse/config.json") : text(".roundhouse.json")).precheck;
	for (const job of Object.keys(wf.jobs)) {
		const bun = wf.jobs[job].steps.find((s) => s.uses?.startsWith("oven-sh/setup-bun"))?.with["bun-version"];
		expect(Bun.semver.order(String(bun), MIN_BUN)).toBeGreaterThanOrEqual(0);
		expect(steps(job)).toContain(precheck);
	}
	for (const job of ["macos", "linux"]) expect(steps(job).slice(-2)).toEqual(["bun test/tern/run.js --install", "bun test/tern/run.js"]);
	expect(steps("windows").some((s) => s.includes("luau"))).toBe(false);
});
