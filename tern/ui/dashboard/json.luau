--!strict
-- JSON of a table (strings, numbers, booleans, nested tables; a table with a [1] an array), keys sorted so the same
-- table always encodes the same: the dashboard entry's bundle has no tern.json. A module of the `dashboard` entry of
-- its own, so what every page sends and what the dashboard saves don't load the forms with them.
local ESC = { ['"'] = '\\"', ["\\"] = "\\\\", ["\n"] = "\\n", ["\r"] = "\\r", ["\t"] = "\\t" }
local function quote(s: string): string
	return '"' .. (string.gsub(s, '[%c"\\]', function(c: string): string
		return ESC[c] or string.format("\\u%04x", string.byte(c))
	end)) .. '"'
end
local encode: (t: { [any]: any }) -> string
local function value(v: any): string?
	return if type(v) == "string" then quote(v) elseif type(v) == "number" then tostring(v) elseif type(v) == "boolean" then tostring(v)
		elseif type(v) == "table" then encode(v) else nil
end
function encode(t: { [any]: any }): string
	if t[1] ~= nil then
		local items = {}
		for _, v in ipairs(t) do
			table.insert(items, value(v) or "null")
		end
		return "[" .. table.concat(items, ",") .. "]"
	end
	local parts = {}
	for k, v in t do
		local x = value(v)
		if x and type(k) == "string" then
			table.insert(parts, quote(k) .. ":" .. x)
		end
	end
	table.sort(parts)
	return "{" .. table.concat(parts, ",") .. "}"
end

return { encode = encode }
