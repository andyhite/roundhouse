// PTY driver for the spike: a real kernel PTY (Bun.Terminal) feeding @xterm/headless, a VT emulator that answers the
// app's terminal queries and keeps the screen, cursor and mode state a real terminal would. Captures are its screen.
import xterm from "@xterm/headless";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { SerializeAddon } from "@xterm/addon-serialize";
import { mkdirSync, writeFileSync, appendFileSync } from "node:fs";

export type Opts = { cols: number; rows: number; env?: Record<string, string>; unicode11?: boolean; out: string };

export async function session(argv: string[], o: Opts) {
	mkdirSync(o.out, { recursive: true });
	const term = new xterm.Terminal({ cols: o.cols, rows: o.rows, allowProposedApi: true, scrollback: 200 });
	const ser = new SerializeAddon();
	term.loadAddon(ser);
	if (o.unicode11 !== false) { term.loadAddon(new Unicode11Addon()); term.unicode.activeVersion = "11"; }
	const rawLog = `${o.out}/raw.bin`;
	writeFileSync(rawLog, "");
	let pending = Promise.resolve();
	const pty = new Bun.Terminal({
		cols: o.cols, rows: o.rows,
		data(_t, d) {
			appendFileSync(rawLog, d);
			const copy = new Uint8Array(d);
			pending = pending.then(() => new Promise<void>((r) => term.write(copy, r)));
		},
	});
	term.onData((d) => pty.write(d)); // the emulator's replies (DA1, cursor reports) go back to the app
	const proc = Bun.spawn(argv, { terminal: pty, env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor", ...o.env } });
	let exit: number | null = null;
	proc.exited.then((c) => { exit = c; });
	const screen = () => {
		const b = term.buffer.active, lines: string[] = [];
		for (let y = 0; y < term.rows; y++) lines.push(b.getLine(b.viewportY + y)?.translateToString(true) ?? "");
		return lines.join("\n");
	};
	const settle = async (ms = 150) => { await Bun.sleep(ms); await pending; };
	const s = {
		term, pty, proc, screen, settle,
		get exit() { return exit; },
		async waitFor(pred: string | RegExp | ((scr: string) => boolean), timeout = 8000) {
			const test = typeof pred === "function" ? pred : (x: string) => (typeof pred === "string" ? x.includes(pred) : pred.test(x));
			const end = Date.now() + timeout;
			while (Date.now() < end) { await settle(50); if (test(screen())) return true; }
			throw new Error(`timeout waiting for ${String(pred)}\n${screen()}`);
		},
		async send(keys: string, ms = 120) { pty.write(keys); await settle(ms); },
		async paste(text: string) { // as a terminal does when bracketed paste is on
			const bp = term.modes.bracketedPasteMode;
			pty.write(bp ? `\x1b[200~${text}\x1b[201~` : text);
			await settle(200);
			return bp;
		},
		// Bun.Terminal sets the PTY size but the child is not in its foreground group, so deliver the SIGWINCH the
		// kernel would send a terminal's foreground job.
		async resize(cols: number, rows: number) { term.resize(cols, rows); pty.resize(cols, rows); proc.kill("SIGWINCH"); await settle(400); },
		modes() {
			const m = term.modes;
			const ICANON = process.platform === "darwin" ? 0x100 : 0x2, ECHO = 0x8, lf = pty.localFlags;
			return { buffer: term.buffer.active.type, cursorHidden: (term as unknown as { _core: { coreService: { isCursorHidden: boolean } } })._core.coreService.isCursorHidden,
				mouse: m.mouseTrackingMode, bracketedPaste: m.bracketedPasteMode, appCursor: m.applicationCursorKeysMode, sendFocus: m.sendFocusMode,
				cooked: (lf & ICANON) !== 0 && (lf & ECHO) !== 0 };
		},
		// Rows whose last cell is not the frame's right border: a width disagreement between the app and the terminal
		// pushed or pulled the row. `from`/`to` bound the rows that carry the frame.
		misaligned(from = 2, to = term.rows - 2) {
			const b = term.buffer.active, bad: number[] = [];
			for (let y = from; y < to; y++) {
				const ch = b.getLine(b.viewportY + y)?.getCell(term.cols - 1)?.getChars() ?? "";
				if (!"│┤┘┐║╮╯".includes(ch) || ch === "") bad.push(y);
			}
			return bad;
		},
		capture(name: string) {
			const plain = screen();
			writeFileSync(`${o.out}/${name}.txt`, `# ${term.cols}x${term.rows} ${name}\n${plain}\n`);
			writeFileSync(`${o.out}/${name}.ans`, ser.serialize());
			return plain;
		},
		async close() { if (exit === null) { proc.kill(); await proc.exited; } await settle(100); pty.close(); },
	};
	return s;
}
