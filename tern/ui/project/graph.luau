--!strict
-- The Project browser's Graph layout (browser.luau draws it into its body): one level of the project's dependency graph at a
-- time, from towerView's `graph` (src/tower/graph.js: each level's cards with their grid places, its edges and their concrete
-- pairs). It moves nothing and decides no relationship: where each card sits and which edge is direct or indirect is the
-- tower's; this draws it and navigates.
-- What it draws: a bar (Back while inside a parent, the breadcrumb from the project down to the level shown, the zoom and
-- Inspect epic), then the level, then a legend. Wide, the level is one native drawing (PaneUI.canvas) on a grid the tower
-- placed: a card per issue (title, its status or a parent's work under it with closed/total and Open, an urgent flag),
-- filled by what happens now (the accent while a session works on it or under it, the warning fill while it needs you,
-- both a parent's at once with its needs-you count on a chip, the muted fill once closed), External cards outlined in a
-- muted dash and naming their parent with Go to; arrows prerequisite -> dependent, solid when the link joins the two cards
-- themselves, dashed through a child, both when both are true. A search dims the cards with no match in or under them.
-- Each card is a hit region: a click inspects (the one inspector beside, as the other layouts), a double-click or Open
-- drills into a parent, Go to shows an External card where it lives, selected; the selected card has Link, and each edge
-- is a hit region too (links.luau, g.links: the dependency editing, its prompt drawn under the bar while a link is being
-- made, when a card chosen is its second endpoint). Keys on the drawing: arrows move between cards by place, ↵ inspects
-- (choosing, it picks), o opens a parent, l links, d removes a dependency of the card, Esc (or ⌫) ends a choosing, else
-- goes back a level, = / - / 0 zoom. Narrow (the stylesheet's container query, below 600px) the same level is a stacked
-- list instead, each card with its Blocks and Blocked by lines (dashed: through a child; a press opens their removal),
-- no scope picker and no sideways pan.
-- What it keeps is the caller's (browser.luau's per-project state u): the levels drilled into (u.gpath, ids from the top)
-- and the zoom (u.zoom); a refresh keeps both, a level that no longer exists is left.
local kit = tern.kit

local Graph = {}

Graph.ZOOMS = { 50, 75, 100, 125, 150 }
local CW, CH, PX, PY, PAD = 232, 100, 256, 148, 24 -- card size, column and row pitch, margin (CSS px at 100%)

-- Icons in 24 units, as the status glyphs the rows use (the canvas can't draw a host glyph), written in a small path
-- language (M, L, C, Z) and kept as polylines: they are drawn as strokes (stroke, below), cubics in six steps.
local function n2(x: number): string
	return string.format("%.2f", x)
end
local function circle(cx: number, cy: number, r: number): string
	local k = r * 0.5523
	local function p(x: number, y: number): string
		return `{n2(x)} {n2(y)}`
	end
	return `M{p(cx - r, cy)}C{p(cx - r, cy - k)} {p(cx - k, cy - r)} {p(cx, cy - r)}C{p(cx + k, cy - r)} {p(cx + r, cy - k)} {p(cx + r, cy)}`
		.. `C{p(cx + r, cy + k)} {p(cx + k, cy + r)} {p(cx, cy + r)}C{p(cx - k, cy + r)} {p(cx - r, cy + k)} {p(cx - r, cy)}Z`
end
local ICONS: { [string]: string } = {
	code = "M16 18L22 12L16 6M8 6L2 12L8 18",
	pen = "M4 20L8 19L19 8L16 5L5 16Z",
	wrench = "M14.5 6.5L18 3L21 6L17.5 9.5M14.5 6.5L4 17L7 20L17.5 9.5M14.5 6.5L17.5 9.5",
	eye = "M2 12C5 6 19 6 22 12C19 18 5 18 2 12Z" .. circle(12, 12, 3),
	check = "M5 12L10 17L19 7",
	lock = "M6 11L18 11L18 20L6 20ZM8.5 11L8.5 8C8.5 3.5 15.5 3.5 15.5 8L15.5 11",
	ring = circle(12, 12, 7),
	inbox = "M3 5L21 5L21 9L3 9ZM5 9L5 19L19 19L19 9M10 13L14 13",
	warn = "M12 3L22 20L2 20ZM12 9L12 14M12 17L12 17.5",
	help = circle(12, 12, 9) .. "M9.5 9.5C9.5 6.5 14.5 6.5 14.5 9.5C14.5 11.5 12 11.5 12 14M12 17L12 17.5",
	["file-code"] = "M6 2L15 2L20 7L20 22L6 22ZM10 13L8 15L10 17M14 13L16 15L14 17",
	minus = "M5 12L19 12",
	activity = "M3 12L7 12L10 4L14 20L17 12L21 12",
	clock = circle(12, 12, 9) .. "M12 7L12 12L15 14",
	undo = "M9 14L4 9L9 4M4 9L14 9C18 9 20 12 20 15C20 18 18 21 14 21L11 21",
	shield = "M12 3L20 6L20 12C20 17 16 20 12 21C8 20 4 17 4 12L4 6Z",
	merge = circle(6, 5, 2) .. circle(18, 18, 2) .. "M6 7L6 21M6 9C6 15 10 18 16 18",
	rebase = circle(6, 5, 2) .. circle(18, 18, 2) .. "M6 7L6 21M6 9C6 15 10 18 16 18",
	["slash-circle"] = circle(12, 12, 9) .. "M6 18L18 6",
	layers = "M12 2L22 7L12 12L2 7ZM2 17L12 22L22 17M2 12L12 17L22 12",
	flag = "M5 21L5 4M5 4L17 4L15 8L17 12L5 12",
	external = "M7 17L17 7M8 7L17 7L17 16",
	chev = "M9 6L15 12L9 18",
	link = circle(8, 16, 4.5) .. circle(16, 8, 4.5) .. "M10 14L14 10",
}
local SHAPES: { [string]: { { { number } } } } = {}
for k, d in ICONS do
	local lines, cur, at = {}, nil, { 0, 0 }
	local nums = {}
	local function flush(cmd: string?)
		if cmd == "M" then
			cur = { { nums[1], nums[2] } }
			table.insert(lines, cur)
			at = { nums[1], nums[2] }
		elseif cmd == "L" then
			table.insert(cur, { nums[1], nums[2] })
			at = { nums[1], nums[2] }
		elseif cmd == "C" then
			for i = 1, 6 do
				local t = i / 6
				local u = 1 - t
				local a, b, c2, e = u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t
				table.insert(cur, { a * at[1] + b * nums[1] + c2 * nums[3] + e * nums[5], a * at[2] + b * nums[2] + c2 * nums[4] + e * nums[6] })
			end
			at = { nums[5], nums[6] }
		elseif cmd == "Z" then
			table.insert(cur, { cur[1][1], cur[1][2] })
		end
	end
	local cmd: string? = nil
	for tok in string.gmatch(d, "[MLCZ]?[^MLCZ]*") do
		if tok ~= "" then
			cmd = string.sub(tok, 1, 1)
			nums = {}
			for n in string.gmatch(string.sub(tok, 2), "-?[%d%.]+") do
				table.insert(nums, tonumber(n) :: number)
			end
			flush(cmd)
		end
	end
	SHAPES[k] = lines
end

-- Text measure without a native one: an estimate per character class, kept generous so a cut line never overflows.
local function charW(cp: number): number
	if cp >= 128 then
		return 0.62
	end
	local ch = string.char(cp)
	if string.find("ijlI.,:;'|!", ch, 1, true) then
		return 0.28
	elseif string.find("frt() -/", ch, 1, true) then
		return 0.37
	elseif string.find("mwMW", ch, 1, true) then
		return 0.86
	elseif string.match(ch, "%u") then
		return 0.68
	elseif string.match(ch, "%d") then
		return 0.58
	end
	return 0.54
end
local function textW(s: string, size: number, bold: boolean?): number
	local w = 0
	for _, cp in utf8.codes(s) do
		w += charW(cp)
	end
	return w * size * (if bold then 1.06 else 1)
end
-- s cut to fit max px with an ellipsis (whole when it fits): one pass over its characters
local function cut(s: string, size: number, bold: boolean?, max: number): string
	local k = size * (if bold then 1.06 else 1)
	local room = max / k - charW(0x2026)
	local w, fit = 0, 0 -- width so far, the byte the ellipsis would follow
	for at, cp in utf8.codes(s) do
		w += charW(cp)
		if w * k > max then
			local t = string.gsub(string.sub(s, 1, fit), "%s+$", "")
			return t .. "…"
		end
		if w <= room then
			fit = at + #utf8.char(cp) - 1
		end
	end
	return s
end
-- s wrapped by words into at most n lines of max px, the last cut with an ellipsis
local function wrap(s: string, size: number, bold: boolean?, max: number, n: number): { string }
	local lines, cur = {}, ""
	local words = string.split(s, " ")
	local i = 1
	while i <= #words do
		local w = words[i]
		local try = if cur == "" then w else cur .. " " .. w
		if textW(try, size, bold) <= max or cur == "" then
			cur = try
			i += 1
		elseif #lines == n - 1 then
			break -- the last line: cur and the rest, cut below
		else
			table.insert(lines, cur)
			cur = ""
		end
	end
	local rest = { cur }
	for j = i, #words do
		table.insert(rest, words[j])
	end
	local last = table.concat(rest, " ")
	last = string.gsub(last, "^%s+", "")
	table.insert(lines, cut(last, size, bold, max))
	if lines[#lines] == "" then
		table.remove(lines)
	end
	return lines
end
Graph.wrap = wrap

-- points of a cubic from (x0,y0) to (x3,y3)
local function bezier(x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, x3: number, y3: number, n: number): { { number } }
	local pts = {}
	for i = 0, n do
		local t = i / n
		local u = 1 - t
		local a, b, c, d = u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t
		table.insert(pts, { a * x0 + b * x1 + c * x2 + d * x3, a * y0 + b * y1 + c * y2 + d * y3 })
	end
	return pts
end
-- Paths: Tern's canvas reads a path's numbers in hundredths of a CSS px (on Tern 0.9.59 a path from 0,0 to 2400,2400
-- ends at 24,24; rects, text and transforms are in px, and a path's stroke width too), so a point is written as whole
-- hundredths. Few items, no transform per stroke: the draw list caps its transforms.
local UNIT = 100
local function pt(x: number, y: number): string
	return `{math.round(x * UNIT)} {math.round(y * UNIT)}`
end
-- polylines as one path's data
local function pathData(lines: { { { number } } }): string
	local out = {}
	for _, pts in lines do
		if #pts > 1 then
			table.insert(out, `M {pt(pts[1][1], pts[1][2])}`)
			for i = 2, #pts do
				table.insert(out, `L {pt(pts[i][1], pts[i][2])}`)
			end
		end
	end
	return table.concat(out, " ")
end
-- a polyline cut into dashes (dash, gap px along its length): its dashes as polylines
local function dashes(pts: { { number } }, dash: number, gap: number): { { { number } } }
	local out = {}
	local on, left = true, dash
	local px, py = pts[1][1], pts[1][2]
	local cur = { { px, py } }
	for i = 2, #pts do
		local qx, qy = pts[i][1], pts[i][2]
		local d = math.sqrt((qx - px) ^ 2 + (qy - py) ^ 2)
		while d > 0 do
			local step = math.min(d, left)
			local t = step / d
			px, py = px + (qx - px) * t, py + (qy - py) * t
			d -= step
			left -= step
			if on then
				table.insert(cur, { px, py })
			end
			if left <= 0 then
				if on then
					table.insert(out, cur)
				end
				on = not on
				left = if on then dash else gap
				cur = { { px, py } }
			end
		end
	end
	if on and #cur > 1 then
		table.insert(out, cur)
	end
	return out
end
-- a polyline stroked w px wide: solid, or dashed
local function stroke(items: { any }, pts: { { number } }, w: number, ink: string, dash: number?, gap: number?)
	local lines = if dash then dashes(pts, dash, gap or dash) else { pts }
	table.insert(items, { "path", pathData(lines), stroke = ink, width = w })
end
-- an icon size px square at x, y: one path
local function icon(items: { any }, name: string, x: number, y: number, size: number, ink: string)
	local s = size / 24
	local lines = {}
	for _, pts in SHAPES[name] or SHAPES.ring do
		local placed = {}
		for _, p in pts do
			table.insert(placed, { x + p[1] * s, y + p[2] * s })
		end
		table.insert(lines, placed)
	end
	table.insert(items, { "path", pathData(lines), stroke = ink, width = 1.3 })
end
-- a rounded rectangle's outline as points (for a dashed outline)
local function roundRect(x: number, y: number, w: number, h: number, r: number): { { number } }
	local pts = {}
	local function arc(cx: number, cy: number, a0: number)
		for i = 0, 4 do
			local a = math.rad(a0 + i * 22.5)
			table.insert(pts, { cx + r * math.cos(a), cy + r * math.sin(a) })
		end
	end
	arc(x + w - r, y + r, -90)
	arc(x + w - r, y + h - r, 0)
	arc(x + r, y + h - r, 90)
	arc(x + r, y + r, 180)
	table.insert(pts, { x + w - r, y })
	return pts
end

-- What the tower's level and the rows say of each card: g = { view, P (browser's prep), state (row -> Browser.state) }.
-- -> cards { key, at?, ref?, x, y, row?, ext, title, … } with px places, and the level's edges.
local function cardsOf(level: any, g: any): { any }
	local rows = g.view.rows
	local out = {}
	for _, c in level.cards do
		local r = if c.at then rows[c.at] else nil
		local up = if r and r.up then rows[r.up] else nil
		table.insert(out, { key = if c.at then rows[c.at].issue else c.ref, at = c.at, ref = c.ref, row = r, up = up, ext = c.ext == true,
			x = PAD + c.x * PX, y = PAD + c.y * PY, gx = c.x, gy = c.y })
	end
	return out
end

-- What happens under each parent place: busy (activities working there, by label, in order: { icon, label }), needs (how
-- many need you), any one of them closed? no: only open work counts.
local function rollup(g: any): any
	local rows, P = g.view.rows, g.P
	local out: { [number]: any } = {}
	for i, r in rows do
		if not r.acceptance and not r.closed then
			local s = P.state[i]
			local busy = r.activity and not r.activity.waiting and s and s.tone == "accent"
			local up = r.up
			while up do
				local x = out[up] or { busy = {}, seen = {}, needs = 0 }
				out[up] = x
				if r.attention then
					x.needs += 1
				elseif busy and not x.seen[s.label] then
					x.seen[s.label] = true
					table.insert(x.busy, { icon = s.icon, label = s.label })
				end
				up = rows[up].up
			end
		end
	end
	return out
end

-- The cards a search leaves lit: a match, or something under it matches (none dimmed without a search).
local function litOf(g: any): { [number]: boolean }?
	if g.u.q == "" then
		return nil
	end
	local lit = {}
	for i, r in g.view.rows do
		if g.P.match[i] then
			local x: number? = i
			while x and not lit[x] do
				lit[x] = true
				x = g.view.rows[x].up
			end
		end
	end
	return lit
end

-- A card's fill, ink and look: closed (the muted fill), attention (the warning fill), busy (the accent), plain. An External
-- card is always drawn on the plain surface (its dashed outline is its look), so it takes the plain surface's ink: it keeps
-- its status text, but not the white ink only the solid fills carry.
local function look(c: any, g: any, roll: any): any
	local r = c.row
	if not r then
		return { fill = "--bg-3", ink = "--t2", sub = "--t3", kind = "plain" }
	end
	local x = roll[c.at]
	local parent = g.P.parent[c.at]
	if r.closed then
		return { fill = "--l2", ink = "--t2", sub = "--t3", kind = "closed" }
	elseif c.ext then
		return { fill = "--bg-3", ink = "--t1", sub = "--t2", kind = "plain" }
	elseif (parent and x and #x.busy > 0) or (not parent and r.activity and not r.activity.waiting and not r.attention and g.P.state[c.at] and g.P.state[c.at].tone == "accent") then
		return { fill = "--accent-fill", ink = "#ffffff", sub = "#ffffff", kind = "busy" }
	elseif r.attention or (parent and x and x.needs > 0) then
		return { fill = "--warn-fill", ink = "#ffffff", sub = "#ffffff", kind = "needs" }
	end
	return { fill = "--bg-3", ink = "--t1", sub = "--t2", kind = "plain" }
end

-- One card's drawing items (its hit regions included) at its place. linkable: Link in its foot (the selected card, while
-- no link is being made), a hit region "l\t<key>".
local function drawCard(items: { any }, c: any, g: any, roll: any, lit: { [number]: boolean }?, selected: boolean, linkable: boolean?)
	local x, y = c.x, c.y
	local r = c.row
	local L = look(c, g, roll)
	local dim = lit ~= nil and c.at ~= nil and not lit[c.at]
	-- solid: on the accent or warning fill (white ink); the pill and chip below are drawn only there
	local solid = L.kind == "busy" or L.kind == "needs"
	if dim then
		L = { fill = "--fill-1", ink = "--t4", sub = "--t4", kind = L.kind }
		solid = false
	end
	if selected then
		table.insert(items, { "rect", x - 4, y - 4, CW + 8, CH + 8, stroke = "--accent", width = 2, radius = 12 })
	end
	if c.ext then
		table.insert(items, { "rect", x, y, CW, CH, fill = if L.kind == "closed" then "--l2" else "--bg-3", radius = 8, hit = `c\t{c.key}` })
		stroke(items, roundRect(x + 0.5, y + 0.5, CW - 1, CH - 1, 8), 1.2, "--t4", 4, 3)
	elseif L.kind == "plain" and not dim then
		table.insert(items, { "rect", x, y, CW, CH, fill = L.fill, stroke = "--l3", width = 1, radius = 8, hit = `c\t{c.key}` })
	else
		table.insert(items, { "rect", x, y, CW, CH, fill = L.fill, radius = 8, hit = `c\t{c.key}` })
	end
	local left, w = x + 12, CW - 24
	local ty = y + 21
	if c.ext then
		local where = if c.up then c.up.title elseif r then g.project else (string.match(c.key, "^([^#]+)#") or "")
		icon(items, "external", left, ty - 10, 12, "--t3")
		table.insert(items, { "text", left + 16, ty, cut(`External · {where}`, 11, false, w - 16), size = 11, ink = "--t3" })
		ty += 19
	end
	local parent = c.at and g.P.parent[c.at]
	local flag = r and r.priority == "P0" and not c.ext
	local tw = w - (if flag then 18 else 0)
	if parent then
		icon(items, "layers", left, ty - 11, 14, L.ink)
		local pill = r.children
		local pw = if pill then textW(pill, 11) + 12 else 0
		local title = cut(r.title, 13, true, tw - 20 - (if pill then pw + 6 else 0))
		table.insert(items, { "text", left + 20, ty, title, size = 13, weight = 600, ink = L.ink })
		if pill then
			local px = left + 20 + textW(title, 13, true) + 6
			table.insert(items, { "rect", px, ty - 12, pw, 16, fill = if solid then "#ffffff33" else "--fill-3", radius = 8 })
			table.insert(items, { "text", px + 6, ty, pill, size = 11, ink = L.ink })
		end
		ty += 22
	else
		local title = if r then r.title else c.key
		local lines = wrap(title, 13, true, tw, if c.ext then 1 else 2)
		for n, l in lines do
			table.insert(items, { "text", left, ty + (n - 1) * 18, l, size = 13, weight = 600, ink = L.ink })
		end
		ty += (if #lines > 1 then 18 else 0) + 22
	end
	if flag then
		icon(items, "flag", x + CW - 24, y + 10, 13, L.ink)
	end
	-- the status line: a parent's work under it, else the issue's own state
	local sx = left
	local function seg(name: string?, label: string, ink: string, chip: boolean?)
		local lw = textW(label, 12)
		if chip then
			table.insert(items, { "rect", sx - 3, ty - 12, lw + 6, 16, fill = "--bg-3", radius = 3 })
		end
		if name then
			icon(items, name, sx, ty - 11, 13, ink)
			sx += 17
		end
		table.insert(items, { "text", sx, ty, cut(label, 12, false, x + CW - 12 - sx), size = 12, ink = ink })
		sx += lw + 10
	end
	if not r then
		seg("ring", "Open", L.sub)
	elseif parent and not r.closed then
		local roll1 = roll[c.at]
		local said = false
		-- its needs-you chip always shows: activities after the first give way to it when the line is full
		local chip = if roll1 and roll1.needs > 0 then `{roll1.needs} needs you` else nil
		local room = CW - 24 - (if chip then textW(chip, 12) + 10 else 0)
		for n, b in (if roll1 then roll1.busy else {}) do
			local need = 17 + textW(b.label, 12) + 10
			if n <= 2 and (n == 1 or need <= room) then
				seg(b.icon, b.label, L.sub)
				room -= need
				said = true
			end
		end
		if chip then
			seg(nil, chip, if solid then (if L.kind == "busy" then "--warn-ink" else L.sub) elseif dim then L.sub else "--warn-ink", solid and L.kind == "busy")
			said = true
		end
		if not said then
			local closed, total = string.match(r.children or "", "^(%d+)/(%d+)$")
			seg(nil, if total then `{tonumber(total) :: number - tonumber(closed) :: number} open` else "No open work", L.sub)
		end
	else
		local s = g.state(r)
		if s then
			seg(if s.icon == "ring" then "ring" else s.icon, s.label, L.sub)
		end
		if r.elapsed and not c.ext then
			table.insert(items, { "text", x + CW - 12 - textW(r.elapsed, 12), ty, r.elapsed, size = 12, ink = L.sub })
		end
	end
	ty += 22
	local linkW = if linkable then 17 + textW("Link", 12, true) else 0
	if c.ext and r then
		local to = if c.up then c.up.title else g.project
		local label = cut(`Go to {to}`, 12, false, w - (if linkable then linkW + 12 else 0))
		table.insert(items, { "text", left, ty, label, size = 12, ink = if L.kind == "closed" or L.kind == "plain" then "--accent-ink" else L.ink })
		table.insert(items, { "rect", left - 2, ty - 13, textW(label, 12) + 4, 18, hit = `g\t{c.key}` })
	elseif parent then
		table.insert(items, { "text", left, ty, "Open", size = 12, weight = 600, ink = if L.kind == "plain" then "--accent-ink" else L.ink })
		icon(items, "chev", left + 34, ty - 10, 12, if L.kind == "plain" then "--accent-ink" else L.ink)
		table.insert(items, { "rect", left - 2, ty - 13, 52, 18, hit = `o\t{c.key}` })
	end
	if linkable then
		local ink = if L.kind == "plain" or L.kind == "closed" then "--accent-ink" else L.ink
		local lx = x + CW - 12 - linkW
		icon(items, "link", lx, ty - 11, 13, ink)
		table.insert(items, { "text", lx + 17, ty, "Link", size = 12, weight = 600, ink = ink })
		table.insert(items, { "rect", lx - 2, ty - 13, linkW + 4, 18, hit = `l\t{c.key}` })
	end
end

-- An edge's curves from card a to card b: (ax, bx) its attach offsets along the cards' edges.
local function curve(a: any, b: any, ao: number, bo: number): { { number } }
	if b.gy > a.gy then
		local x0, y0 = a.x + CW / 2 + ao, a.y + CH
		local x3, y3 = b.x + CW / 2 + bo, b.y - 3
		local dy = (y3 - y0) / 2
		return bezier(x0, y0, x0, y0 + dy, x3, y3 - dy, x3, y3, 20)
	end
	-- back or sideways (a cycle the projection made): out of a's right side, into b's right side
	local x0, y0 = a.x + CW, a.y + CH / 2 + ao / 4
	local x3, y3 = b.x + CW + 3, b.y + CH / 2 + bo / 4
	return bezier(x0, y0, x0 + 60, y0, x3 + 60, y3, x3, y3, 20)
end
-- the arrowhead at the polyline's end: a filled triangle
local function arrow(items: { any }, pts: { { number } }, ink: string)
	local n = #pts
	local x, y = pts[n][1], pts[n][2]
	local px, py = pts[n - 1][1], pts[n - 1][2]
	local a = math.atan2(y - py, x - px)
	local function back(s: number): { number }
		return { x - 7 * math.cos(a) + s * 4 * math.cos(a + math.pi / 2), y - 7 * math.sin(a) + s * 4 * math.sin(a + math.pi / 2) }
	end
	table.insert(items, { "path", pathData({ { { x, y }, back(1), back(-1) } }) .. " Z", fill = ink })
end

-- The level's drawing: edges under cards, the selection's ring, the zoom's transform.
function Graph.items(level: any, g: any): ({ any }, { any })
	local cards = cardsOf(level, g)
	local byKey = {}
	for _, c in cards do
		byKey[c.key] = c
	end
	local roll = rollup(g)
	local lit = litOf(g)
	local edges = {}
	-- spread each card's ends along its edge by the other end's place, so arrows into one card don't meet
	local outs, ins = {}, {}
	local function keyOf(k: any): string
		return if type(k) == "number" then g.view.rows[k].issue else k
	end
	for _, e in level.edges do
		local a, b = byKey[keyOf(e.from)], byKey[keyOf(e.to)]
		if a and b then
			table.insert(edges, { a = a, b = b, e = e })
			outs[a.key] = outs[a.key] or {}
			table.insert(outs[a.key], b)
			ins[b.key] = ins[b.key] or {}
			table.insert(ins[b.key], a)
		end
	end
	local function offset(list: { any }?, other: any): number
		if not list or #list < 2 then
			return 0
		end
		local sorted = table.clone(list)
		table.sort(sorted, function(p: any, q: any): boolean
			return p.x < q.x or (p.x == q.x and p.y < q.y)
		end)
		local i = table.find(sorted, other) or 1
		local span = math.min(CW * 0.5, 28 * (#sorted - 1))
		return -span / 2 + span * (i - 1) / (#sorted - 1)
	end
	local inner: { any } = {}
	-- an edge's hit region: small squares along its curve, under the cards (a card wins where they meet)
	local function hits(pts: { { number } }, name: string)
		for i = 2, #pts - 1 do
			table.insert(inner, { "rect", pts[i][1] - 7, pts[i][2] - 7, 14, 14, hit = name })
		end
	end
	for _, x in edges do
		local ao, bo = offset(outs[x.a.key], x.b), offset(ins[x.b.key], x.a)
		local ink = "--t3"
		local name = `e\t{x.a.key}\t{x.b.key}\t` -- + d (the solid curve) or i (the dashed one): each opens its own pairs
		if x.e.direct then
			local pts = curve(x.a, x.b, ao - (if x.e.indirect then 4 else 0), bo - (if x.e.indirect then 4 else 0))
			stroke(inner, pts, 1.5, ink)
			arrow(inner, pts, ink)
			hits(pts, name .. "d")
		end
		if x.e.indirect then
			local pts = curve(x.a, x.b, ao + (if x.e.direct then 4 else 0), bo + (if x.e.direct then 4 else 0))
			stroke(inner, pts, 1.5, ink, 5, 4)
			arrow(inner, pts, ink)
			hits(pts, name .. "i")
		end
	end
	local u = g.u
	for _, c in cards do
		drawCard(inner, c, g, roll, lit, c.key == u.sel or c.key == u.link, c.key == u.sel and not u.link and c.row ~= nil)
	end
	local z = (g.u.zoom or 100) / 100
	return { { "transform", { z, 0, 0, z, 0, 0 }, inner } }, cards
end

-- The card under a point of the drawing (px from its corner, at zoom), for a double-click: its key, else nil.
function Graph.at(cards: { any }, zoom: number, px: number, py: number): string?
	local z = zoom / 100
	local x, y = px / z, py / z
	for _, c in cards do
		if x >= c.x and x <= c.x + CW and y >= c.y and y <= c.y + CH then
			return c.key
		end
	end
	return nil
end

-- The card a key moves to from card `from` (nil: the first): by place, ←/→ along its row, ↑/↓ the nearest in the next row.
function Graph.step(cards: { any }, from: string?, a: string): string?
	local cur = nil
	for _, c in cards do
		cur = if c.key == from then c else cur
	end
	if not cur then
		return if cards[1] then cards[1].key else nil
	end
	if a == "first" then
		return cards[1].key
	elseif a == "last" then
		return cards[#cards].key
	end
	local best, score = nil, math.huge
	for _, c in cards do
		local dx, dy = c.gx - cur.gx, c.gy - cur.gy
		local ok = (a == "right" and dy == 0 and dx > 0) or (a == "left" and dy == 0 and dx < 0) or (a == "down" and dy > 0) or (a == "up" and dy < 0)
		if ok then
			local s = math.abs(dy) * 1000 + math.abs(dx)
			if s < score then
				best, score = c, s
			end
		end
	end
	return if best then best.key else cur.key
end

-- The level shown for u.gpath: its place in rows (0 the top) and the path kept (a level no longer there is left).
function Graph.level(view: any, u: any, rowsByIssue: { [string]: number }): (any, { string })
	local byAt = {}
	for _, l in (if view.graph then view.graph.levels else {}) do
		byAt[l.at] = l
	end
	local path = {}
	for _, id in u.gpath or {} do
		local at = rowsByIssue[id]
		if not (at and byAt[at]) then
			break
		end
		table.insert(path, id)
	end
	u.gpath = path
	local at = if #path > 0 then rowsByIssue[path[#path]] else 0
	return byAt[at], path
end

-- The path that shows issue id where it lives (its parents from the top), for Go to and a relation pressed.
function Graph.pathTo(view: any, id: string, rowsByIssue: { [string]: number }): { string }
	local out = {}
	local i = rowsByIssue[id]
	local up = if i then view.rows[i].up else nil
	while up do
		table.insert(out, 1, view.rows[up].issue)
		up = view.rows[up].up
	end
	return out
end

-- The relations a narrow card lists: Blocks (its edges out) and Blocked by (in), each { dir, title, direct, from, to (the
-- edge's cards' keys), curve }: one per arrow the wide drawing has, so an edge both direct and indirect lists both, each
-- opening only its own pairs.
function Graph.relations(level: any, g: any, key: string): { any }
	local out = {}
	local function name(k: any): string
		if type(k) == "number" then
			return g.view.rows[k].title
		end
		return k
	end
	local function keyOf(k: any): string
		return if type(k) == "number" then g.view.rows[k].issue else k
	end
	local function add(e: any, dir: string, other: any)
		for _, curve in { "direct", "indirect" } do
			if e[curve] then
				table.insert(out, { dir = dir, title = name(other), direct = curve == "direct", curve = curve, from = keyOf(e.from), to = keyOf(e.to) })
			end
		end
	end
	for _, e in level.edges do
		if keyOf(e.from) == key then
			add(e, "Blocks", e.to)
		end
	end
	for _, e in level.edges do
		if keyOf(e.to) == key then
			add(e, "Blocked by", e.from)
		end
	end
	return out
end

-- The accessible name of a card: its title, External and where, its status, closed/total, what it blocks and is blocked by.
local function about(c: any, g: any, level: any): string
	local r = c.row
	local parts = { if r then r.title else c.key }
	if c.ext then
		table.insert(parts, `External, in {if c.up then c.up.title else g.project}`)
	end
	if r then
		table.insert(parts, g.about(c.at))
	end
	for _, x in Graph.relations(level, g, c.key) do
		table.insert(parts, `{x.dir} {x.title}{if x.direct then "" else " (through a child)"}`)
	end
	return table.concat(parts, " · ")
end

-- Draws the level into main. g: { view, P, u (this project's browser state), project (its name), state (row -> status),
-- about (place -> a row's accessible name), rowsByIssue, select (ui, key, id, open): the one selection, inspected when
-- open, render (ui), keyOf and issueAt (the browser's: where each issue is drawn), nav (the issues in order) }.
function Graph.draw(main: any, g: any)
	local u = g.u
	u.zoom = if table.find(Graph.ZOOMS, u.zoom) then u.zoom else 100
	local level, path = Graph.level(g.view, u, g.rowsByIssue)
	local here = if #path > 0 then g.view.rows[g.rowsByIssue[path[#path]]] else nil
	local drawKey = `{main.key}/glevel/wide/stage/draw`
	local function focusOn(ui: PaneUI, id: string?)
		local k = id and g.keyOf[id]
		if k then
			ui.focus(k) -- the narrow list's item (hidden wide: focus stays put)
		end
		ui.focus(drawKey) -- the drawing (hidden narrow: the item keeps it)
	end
	local function goPath(ui: PaneUI, to: { string }, sel: string?, open: boolean?)
		u.gpath = to
		if sel then
			g.select(ui, drawKey, sel, open == true)
		else
			u.open = false
			g.render(ui)
		end
		focusOn(ui, sel)
	end
	local function drill(ui: PaneUI, id: string)
		local i = g.rowsByIssue[id]
		if not (i and g.P.parent[i]) then
			return
		end
		local to = Graph.pathTo(g.view, id, g.rowsByIssue)
		table.insert(to, id)
		u.open = false
		goPath(ui, to)
	end
	local function back(ui: PaneUI)
		if #path == 0 then
			return
		end
		local to = table.clone(path)
		local was = table.remove(to)
		u.open = false
		goPath(ui, to, was, false)
	end
	local function zoomBy(ui: PaneUI, by: number?)
		local i = table.find(Graph.ZOOMS, u.zoom) or 3
		u.zoom = if by then Graph.ZOOMS[math.clamp(i + by, 1, #Graph.ZOOMS)] else 100
		g.render(ui)
	end

	-- the bar: Back, where this level is, zoom, Inspect epic
	local bar = kit.el(main, "gbar", "div", { class = "rhg-bar" })
	if #path > 0 then
		kit.button(bar, "back", { class = "rhd-button rhg-back", ["aria-label"] = "Back a level", on = {
			click = function(ui: PaneUI, _ev: PaneEvent)
				back(ui)
			end,
		} }, "back", "Back")
	end
	local crumbs = kit.el(bar, "crumbs", "nav", { class = "rhg-crumbs", ["aria-label"] = "Graph level" })
	local trail = { { id = "", label = g.project, to = {} } }
	for n, id in path do
		table.insert(trail, { id = id, label = g.view.rows[g.rowsByIssue[id]].title, to = table.move(path, 1, n, 1, {}) })
	end
	for n, t in trail do
		if n == #trail then
			kit.el(crumbs, `c{n}`, "span", { class = "rhg-crumb", ["data-here"] = true, ["aria-current"] = "location", text = t.label })
		else
			kit.el(crumbs, `c{n}`, "button", { class = "rhg-crumb", type = "button", text = t.label, on = {
				click = function(ui: PaneUI, _ev: PaneEvent)
					goPath(ui, t.to, path[n], false)
				end,
			} })
			kit.glyph(crumbs, `s{n}`, "chev-r", "rhg-sep")
		end
	end
	local zoom = kit.el(bar, "zoom", "div", { class = "rhg-zoom", role = "group", ["aria-label"] = "Zoom" })
	kit.el(zoom, "out", "button", { class = "rhg-zb", type = "button", text = "−", ["aria-label"] = "Zoom out", disabled = u.zoom == Graph.ZOOMS[1], on = {
		click = function(ui: PaneUI, _ev: PaneEvent)
			zoomBy(ui, -1)
		end,
	} })
	kit.el(zoom, "pct", "button", { class = "rhg-zb rhg-pct", type = "button", text = `{u.zoom}%`, ["aria-label"] = `Zoom {u.zoom}%, reset`, on = {
		click = function(ui: PaneUI, _ev: PaneEvent)
			zoomBy(ui, nil)
		end,
	} })
	kit.el(zoom, "in", "button", { class = "rhg-zb", type = "button", text = "+", ["aria-label"] = "Zoom in", disabled = u.zoom == Graph.ZOOMS[#Graph.ZOOMS], on = {
		click = function(ui: PaneUI, _ev: PaneEvent)
			zoomBy(ui, 1)
		end,
	} })
	if here then
		kit.button(bar, "inspect", { class = "rhd-button rhg-inspect", on = {
			click = function(ui: PaneUI, ev: PaneEvent)
				g.select(ui, ev.key, here.issue, true)
			end,
		} }, nil, "Inspect epic")
	end
	g.level, g.drawKey = level, drawKey
	local links = g.links
	links.prompt(main, g)
	if not level then
		kit.el(main, "gnone", "div", { class = "rhp-empty", role = "status", text = "No issues at this level" })
		return
	end

	local items, cards = Graph.items(level, g)
	local roll = rollup(g)
	local lit = litOf(g)
	local function act(ui: PaneUI, a: string, from: string?)
		local cur = from or u.sel
		if a == "inspect" then
			if u.link and cur then
				links.choose(ui, g, cur)
			elseif cur and g.rowsByIssue[cur] then
				g.select(ui, drawKey, cur, true)
			end
		elseif a == "link" then
			if u.link and cur then
				links.choose(ui, g, cur)
			elseif cur and g.rowsByIssue[cur] then
				links.start(ui, g, cur)
			end
		elseif a == "unlink" then
			if cur and g.rowsByIssue[cur] and #Graph.relations(level, g, cur) > 0 then
				links.card(ui, g, cur)
			end
		elseif a == "open" then
			if cur then
				drill(ui, cur)
			end
		elseif a == "back" then
			if u.link then
				links.cancel(ui, g)
			else
				back(ui)
			end
		elseif a == "in" or a == "out" or a == "reset" then
			zoomBy(ui, if a == "in" then 1 elseif a == "out" then -1 else nil)
		else
			local to = Graph.step(cards, if cur and g.keyOf[cur] then cur else nil, a)
			if to and g.rowsByIssue[to] then
				g.select(ui, drawKey, to, false)
				focusOn(ui, to)
			end
		end
	end
	local function hit(ui: PaneUI, value: string)
		local kind, key = string.match(value, "^(%a)\t(.+)$")
		if kind == "e" and key then
			local a, b, k = string.match(key, "^([^\t]+)\t([^\t]+)\t([di])$")
			if a and b then
				links.edge(ui, g, a, b, if k == "d" then "direct" else "indirect")
			end
			return
		elseif not key or not g.rowsByIssue[key] then
			return
		end
		if kind == "o" then
			drill(ui, key)
		elseif kind == "g" then
			goPath(ui, Graph.pathTo(g.view, key, g.rowsByIssue), key, not u.link)
		elseif kind == "l" then
			links.start(ui, g, key)
		elseif u.link then
			links.choose(ui, g, key)
		else
			g.select(ui, drawKey, key, true)
		end
	end
	local keys = { left = "left", right = "right", up = "up", down = "down", home = "first", ["end"] = "last", enter = "inspect", o = "open",
		escape = "back", backspace = "back", ["="] = "in", ["-"] = "out", ["0"] = "reset", l = "link", d = "unlink" }
	local box = kit.el(main, "glevel", "div", { class = "rhg-level", ["data-linking"] = u.link ~= nil, keys = keys, on = {
		shortcut = function(ui: PaneUI, ev: PaneEvent)
			act(ui, ev.value, g.issueAt[ev.target])
		end,
	} })
	-- wide: the drawing on a stage the grid sizes (a spacer per column and row, scaled by the zoom)
	local wide = kit.el(box, "wide", "div", { class = "rhg-wide" })
	local stage = kit.el(wide, "stage", "div", { class = "rhg-stage", ["data-zoom"] = tostring(u.zoom) })
	local cols = kit.el(stage, "cols", "div", { class = "rhg-cols", ["aria-hidden"] = "true" })
	for n = 1, level.w do
		kit.el(cols, n, "i", {})
	end
	local rows = kit.el(stage, "rows", "div", { class = "rhg-rows", ["aria-hidden"] = "true" })
	for n = 1, level.h do
		kit.el(rows, n, "i", {})
	end
	local selCard = nil
	for _, c in cards do
		selCard = if c.key == u.sel then c else selCard
	end
	local label = `Dependency graph of {trail[#trail].label}: {#cards} issue{if #cards == 1 then "" else "s"}`
	kit.el(stage, "draw", "div", { class = "rhg-draw", tabindex = "0", role = "group", ["aria-roledescription"] = "graph",
		["aria-label"] = if selCard then `{label}. Selected: {about(selCard, g, level)}` else label, canvas = items, on = {
			hit = function(ui: PaneUI, ev: PaneEvent)
				hit(ui, ev.value)
			end,
			dblclick = function(ui: PaneUI, ev: PaneEvent)
				local key = string.match(ev.value or "", "^%a\t(.+)$") or Graph.at(cards, u.zoom, ev.x, ev.y)
				if key then
					drill(ui, key)
				end
			end,
		} })
	-- narrow: the same cards stacked, each with what it blocks and what blocks it (each a press: remove that dependency)
	local list = kit.el(box, "narrow", "div", { class = "rhg-narrow", role = "listbox", ["aria-label"] = label })
	for _, c in cards do
		local r = c.row
		local L = look(c, g, roll)
		local picked = c.key == u.sel
		local rels = Graph.relations(level, g, c.key)
		local item = kit.el(list, c.key, "div", { class = "rhg-item", role = "option", tabindex = if picked then "0" else "-1", ["aria-selected"] = if picked then "true" else "false",
			["data-look"] = L.kind, ["data-ext"] = c.ext, ["data-dim"] = lit ~= nil and c.at ~= nil and not lit[c.at], ["data-pointed"] = c.key == u.link,
			["aria-label"] = about(c, g, level), on = {
				click = function(ui: PaneUI, ev: PaneEvent)
					local n = tonumber(string.match(ev.target, "/r(%d+)$") or string.match(ev.target, "/r(%d+)/") or "")
					if n and rels[n] then
						return -- its own press: the relation's removal
					elseif string.match(ev.target, "/go$") or string.match(ev.target, "/go/") then
						hit(ui, `g\t{c.key}`)
					elseif string.match(ev.target, "/open$") or string.match(ev.target, "/open/") then
						drill(ui, c.key)
					elseif r and u.link then
						links.choose(ui, g, c.key)
					elseif r then
						g.select(ui, ev.key, c.key, true)
					end
				end,
				dblclick = function(ui: PaneUI, _ev: PaneEvent)
					drill(ui, c.key)
				end,
			} })
		if c.at then
			g.keyOf[c.key] = g.keyOf[c.key] or item.key
			g.issueAt[item.key] = c.key
			table.insert(g.nav, c.key)
		end
		Graph.cardBody(item, c, g, roll)
		if c.ext and r then
			kit.el(item, "go", "button", { class = "rhg-link", type = "button", tabindex = "-1", text = `Go to {if c.up then c.up.title else g.project}` })
		elseif c.at and g.P.parent[c.at] then
			kit.el(item, "open", "button", { class = "rhg-link", type = "button", tabindex = "-1", text = "Open" })
		end
		for n, x in rels do
			local rel = kit.el(item, `r{n}`, "button", { class = "rhg-rel", type = "button", tabindex = "-1", ["data-indirect"] = not x.direct,
				title = "Remove this dependency…", on = {
					click = function(ui: PaneUI, _ev: PaneEvent)
						links.edge(ui, g, x.from, x.to, x.curve)
					end,
				} })
			kit.el(rel, "mark", "i", { class = "rhg-mark", ["aria-hidden"] = "true" })
			kit.el(rel, "t", "span", { text = `{x.dir} {x.title}{if x.direct then "" else " (through a child)"}` })
		end
	end
	-- the legend, under the drawing
	local legend = kit.el(main, "glegend", "div", { class = "rhg-legend", ["aria-hidden"] = "true" })
	local d = kit.el(legend, "direct", "span", { class = "rhg-key" })
	kit.el(d, "mark", "i", { class = "rhg-mark" })
	kit.el(d, "t", "span", { text = "Direct" })
	local ind = kit.el(legend, "indirect", "span", { class = "rhg-key", ["data-indirect"] = true })
	kit.el(ind, "mark", "i", { class = "rhg-mark" })
	kit.el(ind, "t", "span", { text = "Indirect" })
	kit.el(legend, "hint", "span", { class = "rhg-hint", text = "Prerequisite → dependent · Double-click a parent to open" })
	-- links the shell cut with the rows past its limit (shellIssuesOf): said, never drawn or offered as made-up pairs
	if (level.more or 0) > 0 then
		kit.el(main, "gmore", "p", { class = "rhq-text", role = "status",
			text = `{level.more} more dependenc{if level.more == 1 then "y here involves" else "ies here involve"} issues past this project's listing limit: not all are drawn or listed.` })
	end
end

-- A card's text as the narrow list and the link dialogs draw it, into item: External and where (an outside card), the
-- title (a parent's layers mark and closed/total), then a parent's work under it or the issue's own state and time.
-- c: { key, at?, row?, up?, ext } (cardsOf's or Graph.cardOf's), roll: rollup's.
function Graph.cardBody(item: any, c: any, g: any, roll: any)
	local r = c.row
	if c.ext then
		local ext = kit.el(item, "ext", "span", { class = "rhg-ext" })
		kit.glyph(ext, "ico", "open", "rhg-ext-ico")
		kit.el(ext, "t", "span", { text = `External · {if c.up then c.up.title elseif r then g.project else (string.match(c.key, "^([^#]+)#") or "")}` })
	end
	local head = kit.el(item, "head", "span", { class = "rhg-head" })
	if c.at and g.P.parent[c.at] then
		kit.glyph(head, "ico", "layers", "rhg-ico")
	end
	kit.el(head, "title", "span", { class = "rhg-title", text = if r then r.title else c.key })
	if r and r.children and g.P.parent[c.at] then
		kit.el(head, "pill", "span", { class = "rhp-pill", text = r.children })
	end
	local s = if r then g.state(r) else nil
	local meta = kit.el(item, "meta", "span", { class = "rhg-meta" })
	if c.at and g.P.parent[c.at] and not r.closed then
		local x = roll[c.at]
		for n, b in (if x then x.busy else {}) do
			if n <= 2 then
				kit.glyph(meta, `b{n}`, b.icon, "rhg-sym")
				kit.el(meta, `l{n}`, "span", { text = b.label })
			end
		end
		if x and x.needs > 0 then
			kit.el(meta, "needs", "span", { class = "rhg-chip", text = `{x.needs} needs you` })
		end
	elseif s then
		if s.icon ~= "ring" then
			kit.glyph(meta, "sym", s.icon, "rhg-sym")
		end
		kit.el(meta, "state", "span", { text = s.label })
		if r.elapsed then
			kit.el(meta, "time", "span", { class = "rhg-time", text = r.elapsed })
		end
	end
end

-- The card of issue (or unlisted ref) key as the link dialogs show it: External when it isn't a card of the level shown.
function Graph.cardOf(g: any, key: string): any
	local at = g.rowsByIssue[key]
	local r = if at then g.view.rows[at] else nil
	local levelAt = if g.level then g.level.at else 0
	return { key = key, at = at, ref = if at then nil else key, row = r, up = if r and r.up then g.view.rows[r.up] else nil,
		ext = not r or (r.up or 0) ~= levelAt }
end

Graph.CW, Graph.CH, Graph.PX, Graph.PY, Graph.PAD = CW, CH, PX, PY, PAD
Graph.look = look
Graph.rollup = rollup
Graph.litOf = litOf
Graph.cardsOf = cardsOf

return Graph
