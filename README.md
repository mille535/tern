# Tern

A lean, durable, security-first personal AI agent built on
[pi durable](https://github.com/earendil-works/pi/tree/main/packages/durable).
Tern lives in Discord, runs scheduled jobs, researches and reports, delegates to
subagents, and learns through bounded memory, skills and task contracts. Every
conversation, tool call, cron job and subagent survives a crash or restart, and
every command it runs is confined by Landlock inside one rootless container.

Status: pre-alpha, milestone M0. See [docs/spec.md](docs/spec.md) for the full
product spec and [AGENTS.md](AGENTS.md) for contribution rules.

## Configuration

Tern reads `config/tern.yaml` and one file per profile in `config/profiles/`. Start from
[`config/tern.example.yaml`](config/tern.example.yaml); your `tern.yaml` is gitignored.
Both files are validated at start-up, and an unknown key, a bad reference or an inline
secret stops Tern with a list of every problem.

Scalar settings can be overridden with `TERN_<SECTION>__<KEY>` environment variables (for
example `TERN_LOGGING__LEVEL=debug`). Secrets come from a variable such as
`TERN_DISCORD_TOKEN`, its `_FILE` form, or a `*File` key, never from the files themselves.
See [Environment variables and secrets](docs/spec.md#environment-variables-and-secrets).

Check a configuration without starting Tern:

```bash
npm run build
node dist/bin/tern.js config check --config config/tern.yaml
```

It prints each profile's resolved models, sandbox and tool policy, and where each secret
comes from (never its value), or every problem found, with exit code 1.

## License

MIT
