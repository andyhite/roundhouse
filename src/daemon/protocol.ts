// The daemon's wire protocol: JSON-RPC 2.0, one message per line (a frame), each at most MAX_FRAME bytes. Every
// connection opens with `hello` (the secret token, the client's protocol range, release and role); nothing else is
// answered before it. Everything read from the socket is unknown until validated here, on both sides.
import { isRecord } from "../runtime/files.ts";

// The protocol versions this release speaks; hello picks the highest both sides share.
export const PROTOCOL = { min: 1, max: 1 } as const;
export const MAX_FRAME = 1 << 20;

// JSON-RPC's own codes, then this protocol's: each error's data says which kind it is and the next step.
export const ERRORS = {
	parse: -32700, invalid: -32600, method: -32601, params: -32602, internal: -32603,
	unauthorized: -32001, incompatible: -32002, refused: -32003, "too-large": -32004, unavailable: -32005, stale: -32006, unsupported: -32007,
} as const;
export type ErrorKind = keyof typeof ERRORS;

export type Id = string | number;
export interface RpcError { code: number; message: string; data: { kind: ErrorKind; next: string | null } }
export interface Request { id: Id; method: string; params: Record<string, unknown> }
export type Response = { jsonrpc: "2.0"; id: Id | null; result: unknown } | { jsonrpc: "2.0"; id: Id | null; error: RpcError };

export const rpcError = (kind: ErrorKind, message: string, next: string | null = null): RpcError => ({ code: ERRORS[kind], message, data: { kind, next } });
export const errorResponse = (id: Id | null, e: RpcError): Response => ({ jsonrpc: "2.0", id, error: e });
// What a method throws to answer with that error (its kind and next step) instead of a generic internal one.
export class MethodError extends Error {
	constructor(readonly error: RpcError) { super(error.message); }
}

// What the daemon pushes unasked (a subscription's changes): a request without an id, never answered. A client gets
// them only on a connection that subscribed.
export interface Notification { jsonrpc: "2.0"; method: string; params: Record<string, unknown> }

// One frame's bytes; a message too big to send is the sender's bug.
export function encode(message: Response | (Request & { jsonrpc: "2.0" }) | Notification): string {
	const text = `${JSON.stringify(message)}\n`;
	if (Buffer.byteLength(text) > MAX_FRAME) throw new Error(`a ${Buffer.byteLength(text)}-byte frame is over the ${MAX_FRAME}-byte limit`);
	return text;
}

// Splits a byte stream into frames (newline-terminated, UTF-8), calling onFrame with each; push answers "overflow" once
// the unfinished frame passes max bytes, and the reader takes nothing more after that: the connection is to be closed.
export function frameReader(onFrame: (text: string) => void, max: number = MAX_FRAME): { push: (chunk: Uint8Array) => "ok" | "overflow" } {
	let pending: Buffer[] = [], size = 0, broken = false;
	return {
		push(chunk) {
			if (broken) return "overflow";
			let buf = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
			for (let nl = buf.indexOf(10); nl >= 0; nl = buf.indexOf(10)) {
				if (size + nl > max) { broken = true; return "overflow"; }
				const line = Buffer.concat([...pending, buf.subarray(0, nl)]).toString("utf8");
				pending = []; size = 0; buf = buf.subarray(nl + 1);
				if (line.trim()) onFrame(line);
			}
			if (size + buf.length > max) { broken = true; return "overflow"; }
			if (buf.length) { pending.push(Buffer.from(buf)); size += buf.length; }
			return "ok";
		},
	};
}

const METHOD = /^[a-z][a-z-]{0,31}(\.[a-z][a-z-]{0,31}){0,3}$/;
const validId = (v: unknown): v is Id => (typeof v === "string" && v.length > 0 && v.length <= 128) || (typeof v === "number" && Number.isSafeInteger(v));

// A frame as a request, or the error response to send for it. No batches, no notifications: each request has an id.
export function parseRequest(text: string): { request: Request } | { error: Response } {
	let v: unknown;
	try { v = JSON.parse(text); } catch { return { error: errorResponse(null, rpcError("parse", "the frame is not JSON")) }; }
	const id = isRecord(v) && validId(v.id) ? v.id : null;
	if (!isRecord(v) || v.jsonrpc !== "2.0" || id === null) return { error: errorResponse(id, rpcError("invalid", "a request is one object with jsonrpc \"2.0\", an id, a method and optional params")) };
	if (typeof v.method !== "string" || !METHOD.test(v.method)) return { error: errorResponse(id, rpcError("invalid", "the method is not a method name")) };
	if (v.params !== undefined && !isRecord(v.params)) return { error: errorResponse(id, rpcError("invalid", "params must be an object")) };
	const extra = Object.keys(v).filter((k) => !["jsonrpc", "id", "method", "params"].includes(k));
	if (extra.length) return { error: errorResponse(id, rpcError("invalid", `unknown request fields: ${extra.join(", ")}`)) };
	return { request: { id, method: v.method, params: isRecord(v.params) ? v.params : {} } };
}

// A frame as a response (the client's side), or null when it isn't one.
export function parseResponse(text: string): Response | null {
	let v: unknown;
	try { v = JSON.parse(text); } catch { return null; }
	if (!isRecord(v) || v.jsonrpc !== "2.0" || !(v.id === null || validId(v.id))) return null;
	if ("result" in v && !("error" in v)) return { jsonrpc: "2.0", id: v.id, result: v.result };
	const e = v.error;
	if (!isRecord(e) || typeof e.code !== "number" || typeof e.message !== "string") return null;
	const data = isRecord(e.data) ? e.data : {};
	const kind = (Object.keys(ERRORS) as ErrorKind[]).find((k) => k === data.kind) ?? "internal";
	return { jsonrpc: "2.0", id: v.id, error: { code: e.code, message: e.message, data: { kind, next: typeof data.next === "string" ? data.next : null } } };
}

// A frame as a notification (the client's side), or null when it isn't one.
export function parseNotification(text: string): { method: string; params: Record<string, unknown> } | null {
	let v: unknown;
	try { v = JSON.parse(text); } catch { return null; }
	if (!isRecord(v) || v.jsonrpc !== "2.0" || "id" in v || typeof v.method !== "string" || !METHOD.test(v.method) || !isRecord(v.params)) return null;
	return { method: v.method, params: v.params };
}

// What a client says in hello. role: a reader only reads; a writer may change state and must run the daemon's release.
export type Role = "reader" | "writer";
export interface Hello { token: string; protocol: { min: number; max: number }; release: string; role: Role; client: string }

const SHORT = /^[\x20-\x7e]{1,64}$/;
const version = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 1 && v <= 1000;

export function parseHello(params: Record<string, unknown>): Hello | RpcError {
	const { token, protocol, release, role, client } = params;
	if (typeof token !== "string" || !/^[0-9a-f]{64}$/.test(token)) return rpcError("unauthorized", "hello carries no valid token", "Connect with roundhouse's own client, as the daemon's user.");
	if (!isRecord(protocol) || !version(protocol.min) || !version(protocol.max) || protocol.min > protocol.max) return rpcError("params", "hello's protocol is { min, max }, versions from 1");
	if (typeof release !== "string" || !SHORT.test(release)) return rpcError("params", "hello's release is a short version string");
	if (role !== "reader" && role !== "writer") return rpcError("params", "hello's role is reader or writer");
	if (client !== undefined && (typeof client !== "string" || !SHORT.test(client))) return rpcError("params", "hello's client is a short name");
	return { token, protocol: { min: protocol.min, max: protocol.max }, release, role, client: client ?? "unnamed" };
}

// The protocol version both sides speak, or why the client can't go on: no shared version, or a writer on another release.
export function negotiate(hello: Hello, daemon: { protocol: { min: number; max: number }; release: string }): { protocol: number } | RpcError {
	const top = Math.min(hello.protocol.max, daemon.protocol.max);
	if (top < Math.max(hello.protocol.min, daemon.protocol.min)) return rpcError("incompatible", `the daemon speaks protocol ${daemon.protocol.min}-${daemon.protocol.max}, this client ${hello.protocol.min}-${hello.protocol.max}`, "Run roundhouse daemon restart to start this release's daemon.");
	if (hello.role === "writer" && hello.release !== daemon.release) return rpcError("incompatible", `the daemon runs release ${daemon.release}; a ${hello.release} client may only read`, "Run roundhouse daemon restart to start this release's daemon.");
	return { protocol: top };
}
