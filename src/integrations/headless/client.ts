// A client of an attempt's stdio owner (owner.ts): newline-JSON over its Unix socket. `request` asks one thing and returns the
// owner's reply; `follow` streams the journal and live frames. Both attach first (the owner checks the attempt).
import { isRecord } from "../../runtime/files.ts";

type Msg = Record<string, unknown>;
interface Conn { write(m: Msg): void; close(): void; closed: Promise<void> }
type OnLine = (m: Msg, c: Conn) => void;

// Connects, sends `first`, and calls onLine for every JSON line until the socket closes.
async function connect(socket: string, first: Msg, onLine: OnLine): Promise<Conn> {
	let buf = "";
	const dec = new TextDecoder();
	const { promise: closed, resolve: end } = Promise.withResolvers<void>();
	const s = await Bun.connect({
		unix: socket,
		socket: {
			open(sock) { sock.write(`${JSON.stringify(first)}\n`); },
			data(_sock, d) {
				buf += dec.decode(d, { stream: true });
				for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
					const line = buf.slice(0, i);
					buf = buf.slice(i + 1);
					try { const m: unknown = JSON.parse(line); if (isRecord(m)) onLine(m, conn); } catch { /* a torn line isn't a frame */ }
				}
			},
			close() { end(); },
			error() { end(); },
		},
	});
	const conn: Conn = { write: (m) => { s.write(`${JSON.stringify(m)}\n`); }, close: () => { s.end(); }, closed };
	return conn;
}

// Sends msg to the owner and resolves its reply to msg.op (the attach reply for op "attach"; a refused attach is the reply
// to any op). Rejects on a connect failure, a closed socket or no reply in timeoutMs. It attaches past the journal (from
// MAX_SAFE_INTEGER): a request wants no replay.
export async function request(socket: string, attempt: string, msg: Msg, timeoutMs = 10000): Promise<Msg> {
	const { promise, resolve, reject } = Promise.withResolvers<Msg>();
	const timer = setTimeout(() => reject(new Error(`the owner of ${attempt} didn't answer ${String(msg.op)} in ${timeoutMs}ms`)), timeoutMs);
	const attach = msg.op === "attach";
	let sent = attach;
	let conn: Conn | undefined;
	connect(socket, { op: "attach", attempt, from: attach ? msg.from : Number.MAX_SAFE_INTEGER }, (m, c) => {
		if (m.reply !== true) return;
		if (m.op === "attach" && !attach && !sent) { // the attach for the request itself
			if (m.ok !== true) return resolve(m);
			sent = true;
			c.write(msg);
		} else if (sent && m.op === msg.op) resolve(m);
	}).then((c) => { conn = c; void c.closed.then(() => reject(new Error(`the owner of ${attempt} closed the socket before answering ${String(msg.op)}`))); }, reject);
	try { return await promise; } finally { clearTimeout(timer); conn?.close(); }
}

// Attaches at journal position `from` and calls onFrame for every line after it (journal replay, then live). `done`
// resolves when the owner closes the socket (or on close()); it rejects when the owner can't be reached.
export function follow(socket: string, attempt: string, from: number, onFrame: (f: Msg) => void): { done: Promise<void>; close: () => void } {
	let c: Conn | undefined, stop = false;
	const done = connect(socket, { op: "attach", attempt, from }, (m) => onFrame(m)).then((x) => { c = x; if (stop) x.close(); return x.closed; });
	return { done, close: () => { stop = true; c?.close(); } };
}
