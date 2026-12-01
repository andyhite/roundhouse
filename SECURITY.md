# Security

Roundhouse runs coding agents unattended and unsandboxed, as you. [docs/trust.md](docs/trust.md) says what they can reach and what gates them.

## Reporting a vulnerability

Report it privately through GitHub: **Security › Report a vulnerability** on [github.com/andyhite/roundhouse](https://github.com/andyhite/roundhouse/security/advisories/new). Please don't open a public issue for it.

Worth reporting: a way for issue text from an author outside `authors` to reach a session, a way round the guard on `AGENTS.md`, `.roundhouse.json` or `.omp`, a forged check result that `roundhouse merge` accepts, or anything that lets another account on the machine read or write a loop's state.

Not a vulnerability: a session doing something its issue asked for. Sessions aren't sandboxed, and [docs/trust.md](docs/trust.md) says so.
