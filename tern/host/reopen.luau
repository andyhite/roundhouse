--!strict
-- A loop session's omp across a Tern restart. The loop starts it with `--session-id <uuid>` (src/loop/loop.ts launch), and
-- Tern runs the pane's own command again with `--restore <session>` after it, which omp refuses beside --session-id.
-- The `reopen` filter drops that pair when the session Tern restores is the one the id names, so the run goes on in its
-- own transcript; for any other session the command stays as it was and omp refuses it, never opening a transcript
-- that isn't the run's. Tern drops the prompt itself, so nothing is replayed.
local SESSION_ID = "%s+'?%-%-session%-id'?[%s=]+'?(%x+%-%x+%-%x+%-%x+%-%x+)'?"

tern.on("reopen", function(ev: ReopenEvent): string?
	if ev.agent ~= "omp" then
		return nil
	end
	local from, to, id = string.find(ev.command, SESSION_ID)
	if not id or not string.find(ev.session, id, 1, true) then
		return nil
	end
	return string.sub(ev.command, 1, from - 1) .. string.sub(ev.command, to + 1)
end)
