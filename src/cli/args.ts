// The command line's help text and the loop's arguments (roundhouse [run] [options]). Core, not the CLI workspace: the loop
// and the dry run parse their arguments here too, and the dispatch (apps/cli/main.ts) imports it.
import { isUuid } from "../runtime/project-state.ts";

// The text of --help, in three groups. An entry is "  roundhouse <form>" and its description, both wrapped at HELP_WIDTH; wrapped
// lines are indented one level deeper than the entry, so entries stay easy to find (test/src/cli/args.test.js reads them back that way).
const HELP_WIDTH = 100;

const wrapHelp = (text: string, first: string, rest: string): string[] => {
	const lines: string[] = [];
	let cur = first;
	for (const word of text.split(" ")) {
		if (cur.trim() && cur.length + 1 + word.length > HELP_WIDTH) { lines.push(cur); cur = rest + word; } else cur += (cur.trim() ? " " : "") + word;
	}
	return [...lines, cur];
};

const helpEntry = (form: string, what: string) => [...wrapHelp(form, "  roundhouse", "      "), ...wrapHelp(what, "      ", "      ")].join("\n");

const helpGroup = (title: string, entries: [string, string][]) => `${title}\n${entries.map(([form, what]) => helpEntry(form, what)).join("\n")}`;

const EVERYDAY = helpGroup("Everyday:", [
	["doctor [--json]", "read-only: is this repo ready for the loop, and what needs you (exit 1 when something does)"],
	["status [--json | --watch [--interval SECONDS]]", "read-only: saved sessions, main check and recent outcomes (--watch redraws every --interval seconds, at least 0.5, default 2; not with --json)"],
	["--dry-run [--slots N] [--json] [--checkout <uuid>]", "read-only, no Tern needed: what the loop would launch now and why each other open issue is skipped, with N slots (default: the running loop's own count, else 2; --json: as one object; --checkout: refused, nothing of the project read, unless this checkout holds that project's identity now)"],
	["waiting", "JSON: the issues waiting on you, each with its question, and the issues with a proposed change to approve, each with its diff"],
	["reply <id> [--budget <usd>] [--accept <key>]… [--checkout <uuid>] [-m <text>]", "post your reply (from stdin without -m) and put the issue back where it was (--checkout: refused, nothing posted, unless this checkout holds that project's identity now)"],
	["answer <run id> --ask <ask id> [--generation <g>] [--checkout <uuid>] [-m <text>]", "answer a running session's live omp question (from stdin without -m); sent only while its agent still asks that very question, never over an approval or dialog, and it never interrupts; bound to the run of its omp the state file names (--generation: refused unless that is <g>; --checkout: refused, nothing sent, unless this checkout holds that project's identity now)"],
	["handoff <run id> --json", "record a running session's handoff from the JSON on stdin (the handoff tool's fields; unknown fields are refused); only from inside that run's worktree, never from a managed omp session's shell"],
	["history [--sent-back] [--limit N] [--json]", "read-only: finished sessions from the log (--sent-back: only the evaluations sent back, with the rate)"],
	["checks [--json]", "read-only: how long this project's checks take (from roundhouse verify's record): per kind, runs, average and median run time, average wait in line and pass rate over the last 7 days, the last 20 runs and the 20 before, and whether the last 20 are slower"],
	["config [--user] [--json]", "every setting, per leaf: its schema, the user and project values, the effective value and its source (--user: the user config alone)"],
	["config view [--checkout <uuid>] [<dir>...]", "the block's settings page as JSON: the user config and each dir's project, pages, sections and rows"],
	["config set|unset [--user | --project] [--text] [--new] [--checkout <uuid>] [--rev <rev>] <key> [<json-value>]", "change the user config, or main's committed .roundhouse/config.json as one commit, validated as the loop validates them first (--text: the value as a settings field holds it, read by the key's type; --new: refused when the key is set already; a project-only key needs no --project; a new task is a draft in the project's state dir until it has a trigger and an action; --checkout: refused, nothing read or changed, unless this checkout holds that project's identity now; --rev: refused, nothing changed, unless what the write is bound to (the key; a route key the whole route, a task key the whole task) still has the rev config --json reported for it)"],
	["sync [--json] [--checkout <uuid>]", "mirror the tickets .roundhouse/config.json's source command lists into kata (label source), and withdraw the ones that left (--json: { created, updated, closed, reopened, held, unchanged }; --checkout: refused, nothing in kata changed, unless this checkout holds that project's identity now)"],
	["task run <name> [--force] [--checkout <uuid>]", "run one of .roundhouse/config.json's tasks now, as the loop runs it (headless at main, or worktree: its commits published as roundhouse merge publishes; --force skips its if), and record it; exits 0 on a pass or skip, 1 on a failure, 2 for an unknown task (--checkout: refused, nothing run, unless this checkout holds that project's identity now)"],
	["init [--check <command>] [--project <name>] [--worktrees <path>] [--reconnect <uuid> | --new]", "bind kata and write the loop's files in this repo, and give the checkout its identity (--reconnect: take back the state of an identity that was lost; --new: a copy's own identity)"],
	["upgrade", "move a project from the older layout (.roundhouse.json, .git/roundhouse) to .roundhouse/ and the user state dir; refuses while a loop, verify, merge or session is active"],
	["--stop [--now]", "ask the running loop to drain (SIGTERM): no new sessions, exits when the running ones end; --now exits at once and leaves running sessions for the next loop"],
	["--pause", "the running loop starts no new sessions or hand-offs; running ones finish and are finalized"],
	["--resume", "a paused loop admits work again"],
	["--slots N", "the running loop runs N slots from now on, without a restart: more start work now; fewer let running sessions finish, and nothing new starts until it is under N"],
	["--run <run id> --pause | --resume | --workers N | --stop --confirm [--revision N] [--owner <loop run> | none] [--checkout <uuid>]", "control one Run (its id: status --json runs), loop running or not: pause (no new session or hand-off of that Run; its running ones finish), resume, change an epic Run's workers (fewer stop nothing) or stop it (its sessions finish, nothing more starts, then it ends; finished work stays and an unfinished epic is never published); --revision and --owner refuse a control decided on a Run or loop that changed since, --checkout one run in a checkout that isn't that project now"],
	["--boost --batch | --keep --expect <id>[,<id>]... --plan <key> [--owner <loop run>] [--checkout <uuid>]", "take the capacity boost the running loop offers (status --json boost) for exactly the plan it proposes (--plan: its key): --batch gives each issue its own temporary slot until it closes or waits on you; --keep raises the regular slot count instead; the loop checks the plan again before anything changes, and one that changed since refuses it, naming the new one, and nothing changes (--checkout: as for --run)"],
	["run [--host tern|headless] [--slots N] [--pause | --runs] [--model <selector>] [--generator-model <selector>] [--evaluator-model <selector>] [--judge-model <selector>]", "ask the daemon to start this checkout's loop (a registered project) and follow it in the foreground until it ends (exit 0 stopped, 1 failed): the first Ctrl-C drains it, a second stops it now leaving its sessions for the next loop; closing the terminal leaves it running. Host: --host, else the project's saved preference, else headless; one that can't run here is refused, never swapped; --slots saves the project's slots only when this start launches the loop (a refused start saves nothing; a loop already running refuses another count: projects set --slots changes it); --model sets the model for new sessions of both roles, the others one role each and the judge (only run takes them)"],
	["start [<project> | --all] [--host tern|headless] [--slots N] [--paused] [--runs] [--json]", "ask the daemon to keep a project's loop running (project: its display name, id or path; default: this checkout); host and slots as run; --runs runs only its saved Runs; already running is not started twice and keeps its slots (another --slots is refused: projects set --slots changes a running loop's)"],
	["stop [<project> | --all] [--now] [--json]", "the daemon stops the loop: it drains (no new sessions, exits once the running ones are finalized), or with --now exits at once leaving them for the next loop; it stays stopped"],
	["restart [<project> | --all] [--json]", "stop the loop now and start it again on the same host, slots, pause and mode; the new loop takes over its sessions"],
	["pause [<project>] | resume [<project>] [--json]", "the daemon's loop starts no new sessions (running ones finish) until resume, across restarts; a Runs-only loop has no scheduling to pause"],
	["start|restart|stop --all [--confirm <id>@<revision>:<basis>,...]", "every project the action applies to now, previewed with ids, loop revisions and how each would run; a terminal asks before acting; with no terminal it prints the preview and the --confirm command and does nothing (exit 2); each token binds the action and options asked, the loop's owner and the checkout and launch settings shown; --confirm acts on exactly that set, skipping and reporting a project removed or changed since (exit 1 when any was skipped or refused)"],
]);

const LESS_OFTEN = helpGroup("Less often:", [
	["unblock <id>… | --all [--tern] [--checkout <uuid>]", "run omp in this terminal, in the foreground, whose agent walks you through the issues waiting on your reply (--all: each one, oldest first) and posts your answer with roundhouse reply; --tern opens it in a tab of the Tern session shown instead, printing its block; with no terminal and no --tern it refuses (exit 2); --checkout: refused, nothing opened, unless this checkout holds that project's identity now"],
	["plan <id> [--tern] [--checkout <uuid>]", "run omp in this terminal, in the foreground, on /roundhouse-plan for a tracker ticket's mirror (an open issue labelled source); its agent files the plan's issues under it; --tern opens it in a tab of the Tern session shown instead, printing its block; with no terminal and no --tern it refuses (exit 2); --checkout: as for unblock"],
	["approve <id> [--now] | <id> --reject -m <why> [--checkout <uuid>]", "apply a session's proposed change to the guarded files (AGENTS.md, .roundhouse/, .omp, …) to main once its branch is in main (--now: before), or drop it and comment why (--checkout: refused, nothing changed, unless this checkout holds that project's identity now)"],
	["push", "push main again when roundhouse merge's push failed or never finished, and record the publications it carried as pushed"],
	["cleanup [--dry-run] [--remote] [--json]", "remove the worktrees and branches of closed issues that doctor lists as safe (--remote: the remote's branches in main too; --dry-run: only say what would go); exits 1 when an action failed; refuses in a loop's session"],
	["evidence prune --older-than <N>d [--run] [--json]", "remove the evidence the loop kept as attachments from issues closed more than N days ago: unlink each file and move its Docbank document to the (recoverable) trash; without --run only list what would go (--json: as data); a file a person attached and open issues are never touched; exits 1 when a file failed; refuses in a loop's session"],
	["costs [--since <N>d | <YYYY-MM-DD>] [--by day|role|tier|model|issue] [--json | --csv]", "read-only: what finished sessions cost per day (default), role, tier, model or issue over the last 7 days (default) or since a date, from the log; a cost omp never reported counts in its own column, never as $0"],
	["daemon status [--json] | start | stop | restart | logs [--lines N]", "the per-user daemon: status (read-only, never starts it; exit 0 running, 3 stopped, 1 unresponsive or refused; an offline report when none answers), start (when none answers), stop, restart, logs (the last N lines, default 50, redacted)"],
	["worker list [--json] | show <attempt> [--json] | follow <attempt> [--from N] | abort <attempt>", "the headless host's workers (run --host headless): list every attempt (status, outcome, owner alive, cwd), show one's record and why its cleanup blocked, follow its journal as JSON lines until the attempt ends (frames the journal's cap took arrive as a gap line; a lost connection prints the --from that resumes it; an ended owner's journal is read from its file; ending the follow changes nothing), abort its current turn (never the attempt, its claim or its worktree); read-only apart from abort"],
	["agent list [--waiting] [--json] | show <attempt> [--json] | transcript <attempt> [--follow] [--from N] [--json] | steer <attempt> [--generation G] [-m <text>] | permission <attempt> --request <id> --allow-once|--allow-session|--deny [--generation G] | open <attempt>", "the project's live sessions (attempt: a run id) without a UI: list them (--waiting: those with a question or permission open), show one with each action's command or why it is unavailable or unsupported, print its omp transcript (--follow until it ends; the printed cursor resumes with --from, nothing twice), steer it (refused while a question or permission is open), decide one pending tool approval (headless sessions only, and only a request in omp's known form: Approve, Approve <tool> for this session, Deny; any other is refused, never guessed from its labels) or show its Tern tab (Tern sessions only; a parked block or a missing window is reported, not worked around); a question is answered with answer, an issue's hold with reply, a proposal with approve"],
	["projects list [--json] | status [ID|NAME] [--json] [--watch] | import [--kv FILE] [--apply DIGEST] [--json]", "the project registry: list the registered projects (from the daemon, else read offline, labelled); status: the daemon's shared views of every project or one (state, loop, needs, the actions enabled now; --json for scripts, --watch to follow changes across daemon restarts; never starts the daemon); import the Tern plugin's project list (its kv.json), previewing what each entry resolves to and printing the command that applies it (written only with --apply and that preview's digest, and only while the list, checkouts and registry still match it; nothing is started, a listed run becomes an unconfirmed intent)"],
	["projects add <dir> [--name NAME] [--slots N] [--host tern|headless] | remove <project> | move <project> (--before <project> | --last) | set <project> [--display-name NAME | --clear-name] [--slots N] [--host tern|headless|none] [--path DIR] [--revision N] [--json]", "change the registry: list a checkout (by its identity; starts no loop), unlist one (its history stays; refused while it has a loop or live work), reorder, rename, save slots (a running loop takes them now), set the host preference (future starts), or point it at its moved checkout; <project> is a display name only one project has, an id or a path; --revision: refused as stale unless the registry is still at that revision"],
	["dashboard | project [PROJECT]", "the terminal views: every registered project, or one project's issues and inspector (PROJECT as for projects set; none: this checkout's), live from the daemon (started if none runs); need a terminal; Enter opens, Esc goes back, ? lists the keys, q quits and stops nothing"],
	["install <release dir> [--trust-key <public key file>]... | install status [--json] | install gc", "the standalone installation (no checkout, Tern or Bun on PATH needed): install verifies the release's signed index against the trusted keys (and each --trust-key) and this platform's tarball against it, smoke-tests it on its own Bun, writes the stable launcher (~/.local/bin/roundhouse; Windows: %LOCALAPPDATA%\\roundhouse\\bin\\roundhouse.cmd; an identical one left without its executable mode is rewritten), then switches current to it, keeping the old one as previous (a failure or kill before current switches leaves current and previous as they were: the next install or gc undoes a killed one), refusing with nothing changed when that path holds a link, folder or file install didn't write (move it aside or set XDG_BIN_HOME); status (read-only) shows the running release beside the installed ones and which releases live processes run; gc removes the releases install wrote that are neither current, previous nor running, and only their own prompt links, keeping anything else, and refuses, removing nothing, while current or previous isn't a link to releases/<version> (not on Windows)"],
	["release keygen --out <dir> | release build --out <dir> --key <private key> [--bun <path>]", "a maintainer's rehearsal, publishing nothing: an Ed25519 key pair, or this checkout as a signed release for the platform it runs on (its production dependencies, the Bun at --bun as its pinned runtime), added to <dir>/release.json and signed"],
	["--version", "the version of this roundhouse (package.json's, as doctor reports it)"],
	["help | --help | -h", "this text"],
]);

const INTERNAL = helpGroup("Used by the plugin and sessions:", [
	["run (--session <name> | --host headless) --checkout <uuid> --launch <uuid> [--slots N] [--pause] [--model <selector>] [--generator-model <selector>] [--evaluator-model <selector>] [--judge-model <selector>] | run --session <name> [--slots N] [--pause] [--checkout <uuid>] [models]", "run the loop at the project's main checkout in this process: the daemon's worker entry (--launch: its launch id, written into loop.lock so it knows the loop it started) or the Tern plugin's Start (sessions open in Tern session <name>); output goes to feed.jsonl in the project's state dir; --host headless runs sessions as headless workers (macOS) with no Tern; --pause starts it paused (as --pause pauses a running loop, until --resume); --checkout exits 1 before anything is written unless the checkout holds that identity (so a moved or replaced checkout never runs as another project); --model sets the model for new sessions of both roles, the others one role each and the judge (only run takes them)"],
	["run [--session <name> | --host headless] --issue <id> [--model <selector>] [--generator-model <selector>] [--evaluator-model <selector>] [--owner <loop run> | none] [--checkout <uuid>]", "run one issue through generator, evaluator and publication, outside the loop's own scheduling and in none of its slots: handed to the running loop (on its own host: no saved host or headless helper is asked of it; --session or --host naming another host is refused), or with none running, a loop that starts with its scheduling off and exits once the issue is closed; the model flags are this Run's alone (default: the project's). Host with no loop running: --session (Tern: sessions in that Tern session) or --host headless, else the project's saved host, else headless; a saved tern host needs --session and is refused without it. --owner: refused unless the loop running now is the one you saw (status --json run, or none). --checkout: refused before anything is read, claimed or saved unless this checkout holds that project's identity now"],
	["run [--session <name> | --host headless] --epic <id> [--workers N] [--model <selector>] [--generator-model <selector>] [--evaluator-model <selector>] [--checkout <uuid>]", "run the issues under parent <id> as --issue runs one (and on the same host), up to N sessions at once (default 1): the issues under it are read live each round (one added joins, one moved away is skipped), each is taken once it is ready (one blocked by an issue outside it waits; the outside issue is never taken), and an epic integration publishes the parent's branch once, after all of them; refused as a whole when any of them is in another Run"],
	["run --session <name> --runs", "start the loop with its scheduling off for the saved Runs alone (after a stop, a detach or a crash left them without a loop); refused when no Run is saved or a loop runs"],
	["tower [--watch] [--agents JSON] [--asked JSON] [--seen JSON] [--names JSON] [--interactive JSON] [--project DIR]... [--keep DIR]... [--wanted DIR]... [--outage WHY] | --forget DIR...", "read-only: what the Tern block Roundhouse shows for the listed projects and the loops it stopped (JSON); --outage WHY is why the whole refresh failed, shown as the block's error; --seen is the previous answer's seen (its toast is what's new since); --names is { dir: display name } for the listed projects; --interactive is { pane: { cwd, managed } }, the window's agents, for Dojo and Discuss; --forget drops a removed project's saved snapshot; --watch answers again on each stdin line of new inputs and each change to a listed loop's state, until stdin ends"],
	["issue <id> --json | <id> criteria --json | <id> comment -m <text> | <id> label add|rm <label> | <id> findings --json | <id> finding … | --labels", "one issue of this repo's kata project as the block's issue sheet draws it (JSON, read-only): its facts, parent, children, blockers, body and comments oldest first; or its requirements (criteria: source, revisions, digests, active and departed records); or post your comment on it, attach or detach a label, read its verification findings or record one round's finding with its evidence, or list the project's labels"],
	["projects candidates|prepare|check-move|setup", "the block's Add project picker, preparing a project's checkout (binding it to kata first), checking a move to a new path and Set up (JSON); the old singular spelling (`project setup` …) is refused, naming this one"],
	["supervise --projects JSON", "what the Tern plugin does about each project it keeps running (JSON)"],
	["daemon run", "the per-user daemon in the foreground: what daemon start spawns; exits 75 when another daemon already runs"],
	["state-dir", "print the project's state dir (exit 1 with why and the next step when there is none); read-only"],
	["verify [--fresh] [--main] [--pre] [--for <label>] [--timeout <seconds>]", "run the configured check once in a verification slot (no other command), or reuse a clean commit's recorded pass; --fresh forces a run; --main runs main's check; --pre runs HEAD's precheck instead, in a line of its own; 75 when waiting timed out"],
	["merge <branch> --verified <full-sha>", "publish a verified branch to main"],
	["next [--exclude <id>]... [--released <id>]... [--only <id>]... [--claim [--role <role>] [--run <token>] | --queue]", "the role and issue the next session takes"],
]);

export const usage = `usage: roundhouse <command> [options]; start with \`roundhouse doctor\`\n\n${EVERYDAY}\n\n${LESS_OFTEN}\n\n${INTERNAL}\n\nEvery command in full: docs/cli.md`;

// What `roundhouse help` prints: the usage, then the installed version when there is one.
export const helpText = (version: string | null) => (version ? `${usage}\nroundhouse ${version}` : usage);

// Bare `roundhouse` (and its pane-era flags) starts nothing: loops run under the daemon, started from the CLI or Tern.
export const paneless = `Loops are started with roundhouse start (roundhouse run follows one in the foreground), or from the Roundhouse block in Tern (Roundhouse: Open overview).\n${EVERYDAY}`;

// What the loop's flags parse to; a refusal is { error } alone, so every other field reads undefined there.
type Host = "tern" | "headless";
export interface LoopArgs {
	slots: number; slotsGiven: boolean; stop: boolean; now: boolean; pause: boolean; paused: boolean; resume: boolean; help: boolean; dryRun: boolean; json: boolean;
	session: string | null; host: Host; hostGiven: boolean; foreground: boolean; checkout: string | null; launch: string | null; issue: string | null; epic: boolean; workers: number | null; runs: boolean; runId: string | null; confirm: boolean;
	revision: number | null; owner: string | null; boost: "batch" | "keep" | null; expect: string[] | null; plan: string | null;
	model?: string; generatorModel?: string; evaluatorModel?: string; judgeModel?: string;
	error?: undefined;
}
export type ArgsRefusal = { error: string } & { [K in Exclude<keyof LoopArgs, "error">]?: undefined };
const TOGGLES = { "--stop": "stop", "--now": "now", "--pause": "pause", "--resume": "resume", "--runs": "runs", "--confirm": "confirm" } as const;
const MODEL_FLAGS = { "--model": "model", "--generator-model": "generatorModel", "--evaluator-model": "evaluatorModel", "--judge-model": "judgeModel" } as const;

export function parseArgs(argv: string[]): LoopArgs | ArgsRefusal {
	const out: LoopArgs = { slots: 2, slotsGiven: false, stop: false, now: false, pause: false, paused: false, resume: false, help: false, dryRun: false, json: false, session: null, host: "tern", hostGiven: false, foreground: false, checkout: null, launch: null, issue: null, epic: false, workers: null, runs: false, runId: null, confirm: false, revision: null, owner: null, boost: null, expect: null, plan: null };
	// Each refusal says what was wrong, then the usage.
	const refuse = (why: string): ArgsRefusal => ({ error: `${why}\n${usage}` });
	const got = (v: string | undefined) => (v === undefined ? "" : `, not ${JSON.stringify(v)}`);
	const headless = argv[0] === "run";
	let boosted = false, mode: "batch" | "keep" | null = null; // --boost, and its --batch or --keep
	for (let i = headless ? 1 : 0; i < argv.length; i++) {
		const arg = argv[i]!;
		if (arg === "--help" || arg === "-h") out.help = true;
		else if (arg in TOGGLES) out[TOGGLES[arg as keyof typeof TOGGLES]] = true; // `in` doesn't narrow a string to the keys
		else if (arg === "--session") {
			if (!headless) return refuse("--session goes with run: roundhouse run --session <name>.");
			const v = argv[++i];
			if (!v?.trim() || v.startsWith("-")) return refuse(`--session takes a session name${got(v)}.`);
			out.session = v;
		} else if (arg === "--host") {
			if (!headless) return refuse("--host goes with run: roundhouse run --host headless.");
			const v = argv[++i];
			if (v !== "tern" && v !== "headless") return refuse(`--host takes tern or headless${got(v)}.`);
			out.host = v;
			out.hostGiven = true;
		} else if (arg === "--checkout") {
			// the checkout the command must run in (the loop's requireState refuses another before anything is written)
			const v = argv[++i];
			if (!isUuid(v)) return refuse(`--checkout takes the checkout's uuid${got(v)}.`);
			out.checkout = v;
		} else if (arg === "--launch") {
			if (!headless) return refuse("--launch goes with run: roundhouse run --session <name> --checkout <uuid> --launch <uuid>.");
			const v = argv[++i];
			if (!isUuid(v)) return refuse(`--launch takes the daemon's launch id, a uuid${got(v)}.`);
			out.launch = v;
		} else if (arg === "--dry-run") out.dryRun = true;
		else if (arg === "--boost") boosted = true;
		else if (arg === "--batch" || arg === "--keep") {
			if (mode) return refuse("one boost at a time: --batch or --keep.");
			mode = arg === "--batch" ? "batch" : "keep";
		} else if (arg === "--expect") {
			const v = argv[++i];
			if (v === undefined || !/^[a-z0-9]+(,[a-z0-9]+)*$/.test(v)) return refuse(`--expect takes the proposed issue ids, comma-separated${got(v)}.`);
			out.expect = v.split(",");
		} else if (argv[i] === "--plan") {
			const v = argv[++i];
			if (!/^[0-9a-f]{16}$/.test(v ?? "")) return refuse(`--plan takes the offer's plan key (status --json boost.plan)${got(v)}.`);
			out.plan = v;
		}
		else if (arg === "--run") {
			const v = argv[++i];
			if (v === undefined || !/^[a-z0-9]+$/.test(v)) return refuse(`--run takes a Run's id${got(v)}.`);
			out.runId = v;
		} else if (arg === "--revision") {
			const v = argv[++i];
			if (v === undefined || !/^\d+$/.test(v)) return refuse(`--revision takes a whole number${got(v)}.`);
			out.revision = Number(v);
		} else if (arg === "--owner") {
			const v = argv[++i];
			if (v === undefined || !/^(\d+|none)$/.test(v)) return refuse(`--owner takes the loop's run (status --json loop.run) or none${got(v)}.`);
			out.owner = v;
		}
		else if (arg === "--json") out.json = true;
		else if (arg === "--slots") {
			const v = argv[++i];
			if (v === undefined || !/^\d+$/.test(v) || Number(v) < 1) return refuse(`--slots takes a whole number, 1 or more${got(v)}.`);
			out.slots = Number(v);
			out.slotsGiven = true;
		} else if (arg in MODEL_FLAGS) {
			const flag = arg as keyof typeof MODEL_FLAGS, v = argv[++i];
			if (!v?.trim() || v.startsWith("-")) return refuse(`${flag} takes a model selector${got(v)}.`);
			out[MODEL_FLAGS[flag]] = v;
		} else if (arg === "run") return refuse("run comes first: roundhouse run --session <name> [--slots N].");
		else if (arg === "--issue" || arg === "--epic") {
			const flag = arg;
			if (!headless) return refuse(`${flag} goes with run: roundhouse run --session <name> ${flag} <id>.`);
			if (out.issue) return refuse("one Run at a time: --issue or --epic, once.");
			const v = argv[++i];
			if (v === undefined || !/^[a-z0-9]+$/.test(v)) return refuse(`${flag} takes an issue id${got(v)}.`);
			out.issue = v;
			out.epic = flag === "--epic";
		} else if (arg === "--workers") {
			const v = argv[++i];
			if (v === undefined || !/^\d+$/.test(v) || Number(v) < 1) return refuse(`--workers takes a whole number, 1 or more${got(v)}.`);
			out.workers = Number(v);
		}
		else return refuse(`unknown option ${JSON.stringify(arg)}.`);
	}
	// bare `--slots N` (no run, no --dry-run) is a control like --pause: one control at a time
	const setSlots = !headless && out.slotsGiven && !out.dryRun;
	if (out.now && !out.stop) return refuse("--now goes with --stop.");
	if (out.runId) {
		// a Run's control: one of --pause, --resume, --workers N or --stop --confirm
		if (headless) return refuse("--run is a control: roundhouse --run <run id> --pause.");
		if (Number(out.stop) + Number(out.pause) + Number(out.resume) + Number(out.workers !== null) !== 1 || setSlots || out.dryRun || out.json || boosted || mode || out.expect || out.plan) return refuse("one Run control at a time: --run <run id> with --pause, --resume, --workers N or --stop --confirm.");
		if (out.now) return refuse("--stop --now is the loop's: a Run's stop always lets its sessions finish.");
		if (out.stop && !out.confirm) return refuse("--run <run id> --stop needs --confirm: its running sessions finish, nothing more of it starts, then it ends and gives back what it reserved; finished work stays and an unfinished epic is never published.");
		return out;
	}
	if (boosted || mode || out.expect || out.plan) {
		// the capacity boost's apply: what the block confirmed, checked again by the running loop
		if (headless || !boosted) return refuse("--batch, --keep, --expect and --plan go with --boost: roundhouse --boost --batch --expect <ids> --plan <key>.");
		if (!mode) return refuse("--boost needs --batch (a temporary slot per issue) or --keep (more regular slots).");
		if (!out.expect) return refuse("--boost needs --expect <ids>: the issues the plan you confirmed starts.");
		if (!out.plan) return refuse("--boost needs --plan <key>: the key of the plan you confirmed (status --json boost.plan).");
		out.boost = mode;
		if (out.stop || out.pause || out.resume || setSlots || out.dryRun || out.json || out.confirm || out.revision !== null) return refuse("--boost is a control of its own: --boost --batch|--keep --expect <ids> --plan <key> [--owner <loop run>].");
		return out;
	}
	if (out.confirm || out.revision !== null) return refuse("--confirm and --revision go with --run <run id>.");
	if (out.owner !== null && !(headless && out.issue)) return refuse("--owner goes with --run <run id>, --boost or run --issue|--epic.");
	if (out.checkout && !headless && !out.dryRun) return refuse("--checkout goes with run, --run <run id>, --boost or --dry-run: roundhouse run --issue <id> --checkout <uuid>.");
	if (Number(out.stop) + Number(out.pause) + Number(out.resume) + Number(setSlots) > 1) return refuse("one control at a time: --stop, --pause, --resume or --slots N.");
	if (out.json && !out.dryRun) return refuse("--json goes with --dry-run.");
	if (headless && !out.help) {
		if (out.stop || out.resume || out.dryRun) return refuse("run takes no --stop, --resume or --dry-run.");
		// run --pause starts the loop paused (paused, not the pause control): a supervisor's restart keeps a paused loop paused
		if (out.pause && (out.issue || out.runs)) return refuse("run --pause starts the loop's own scheduling paused: no --issue, --epic or --runs (pause a Run with --run <run id> --pause).");
		out.paused = out.pause;
		out.pause = false;
		// with no Tern session, no daemon launch and no Run, run is the foreground client: it asks the daemon to start the
		// loop and follows it (src/projects/control.ts); only the daemon's worker entry (--launch) runs a loop process itself
		if (!out.session && !out.launch && !out.issue) {
			if (out.checkout) return refuse("--checkout goes with --launch: the daemon passes both to the loop it starts.");
			out.foreground = true;
		} else if (!out.session && out.issue && !out.hostGiven && !out.launch) out.host = "headless"; // a Run from the CLI: the loop checks the project's saved host (src/loop/loop.ts)
		else if (!out.session && out.host !== "headless") return refuse("run needs --session <name> (or --host headless).");
		if (out.launch && !out.checkout) return refuse("--launch goes with --checkout: it names the daemon's launch of that checkout.");
		// a Run takes no regular slot: the loop's slot count is the loop's own
		if (out.issue && out.slotsGiven) return refuse(`--${out.epic ? "epic" : "issue"} takes no --slots: a Run uses none of the loop's slots.`);
		if (out.runs && (out.issue || out.slotsGiven)) return refuse("--runs runs the saved Runs alone: no --issue, --epic or --slots.");
	}
	if (out.runs && !headless) return refuse("--runs goes with run: roundhouse run --session <name> --runs.");
	if (out.workers !== null && !out.epic) return refuse("--workers goes with --epic (or with --run <run id>, an epic Run's control): an issue Run runs one session at a time.");
	if (out.epic) out.workers ??= 1;
	return out;
}
