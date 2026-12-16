--!strict
-- The Settings page's reads and writes: `roundhouse config view` and the argv of a row's write. What the page shows is
-- settingsView's (src/config/settings.js); host/shell.luau keeps the page read and runs each write (pref).
local H = require("./base")
local trim = H.trim
local Names = H.Names
local failureText = H.failureText
local roundhouse = H.roundhouse

local HOME = tern.getenv("HOME") or "/"

-- `roundhouse config view` of the user config and dirs' projects (the projects' names as --names), in HOME: done(its
-- answer) or done(nil, why it failed).
local function configView(dirs: { string }, done: (any, string?) -> ())
	local args = { "config", "view" }
	local names = Names.arg()
	if names then
		table.insert(args, "--names")
		table.insert(args, names)
	end
	for _, dir in dirs do
		table.insert(args, dir)
	end
	roundhouse(args, HOME, 30000, function(r)
		local ok, v = pcall(tern.json.decode, r.stdout or "")
		if r.status == 0 and ok and type(v) == "table" then
			done(v, nil)
		else
			done(nil, failureText(r, "roundhouse config view", 30000))
		end
	end)
end

local Settings = {}

-- The argv a row's write runs, from settingsView's (src/config/settings.js says its parts): value fills a { value } part, as
-- typed (with no value the part stays, for a later fill: a `then` row's set); a { draft } part is that draft's text,
-- trimmed (JSON-encoded with json).
function Settings.argv(st: any, argv: { any }, value: string?): { any }
	local function part(p: any): any
		if type(p) == "string" then
			return p
		elseif p.value then
			return value or p
		end
		local t = trim(st.drafts[p.draft] or "")
		return if p.json then tern.json.encode(t) else t
	end
	local out = {}
	for _, a in argv do
		if type(a) == "table" and a[1] ~= nil then
			local s = ""
			for _, p in a do
				s ..= part(p)
			end
			table.insert(out, s)
		else
			table.insert(out, part(a))
		end
	end
	return out
end

H.configView = configView
H.Settings = Settings
H.HOME = HOME
