// The parts of omp's extension API (the `pi` object, event and context payloads) that roundhouse's extensions use
// (omp/extensions/ and omp/internal/). omp ships no types package, so this is the contract the extensions rely on, nothing more.
// Fields omp hands over that an extension only inspects defensively are `unknown`.

export interface ExecResult { code: number; stdout: string; stderr: string }

// The slice of zod the tool schemas use; omp passes its own copy as pi.zod.
export interface Schema {
	describe(text: string): Schema;
	optional(): Schema;
	nullable(): Schema;
}
export interface Zod {
	object(shape: Record<string, Schema>): Schema;
	string(): Schema;
	boolean(): Schema;
	array(item: Schema): Schema;
	enum(values: readonly [string, ...string[]]): Schema;
}

export interface OmpModel { provider: string; id: string }

export interface OmpContext {
	cwd: string;
	agent?: { kind?: string };
	ui?: { notify(message: string, level: string): void };
	sessionManager: { getSessionId(): string; getSessionFile(): string };
	models?: { current?(): OmpModel | null | undefined };
	isIdle(): boolean;
	hasPendingMessages(): boolean;
	shutdown(): void;
	// omp's own timers: a throw in a raw timer would end the session
	setInterval(fn: () => void, ms: number): unknown;
	setTimeout(fn: () => void, ms: number): unknown;
	clearTimer(timer: unknown): void;
	getContextBreakdown?: () => unknown;
	getAsyncJobSnapshot?: () => unknown;
}

// What an event carries depends on its name; an extension reads only the fields of the events it subscribed to.
export interface OmpMessage {
	role?: string;
	stopReason?: string;
	provider?: string;
	model?: string;
	errorMessage?: unknown;
	usage?: { cost?: { total?: number } };
}
export interface OmpEvent {
	reason?: string;
	systemPrompt?: string | string[];
	toolName?: string;
	toolCallId?: string;
	input?: { command?: unknown };
	approvalId?: unknown;
	messages?: OmpMessage[];
	message?: OmpMessage;
	attempt?: number;
	maxAttempts?: number;
	errorMessage?: string;
	status?: number;
	from?: string;
	to?: string;
}

export interface ToolResult {
	content: { type: "text"; text: string }[];
	details?: unknown;
}

export interface OmpTool<Params> {
	name: string;
	label: string;
	description: string;
	parameters: Schema;
	loadMode?: string;
	execute(callId: string, params: Params, signal: AbortSignal | undefined, onUpdate: ((update: ToolResult) => void) | undefined, ctx: OmpContext): Promise<ToolResult>;
}

export interface OmpApi {
	zod: Zod;
	exec(command: string, args: string[], options?: { cwd?: string; timeout?: number }): Promise<ExecResult>;
	on(event: string, handler: (event: OmpEvent, ctx: OmpContext) => unknown): void;
	registerTool<Params>(tool: OmpTool<Params>): void;
	sendUserMessage(text: string, options?: { attribution?: string; deliverAs?: string }): void;
}
