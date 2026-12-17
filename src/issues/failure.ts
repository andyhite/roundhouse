// What a caught value says: a failed command or kata call throws an Error that carries its exit status (commandOut in
// src/runtime/command.ts), but a catch binds unknown.
export const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
export const statusOf = (e: unknown): unknown => (typeof e === "object" && e !== null && "status" in e ? e.status : undefined);
