// Types the loop's parts share: the feed's helpers, the clock, the commands and the issue rows kata gives back.
import type { CommandOptions, CommandResult } from "../runtime/command.ts";
import type { KataShow } from "../issues/status.ts";

export type Say = (...lines: string[]) => void;
// A colour or style of the feed (green, bold, dim…): text in, text out.
export type Paint = (text: string) => string;
export type Run = (cmd: string[], opts?: CommandOptions) => Promise<CommandResult>;
// run, failing as commandOut does: the command's stdout, or a thrown CommandFailure.
export type Must = (cmd: string[], opts?: CommandOptions) => Promise<string>;
// kata as a given actor, as the loop's kataDo takes it: args, then who (a role name, or the env to run as).
export type KataDo = (args: string[], as?: string | Record<string, string | undefined>) => Promise<unknown>;

export type Timer = ReturnType<typeof setTimeout>;
export interface Timers { now(): number; setTimeout(fn: () => void, ms: number): Timer; clearTimeout(t: Timer): void }
export interface LoopTime extends Timers { sleep(ms: number): Promise<void> }

export type Role = "generator" | "evaluator";

// kata's issue shapes, as src/issues/status.ts reads them (every field optional there: guard what a part needs).
export type { KataIssue, KataShow, KataComment, KataLink } from "../issues/status.ts";
export type ShowIssue = (id: string) => Promise<KataShow>;

// A thrown value's words (a caught value is unknown: usually an Error).
export const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
// A flag a command's failure carries (CommandFailure's timedOut, finalize's ambiguous), read off any thrown value.
export const flagOf = (e: unknown, key: string): boolean => e instanceof Error && Boolean(Reflect.get(e, key));
export const isEnoent = (e: unknown): boolean => e instanceof Error && Reflect.get(e, "code") === "ENOENT";
export const hasCode = (e: unknown, code: string): boolean => e instanceof Error && Reflect.get(e, "code") === code;
