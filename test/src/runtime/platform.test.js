// runtime/platform.js: path rules per platform, inhibitorCommand and lockState.
import { describe, expect } from "bun:test";
import { userConfigFile } from "../../../src/config/load.ts";
import { verifyDir } from "../../../src/publish/checks.ts";
import { homePath, homeText, lockState, pathWithin, stateDir, inhibitorCommand } from "../../../src/runtime/platform.ts";
import { concurrent as test, exitOf, slack } from "../../support/loop-fixture.js";

describe("paths the block shows", () => {
	test("only HOME itself and paths under it take ~; a sibling sharing its prefix and other paths stay whole", () => {
		const home = "/Users/me";
		expect(["/Users/me", "/Users/me/Code/x", "/Users/meg/x", "/tmp/x", ".evidence/a1", null].map((p) => homePath(p, home)))
			.toEqual(["~", "~/Code/x", "/Users/meg/x", "/tmp/x", ".evidence/a1", null]);
		expect(homeText(".roundhouse.json is missing in /Users/me/Code/x: run init; /Users/meg/y stays", home))
			.toBe(".roundhouse.json is missing in ~/Code/x: run init; /Users/meg/y stays");
	});
	test("homeText rewrites HOME only where a path starts, never inside another path", () => {
		const home = "/Users/me";
		expect(homeText("/mnt/Users/me/x", home)).toBe("/mnt/Users/me/x");
		expect(homeText("/Users/me/x", home)).toBe("~/x");
		expect(homeText("cp '/Users/me/a' /data/Users/me/b x=/Users/me/c (/Users/me/d)", home)).toBe("cp '~/a' /data/Users/me/b x=~/c (~/d)");
		expect(homeText(null, home)).toBeNull();
	});
});

describe("paths on Windows", () => {
	test("a path inside a folder: either separator, drive letters and names in either case, a trailing separator; a sibling sharing the name's start isn't", () => {
		const dir = "C:\\Users\\me\\Code\\x";
		for (const p of [dir, "c:/Users/me/Code/x/sub", "C:\\Users\\me\\Code\\x\\sub\\deeper", "c:\\users\\me\\code\\X\\", "C:/Users/me/Code/x"]) expect([p, pathWithin(p, dir, "win32")]).toEqual([p, true]);
		expect(pathWithin("C:\\Users\\me\\Code\\x\\sub", "c:/Users/me/Code/x/", "win32")).toBe(true);
		for (const p of ["C:\\Users\\me\\Code\\x-other", "D:\\Users\\me\\Code\\x", "C:\\Users\\me\\Code", undefined]) expect([p, pathWithin(p, dir, "win32")]).toEqual([p, false]);
		// elsewhere as before: case matters and a backslash is part of a name
		expect(pathWithin("/Users/me/Code/x/sub", "/Users/me/Code/x", "darwin")).toBe(true);
		for (const p of ["/users/me/code/x", "/Users/me/Code/x\\sub", "/Users/me/Code/x-other"]) expect([p, pathWithin(p, "/Users/me/Code/x", "linux")]).toEqual([p, false]);
	});
	test("the user config is %APPDATA%\\roundhouse\\config.json and machine-scope state is under %LOCALAPPDATA%\\roundhouse\\ without XDG_*; an absolute Windows XDG_* wins, a relative or POSIX one doesn't", () => {
		const env = { APPDATA: "C:\\Users\\me\\AppData\\Roaming", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local", USERPROFILE: "C:\\Users\\me" };
		expect(userConfigFile(env, "win32")).toBe("C:\\Users\\me\\AppData\\Roaming\\roundhouse\\config.json");
		expect(stateDir(env, "win32")).toBe("C:\\Users\\me\\AppData\\Local\\roundhouse");
		expect(verifyDir("C:\\x\\.git", { scope: "machine" }, env, "win32")).toBe("C:\\Users\\me\\AppData\\Local\\roundhouse\\verify");
		const xdg = { ...env, XDG_CONFIG_HOME: "D:\\xdg\\config", XDG_STATE_HOME: "d:/xdg/state" };
		expect(userConfigFile(xdg, "win32")).toBe("D:\\xdg\\config\\roundhouse\\config.json");
		expect(stateDir(xdg, "win32")).toBe("d:\\xdg\\state\\roundhouse");
		expect(userConfigFile({ ...env, XDG_CONFIG_HOME: "\\\\server\\share\\cfg" }, "win32")).toBe("\\\\server\\share\\cfg\\roundhouse\\config.json");
		for (const bad of ["xdg\\config", "/home/me/.config", "\\config"]) {
			expect([bad, userConfigFile({ ...env, XDG_CONFIG_HOME: bad, XDG_STATE_HOME: bad }, "win32"), stateDir({ ...env, XDG_STATE_HOME: bad }, "win32")])
				.toEqual([bad, "C:\\Users\\me\\AppData\\Roaming\\roundhouse\\config.json", "C:\\Users\\me\\AppData\\Local\\roundhouse"]);
		}
		// without APPDATA and LOCALAPPDATA: the profile's own AppData folders
		expect([userConfigFile({ USERPROFILE: "C:\\Users\\me" }, "win32"), stateDir({ USERPROFILE: "C:\\Users\\me" }, "win32")]).toEqual(["C:\\Users\\me\\AppData\\Roaming\\roundhouse\\config.json", "C:\\Users\\me\\AppData\\Local\\roundhouse"]);
	});
	test("macOS and Linux are unchanged: ~/.config and ~/.local/state, XDG_CONFIG_HOME only when absolute, XDG_STATE_HOME as given; APPDATA means nothing there", () => {
		for (const platform of ["darwin", "linux"]) {
			const env = { HOME: "/home/me", APPDATA: "C:\\x", LOCALAPPDATA: "C:\\y" };
			expect([userConfigFile(env, platform), stateDir(env, platform)]).toEqual(["/home/me/.config/roundhouse/config.json", "/home/me/.local/state/roundhouse"]);
			expect([userConfigFile({ ...env, XDG_CONFIG_HOME: "/xdg/c", XDG_STATE_HOME: "/xdg/s" }, platform), stateDir({ ...env, XDG_STATE_HOME: "/xdg/s" }, platform)]).toEqual(["/xdg/c/roundhouse/config.json", "/xdg/s/roundhouse"]);
			expect(userConfigFile({ ...env, XDG_CONFIG_HOME: "rel" }, platform)).toBe("/home/me/.config/roundhouse/config.json");
			expect(verifyDir("/r/.git", { scope: "machine" }, env, platform)).toBe("/home/me/.local/state/roundhouse/verify");
		}
	});
});

describe("inhibitorCommand", () => {
	test("systemd-inhibit's held command, a shell polling the loop's pid, ends within a couple of seconds of that pid ending", async () => {
		const loop = Bun.spawn(["sleep", "0.3"]);
		const held = Bun.spawn(inhibitorCommand("system", "systemd-inhibit", loop.pid).slice(5)); // what systemd-inhibit runs
		await exitOf(loop);
		const ended = await Promise.race([exitOf(held).then(() => true), Bun.sleep(3000 * slack()).then(() => false)]);
		if (!ended) held.kill();
		expect(ended).toBe(true);
	});
});

describe("lockState", () => {
	test("lockState on macOS: only ioreg output naming IOConsoleUsers is read; empty or other output, or a failed probe, is unknown", () => {
		const users = (extra = "") => `  "IOConsoleUsers" = ({"kCGSSessionOnConsoleKey"=Yes${extra}})`;
		expect(lockState("darwin", { code: 0, out: "" })).toBeNull();
		expect(lockState("darwin", { code: 0, out: "+-o Root  <class IORegistryEntry>" })).toBeNull();
		expect(lockState("darwin", { code: 1, out: users() })).toBeNull();
		expect(lockState("darwin", { code: 0, out: users() })).toBe("unlocked");
		expect(lockState("darwin", { code: 0, out: users(',"CGSSessionScreenIsLocked"=Yes') })).toBe("locked");
	});
});
