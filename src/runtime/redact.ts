// redact(text): text with terminal escapes removed and every credential replaced by [redacted], nothing else changed.
// What a session's own words (a step's intent, a failed step's note) pass through before the tower shows them.
const MARK = "[redacted]";

// A credential's own shape, wherever it sits in a line.
const SECRETS = [
	/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
	/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
	/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/g, // a JWT
	/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g, // OpenAI, Anthropic and the like
	/\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}/g,
	/\bxox[abposr]-[A-Za-z0-9-]{10,}/g,
	/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b|\bAIza[0-9A-Za-z_-]{30,}/g,
	/(?<=:\/\/)[^\s/:@]+:[^\s/@]+(?=@)/g, // user:password@ in a URL
];
// NAME=value, NAME: value, "name": "value" for a name that says what it holds.
const NAMED = /([A-Za-z0-9_.-]{0,40}(?:api[_-]?key|token|secret|passw(?:or)?d|pwd|credential|private[_-]?key|authorization|auth(?!or))[A-Za-z0-9_.-]{0,40})(["']?\s*[:=]\s*["']?)(?!\[redacted\])[^\s"',;]+/gi;
// Terminal escapes: CSI and OSC sequences, any other ESC pair, then every control character but newline and tab, DEL, the C1 range
// and the bidirectional overrides that make text read as something else.
const ESCAPES = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b\[[0-?]*[ -/]*[@-~]?|\x1b[@-_]?|[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g;

export function redact(text: unknown) {
	let s = String(text ?? "").replace(/\r\n?/g, "\n").replace(ESCAPES, "");
	for (const re of SECRETS) s = s.replace(re, MARK);
	return s.replace(NAMED, (_, name, sep) => `${name}${sep}${MARK}`);
}

// Whether text holds a credential's own shape (not a NAME=value pair: a log or source names "token" far too often).
export const holdsCredential = (text: string) => SECRETS.some((re) => text.search(re) >= 0);
