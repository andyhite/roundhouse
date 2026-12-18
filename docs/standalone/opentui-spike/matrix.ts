// Runtime matrix: the same dashboard in a PTY under each installed runtime: first frame, one key, clean quit.
import { session } from "./pty.ts";
import { writeFileSync } from "node:fs";

const M = `${process.env.HOME}/.local/share/mise/installs`;
const runtimes: [string, string[]][] = [
	["bun 1.3.14 (floor)", [`${M}/bun/1.3.14/bin/bun`]],
	["bun 1.4.4", [`${M}/bun/1.4.4/bin/bun`]],
	["bun 1.4.5", [`${M}/bun/1.4.5/bin/bun`]],
	["node 26.10.0 --experimental-ffi", ["/opt/homebrew/bin/node", "--experimental-ffi", "--no-warnings"]],
	["node 26.15.0 --experimental-ffi", [`${M}/node/26.15.0/bin/node`, "--experimental-ffi", "--no-warnings"]],
	["node 26.15.0 (no flag)", [`${M}/node/26.15.0/bin/node`, "--no-warnings"]],
	["node 24.22.0 --experimental-ffi (below floor)", [`${M}/node/24.22.0/bin/node`, "--experimental-ffi", "--no-warnings"]],
];
const rows: string[] = [];
for (const [label, argv] of runtimes) {
	const dir = `out/matrix/${label.replace(/[^a-z0-9.]+/gi, "-")}`;
	const s = await session([...argv, "app.ts", "dashboard"], { cols: 80, rows: 24, out: dir });
	let frame = false, key = false, clean = false, note = "";
	try {
		await s.waitFor("Needs you", 10000); frame = true;
		await s.send("\x1b[B", 400); key = (s.screen().split("\n").find((l) => l.includes("▌")) ?? "").includes("Fixing");
		s.capture("01-frame");
		await s.send("q", 800);
		const m = s.modes(); clean = s.exit === 0 && m.buffer === "normal" && m.cooked && m.mouse === "none";
	} catch { s.capture("01-failed"); }
	if (!frame) { await Bun.sleep(300); note = s.screen().split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 3).join(" ¦ ").slice(0, 160); }
	await s.close();
	const v = (b: boolean) => (b ? "pass" : "fail");
	rows.push(`| ${label} | ${v(frame)} | ${v(key)} | ${v(clean)} | ${note} |`);
	console.log(rows.at(-1));
}
writeFileSync("out/matrix/matrix.md", `| Runtime | First frame | Key | Clean quit | Note |\n| --- | --- | --- | --- | --- |\n${rows.join("\n")}\n`);
