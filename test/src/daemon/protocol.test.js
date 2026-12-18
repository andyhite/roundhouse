// src/daemon/protocol.ts: the frames, the request and response checks and hello's negotiation, on both sides of the socket.
import { describe, expect, test } from "bun:test";
import { ERRORS, MAX_FRAME, encode, frameReader, negotiate, parseHello, parseRequest, parseResponse } from "../../../src/daemon/protocol.ts";

const TOKEN = "ab".repeat(32);
const hello = (over = {}) => ({ token: TOKEN, protocol: { min: 1, max: 1 }, release: "1.0.0", role: "reader", ...over });

describe("frames", () => {
	test("a frame split across chunks, several in one chunk and a character split between chunks all arrive whole", () => {
		const got = [];
		const r = frameReader((f) => got.push(f), 64);
		const bytes = Buffer.from('{"a":1}\n{"b":"é"}\n\n{"c":3}\n');
		for (const piece of [bytes.subarray(0, 3), bytes.subarray(3, 15), bytes.subarray(15, 16), bytes.subarray(16)]) expect(r.push(piece)).toBe("ok");
		expect(got).toEqual(['{"a":1}', '{"b":"é"}', '{"c":3}']);
	});
	test("a frame of exactly the limit passes; one byte more overflows, with or without its newline, and nothing is read after", () => {
		const got = [];
		expect(frameReader((f) => got.push(f), 8).push(Buffer.from("12345678\n"))).toBe("ok");
		expect(got).toEqual(["12345678"]);
		const open = frameReader((f) => got.push(f), 8);
		expect(open.push(Buffer.from("12345"))).toBe("ok");
		expect(open.push(Buffer.from("6789"))).toBe("overflow");
		expect(open.push(Buffer.from("\nok\n"))).toBe("overflow");
		expect(frameReader((f) => got.push(f), 8).push(Buffer.from("123456789\nx\n"))).toBe("overflow");
		expect(got).toEqual(["12345678"]);
	});
	test("encode writes one line and refuses a message over the limit", () => {
		expect(encode({ jsonrpc: "2.0", id: 1, result: "a\nb" })).toBe('{"jsonrpc":"2.0","id":1,"result":"a\\nb"}\n');
		expect(() => encode({ jsonrpc: "2.0", id: 1, result: "x".repeat(MAX_FRAME) })).toThrow(/over the/);
	});
});

describe("requests", () => {
	const kind = (text) => { const r = parseRequest(text); return "error" in r ? [r.error.id, r.error.error.data.kind, r.error.error.code] : r.request; };
	test("malformed input gets the matching JSON-RPC error, with the id when one could be read", () => {
		expect(kind("{nope")).toEqual([null, "parse", ERRORS.parse]);
		expect(kind("[]")).toEqual([null, "invalid", ERRORS.invalid]); // no batches
		expect(kind('{"jsonrpc":"2.0","method":"daemon.status"}')).toEqual([null, "invalid", ERRORS.invalid]); // no notifications
		expect(kind('{"jsonrpc":"1.0","id":1,"method":"daemon.status"}')).toEqual([1, "invalid", ERRORS.invalid]);
		expect(kind('{"jsonrpc":"2.0","id":2,"method":"rm -rf /"}')).toEqual([2, "invalid", ERRORS.invalid]);
		expect(kind('{"jsonrpc":"2.0","id":3,"method":"a.b","params":[1]}')).toEqual([3, "invalid", ERRORS.invalid]);
		expect(kind('{"jsonrpc":"2.0","id":4,"method":"a.b","env":{"PATH":"/x"}}')).toEqual([4, "invalid", ERRORS.invalid]);
		expect(kind('{"jsonrpc":"2.0","id":1.5,"method":"a.b"}')).toEqual([null, "invalid", ERRORS.invalid]);
	});
	test("a valid request comes back with empty params when it had none", () => {
		expect(kind('{"jsonrpc":"2.0","id":"x","method":"daemon.status"}')).toEqual({ id: "x", method: "daemon.status", params: {} });
	});
	test("a response is read back with its error kind; anything else is null", () => {
		expect(parseResponse('{"jsonrpc":"2.0","id":1,"result":{"ok":true}}')).toEqual({ jsonrpc: "2.0", id: 1, result: { ok: true } });
		expect(parseResponse('{"jsonrpc":"2.0","id":1,"error":{"code":-32002,"message":"m","data":{"kind":"incompatible","next":"n"}}}').error.data).toEqual({ kind: "incompatible", next: "n" });
		for (const bad of ["nope", "[]", '{"id":1,"result":1}', '{"jsonrpc":"2.0","id":1,"error":"x"}']) expect(parseResponse(bad)).toBeNull();
	});
});

describe("hello", () => {
	test("its fields are checked: a token of the right shape, a protocol range, a short release, a role", () => {
		expect(parseHello(hello())).toEqual({ ...hello(), client: "unnamed" });
		expect(parseHello(hello({ token: "short" })).data.kind).toBe("unauthorized");
		expect(parseHello(hello({ protocol: { min: 2, max: 1 } })).data.kind).toBe("params");
		expect(parseHello(hello({ role: "admin" })).data.kind).toBe("params");
		expect(parseHello(hello({ release: "x".repeat(65) })).data.kind).toBe("params");
		expect(parseHello(hello({ client: "a\u001b[31m" })).data.kind).toBe("params");
	});
	const daemon = { protocol: { min: 1, max: 3 }, release: "1.0.0" };
	test("negotiation picks the highest shared protocol, and refuses with no overlap or a writer on another release", () => {
		expect(negotiate(parseHello(hello({ protocol: { min: 1, max: 2 } })), daemon)).toEqual({ protocol: 2 });
		expect(negotiate(parseHello(hello({ protocol: { min: 2, max: 9 } })), daemon)).toEqual({ protocol: 3 });
		expect(negotiate(parseHello(hello({ protocol: { min: 4, max: 5 } })), daemon).data).toEqual({ kind: "incompatible", next: "Run roundhouse daemon restart to start this release's daemon." });
		expect(negotiate(parseHello(hello({ role: "writer", release: "1.1.0" })), daemon).data.kind).toBe("incompatible");
		expect(negotiate(parseHello(hello({ role: "reader", release: "1.1.0" })), daemon)).toEqual({ protocol: 1 });
		expect(negotiate(parseHello(hello({ role: "writer" })), daemon)).toEqual({ protocol: 1 });
	});
});
