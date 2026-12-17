--!strict
-- A fake Tern SDK the real tern/host/main.luau and tern/window/main.luau run against under a standalone `luau` (test/tern/run.js bundles
-- them with this file and test/tern/_samples.luau), with no Tern process. Each case gets a fresh world (M.world): its
-- own `tern` global, kv, clock and plugin state, the plugin's halves loaded anew in it.
-- - The clock is virtual: tern.now, tern.timer and os.time read it, and only w.advance / w.flush move it, running the
--   timers and process callbacks that fall due in order. Nothing waits on real time.
-- - tern.process.run is answered by the case: w.respond(fn) answers a call as it starts ({status, stdout, stderr,
--   delay}), w.reply(call, ...) answers one left pending. A call nothing answered fails the case at its end.
--   tern.process.spawn returns a child the case drives: w.say(child, line) is a stdout line, w.exit(child, status)
--   its end; child.writes holds what the plugin wrote to its stdin.
-- - Blocks: w.open(pane) runs the `loops` block's init, b.view() its view, b.event / b.click / b.press / b.key its
--   events and keys as Tern would deliver them; w.close(pane) ends one; cx:toast, cx:status, cx:frame and cx:copy (w.copies; w.copyFails makes it raise) are recorded.
--   A block whose manifest [[blocks]] names a `ui` has `model` (not `view`) and draws in b.mount, a window mount's helpers (see w.open).
-- - Window: the formatters (tern.chrome.status), commands, carly and routes are kept for the case to
--   call; timers and events get w.cx, whose agents list is w.agents.
--   The window's cx lists the open blocks in cx.session:panes() and records cx:pick in w.picks; w.kvReadOnly and
--   w.spawnFails make tern.kv.set and tern.process.spawn raise.
--   w.os is what tern.runtime.os reports (default "macos"); bun is found in every folder `w.paths` lists (tern.fs.exists of
--   <folder>/bun, or <folder>\bun.exe) unless w.noBun.
--   Window cx also has the agents' transcript (w.transcripts by pane, w.transcriptCalls) and ask (w.asks, w.askFails), the session's focused / tab_of / sessions
--   (w.focused, w.tabOf, w.sessionList), cx.sessions:switch, cx.layout:focus, cx.layout:move_to_new_tab (w.moved), cx.layout:tab (w.tabsMade, w.tabFails), cx:new_block (w.newBlocks), cx:prompt
--   (w.prompts, like w.picks), cx:copy (w.copies, w.copyFails as a block's) and session:surface of an open block
--   (w.blocks[pane]); b.key takes modifiers as a third argument.
-- Every table the plugin reaches (tern and its members, a cx) is strict: a member the fake lacks raises naming it,
-- so a call this fake doesn't cover fails the case instead of passing as nil. The members match the pinned SDK
-- snapshot (test/tern/tern-0.9.55.d.luau); run.js checks the plugin's own tern.* calls against it.

local M = {}

-- 2027-01-15T08:00:00Z, the epoch of os.time at virtual 0.
local EPOCH = 1800000000
M.EPOCH = EPOCH

-- ---------------------------------------------------------------- JSON (as the SDK: sorted keys, null dropped)

local NULL: any = setmetatable({}, {
	__tostring = function(): string
		return "null"
	end,
})
local arrayTags: { [any]: boolean } = (setmetatable({}, { __mode = "k" }) :: any)

-- The SDK tags decoded arrays with a protected metatable (table.clone refuses them).
local function tagArray(list: any): any
	arrayTags[list] = true
	if getmetatable(list) == nil then
		setmetatable(list, { __metatable = "protected" })
	end
	return list
end

local ESCAPES: { [string]: string } = { ['"'] = '\\"', ["\\"] = "\\\\", ["\n"] = "\\n", ["\r"] = "\\r", ["\t"] = "\\t" }

local function quote(s: string): string
	local body = string.gsub(s, '[%c"\\]', function(c: string): string
		return ESCAPES[c] or string.format("\\u%04x", string.byte(c))
	end)
	return '"' .. body .. '"'
end

local function isArray(t: any): boolean
	if arrayTags[t] then
		return true
	end
	local n = 0
	for _ in t do
		n += 1
	end
	if n == 0 then
		return false
	end
	for i = 1, n do
		if t[i] == nil then
			return false
		end
	end
	return true
end

local function jsonInto(v: any, out: { string }, depth: number)
	local kind = type(v)
	if v == nil or v == NULL then
		table.insert(out, "null")
	elseif kind == "boolean" then
		table.insert(out, if v then "true" else "false")
	elseif kind == "number" then
		table.insert(out, if v == math.floor(v) and math.abs(v) < 1e15 then string.format("%d", v) else string.format("%.17g", v))
	elseif kind == "string" then
		table.insert(out, quote(v))
	elseif kind == "table" then
		if depth > 64 then
			error("json: nesting is too deep", 0)
		end
		if isArray(v) then
			table.insert(out, "[")
			for i = 1, #v do
				if i > 1 then
					table.insert(out, ",")
				end
				jsonInto(v[i], out, depth + 1)
			end
			table.insert(out, "]")
		else
			local members: { { any } } = {}
			for k, x in v do
				table.insert(members, { tostring(k), x })
			end
			table.sort(members, function(a, b)
				return a[1] < b[1]
			end)
			table.insert(out, "{")
			for i, m in members do
				if i > 1 then
					table.insert(out, ",")
				end
				table.insert(out, quote(m[1]))
				table.insert(out, ":")
				jsonInto(m[2], out, depth + 1)
			end
			table.insert(out, "}")
		end
	else
		error("json: cannot encode a " .. kind, 0)
	end
end

local function jsonEncode(v: any): string
	local out: { string } = {}
	jsonInto(v, out, 0)
	return table.concat(out)
end
M.jsonEncode = jsonEncode

local function jsonDecode(text: string): any
	local pos = 1
	local function where(message: string): string
		return "json: " .. message .. " at byte " .. pos
	end
	local function skip()
		pos = string.find(text, "[^ \t\r\n]", pos) or (#text + 1)
	end
	local parseValue: () -> any
	local function parseString(): string
		local out: { string } = {}
		pos += 1
		while true do
			local stop = string.find(text, '["\\%c]', pos)
			if not stop then
				error(where("unterminated string"), 0)
			end
			table.insert(out, string.sub(text, pos, stop - 1))
			local c = string.sub(text, stop, stop)
			if c == '"' then
				pos = stop + 1
				return table.concat(out)
			elseif c ~= "\\" then
				error(where("control character in string"), 0)
			end
			local e = string.sub(text, stop + 1, stop + 1)
			pos = stop + 2
			if e == "u" then
				local cp = tonumber(string.sub(text, pos, pos + 3), 16)
				if not cp then
					error(where("bad \\u escape"), 0)
				end
				pos += 4
				if cp >= 0xD800 and cp <= 0xDBFF and string.sub(text, pos, pos + 1) == "\\u" then
					local lo = tonumber(string.sub(text, pos + 2, pos + 5), 16)
					if lo and lo >= 0xDC00 and lo <= 0xDFFF then
						cp = 0x10000 + (cp - 0xD800) * 0x400 + (lo - 0xDC00)
						pos += 6
					end
				end
				table.insert(out, utf8.char(cp))
			elseif e == "n" then
				table.insert(out, "\n")
			elseif e == "t" then
				table.insert(out, "\t")
			elseif e == "r" then
				table.insert(out, "\r")
			elseif e == "b" then
				table.insert(out, "\b")
			elseif e == "f" then
				table.insert(out, "\f")
			elseif e == '"' or e == "\\" or e == "/" then
				table.insert(out, e)
			else
				error(where("bad escape"), 0)
			end
		end
	end
	parseValue = function(): any
		skip()
		local c = string.sub(text, pos, pos)
		if c == "{" then
			local obj: { [string]: any } = {}
			pos += 1
			skip()
			if string.sub(text, pos, pos) == "}" then
				pos += 1
				return obj
			end
			while true do
				skip()
				if string.sub(text, pos, pos) ~= '"' then
					error(where("expected a key"), 0)
				end
				local key = parseString()
				skip()
				if string.sub(text, pos, pos) ~= ":" then
					error(where("expected ':'"), 0)
				end
				pos += 1
				local value = parseValue()
				if value ~= NULL then
					obj[key] = value
				end
				skip()
				local sep = string.sub(text, pos, pos)
				pos += 1
				if sep == "}" then
					return obj
				elseif sep ~= "," then
					error(where("expected ',' or '}'"), 0)
				end
			end
		elseif c == "[" then
			local list: { any } = {}
			tagArray(list)
			pos += 1
			skip()
			if string.sub(text, pos, pos) == "]" then
				pos += 1
				return list
			end
			while true do
				table.insert(list, parseValue())
				skip()
				local sep = string.sub(text, pos, pos)
				pos += 1
				if sep == "]" then
					return list
				elseif sep ~= "," then
					error(where("expected ',' or ']'"), 0)
				end
			end
		elseif c == '"' then
			return parseString()
		elseif string.sub(text, pos, pos + 3) == "true" then
			pos += 4
			return true
		elseif string.sub(text, pos, pos + 4) == "false" then
			pos += 5
			return false
		elseif string.sub(text, pos, pos + 3) == "null" then
			pos += 4
			return NULL
		end
		local literal = string.match(text, "^-?[0-9][0-9.eE+-]*", pos)
		local n = if literal then tonumber(literal) else nil
		if not literal or not n then
			error(where("unexpected character"), 0)
		end
		pos += #literal
		return n
	end
	local result = parseValue()
	skip()
	if pos <= #text then
		error(where("trailing characters"), 0)
	end
	return if result == NULL then nil else result
end
M.jsonDecode = jsonDecode

-- ---------------------------------------------------------------- assertions (blaming the case's line)

-- A value as a failure names it, on one line and cut at 300 bytes (a block's whole text is long).
local function show(v: any): string
	local s = tostring(v)
	if type(v) == "string" then
		s = '"' .. v .. '"'
	elseif type(v) == "table" then
		local ok, text = pcall(jsonEncode, v)
		s = if ok then text else "<table>"
	end
	s = string.gsub(s, "\n", " ¶ ")
	local cut = utf8.offset(s, 301)
	return if cut and cut <= #s then string.sub(s, 1, cut - 1) .. "…" else s
end

function M.eq(actual: any, expected: any, what: string)
	if actual ~= expected then
		error(what .. ": expected " .. show(expected) .. ", got " .. show(actual), 2)
	end
end

function M.same(actual: any, expected: any, what: string)
	local a, b = show(actual), show(expected)
	if a ~= b then
		error(what .. ": expected " .. b .. ", got " .. a, 2)
	end
end

function M.yes(cond: any, what: string)
	if not cond then
		error(what, 2)
	end
end

function M.has(text: any, needle: string, what: string)
	if type(text) ~= "string" or not string.find(text, needle, 1, true) then
		error(what .. ": expected text containing " .. show(needle) .. ", got " .. show(text), 2)
	end
end

function M.lacks(text: any, needle: string, what: string)
	if type(text) == "string" and string.find(text, needle, 1, true) then
		error(what .. ": did not expect " .. show(needle) .. " in " .. show(text), 2)
	end
end

-- ---------------------------------------------------------------- view helpers

-- Every string in a view (span texts, labels, cells), in tree order, one per line.
local function texts(v: any, out: { string })
	if type(v) == "string" then
		table.insert(out, v)
	elseif type(v) == "table" then
		-- a node's props first in a stable order, then its children, so the text reads top to bottom
		local keys = {}
		for k in v do
			table.insert(keys, k)
		end
		table.sort(keys, function(a, b)
			local ta, tb = type(a), type(b)
			if ta ~= tb then
				return ta < tb
			end
			return a < b
		end)
		for _, k in keys do
			if k ~= "actions" and k ~= "key" and k ~= "keys" and k ~= "s" then
				texts(v[k], out)
			end
		end
	end
end
function M.text(v: any): string
	local out = {}
	texts(v, out)
	return table.concat(out, "\n")
end

-- The first node of `kind` under `node` whose props' key is `key`.
local function find(node: any, kind: string, key: string): any?
	if type(node) ~= "table" then
		return nil
	end
	if node.k == kind and type(node.p) == "table" and node.p.key == key then
		return node
	end
	for _, c in (if type(node.c) == "table" then node.c else {}) do
		local hit = find(c, kind, key)
		if hit then
			return hit
		end
	end
	return nil
end
M.find = find

-- Every node of `kind` under `node` (whose id is `id`) with its id, as Tern names them: a child is its parent's id, a
-- dot and its key (its 0-based index without one).
local function allWithIds(node: any, id: string, kind: string, out: { any }): { any }
	if type(node) ~= "table" then
		return out
	end
	if node.k == kind then
		table.insert(out, { node = node, id = id })
	end
	for i, c in (if type(node.c) == "table" then node.c else {}) do
		local key = if type(c) == "table" and type(c.p) == "table" and c.p.key ~= nil then c.p.key else i - 1
		allWithIds(c, `{id}.{key}`, kind, out)
	end
	return out
end
M.allWithIds = allWithIds

-- A project's Sessions cards under `node` (tern/host/main.luau's sessionRow: a col of a head row and a second line "now", each
-- holding keyed cells), in tree order, each read back as { id, k = "session", cols, cols2, p }: cols the head line's cell
-- keys in order, cols2 the second line's; p the card's own props (key, role, actions, title) plus what its cells show:
-- status (the glyph's aria), name, task, badges ({ text, tone } of the role and state, when present), model (its tooltip
-- when cut short, else its text; nil when absent), stats (tools and cost as numbers, the timer's age or took), and its
-- second line: tool ({ name, intent, age }) or line.
local function cellOf(row: any, name: string): any?
	for _, c in row.c or {} do
		if c.p and c.p.key == name then
			return c
		end
	end
	return nil
end
local function spansText(n: any?): string
	local out = {}
	for _, s in (n and n.p.spans) or {} do
		table.insert(out, if type(s) == "string" then s else s.t)
	end
	return table.concat(out)
end
local function sessionRows(node: any, out: { any }?): { any }
	local rows = out or {}
	if type(node) ~= "table" then
		return rows
	end
	local head = node.k == "col" and node.c and node.c[1]
	if head and head.k == "row" and head.p and head.p.key == "head" and head.c and head.c[1] and head.c[1].p.key == "glyph" then
		local now = node.c[2]
		local p: any = { key = node.p.key, role = node.p.role, actions = node.p.actions, title = node.p.title, badges = {}, stats = {} }
		local cols, cols2 = {}, {}
		for _, c in head.c do
			table.insert(cols, c.p.key)
		end
		for _, c in now.c do
			table.insert(cols2, c.p.key)
		end
		p.status = cellOf(head, "glyph").p.aria
		p.name, p.task = spansText(cellOf(head, "id")), spansText(cellOf(head, "task"))
		for _, name in { "role", "state" } do
			local c = cellOf(head, name)
			if c then
				table.insert(p.badges, { text = c.p.text, tone = c.p.tone })
			end
		end
		local model = cellOf(head, "model")
		p.model = if not model then nil elseif model.p.title then model.p.title else spansText(model)
		local tools, cost = cellOf(head, "tools"), cellOf(head, "cost")
		p.stats.tools = if tools then tonumber((tools.p.spans[2] :: any).t) else nil
		local c = spansText(cost)
		p.stats.cost = if string.sub(c, 1, 1) == "$" then tonumber(string.sub(c, 2)) elseif c == "<$0.01" then 0.001 else nil
		local age = cellOf(head, "age")
		if age then
			p.stats.age, p.stats.took = age.c[1].p.age, age.c[1].p.stopped
		end
		local nowAge = cellOf(now, "age")
		local nowText = cellOf(now, "text")
		if nowAge or #nowText.p.spans == 2 then
			local intent = (nowText.p.spans[2] :: any).t
			p.tool = { name = (nowText.p.spans[1] :: any).t, intent = if intent ~= "" then string.sub(intent, 3) else nil, age = if nowAge then nowAge.c[1].p.age else nil }
		else
			local t = spansText(nowText)
			p.line = if t == "\u{A0}" then "" else t
		end
		table.insert(rows, { id = node.p.key, k = "session", cols = cols, cols2 = cols2, p = p })
		return rows
	end
	for _, c in (if type(node.c) == "table" then node.c else {}) do
		sessionRows(c, rows)
	end
	return rows
end
M.sessionRows = sessionRows

-- ---------------------------------------------------------------- the world

-- A table whose missing members raise, naming them: the fake doesn't have that SDK call.
local function strict(t: any, name: string): any
	return setmetatable(t, {
		__index = function(_, k)
			error(`fake {name} has no member {tostring(k)}`, 2)
		end,
	})
end

-- ---------------------------------------------------------------- tern.kit (a UI entry's)
-- The kit's keyed view and the helpers the sidebar entry draws with, on the same rules as Tern 0.9.55's kit: a node's key
-- is its parent's, "/" and its part (`/` and `%` escaped, a part past 48 bytes cut to its first 32, "~" and a hash, a key
-- past 128 bytes an error, a key declared twice in a pass an error); a pass declares the whole tree and sends only what
-- changed (ui.el for a new node, ui.text / classes / attr / unset / icon / bind / shortcut for what differs), puts
-- children in the declared order (ui.insert) and removes what it left out (ui.remove at the topmost); props are class,
-- text, icon, on (handlers by event, bound on first use; shortcut is never bound), keys (chord -> action), split
-- ({ first, grip, second, bp, column }: children this pass declares, bound with ui.split once the pass has placed them,
-- again when the basis or the slots change), value (a field's text: ui.field only when it differs from what the field
-- shows, what it was sent or last heard in an input, submit or blur, so an echo of typing sends nothing), layer (a tier:
-- ui.layer when it changes) and anchor (ui.anchor when it changes), every other named prop an attribute (true "true",
-- false or nil unset, a number its text). view.event calls the handler the node's `on` names, as handler(ui, ev, node).
-- kit.place keys a node in one scope under another parent, kit.key names a key, and
-- kit.select, kit.switch, kit.field and kit.tooltip are Tern's own (their source, on these). canvas (the drawing's items)
-- sends ui.canvas only when the items differ from the last sent. A prop or member the fake lacks raises, naming it.
local KIT_PROPS = { class = true, text = true, icon = true, on = true, keys = true, split = true, value = true, layer = true, anchor = true, canvas = true }
local KIT_UNSUPPORTED = { svg = true, debounce = true, drag = true, motion = true, swipe = true, vlist = true, fragment = true, embed = true, follow = true, slider = true }
local function deepSame(a: any, b: any): boolean
	if type(a) ~= "table" or type(b) ~= "table" then
		return a == b
	end
	for k, x in a do
		if not deepSame(x, b[k]) then
			return false
		end
	end
	for k in b do
		if a[k] == nil then
			return false
		end
	end
	return true
end
local KIT_UNBOUND = { shortcut = true, swipe = true, menu = true, confirm = true, follow = true, resize = true, hit = true, hover = true, step = true, change = true }
local KIT_HEARD = { input = true, submit = true, blur = true } -- events whose value is what the field now shows
local function kitPart(k: any): string
	if type(k) == "number" then
		assert(k == math.floor(k), "UI key must be an integer or a string")
		k = tostring(k)
	end
	assert(type(k) == "string" and k ~= "", "UI key must be a non-empty string or an integer")
	k = string.gsub(k, "[/%%]", { ["/"] = "%2F", ["%"] = "%25" })
	if #k > 48 then
		local h = 2166136261
		for i = 1, #k do
			h = (bit32.bxor(h, string.byte(k, i)) * 16777619) % 4294967296
		end
		k = string.sub(k, 1, 32) .. "~" .. string.format("%08x", h)
	end
	return k
end
M.kitPart = kitPart -- a key part as the kit writes it, for a case naming a node by a long part
function M.kit(): any
	local kit: any = {}
	function kit.view(): any
		local v: any = {}
		local nodes: { [string]: any } = {}
		local root: any = nil
		local pass, ui = 0, nil
		local function apply(n: any, p: any)
			local k = n.key
			for name, x in p do
				if KIT_UNSUPPORTED[name] then
					error(`fake kit has no prop {name}`, 3)
				elseif not KIT_PROPS[name] then
					local value = if x == true then "true" elseif x == false then nil elseif type(x) == "number" then tostring(x) else x
					assert(value == nil or type(value) == "string", `attribute {name} takes a string`)
					if value == nil and n.attrs[name] ~= nil then
						ui.unset(k, name)
					elseif value ~= nil and n.attrs[name] ~= value then
						ui.attr(k, name, value)
					end
					n.attrs[name] = value
				end
			end
			for name in table.clone(n.attrs) do
				if p[name] == nil then
					n.attrs[name] = nil
					ui.unset(k, name)
				end
			end
			if p.class ~= n.class then
				n.class = p.class
				ui.classes(k, p.class or "")
			end
			local t = if type(p.text) == "number" then tostring(p.text) else p.text
			if t ~= n.text then
				n.text = t
				ui.text(k, t or "")
			end
			if p.icon ~= nil and p.icon ~= n.icon then
				n.icon = p.icon
				ui.icon(k, p.icon)
			end
			for ev in p.on or {} do
				if not n.binds[ev] and not KIT_UNBOUND[ev] then
					n.binds[ev] = true
					ui.bind(k, ev)
				end
			end
			n.on = p.on
			local had = n.keys or {}
			for chord, action in p.keys or {} do
				if had[chord] ~= action then
					ui.shortcut(k, chord, action)
				end
			end
			for chord in had do
				if not (p.keys and p.keys[chord]) then
					ui.shortcut(k, chord, "")
				end
			end
			n.keys = p.keys
			n.split = p.split
			if p.value ~= nil then
				assert(type(p.value) == "string", "value takes a string")
				n.field = true
				if p.value ~= n.value then
					n.value = p.value
					ui.field(k, p.value)
				end
			end
			if p.canvas ~= nil and not deepSame(p.canvas, n.canvas) then
				n.canvas = p.canvas
				ui.canvas(k, p.canvas)
			end
			if p.layer ~= nil and p.layer ~= n.layer then
				n.layer = p.layer
				ui.layer(k, p.layer)
			end
			if p.anchor ~= nil and not (n.anchor and n.anchor.target == p.anchor.target and n.anchor.side == p.anchor.side) then
				n.anchor = p.anchor
				ui.anchor(k, p.anchor.target, p.anchor)
			end
		end
		-- a node keyed in scope's keys, placed under parent (kit.el: the same node for both)
		function v.declare(scope: any, key: any, parent: any, tag: string, props: any?): any
			assert(ui, "UI nodes are declared inside a render pass")
			assert(parent.v == v and parent.pass == pass, `UI parent {parent.key} is not declared in this pass`)
			assert(scope.v == v and scope.pass == pass, `UI scope {scope.key} is not declared in this pass`)
			local k = scope.prefix .. kitPart(key)
			assert(#k <= 128, `UI key exceeds 128 bytes: {k}`)
			local n = nodes[k]
			assert(not (n and n.pass == pass), `duplicate UI key {k}`)
			if n and n.tag ~= tag then
				ui.remove(k)
				for other in table.clone(nodes) do
					if other == k or string.sub(other, 1, #k + 1) == k .. "/" then
						nodes[other] = nil
					end
				end
				n = nil
			end
			if not n then
				ui.el(k, parent.key, tag)
				n = { v = v, key = k, prefix = k .. "/", tag = tag, parent = parent.key, attrs = {}, binds = {}, kids = {} }
				nodes[k] = n
			elseif n.parent ~= parent.key then
				ui.insert(k, parent.key, nil)
				n.parent = parent.key
			end
			n.pass, n.next = pass, {}
			table.insert(parent.next, k)
			apply(n, props or {})
			return n
		end
		function v.render(u: any, host: string, props: any?, body: (any, ...any) -> (), ...: any)
			assert(host == "" and props == nil, "fake kit renders only the instance root")
			root = root or { v = v, key = "", prefix = "", kids = {} }
			pass += 1
			ui = u
			root.pass, root.next = pass, {}
			body(root, ...)
			-- what the pass left out goes, each at its topmost node; then each parent's children in the declared order
			for k, n in table.clone(nodes) do
				if n.pass ~= pass then
					local up = nodes[n.parent]
					if n.parent == "" or (up and up.pass == pass) then
						ui.remove(k)
					end
				end
			end
			for k, n in table.clone(nodes) do
				if n.pass ~= pass then
					nodes[k] = nil
				end
			end
			local function order(n: any)
				local was = {}
				for _, k in n.kids do
					if nodes[k] and nodes[k].parent == n.key then
						table.insert(was, k)
					end
				end
				if table.concat(was, "\0") ~= table.concat(n.next, "\0") then
					for _, k in n.next do
						ui.insert(k, n.key, nil)
					end
				end
				n.kids, n.next = n.next, nil
			end
			order(root)
			for _, n in nodes do
				order(n)
			end
			for k, n in nodes do
				local s = n.split
				local want = if s then `{s.first}\0{s.grip}\0{s.second}\0{s.bp}\0{s.column == true}` else nil
				if want and want ~= n.splitSent then
					ui.split(k, n.prefix .. kitPart(s.first), n.prefix .. kitPart(s.grip), n.prefix .. kitPart(s.second), s.bp, s.column == true)
				end
				n.splitSent = want
			end
			ui = nil
		end
		function v.event(u: any, ev: any): boolean
			local n = nodes[ev.key] or (if ev.key == "" then root else nil)
			if n and n.field and KIT_HEARD[ev.ev] then
				n.value = ev.value
			end
			local f = n and n.on and n.on[ev.ev]
			if not f then
				return false
			end
			f(u, ev, n)
			return true
		end
		function v.reset()
			table.clear(nodes)
			root, ui = nil, nil
		end
		return strict(v, "kit view")
	end
	function kit.el(parent: any, key: any, tag: string, props: any?): any
		return parent.v.declare(parent, key, parent, tag, props)
	end
	function kit.place(scope: any, key: any, parent: any, tag: string, props: any?): any
		return scope.v.declare(scope, key, parent, tag, props)
	end
	function kit.key(scope: any, key: any): string
		return scope.prefix .. kitPart(key)
	end
	local function with(cls: string, on: boolean, add: string): string
		return if on then `{cls} {add}` else cls
	end
	-- Tern 0.9.55's kit.field: a text field whose value the caller's model owns (props.value)
	function kit.field(parent: any, key: any, props: any, multiline: boolean?, scope: any?): any
		if props.autocomplete == nil then
			props.autocomplete = "off"
		end
		if not multiline and props.type == nil then
			props.type = "text"
		end
		return kit.place(scope or parent, key, parent, if multiline then "textarea" else "input", props)
	end
	-- Tern 0.9.55's kit.select: a combobox opening a host menu of options; ↑/↓ on it step to the previous/next option
	local SELECT_KEYS = table.freeze({ up = "kit.select.prev", down = "kit.select.next" })
	function kit.select(parent: any, key: any, props: any, options: { any }, value: string?, pick: any, placeholder: string?): any
		props = if props then table.clone(props) else {}
		local disabled = props.disabled ~= nil and props.disabled ~= false
		local current, rows = nil, {}
		for _, o in ipairs(options) do
			if o == "-" then
				table.insert(rows, "-")
			else
				if o.id == value then
					current = o
				end
				table.insert(rows, { id = o.id, label = o.label, keys = o.keys, disabled = o.disabled, destructive = o.destructive })
			end
		end
		if props.type == nil then
			props.type = "button"
		end
		if props.role == nil then
			props.role = "combobox"
		end
		props["aria-haspopup"] = "listbox"
		props["aria-expanded"] = "false"
		props["aria-disabled"] = if disabled then "true" else nil
		props.class = with(props.class or "sf-select-btn sel-btn", disabled, "disabled")
		if not disabled then
			local prevOn = props.on
			local btnKey = kit.key(parent, key)
			local handlers = if prevOn then table.clone(prevOn) else {}
			handlers.click = function(u, ev, n)
				if prevOn and prevOn.click then
					prevOn.click(u, ev, n)
				end
				u.menu(btnKey, rows, { select = value })
			end
			handlers.menu = function(u, ev, n)
				if prevOn and prevOn.menu then
					prevOn.menu(u, ev, n)
				end
				if ev.value ~= "" and ev.value ~= value and pick then
					pick(u, ev.value, ev)
				end
			end
			if pick then
				local keys = props.keys
				if keys == nil then
					props.keys = SELECT_KEYS
				else
					keys = table.clone(keys)
					for chord, action in pairs(SELECT_KEYS) do
						if keys[chord] == nil then
							keys[chord] = action
						end
					end
					props.keys = keys
				end
				handlers.shortcut = function(u, ev, n)
					local by = if ev.value == "kit.select.prev" then -1 elseif ev.value == "kit.select.next" then 1 else 0
					if by == 0 then
						if prevOn and prevOn.shortcut then
							prevOn.shortcut(u, ev, n)
						end
						return
					end
					local at = 0
					for i, o in ipairs(options) do
						if o ~= "-" and o.id == value then
							at = i
							break
						end
					end
					local i = if at == 0 then (if by > 0 then 0 else #options + 1) else at
					repeat
						i += by
						local o = options[i]
						if o and o ~= "-" and not o.disabled then
							pick(u, o.id, ev)
							return
						end
					until o == nil
				end
			end
			props.on = handlers
		end
		local btn = kit.el(parent, key, "button", props)
		if current and current.icon then
			kit.glyph(btn, "i", current.icon, "sf-select-ic")
		end
		kit.el(btn, "v", "span", { class = if current then "sf-select-v v" else "sf-select-v v ph", text = if current then current.label else (placeholder or "") })
		kit.glyph(btn, "c", "chev", "sf-select-chev")
		return btn
	end
	-- Tern 0.9.55's kit.switch: role=switch, aria-checked; change(ui, nextOn, ev) hears a press (Space and Return press it)
	function kit.switch(parent: any, key: any, props: any, on: boolean, change: any, label: string?, hint: string?): any
		props = if props then table.clone(props) else {}
		local checked = on == true
		local disabled = props.disabled ~= nil and props.disabled ~= false
		if props.type == nil then
			props.type = "button"
		end
		props.role = "switch"
		props["aria-checked"] = if checked then "true" else "false"
		props["aria-disabled"] = if disabled then "true" else nil
		local hasLabel, hasHint = label ~= nil and label ~= "", hint ~= nil and hint ~= ""
		props.class = with(with(with(props.class or "sf-switch", checked, "on"), disabled, "disabled"), hasLabel, "row")
		if not disabled and change then
			local prevOn = props.on
			local handlers = if prevOn then table.clone(prevOn) else {}
			handlers.click = function(u, ev, n)
				if prevOn and prevOn.click then
					prevOn.click(u, ev, n)
				end
				change(u, not checked, ev)
			end
			props.on = handlers
		end
		local sw = kit.el(parent, key, "button", props)
		if hasLabel or hasHint then
			local txt = kit.el(sw, "text", "span", { class = "sf-switch-text" })
			if hasLabel then
				kit.el(txt, "l", "span", { class = "sf-switch-label", text = label })
			end
			if hasHint then
				kit.el(txt, "h", "span", { class = "sf-switch-hint", text = hint })
			end
		end
		local track = kit.el(sw, "track", "span", { class = "sf-switch-track", ["aria-hidden"] = "true" })
		kit.el(track, "knob", "span", { class = "sf-switch-knob" })
		return sw
	end
	-- Tern 0.9.55's kit.tooltip, without hover (which the fake lacks): role=tooltip in the tooltip layer (hidden with
	-- open = false), anchored to its trigger
	function kit.tooltip(parent: any, key: any, target: any, text: string, opts: any?): any
		opts = opts or {}
		assert(not opts.hover, "fake kit.tooltip has no hover")
		local side = opts.side or "below"
		local tip = kit.el(parent, key, "div", { class = with(opts.class or "tooltip", side == "above", "above"), role = "tooltip", layer = if opts.open ~= false then "tooltip" else "hidden",
			anchor = { target = if type(target) == "table" then target.key else target, side = side, gap = opts.gap or 6, margin = opts.margin or 8, dismiss = false } })
		kit.el(tip, "l", "span", { class = "tt-lbl", text = text })
		return tip
	end
	function kit.on(node: any, ev: string, handler: any)
		local on = table.clone(node.on or {})
		local was = on[ev]
		on[ev] = if was then function(u, e, n) was(u, e, n) handler(u, e, n) end else handler
		node.on = on
	end
	function kit.glyph(parent: any, key: any, name: string, class: string?): any
		return kit.el(parent, key, "span", { class = class or "ico", ["aria-hidden"] = "true", icon = name })
	end
	function kit.button(parent: any, key: any, props: any, icon: string?, caption: string?): any
		if props.type == nil then
			props.type = "button"
		end
		if caption ~= nil and icon == nil then
			props.text, caption = caption, nil
		end
		local b = kit.el(parent, key, "button", props)
		if icon then
			kit.glyph(b, "i", icon)
		end
		if caption ~= nil then
			kit.el(b, "l", "span", { class = "lbl", text = caption })
		end
		return b
	end
	function kit.badge(parent: any, key: any, label: string, tone: string?): any
		local badge = kit.el(parent, key, "span", { class = "badge", ["data-tone"] = tone })
		kit.el(badge, "label", "span", { text = label })
		return badge
	end
	function kit.empty(parent: any, key: any, props: any, title: string, body: string, icon: string?): any
		props.class = props.class or "kit-empty standard"
		props.role = props.role or "status"
		local box = kit.el(parent, key, "div", props)
		if icon then
			kit.glyph(kit.el(box, "ring", "span", {}), "i", icon)
		end
		kit.el(box, "t", "div", { class = "kit-empty-title", text = title })
		kit.el(box, "b", "div", { class = "kit-empty-body", text = body })
		return kit.el(box, "a", "div", { class = "kit-empty-actions" })
	end
	return strict(kit, "tern.kit")
end

-- sources: { host?, window? (each fn(tern, os), the half's file), ui? ({ [entry name]: fn() -> its program }), id?,
-- name? (the package's; roundhouse's when absent) }.
function M.world(sources: any)
	local w: any = {
		now = 0,
		env = { HOME = "/home/u", PATH = "/usr/bin:/bin" } :: { [string]: string? },
		paths = { ["/usr/bin"] = {}, ["/bin"] = {} } :: { [string]: { string } }, -- directory -> its entries, for tern.fs.exists / list (the default PATH's folders exist)
		store = {} :: { [string]: string }, -- kv: key -> JSON text, as the SDK keeps it
		logs = {},
		calls = {}, -- every tern.process.run: { argv, cwd, env, timeout, answered }
		dirs = {}, -- every tern.fs.mkdir path
		children = {}, -- every tern.process.spawn child
		handlers = {} :: { [string]: { (...any) -> ...any } },
		blockDefs = {},
		lensDefs = {}, -- every tern.lens.define, by id
		commands = {},
		exports = {},
		toasts = {},
		copies = {}, -- every cx:copy a block made, { pane, text }
		copyFails = nil :: string?, -- the error a block's cx:copy raises while set (a clipboard that refuses)
		statuses = {}, -- every cx:status, { pane, state, opts }
		frames = {},
		refreshes = 0,
		panes = {} :: { number }, -- what tern.pane.list reports (each open block's)
		agents = {}, -- what the window's cx.agents:list reports
		transcripts = {} :: { [number]: any }, -- what cx.agents:transcript reports by pane (none: no messages)
		transcriptCalls = {} :: { number }, -- the pane of every cx.agents:transcript
		asks = {} :: { any }, -- every cx.agents:ask, { pane, text } (a prompt submitted to that agent)
		askFails = nil :: string?, -- the error cx.agents:ask raises while set
		tabsMade = {} :: { any }, -- every cx.layout:tab's spec
		tabFails = nil :: string?, -- the reason cx.layout:tab fails with while set
		events = {}, -- every cx.session:event the window sent
		picks = {}, -- every cx:pick the window asked, { opts, cb }
		spawnFails = nil, -- fn(argv) -> why: a tern.process.spawn that raises (a program that can't start)
		os = "macos", -- tern.runtime.os: "macos", "linux" or "windows"
		noBun = false, -- true: no folder holds bun (every other path in `paths` exists as listed)
		kvReadOnly = false, -- tern.kv.set raises while true (a case's own w.kv.set still works)
		prompts = {}, -- every cx:prompt, { opts, cb }
		browsers = {}, -- every cx.browser:call, { op, cb }
		newBlocks = {}, -- every cx:new_block, { kind, args, how, opts }
		blocks = {}, -- the open blocks by pane
		tabOf = {} :: { [number]: number }, -- cx.session:tab_of: pane -> tab
		focused = nil :: number?, -- cx.session:focused; cx.layout:focus sets it
		moved = {} :: { any }, -- every cx.layout:move_to_new_tab, { pane, session }
		sessionList = { { id = 1, name = "Default", current = true, tabs = {} } } :: { any }, -- cx.session:sessions; cx.sessions:switch moves current
		files = {} :: { [string]: string }, -- tern.fs.read / write: path -> its text
		fileReads = {} :: { string }, -- every tern.fs.read's path
		fsReadOnly = false, -- tern.fs.write raises while true
		kvReads = {} :: { string }, -- every key the plugin read with tern.kv.get (not the case's own w.kv.get)
		paneInfo = {} :: { [number]: any }, -- cx.session:pane of a pane no block of this plugin is open in (an open one's: its block)
		noBlock = false, -- cx:new_block finds no plugin that defines the kind (returns nil)
	}
	local queue: { any } = {}
	local seq = 0
	local responders: { (any) -> any? } = {}

	local function schedule(ms: number, fn: () -> ()): any
		seq += 1
		local ev = { at = w.now + math.max(0, ms), seq = seq, fn = fn, cancelled = false }
		table.insert(queue, ev)
		return ev
	end

	-- Runs every event due by now + ms, in time order, then sets the clock there.
	function w.advance(ms: number)
		local target = w.now + ms
		for _ = 1, 100000 do
			local first, at = nil, 0
			for i, ev in queue do
				if ev.at <= target and (not first or ev.at < queue[first].at or (ev.at == queue[first].at and ev.seq < queue[first].seq)) then
					first, at = i, ev.at
				end
			end
			if not first then
				w.now = target
				return
			end
			local ev = table.remove(queue, first)
			w.now = at
			if not ev.cancelled then
				ev.fn()
			end
		end
		error("fake: more than 100000 events at once (a timer re-arming at 0?)", 2)
	end
	function w.flush()
		w.advance(0)
	end

	local context = "host"
	local function withCx(fn: (...any) -> ...any): (...any) -> ...any
		return function(...)
			if context == "window" then
				local args = table.pack(...)
				args[args.n + 1] = w.cx
				return fn(table.unpack(args, 1, args.n + 1))
			end
			return fn(...)
		end
	end

	local function kvGet(key: string): any
		local text = w.store[key]
		return if text then jsonDecode(text) else nil
	end
	local function kvSet(key: string, value: any)
		w.store[key] = if value == nil then nil else jsonEncode(value)
	end
	w.kv = { get = kvGet, set = kvSet }

	-- ---- process: run answered by the case, spawn driven by it
	local function deliver(call: any, reply: any)
		call.answered = true
		schedule(reply.delay or 0, function()
			withCx(call.cb)({ status = reply.status or 0, stdout = reply.stdout or "", stderr = reply.stderr or "", timed_out = reply.timedOut })
		end)
	end
	function w.respond(fn: (any) -> any?)
		table.insert(responders, fn)
	end
	function w.reply(call: any, reply: any)
		M.yes(not call.answered, "fake: that call was answered already")
		deliver(call, reply)
	end
	local function run(argv: { string }, opts: any, cb: any)
		if cb == nil and type(opts) == "function" then
			opts, cb = nil, opts
		end
		if type(cb) ~= "function" then
			error("fake tern.process.run: the awaitable form isn't faked; pass a callback", 2)
		end
		local o = opts or {}
		local call = { argv = table.clone(argv), cwd = o.cwd, env = o.env, timeout = o.timeout_ms, cb = cb, answered = false }
		table.insert(w.calls, call)
		for _, r in responders do
			local reply = r(call)
			if reply then
				deliver(call, reply)
				break
			end
		end
	end
	local function spawn(argv: { string }, opts: any): any
		local why = if w.spawnFails then w.spawnFails(argv) else nil
		if why then
			error(why, 0)
		end
		local o = opts or {}
		local child: any = { pid = 1000 + #w.children + 1, argv = table.clone(argv), cwd = o.cwd, env = o.env, opts = o, writes = {}, killed = nil, ended = false }
		function child.write(self: any, data: string)
			if self.ended then
				error("fake: the child has ended", 2)
			end
			table.insert(self.writes, data)
		end
		function child.close_stdin(self: any) end
		function child.kill(self: any, signal: string?)
			self.killed = signal or "terminate"
		end
		table.insert(w.children, child)
		return strict(child, "Child")
	end
	function w.say(child: any, line: string)
		M.yes(not child.ended, "fake: say to a child that ended")
		if child.opts.stdout then
			withCx(child.opts.stdout)(line)
		end
	end
	function w.exit(child: any, status: number, stderr: string?)
		child.ended = true
		if stderr and child.opts.stderr then
			for line in string.gmatch(stderr, "[^\n]+") do
				withCx(child.opts.stderr)(line)
			end
		end
		if child.opts.exit then
			withCx(child.opts.exit)({ status = status, stderr = stderr or "" })
		end
	end
	-- The calls whose argv contains `word`, in order.
	function w.callsWith(word: string): { any }
		local out = {}
		for _, c in w.calls do
			if table.find(c.argv, word) then
				table.insert(out, c)
			end
		end
		return out
	end

	-- ---- view builders: TSP nodes { k, p, c }, as Tern's
	local function node(kind: string, props: any?, children: any?): any
		return { k = kind, p = props or {}, c = children }
	end
	local function with(props: any?, extra: { [string]: any }): any
		local p = table.clone(props or {})
		for k, v in extra do
			p[k] = v
		end
		return p
	end

	-- ---- window mounts (tern.ui.mount / update / unmount) of the package's [ui.<name>] entries, each instance the
	-- entry's program on a fake PaneUI: a keyed tree of { key, tag, text, classes, attrs, binds, icon, keys, children }
	-- under the root "". w.mounts[id] is a live mount: m.text() its texts in tree order, m.node(key) one node, m.event(key,
	-- ev, value?) a bound event as Tern delivers it (the program's `event`, whose ui.send reaches the mount's `event`;
	-- without one, the event itself), m.click(key) the click, m.focus(key) focus moving there (a bound `focus` event),
	-- m.press(chord) a key pressed where focus is: the nearest node at or above it that claims the chord (ui.shortcut)
	-- hears it as a `shortcut`, false when none does. m.palette() is what the command palette and Keyboard settings list
	-- from the instance now: each labelled chord at or above focus that no inner node claims, { label, category, chord },
	-- by label (none without focus here); m.choose(label) chooses one there, sending what its chord's press sends.
	-- A ui.split puts the divider on its node (node.split: first, grip, second, bp, column) and binds its `resize`
	-- (m.event(key, "resize", fraction) is a drag's release); a ui.menu stays open in m.menus[key] ({ rows, opts }) until
	-- m.pick(key, id) answers it ("" cancels). A ui.focus the program asks for (in mount, update or an event) moves
	-- m.focused once its hook returns. w.dismiss(id) is Escape: the instance ends and `closed` hears "dismissed". A PaneUI
	-- member the fake lacks raises, naming it. The entry's own `tern` holds only `kit` (makeKit).
	local SLOTS = { "sidebar.panel", "statusbar.widget", "statusbar.popover", "overlay.modal", "context.menu", "inline.lens" }
	w.mounts = {}
	local function endInstance(m: any)
		if m.program.unmount then
			m.program.unmount(m.ui)
		end
		w.mounts[m.id] = nil
	end
	-- Mounts the package's UI entry (spec.ui, else main) as instance `id`; the window's tern.ui.mount (uiMount, below) and a
	-- block's pane body (w.open) both come here.
	local function mountEntry(id: string, spec: any)
		local name = spec.ui or "main"
		local load = (sources.ui or {})[name]
		if not load then
			error(`tern.ui.mount: the package has no UI entry {name}`, 2)
		end
		if w.mounts[id] then -- a mount again replaces the instance
			endInstance(w.mounts[id])
		end
		local nodes: { [string]: any } = { [""] = { key = "", keys = {}, labels = {}, children = {} } }
		local m: any = { id = id, spec = spec, slot = spec.slot, entry = name, model = spec.model, sent = {} }
		local inEvent = false
		local function at(key: string): any
			local n = nodes[key]
			if not n then
				error(`PaneUI: no node {key}`, 3)
			end
			return n
		end
		local function drop(n: any)
			for _, c in n.children do
				drop(c)
			end
			nodes[n.key] = nil
		end
		m.ui = strict({
			el = function(key: string, parent: string, tag: string)
				local p = at(parent)
				M.yes(nodes[key] == nil, `PaneUI.el: {key} exists`)
				local n = { key = key, parent = parent, tag = tag, text = "", classes = "", attrs = {}, binds = {}, keys = {}, labels = {}, children = {} }
				nodes[key] = n
				table.insert(p.children, n)
			end,
			text = function(key: string, value: string)
				at(key).text = value
			end,
			-- a field's text (node.value): what an input or textarea shows, the caret where the user left it
			field = function(key: string, value: string)
				local n = at(key)
				n.value = value
				n.fields = (n.fields or 0) + 1 -- each time the program set it
			end,
			classes = function(key: string, classes: string)
				at(key).classes = classes
			end,
			attr = function(key: string, name: string, value: string)
				at(key).attrs[name] = value
			end,
			bind = function(key: string, ev: string)
				at(key).binds[ev] = true
			end,
			remove = function(key: string)
				local n = at(key)
				local p = nodes[n.parent]
				table.remove(p.children, table.find(p.children, n) :: number)
				drop(n)
			end,
			insert = function(key: string, parent: string, before: string?)
				local n, p = at(key), at(parent)
				local was = nodes[n.parent]
				table.remove(was.children, table.find(was.children, n) :: number)
				n.parent = parent
				table.insert(p.children, if before then table.find(p.children, at(before)) :: number else #p.children + 1, n)
			end,
			unset = function(key: string, name: string)
				at(key).attrs[name] = nil
			end,
			icon = function(key: string, name: string)
				at(key).icon = name
			end,
			shortcut = function(key: string, chord: string, action: string?, opts: any?)
				M.yes(chord ~= "tab" and chord ~= "shift+tab", "PaneUI.shortcut: Tab is never claimable")
				local label, category = opts and opts.label, opts and opts.category
				M.yes(label == nil or (type(label) == "string" and #label <= 128), "PaneUI.shortcut: a label is at most 128 bytes")
				M.yes(category == nil or (type(category) == "string" and #category <= 64), "PaneUI.shortcut: a category is at most 64 bytes")
				local n = at(key)
				n.keys[chord] = if action == "" or action == nil then nil else action
				n.labels[chord] = if n.keys[chord] and label then { label = label, category = category } else nil
			end,
			focus = function(key: string)
				at(key)
				m.focusTo = key
			end,
			send = function(key: string, name: string, value: string)
				M.yes(inEvent, "PaneUI.send outside the entry's event hook")
				table.insert(m.sent, { key = key, ev = name, value = value })
				if spec.event then
					withCx(spec.event)({ key = key, ev = name, value = value })
				end
			end,
			-- a divider between three of the node's children: recorded on it (n.split), and its drags reach it as `resize`
			split = function(key: string, first: string, grip: string, second: string, bp: number, column: boolean)
				local n = at(key)
				for _, c in { first, grip, second } do
					M.yes(nodes[c] and nodes[c].parent == key, `PaneUI.split: {c} is not a child of {key}`)
				end
				M.yes(bp >= 0 and bp <= 10000, "PaneUI.split: basis points run 0 to 10000")
				n.split = { first = first, grip = grip, second = second, bp = bp, column = column }
				n.binds.resize = true
			end,
			-- a retained drawing on the node (node.canvas: its items, node.canvases: how many times it was sent), checked as
			-- Tern checks it (each item a known kind with its numbers, its inks theme tokens, currentColor or #hex, a hit a
			-- string); its hit regions' press and hover reach it as `hit` and `hover`
			canvas = function(key: string, items: { any })
				local n = at(key)
				local function check(list: { any }, depth: number)
					M.yes(depth <= 8, "PaneUI.canvas: nested at most 8 deep")
					for _, it in list do
						local kind = it[1]
						M.yes(kind == "rect" or kind == "path" or kind == "text" or kind == "image" or kind == "clip" or kind == "transform", `PaneUI.canvas: unknown item {tostring(kind)}`)
						if kind == "rect" or kind == "clip" then
							for i = 2, 5 do
								M.yes(type(it[i]) == "number", `PaneUI.canvas: {kind} takes x, y, w, h`)
							end
						elseif kind == "text" then
							M.yes(type(it[2]) == "number" and type(it[3]) == "number" and type(it[4]) == "string", "PaneUI.canvas: text takes x, baselineY, text")
						end
						for _, f in { "fill", "stroke", "ink" } do
							local ink = it[f]
							M.yes(ink == nil or (type(ink) == "string" and (string.match(ink, "^%-%-[%w%-]+$") or ink == "currentColor" or string.match(ink, "^#%x+$"))), `PaneUI.canvas: bad ink {tostring(ink)}`)
						end
						M.yes(it.hit == nil or type(it.hit) == "string", "PaneUI.canvas: a hit is a name")
						if kind == "clip" then
							check(it[6], depth + 1)
						elseif kind == "transform" then
							check(it[3], depth + 1)
						end
					end
				end
				check(items, 1)
				n.canvas, n.canvases = items, (n.canvases or 0) + 1
				n.binds.hit, n.binds.hover = true, true
			end,
			-- a host-drawn menu on the node, open until m.pick answers it
			menu = function(key: string, rows: { any }, opts: any?)
				at(key)
				M.yes(#rows <= 64, "PaneUI.menu: at most 64 rows")
				m.menus[key] = { rows = rows, opts = opts }
			end,
			-- a field's text (what it shows until typing changes it: m.type)
			field = function(key: string, value: string)
				at(key).value = value
			end,
			layer = function(key: string, tier: string, _opts: any?)
				at(key).layer = tier
			end,
			anchor = function(key: string, target: string, _opts: any?)
				at(key).anchor = target
			end,
			-- the node scrolled into view: recorded in m.scrolled ({ key, align }, in order)
			scroll_into_view = function(key: string, align: string?)
				at(key)
				M.yes(align == nil or align == "nearest" or align == "start" or align == "center" or align == "end", "PaneUI.scroll_into_view: bad align")
				table.insert(m.scrolled, { key = key, align = align })
			end,
			-- a scroll container moved to left, top: recorded in m.scrolls ({ key, left, top }, in order)
			scroll = function(key: string, left: number, top: number)
				at(key)
				M.yes(type(left) == "number" and type(top) == "number", "PaneUI.scroll: left and top are numbers")
				table.insert(m.scrolls, { key = key, left = left, top = top })
			end,
		}, "PaneUI")
		m.menus = {}
		m.scrolled = {}
		m.scrolls = {}
		function m.node(key: string): any?
			return nodes[key]
		end
		-- The focusable nodes (buttons, inputs, textareas, selects; not disabled) in tree order: what Tab steps through.
		function m.tabbable(): { string }
			local out = {}
			local function walk(n: any)
				if (n.tag == "button" or n.tag == "input" or n.tag == "textarea" or n.tag == "select") and n.attrs.disabled == nil then
					table.insert(out, n.key)
				end
				for _, c in n.children do
					walk(c)
				end
			end
			walk(nodes[""])
			return out
		end
		function m.text(): string
			local out = {}
			local function walk(n: any)
				if n.text and n.text ~= "" then
					table.insert(out, n.text)
				end
				for _, c in n.children do
					walk(c)
				end
			end
			walk(nodes[""])
			return table.concat(out, " ")
		end
		local function deliver(key: string, ev: string, value: string?, target: string?)
			if ev == "input" then
				nodes[key].value = value -- the field holds what was typed before the program hears it
			end
			local event = { key = key, ev = ev, value = value or "", target = target or key, shift = false, alt = false, primary = false, secondary = false, clicks = if ev == "click" then 1 else 0, x = 0, y = 0, clientX = 0, clientY = 0, dx = 0, dy = 0 }
			if ev == "input" then
				event.caret, event.anchor = #(value or ""), #(value or "") -- typed: the caret at the end of what's typed, in bytes
			end
			if m.program.event then
				local was = inEvent -- an update the event's own send caused can deliver a focus inside it
				inEvent = true
				local ok, err = pcall(m.program.event, m.ui, event)
				inEvent = was
				if not ok then
					error(err, 0)
				end
			elseif spec.event then
				withCx(spec.event)(event)
			end
			m.settle()
		end
		-- A ui.focus the program asked for (in a hook: mount, update or an event's) moves focus once the hook returns.
		function m.settle()
			local to = m.focusTo
			m.focusTo = nil
			if to and nodes[to] and w.mounts[id] == m then
				m.focus(to)
			end
		end
		-- target: the innermost keyed node under the pointer (key itself unless given)
		function m.event(key: string, ev: string, value: string?, target: string?)
			M.yes(w.mounts[id] == m, `mount {id} is gone`)
			M.yes(nodes[key] and nodes[key].binds[ev], `{key} has no {ev} binding`)
			deliver(key, ev, value, target)
		end
		-- Typing into field key until it holds text: an `input` event with the field's text.
		function m.type(key: string, text: string)
			M.yes(nodes[key] and nodes[key].attrs.disabled == nil, `{key} is disabled`)
			m.event(key, "input", text)
		end
		-- Typing: the field shows text, and its input event (as Tern sends it, the field's text as value) reaches the entry.
		function m.type(key: string, text: string)
			M.yes(nodes[key] and (nodes[key].tag == "input" or nodes[key].tag == "textarea"), `{key} is no field`)
			nodes[key].value = text
			if nodes[key].binds.input then
				m.event(key, "input", text)
			end
		end
		-- ↵ in a field: its submit event, the field's text as value.
		function m.submit(key: string)
			m.event(key, "submit", nodes[key].value or "")
		end
		-- The menu open on key answered with row id ("" cancels), as Tern sends it: { ev = "menu", value = id }.
		function m.pick(key: string, id: string)
			local menu = m.menus[key]
			M.yes(menu, `no menu open on {key}`)
			m.menus[key] = nil
			local found = id == ""
			for _, r in menu.rows do
				found = found or (type(r) == "table" and r.id == id and not r.disabled)
			end
			M.yes(found, `the menu on {key} has no row {id}`)
			deliver(key, "menu", id)
		end
		function m.click(key: string)
			M.yes(nodes[key] == nil or nodes[key].attrs.disabled == nil, `{key} is disabled`)
			m.event(key, "click")
		end
		function m.focus(key: string)
			M.yes(nodes[key], `no node {key} to focus`)
			m.focused = key
			if nodes[key].binds.focus then
				deliver(key, "focus")
			end
		end
		function m.press(chord: string): boolean
			local n = m.focused and nodes[m.focused]
			while n do
				if n.keys[chord] then
					deliver(n.key, "shortcut", n.keys[chord], m.focused) -- a shortcut's target is the focused node (PaneEvent.target)
					return true
				end
				n = nodes[n.parent]
			end
			return false
		end
		function m.palette(): { any }
			local out, seen = {}, {}
			local n = m.focused and nodes[m.focused]
			while n do
				for chord in n.keys do
					if not seen[chord] then
						seen[chord] = true
						local l = n.labels[chord]
						if l then
							table.insert(out, { label = l.label, category = l.category or "", chord = chord, node = n.key })
						end
					end
				end
				n = nodes[n.parent]
			end
			table.sort(out, function(a, b)
				return a.label < b.label
			end)
			return out
		end
		function m.choose(label: string)
			for _, p in m.palette() do
				if p.label == label then
					deliver(p.node, "shortcut", nodes[p.node].keys[p.chord])
					return
				end
			end
			error(`the palette lists no {label} here`)
		end
		-- the entry's `require`: its manifest's modules by file stem, each loaded once per instance with the same `tern`
		local entryTern = strict({ kit = M.kit() }, "tern (UI entry)")
		local mods, loaded = (sources.ui_mods or {})[name] or {}, {}
		local function require(stem: string): any
			if loaded[stem] == nil then
				local f = mods[stem]
				if not f then
					error(`require: {stem} is not one of the entry's modules`, 2)
				end
				loaded[stem] = false
				loaded[stem] = f(entryTern, require)
			end
			assert(loaded[stem] ~= false, `require cycle at {stem}`)
			return loaded[stem]
		end
		m.program = load(entryTern, require)
		w.mounts[id] = m
		m.program.mount(m.ui, spec.model)
		m.settle()
	end
	local function uiMount(id: string, spec: any)
		if context ~= "window" then
			error("tern.ui.mount: window only", 2)
		end
		M.yes(string.match(id, "^[%w_%-]+$"), `tern.ui.mount: bad id {id}`)
		if not table.find(SLOTS, spec.slot) then
			error(`tern.ui.mount: slot {tostring(spec.slot)} is not a window slot`, 2)
		end
		mountEntry(id, spec)
	end
	local function uiUpdate(id: string, model: any)
		if context ~= "window" then
			error("tern.ui.update: window only", 2)
		end
		local m = w.mounts[id]
		if not m then
			error(`tern.ui.update: no mount {id}`, 2)
		end
		m.model = model
		m.updates = (m.updates or 0) + 1 -- each tern.ui.update it got
		M.yes(m.program.update, `fake: UI entry {m.entry} has no update`)
		m.program.update(m.ui, model)
		m.settle()
	end
	local function uiUnmount(id: string): boolean
		if context ~= "window" then
			error("tern.ui.unmount: window only", 2)
		end
		local m = w.mounts[id]
		if m then
			endInstance(m)
		end
		return m ~= nil
	end
	function w.dismiss(id: string)
		local m = w.mounts[id]
		M.yes(m, `no mount {id}`)
		endInstance(m)
		if m.spec.closed then
			withCx(m.spec.closed)("dismissed", nil)
		end
	end
	local ui = strict({
		span = function(t: string, s: string?)
			return { t = t, s = s }
		end,
		text = function(spans: any)
			return node("text", { spans = spans })
		end,
		col = function(children: any)
			return node("col", nil, children)
		end,
		row = function(children: any)
			return node("row", nil, children)
		end,
		card = function(head: any, children: any, props: any?)
			return node("card", with(props, { head = head }), children)
		end,
		button = function(text: string?, props: any?)
			return node("button", with(props, { text = text }))
		end,
		code = function(text: string, lang: string?)
			return node("code", { text = text, lang = lang })
		end,
		kv = function(items: any)
			return node("kv", { items = items })
		end,
		list = function(items: any)
			return node("list", { items = items })
		end,
		rule = function(label: any)
			return node("rule", { label = label })
		end,
		table = function(cols: any, rows: any, opts: any?)
			return node("table", with(opts, { cols = cols, rows = rows }))
		end,
		overflow = function(hidden: number)
			return node("overflow", { hidden = hidden })
		end,
		-- a plain HTML element (Tern's `el` kind: its tag among its props), as tern.ui.el builds it
		el = function(tag: string, props: any?, children: any?)
			return node("el", with(props, { tag = tag }), children)
		end,
		node = node,
		mount = uiMount,
		update = uiUpdate,
		unmount = uiUnmount,
	}, "tern.ui")

	-- ---- the window's cx (window context's timers, events and callbacks get it)
	w.cx = strict({
		agents = strict({
			list = function(_self: any)
				local out = {}
				for _, a in w.agents do
					table.insert(out, table.clone(a))
				end
				return out
			end,
			transcript = function(_self: any, pane: number, _opts: any)
				table.insert(w.transcriptCalls, pane)
				return w.transcripts[pane] or {}
			end,
			-- recorded in w.asks ({ pane, text }); raises w.askFails while it's set (an omp that can't take a prompt)
			ask = function(_self: any, pane: number, text: string)
				if w.askFails then
					error(w.askFails, 2)
				end
				table.insert(w.asks, { pane = pane, text = text })
			end,
		}, "cx.agents"),
		session = strict({
			panes = function(_self: any)
				local out = {}
				for _, p in w.panes do
					table.insert(out, { pane = p, block = if w.blocks[p] then w.blocks[p].kind else "roundhouse.loops" })
				end
				return out
			end,
			-- recorded in w.events. Real Tern 0.9.55 drops a session event for a block whose manifest names a `ui` (it never
			-- reaches def.event), so nothing is delivered here either: roundhouse's windows use the host's file inbox
			-- (<data>/inbox, polled by tern/host/dashboard.luau) instead.
			event = function(_self: any, pane: number, ev: any)
				table.insert(w.events, { pane = pane, ev = ev })
			end,
			pane = function(_self: any, pane: number): any?
				if table.find(w.panes, pane) then
					-- w.paneInfo[pane].parked parks an open block too (Tern's Park pane: its tab is gone, it runs on)
					return { pane = pane, block = if w.blocks[pane] then w.blocks[pane].kind else "roundhouse.loops", parked = if w.paneInfo[pane] then w.paneInfo[pane].parked else nil }
				end
				return w.paneInfo[pane]
			end,
			focused = function(_self: any): number?
				return w.focused
			end,
			tab_of = function(_self: any, pane: number): number?
				return w.tabOf[pane]
			end,
			sessions = function(_self: any)
				local out = {}
				for _, s in w.sessionList do
					table.insert(out, table.clone(s))
				end
				return out
			end,
			-- the block's main, dock and layer in TSP wire form: each child's id is its parent's, a dot and its key, else its 0-based index;
			-- opts.root (a node id) reads only that node's subtree, under its region's key, as the SDK says
			surface = function(_self: any, pane: number, opts: any)
				local b = w.blocks[pane]
				if not b then
					return nil
				end
				local function wire(n: any, id: string): any
					local out: any = { id = id, k = n.k, p = n.p }
					if n.c then
						out.c = {}
						for i, c in n.c do
							table.insert(out.c, wire(c, id .. "." .. tostring(if c.p and c.p.key ~= nil then c.p.key else i - 1)))
						end
					end
					return out
				end
				local v = b.view()
				local regions = { main = v.main and wire(v.main, "main"), dock = v.dock and wire(v.dock, "dock"), layer = v.layer and wire(v.layer, "layer") }
				local function find(n: any, id: string): any?
					if n.id == id then
						return n
					end
					for _, c in n.c or {} do
						local hit = find(c, id)
						if hit then
							return hit
						end
					end
					return nil
				end
				local out: any = { surface = { id = "plugin.roundhouse.loops", mode = "block" } }
				if opts and opts.root then
					for key, r in regions do
						out[key] = out[key] or find(r, opts.root)
					end
					return out
				end
				out.main, out.dock, out.layer = regions.main, regions.dock, regions.layer
				return out
			end,
		}, "cx.session"),
		sessions = strict({
			switch = function(_self: any, session: any)
				for _, s in w.sessionList do
					s.current = s.id == session or s.name == session
				end
			end,
		}, "cx.sessions"),
		layout = strict({
			focus = function(_self: any, pane: number)
				w.focused = pane
			end,
			-- a new last tab holding pane, shown (as the default reveal does): w.moved records each, w.tabOf gives its tab
			move_to_new_tab = function(_self: any, pane: number, session: number?, _reveal: any?): (number?, string?)
				table.insert(w.moved, { pane = pane, session = session })
				local tab = 900 + #w.moved
				w.tabOf[pane], w.focused = tab, pane
				return tab, nil
			end,
			-- a workspace tab built and named (w.tabsMade records each spec); w.tabFails makes it fail with that reason
			tab = function(_self: any, spec: any, _reveal: any?): (number?, string?)
				if w.tabFails then
					return nil, w.tabFails
				end
				table.insert(w.tabsMade, spec)
				return 800 + #w.tabsMade, nil
			end,
		}, "cx.layout"),
		browser = strict({
			call = function(_self: any, op: any)
				local rec = { op = op }
				table.insert(w.browsers, rec)
				return { next = function(_, cb: any) rec.cb = cb end }
			end,
		}, "cx.browser"),
		new_block = function(_self: any, kind: string, args: { string }?, how: string?, opts: any?): number?
			table.insert(w.newBlocks, { kind = kind, args = args, how = how, opts = opts })
			return if w.noBlock then nil else 100 + #w.newBlocks
		end,
		prompt = function(_self: any, opts: any)
			local rec = { opts = opts }
			table.insert(w.prompts, rec)
			return { next = function(_, cb: any) rec.cb = cb end }
		end,
		toast = function(_self: any, level: string, text: string, sub: string?)
			table.insert(w.toasts, { level = level, text = text, sub = sub })
		end,
		copy = function(_self: any, text: string)
			if w.copyFails then
				error(w.copyFails, 2)
			end
			table.insert(w.copies, { text = text })
		end,
		pick = function(_self: any, opts: any)
			local rec = { opts = opts }
			table.insert(w.picks, rec)
			return { next = function(_, cb: any) rec.cb = cb end }
		end,
		-- this window's key (w.windowKey; "" for the first window, as Tern's)
		window_key = function(_self: any): string
			return w.windowKey or ""
		end,
	}, "WindowCx")

	local tern = strict({
		context = "host",
		plugin = strict({ id = sources.id or "roundhouse", name = sources.name or "Roundhouse", dir = "/plugin", data = "/state/plugin-data/" .. (sources.id or "roundhouse") }, "tern.plugin"),
		getenv = function(name: string): string?
			return w.env[name]
		end,
		now = function(): number
			return w.now
		end,
		timer = function(ms: number, fn: any): any
			local ev = schedule(ms, function()
				withCx(fn)()
			end)
			return strict({
				cancel = function(_self: any)
					ev.cancelled = true
				end,
			}, "TimerHandle")
		end,
		kv = strict({
			get = function(key: string): any
				table.insert(w.kvReads, key)
				return kvGet(key)
			end,
			set = function(key: string, value: any)
				if w.kvReadOnly then
					error("Permission denied (os error 13)", 2)
				end
				kvSet(key, value)
			end,
		}, "tern.kv"),
		json = strict({
			encode = function(v: any)
				return jsonEncode(v)
			end,
			decode = jsonDecode,
			array = function(t: any?)
				return tagArray(t or {})
			end,
			null = NULL,
		}, "tern.json"),
		log = strict({
			debug = function(...) end,
			info = function(...) end,
			warn = function(...)
				table.insert(w.logs, table.concat({ ... }, "\t"))
			end,
			error = function(...)
				table.insert(w.logs, table.concat({ ... }, "\t"))
			end,
		}, "tern.log"),
		fs = strict({
			exists = function(path: string): boolean
				-- bun is in every folder the case lists, unless w.noBun
				if not w.noBun and (string.match(path, "[/\\]bun$") or string.match(path, "[/\\]bun%.exe$")) then
					return true
				end
				return w.paths[path] ~= nil or w.files[path] ~= nil
			end,
			-- w.paths lists a folder a case declared; else the names of w.files directly under it (a folder tern.fs.write
			-- made), sorted as Tern sorts them; a folder with none raises, as a missing one does
			list = function(path: string): { string }
				local entries = w.paths[path]
				if entries then
					return table.clone(entries)
				end
				local out = {}
				for p in w.files do
					local name = if string.sub(p, 1, #path + 1) == path .. "/" then string.sub(p, #path + 2) else nil
					if name and not string.find(name, "/", 1, true) then
						table.insert(out, name)
					end
				end
				if #out == 0 then
					error(`No such file or directory: {path}`, 2)
				end
				table.sort(out)
				return out
			end,
			remove = function(path: string)
				w.files[path] = nil
			end,
			mkdir = function(path: string)
				table.insert(w.dirs, path)
			end,
			-- w.files holds what tern.fs.write wrote (and what a case puts there); a path it lacks raises, as a missing
			-- file does, and so does one past max_bytes
			read = function(path: string, maxBytes: number?): string
				table.insert(w.fileReads, path)
				local text = w.files[path]
				if text == nil then
					error(`No such file or directory (os error 2): {path}`, 2)
				end
				if maxBytes and #text > maxBytes then
					error(`{path} is larger than {maxBytes} bytes`, 2)
				end
				return text
			end,
			write = function(path: string, text: string)
				if w.fsReadOnly then
					error("Permission denied (os error 13)", 2)
				end
				w.files[path] = text
				-- a request a window files in roundhouse's inbox for an open block is the window's event for it: recorded in
				-- w.events as a session event is ({ pane, ev }); the host's poll is what delivers it
				if string.match(path, "/inbox/[^/]+%.json$") then
					local ok, req = pcall(jsonDecode, text)
					if ok and type(req) == "table" then
						table.insert(w.events, { pane = req.pane, ev = req.ev })
					end
				end
			end,
		}, "tern.fs"),
		runtime = setmetatable({}, { -- read at each call: a case sets w.os before it loads the host
			__index = function(_, k)
				if k == "os" then
					return w.os
				elseif k == "jit" then
					return false
				end
				error(`fake tern.runtime has no member {tostring(k)}`, 2)
			end,
		}),
		process = strict({ run = run, spawn = spawn }, "tern.process"),
		pane = strict({
			list = function()
				local out = {}
				for _, p in w.panes do
					table.insert(out, { pane = p })
				end
				return out
			end,
		}, "tern.pane"),
		on = function(name: string, fn: any)
			w.handlers[name] = w.handlers[name] or {}
			table.insert(w.handlers[name], fn)
		end,
		block = strict({
			define = function(id: string, def: any)
				w.blockDefs[id] = def
			end,
		}, "tern.block"),
		lens = strict({
			define = function(id: string, def: any)
				w.lensDefs[id] = def
			end,
		}, "tern.lens"),
		ui = ui,
		command = function(def: any)
			w.commands[def.id] = def
		end,
		chrome = strict({
			status = function(fn: any)
				w.status = fn
			end,
			refresh = function()
				w.refreshes += 1
			end,
		}, "tern.chrome"),
		carly = strict({
			context = function(fn: any)
				w.carlyContext = fn
			end,
			export = function(name: string, spec: any, fn: any)
				w.exports[name] = { spec = spec, fn = fn }
			end,
		}, "tern.carly"),
		route = strict({
			link = function(fn: any)
				w.link = fn
			end,
		}, "tern.route"),
	}, "tern")
	w.tern = tern

	local fakeOs = {
		time = function(): number
			return EPOCH + math.floor(w.now / 1000)
		end,
		clock = os.clock,
		date = os.date,
	}

	-- Loads one half ("host" or "window") into this world, as Tern does on plugin load.
	function w.load(half: string)
		context = half
		rawset(tern, "context", half)
		sources[half](tern, fakeOs)
	end

	-- Fires lifecycle event `name` at every handler (a window event's handlers also get w.cx).
	function w.fire(name: string, ...: any)
		for _, fn in w.handlers[name] or {} do
			withCx(fn)(...)
		end
	end

	-- Opens a block in `pane`, as Tern does: init with its args and saved state (the `loops` block, else the only one the
	-- host defined). A block the manifest gives a `ui` is drawn by that UI entry (b.mount, a window mount's helpers, in the
	-- pane's body slot), fed by `model`; one without draws `view` (b.view()). The render cycle of a UI block: after every
	-- handler (init, event) and every cx:render() outside one, `model` runs and the entry's `update` gets it only when its
	-- JSON differs from the last handed; the entry's ui.send (and the events of an entry with no `event`) reach
	-- def.event(state, ev, cx), then a render. `save` runs in each render and on cx:save(): b.saved is its last result.
	function w.open(pane: number, args: { string }?, saved: any?, blockId: string?): any
		local id: any = blockId or if w.blockDefs.loops then "loops" else next(w.blockDefs)
		local def = w.blockDefs[id]
		M.yes(def, "fake: the host half defined no block")
		local uiName: string? = (sources.blocks or {})[id] or nil
		if uiName and not def.model then
			error(`block {id} declares ui = "{uiName}", so it must define model{if def.view then ", not view" else ""}`, 2)
		elseif not uiName and def.model then
			error(`block {id} defines model but its manifest names no ui`, 2)
		end
		table.insert(w.panes, pane)
		local b: any = { pane = pane, renders = 0, def = def, kind = `{sources.id or "roundhouse"}.{id}` }
		w.blocks[pane] = b
		local depth, last = 0, ""
		local function handler(fn: (...any) -> (), ...: any)
			depth += 1
			local ok, err = pcall(fn, ...)
			depth -= 1
			b.render()
			if not ok then
				error(err, 0)
			end
		end
		function b.render()
			if b.closed then
				return
			end
			if uiName then
				local model = def.model(b.state, b.cx)
				local json = jsonEncode(model)
				-- the mount's own focus settles (and its events render) before mountEntry returns: that render finds the mount
				local m = b.mount or (if b.mounting then w.mounts[`pane-{pane}`] else nil)
				if not m then
					b.mounting, last = true, json
					mountEntry(`pane-{pane}`, { slot = "pane.body", ui = uiName, model = model, event = b.onEvent })
					b.mounting = nil
					b.mount = w.mounts[`pane-{pane}`]
				elseif json ~= last then
					last = json
					m.model = model
					m.updates = (m.updates or 0) + 1
					if m.program.update then
						m.program.update(m.ui, model)
					end
					m.settle()
				end
				if def.save then
					b.saved = def.save(b.state)
				end
			end
		end
		function b.onEvent(ev: any)
			handler(function()
				if def.event then
					def.event(b.state, ev, b.cx)
				end
			end)
		end
		local cx = strict({
			pane = pane,
			cols = 140,
			rows = 40,
			-- inside a handler the render after it covers it; anywhere else (a timer) it applies at once
			render = function(_self: any)
				b.renders += 1
				if depth == 0 then
					b.render()
				end
			end,
			save = function(_self: any)
				if def.save then
					b.saved = def.save(b.state)
				end
			end,
			toast = function(_self: any, level: string, text: string, sub: string?)
				table.insert(w.toasts, { level = level, text = text, sub = sub })
			end,
			status = function(_self: any, state: string?, opts: any?)
				table.insert(w.statuses, { pane = pane, state = state, opts = opts })
			end,
			frame = function(_self: any, ops: any)
				table.insert(w.frames, { pane = pane, ops = ops })
			end,
			open = function(_self: any, target: string)
				table.insert(w.events, { pane = pane, open = target })
			end,
			copy = function(_self: any, text: string)
				if w.copyFails then
					error(w.copyFails, 2)
				end
				table.insert(w.copies, { pane = pane, text = text })
			end,
		}, "BlockCx")
		b.cx = cx
		depth += 1
		b.state = def.init(cx, args, saved)
		depth -= 1
		if uiName then
			b.render()
		end
		-- Its view as Tern would draw it now: { main, dock, layer }.
		function b.view(): any
			return def.view(b.state, cx)
		end
		-- Tern reloading its UI entry (a person pressing Reload on the card a paused entry leaves): the instance ends and the
		-- entry loads and mounts again on the block's model as it is now; the host half's state stays.
		function b.remount()
			M.yes(uiName and b.mount, "fake: no UI entry mounted in this block")
			endInstance(b.mount)
			b.mount = nil
			b.render()
		end
		-- The text of a region ("main", "dock"), or of the whole view; a UI block's is its mount's.
		function b.text(region: string?): string
			if uiName then
				return b.mount.text()
			end
			local v = b.view()
			return M.text(if region then v[region] else v)
		end
		function b.event(ev: any)
			if uiName then
				b.onEvent(ev)
			else
				def.event(b.state, ev, cx)
			end
		end
		-- A click on a node whose `actions.click` is `action`: Tern splits "act=value" at the first "=".
		function b.click(action: string)
			local act, value = string.match(action, "^([^=]+)=(.*)$")
			b.event({ ev = "action", act = act or action, value = value })
		end
		-- A click on the button keyed `key` in region `region` as drawn now; fails when there's none.
		function b.press(region: string, key: string)
			local button = find(b.view()[region], "button", key)
			M.yes(button, `no button keyed {key} in {region}`)
			M.yes(not button.p.disabled, `button {key} is disabled`)
			b.click(button.p.actions.click)
		end
		-- A pick of item `item` in a `menu` node (a "…" menu or a split's menu part) in `region` as drawn now: the only menu
		-- offering it under the node keyed `within` (or keyed so itself), else the only one in the region; fails when
		-- there's none, it's ambiguous or the item is disabled. Tern sends the menu's id as `id` and the item's as `act`.
		function b.choose(region: string, item: string, within: string?)
			local hits = {}
			for _, m in allWithIds(b.view()[region], region, "menu", {}) do
				local scoped = within == nil or m.node.p.key == within or string.find(m.id, "." .. within .. ".", 1, true) ~= nil
				for _, it in (if scoped then m.node.p.items or {} else {}) do
					if type(it) == "table" and it.id == item then
						table.insert(hits, { menu = m, item = it })
					end
				end
			end
			M.yes(#hits > 0, `no menu offering {item} in {region}{if within then " under " .. within else ""}`)
			M.yes(#hits == 1, `{#hits} menus offer {item} in {region}: name the one with within`)
			M.yes(not hits[1].item.disabled, `menu item {item} is disabled`)
			b.event({ ev = "action", id = hits[1].menu.id, act = item })
		end
		-- A press on the button keyed `key` in `region` as drawn now, or on nothing in particular (no arguments: a press on the
		-- backdrop of an open overlay, or on any text outside every node that listens):
		-- Tern runs the `outside` action of each node that doesn't contain it, but while an overlay is open, of its nodes only
		-- (a modal blocks main and the dock). The click on the button itself is the case's own (press).
		function b.outside(region: string?, key: string?)
			local view = b.view()
			local target = if region and key then find(view[region], "button", key) else nil
			if region and key then
				M.yes(target, `no button keyed {key} in {region}`)
			end
			local acts = {}
			local function walk(n: any): boolean
				if type(n) ~= "table" then
					return false
				end
				local within = n == target
				for _, c in (if type(n.c) == "table" then n.c else {}) do
					within = walk(c) or within
				end
				local out = if type(n.p) == "table" and type(n.p.actions) == "table" then n.p.actions.outside else nil
				if out and not within then
					table.insert(acts, out)
				end
				return within
			end
			for _, region in (if view.layer then { "layer" } else { "main", "dock" }) do
				walk(view[region])
			end
			for _, a in acts do
				b.click(a)
			end
		end
		function b.key(name: string, text: string?, mods: { [string]: boolean }?): boolean?
			local m = mods or {}
			return def.key(b.state, { name = name, text = text, ctrl = m.ctrl or false, alt = m.alt or false, shift = m.shift or false, meta = m.meta or false }, cx)
		end
		w.blocks[pane] = b
		return b
	end

	-- Closes the block in `pane` as Tern does: its unmount, its UI entry's, and the pane is gone (w.open(pane, args, b.saved) reopens it).
	function w.close(pane: number)
		local b = w.blocks[pane]
		M.yes(b, `fake: no block open in pane {pane}`)
		if b.def.unmount then
			b.def.unmount(b.state, b.cx)
		end
		b.closed = true
		if b.mount then
			endInstance(b.mount)
		end
		table.remove(w.panes, table.find(w.panes, pane) :: number)
		w.blocks[pane] = nil
	end

	-- A case ends with nothing left unanswered: a process.run no responder or reply answered fails it.
	function w.finish()
		for _, c in w.calls do
			if not c.answered then
				error(`unanswered tern.process.run: {table.concat(c.argv, " ")}`, 0)
			end
		end
	end

	return w
end

-- ---------------------------------------------------------------- the runner

local cases: { { name: string, run: (any) -> (), package: string?, file: string } } = {}
M.file = "" -- the case file being loaded (run.js sets it): a filter matches it too
-- A case runs in a world of roundhouse's halves, or with `package`, of that test package's (sources.packages[package],
-- a package under test/tern/ that run.js bundles: its id, window half and UI entries).
function M.case(name: string, run: (any) -> (), package: string?)
	table.insert(cases, { name = name, run = run, package = package, file = M.file })
end

-- Runs every case (or those whose name contains filter) in a fresh world each, printing `(pass) name` or
-- `error: why` + its traceback + `(fail) name`, then `luau: N passed, M failed`; returns the failures.
function M.run(sources: any, filter: string?): number
	M.sources = sources -- a case that runs two packages' worlds (fake.world(fake.sources.packages[id]))
	local passed, failed = 0, 0
	for _, c in cases do
		if not filter or string.find(c.name, filter, 1, true) or string.find(c.file, filter, 1, true) then
			local trace = ""
			local ok, err = xpcall(function()
				local w = M.world(if c.package then assert(sources.packages[c.package], `no test package {c.package}`) else sources)
				c.run(w)
				w.finish()
			end, function(e)
				trace = debug.traceback()
				return e
			end)
			if ok then
				passed += 1
				print(`(pass) {c.name}`)
			else
				failed += 1
				print(`error: {tostring(err)}`)
				for line in string.gmatch(trace, "[^\n]+") do
					print(`    at {line}`)
				end
				print(`(fail) {c.name}`)
			end
		end
	end
	print(`luau: {passed} passed, {failed} failed`)
	return failed
end

return M
