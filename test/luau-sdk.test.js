// test/luau/run.js's SDK check over the plugin's files and the test packages': a tern.* call the pinned snapshot lacks, in
// any of them (each host module included), fails the Luau run before a case runs, naming the file and the call.
import { expect, test } from "bun:test";
import { pluginSources, runCases, SNAPSHOT_NAME, testPackageSources } from "./luau/run.js";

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
	expect(Object.keys(files)).toEqual(expect.arrayContaining(["test/luau/ui-probe/window.luau", "tern/window/surfaces.luau", "tern/ui/sidebar/main.luau"]));
	for (const [name, text] of Object.entries(files)) await failsNamed(name, text, "tern.nosuch.call");
});

// tern.ui is the view builders joined with the window mounts (`UiMounts & { … }`): a member of neither fails.
test("a tern.ui member in neither the window mounts nor the view builders fails, named", async () => {
	const { "tern/window/surfaces.luau": text } = pluginSources();
	await failsNamed("tern/window/surfaces.luau", text, "tern.ui.mountt");
});
