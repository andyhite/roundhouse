--!strict
-- The command lenses plugin.toml declares. Each claims one read-only command whose output is JSON, matched exactly
-- (`roundhouse next --queue`, `roundhouse waiting`: no other flag, so `run`, `--claim` and every command that changes
-- something stay plain terminal output), and draws it as a table whose rows open that issue in the block: a click
-- (or ↵ on a selected row) opens roundhouse://issue/<the shell's dir>/<id>, which tern/window/main.luau claims. A lens only
-- reads what the command printed: the command, its stdout, exit code and pipes are Tern's and stay as they were (Tern
-- lenses no pipeline and no redirected stdout). While it runs the view says it's reading; a failed command, or output
-- that isn't the JSON expected, keeps the raw output (view nil). At most MAX_ROWS rows, then Tern's overflow line.
-- State comes from the run and its lines alone, so Tern can rebuild it after a reload (open, line and finish start nothing).
local ui = tern.ui
local MAX_ROWS = 200

type State = { cwd: string?, lines: { string }, done: boolean, status: number?, rows: { any }?, empty: string, head: string }

-- s percent-encoded, every byte outside [A-Za-z0-9-._~] (a path's slashes too), for one part of a roundhouse:// URL.
local function esc(s: string): string
	return (string.gsub(s, "[^%w%-%._~]", function(c: string): string
		return string.format("%%%02X", string.byte(c))
	end))
end

local function str(v: any): string
	return if type(v) == "string" then v else ""
end

-- Defines lens id, whose rowsOf turns the command's decoded JSON into { { id, cells } } (nil: not its shape).
local function define(id: string, cols: { any }, empty: string, rowsOf: (any) -> { any }?)
	tern.lens.define(id, {
		open = function(run: LensRun, _cx: EffectCx): State
			return { cwd = run.cwd, lines = {}, done = false, empty = empty, head = "" }
		end,
		line = function(state: State, l: LensLine)
			table.insert(state.lines, l.text)
		end,
		finish = function(state: State, status: number)
			state.done, state.status = true, status
			local ok, v = pcall(tern.json.decode, table.concat(state.lines, "\n"))
			state.rows = if status == 0 and ok then rowsOf(v) else nil
		end,
		view = function(state: State): Node?
			if not state.done then
				return ui.col({ ui.text({ ui.span("Reading…", "muted") }) })
			end
			local rows = state.rows
			if not rows then
				return nil
			end
			local shown = {}
			for i = 1, math.min(#rows, MAX_ROWS) do
				shown[i] = rows[i]
			end
			local hint = if state.cwd then "Click a row to open it in Roundhouse" else "The shell's folder is unknown: rows can't open"
			local out = { ui.text({ ui.span(hint, "muted") }), ui.table(cols, shown, { selectable = state.cwd ~= nil, empty = { ui.span(state.empty, "muted") } }) }
			if #rows > MAX_ROWS then
				table.insert(out, ui.overflow(#rows - MAX_ROWS))
			end
			return ui.col(out)
		end,
		event = function(state: State, ev: UiEvent, cx: EffectCx)
			local issue = (ev.ev == "select" or ev.ev == "activate") and type(ev.item) == "string" and string.match(ev.item, "^i:(.+)$")
			if issue and state.cwd then
				cx:open(`roundhouse://issue/{esc(state.cwd)}/{esc(issue)}`)
			end
		end,
	})
end

-- `roundhouse next --queue`: { ready: [{ role, id, title, priority }], notReady: [{ id, title, priority, why }] }, the
-- loop's picks in pick order (numbered), then what it holds back and why, in its order.
define("queue", {
	{ id = "n", head = "#", align = "end" },
	{ id = "id", head = "Issue", mono = true },
	{ id = "title", head = "Title", grow = 1 },
	{ id = "why", head = "Next", grow = 1, priority = -1 },
}, "Nothing is queued", function(v: any): { any }?
	if type(v) ~= "table" or type(v.ready) ~= "table" or type(v.notReady) ~= "table" then
		return nil
	end
	local rows = {}
	for n, p in v.ready do
		if type(p) == "table" and type(p.id) == "string" then
			table.insert(rows, { id = "i:" .. p.id, cells = { tostring(n), p.id, str(p.title), str(p.role) } })
		end
	end
	for _, p in v.notReady do
		if type(p) == "table" and type(p.id) == "string" then
			table.insert(rows, { id = "i:" .. p.id, cells = { "", p.id, str(p.title), { ui.span(`held: {str(p.why)}`, "muted") } } })
		end
	end
	return rows
end)

-- `roundhouse waiting`: [{ id, title, why, question: { body } | null, … }], the issues waiting on you, oldest first.
define("waiting", {
	{ id = "id", head = "Issue", mono = true },
	{ id = "title", head = "Title", grow = 1 },
	{ id = "why", head = "Why", grow = 1, priority = -1 },
}, "Nothing waits on you", function(v: any): { any }?
	if type(v) ~= "table" then
		return nil
	end
	local rows = {}
	for _, e in v do
		if type(e) ~= "table" or type(e.id) ~= "string" then
			return nil
		end
		local why = if type(e.why) == "string" then e.why elseif type(e.question) == "table" then str(e.question.body) else ""
		table.insert(rows, { id = "i:" .. e.id, cells = { e.id, str(e.title), (string.gsub(why, "%s+", " ")) } })
	end
	return rows
end)
