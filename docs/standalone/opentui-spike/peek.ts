// bun peek.ts <screen> <cols> <rows> [keys…]: print one PTY capture (development aid).
import { session } from "./pty.ts";
const [screen, cols, rows, ...keys] = process.argv.slice(2);
const s = await session(["bun", "app.ts", screen!], { cols: Number(cols), rows: Number(rows), out: "out/peek", env: { SPIKE_LOG: "out/peek/log.jsonl" } });
await s.waitFor("Roundhouse");
for (const k of keys) await s.send(k === "TAB" ? "\t" : k === "ENTER" ? "\r" : k === "ESC" ? "\x1b" : k === "DOWN" ? "\x1b[B" : k, 250);
await s.settle(300);
console.log(s.screen());
await s.close();
