// test/tern/run.js's SDK check over the plugin's files and the test packages': a tern.* call the pinned snapshot lacks, in
// any of them (each host module included), fails the Luau run before a case runs, naming the file and the call.
import { expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { pluginSources, runCases, SNAPSHOT_NAME, testPackageSources } from "./run.js";

const failsNamed = async (name, text, call) => {
	const said = [];
	const code = await runCases({ sources: { [name]: `${text}\n${call}()\n` }, say: (l) => said.push(l) });
	expect(code).toBe(1);
	expect(said).toEqual([
		`error: ${name}: ${call} is not in the pinned SDK snapshot ${SNAPSHOT_NAME}`,
		"(fail) the plugin's tern.* calls exist in the pinned SDK",
	]);
};

test("a tern.* call missing from the SDK snapshot in any plugin or test package file fails the Luau run, named", async () => {
	const files = { ...pluginSources(), ...testPackageSources() };
	expect(Object.keys(files).filter((f) => f.startsWith("tern/host/")).length).toBeGreaterThan(1);
	expect(Object.keys(files)).toEqual(expect.arrayContaining(["test/tern/ui-probe/window.luau", "tern/window/surfaces.luau", "tern/ui/sidebar/main.luau"]));
	for (const [name, text] of Object.entries(files)) await failsNamed(name, text, "tern.nosuch.call");
});

// tern.ui is the view builders joined with the window mounts (`UiMounts & { … }`): a member of neither fails.
test("a tern.ui member in neither the window mounts nor the view builders fails, named", async () => {
	const { "tern/window/surfaces.luau": text } = pluginSources();
	await failsNamed("tern/window/surfaces.luau", text, "tern.ui.mountt");
});

// Tern refuses to install a package whose UI entry with its modules passes 256 KiB of source ("UI source limit exceeded"),
// and at mount counts more than the files ("UI source budget exceeded": Tern 0.9.59 mounted a 260804-byte [ui.project],
// not a 262102-byte one), which no fake shows: each entry is measured here against 254 KiB, so the precheck finds it
// before the native smoke test does.
test("each UI entry with its modules stays within 254 KiB of source, under Tern's 256 KiB budget", () => {
	const root = new URL("../../", import.meta.url).pathname;
	const ui = Bun.TOML.parse(readFileSync(join(root, "plugin.toml"), "utf8")).ui;
	for (const [name, e] of Object.entries(ui)) {
		const bytes = [e.entry, ...(e.modules ?? [])].reduce((n, f) => n + statSync(join(root, f)).size, 0);
		expect(bytes, `[ui.${name}]`).toBeLessThanOrEqual(254 * 1024);
	}
});
