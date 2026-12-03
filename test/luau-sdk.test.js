// test/luau/run.js's SDK check over the plugin's files: a tern.* call the pinned snapshot lacks, in any of them (each host
// module included), fails the Luau run before a case runs, naming the file and the call.
import { expect, test } from "bun:test";
import { pluginSources, runCases } from "./luau/run.js";

test("a tern.* call missing from the SDK snapshot in any plugin file fails the Luau run, named", async () => {
	const files = pluginSources();
	expect(Object.keys(files).filter((f) => f.startsWith("host/")).length).toBeGreaterThan(1);
	for (const [name, text] of Object.entries(files)) {
		const said = [];
		const code = await runCases({ sources: { [name]: `${text}\ntern.nosuch.call()\n` }, say: (l) => said.push(l) });
		expect(code).toBe(1);
		expect(said).toEqual([
			`error: ${name}: tern.nosuch.call is not in the pinned SDK snapshot test/luau/tern-0.9.33.d.luau`,
			"(fail) the plugin's tern.* calls exist in the pinned SDK",
		]);
	}
});
