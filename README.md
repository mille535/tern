# Tern

A lean, durable, security-first personal AI agent built on
[pi durable](https://github.com/earendil-works/pi/tree/main/packages/durable).
Tern lives in Discord, runs scheduled jobs, researches and reports, delegates to
subagents, and learns through bounded memory, skills and task contracts. Every
conversation, tool call, cron job and subagent survives a crash or restart, and
every command it runs is confined by Landlock inside one rootless container.

Status: pre-alpha, milestone M0. See [docs/spec.md](docs/spec.md) for the full
product spec and [AGENTS.md](AGENTS.md) for contribution rules.

## License

MIT
