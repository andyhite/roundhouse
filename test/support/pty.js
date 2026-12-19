// A terminal for the terminal views' process tests: a real kernel PTY (Bun.Terminal) read by @xterm/headless, a VT
// emulator that answers the app's startup queries and keeps the screen, cursor and modes a real terminal would, so a
// test reads the screen as a person sees it. The S04 driver (docs/standalone/opentui-spike/pty.ts), trimmed.
import xterm from "@xterm/headless";

// ctty: the program starts as a session leader with this terminal as its controlling terminal (perl's setsid and
// TIOCSCTTY, then exec), so its process group is the terminal's foreground job and a typed Ctrl-C sends it SIGINT.
const CTTY = `use POSIX; POSIX::setsid(); ioctl(STDIN, $^O eq "darwin" ? 0x20007461 : 0x540E, 0) or die "no controlling terminal: $!"; exec @ARGV or die "exec: $!";`;
export async function pty(argv, { cols = 120, rows = 32, env = {}, cwd, ctty = false } = {}) {
	const term = new xterm.Terminal({ cols, rows, allowProposedApi: true, scrollback: 200 });
	let pending = Promise.resolve(), raw = "";
	const t = new Bun.Terminal({
		cols, rows,
		data(_t, d) {
			const copy = new Uint8Array(d);
			raw += new TextDecoder().decode(copy);
			pending = pending.then(() => new Promise((r) => term.write(copy, r)));
		},
	});
	term.onData((d) => t.write(d)); // the emulator's replies (device attributes, cursor reports) go back to the app
	const proc = Bun.spawn(ctty ? ["/usr/bin/perl", "-e", CTTY, ...argv] : argv, { terminal: t, cwd, env: { TERM: "xterm-256color", COLORTERM: "truecolor", ...env } });
	let exit = null;
	const exited = proc.exited.then((c) => { exit = c; return c; });
	const screen = () => {
		const b = term.buffer.active, lines = [];
		for (let y = 0; y < term.rows; y++) lines.push(b.getLine(b.viewportY + y)?.translateToString(true, 0, term.cols) ?? "");
		return lines.join("\n");
	};
	const settle = async (ms = 100) => { await Bun.sleep(ms); await pending; };
	return {
		screen, settle, exited, raw: () => raw,
		get exit() { return exit; },
		// The screen's line holding text, or "" (the first such line).
		line: (text) => screen().split("\n").find((l) => l.includes(text)) ?? "",
		async waitFor(pred, timeout = 10_000) {
			const ok = typeof pred === "function" ? pred : (s) => (typeof pred === "string" ? s.includes(pred) : pred.test(s));
			const end = Date.now() + timeout;
			while (Date.now() < end) { await settle(40); if (ok(screen())) return screen(); }
			throw new Error(`timeout waiting for ${String(pred)}\n${screen()}`);
		},
		send: async (keys, ms = 80) => { t.write(keys); await settle(ms); },
		// Bun.Terminal sets the PTY size, but the child isn't its foreground job, so the SIGWINCH a terminal's kernel sends is sent here.
		async resize(c, r) { term.resize(c, r); t.resize(c, r); proc.kill("SIGWINCH"); await settle(250); },
		kill: (sig) => proc.kill(sig),
		modes() {
			const ICANON = process.platform === "darwin" ? 0x100 : 0x2, ECHO = 0x8, lf = t.localFlags;
			return { buffer: term.buffer.active.type, mouse: term.modes.mouseTrackingMode, bracketedPaste: term.modes.bracketedPasteMode,
				cursorHidden: term._core.coreService.isCursorHidden, cooked: (lf & ICANON) !== 0 && (lf & ECHO) !== 0 };
		},
		async close() { if (exit === null) { proc.kill("SIGKILL"); await proc.exited; } t.close(); },
	};
}

export const KEY = { up: "\x1b[A", down: "\x1b[B", enter: "\r", esc: "\x1b", tab: "\t", ctrlC: "\x03" };
