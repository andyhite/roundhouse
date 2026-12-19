--!strict
-- A loop session's omp across a Tern restart. The loop starts it with `--session-id <uuid>` and its prompt last
-- (src/loop/runs.ts launch), and Tern runs the pane's own command again, `env …` prefix and prompt included (tern
-- 0.9.55–0.9.60), with `--resume`/`--restore <session>` after it. omp refuses --session-id beside those, and would send
-- the prompt into the resumed transcript, starting the procedure over mid-session. The `reopen` filter drops both when
-- the session Tern restores is the one the id names, so the run goes on in its own transcript where it stopped; for any
-- other session the command stays as it was and omp refuses it, never opening a transcript that isn't the run's.
local SESSION_ID = "%s+'?%-%-session%-id'?[%s=]+'?(%x+%-%x+%-%x+%-%x+%-%x+)'?"
-- The prompt, always the command's last word, quoted by Tern since it holds spaces: /roundhouse-next, or an installed
-- release's own /roundhouse-next@<version> (src/runtime/tool-root.ts sessionPrompt).
local PROMPT = "%s+[\"']/roundhouse%-next[^%s\"']* [^\"']*[\"']%s*$"

tern.on("reopen", function(ev: ReopenEvent): string?
	if ev.agent ~= "omp" then
		return nil
	end
	local from, to, id = string.find(ev.command, SESSION_ID)
	if not id or not string.find(ev.session, id, 1, true) then
		return nil
	end
	local command = string.sub(ev.command, 1, from - 1) .. string.sub(ev.command, to + 1)
	return (string.gsub(command, PROMPT, ""))
end)
