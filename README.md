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

Providers can be OpenRouter, Anthropic, OpenAI, Google, or any OpenAI-compatible API
(local servers such as llama.cpp, Ollama and vLLM, or cloud APIs such as xAI), and a
profile's fallbacks may mix them: Tern moves to the next model when one fails before
answering. Daily budgets per profile and in total stop paid models and leave free local ones
running. A budget is checked before each request, so the request that crosses it still
finishes, as can one already running in another conversation. Give each `openai-compatible`
model a `cost` so budgets can count it (with `cacheRead` and `cacheWrite` if the provider
bills cached tokens); Tern warns about any model without one, and a model marked free that
reports a cost is counted as paid from then on. See
[Providers](docs/spec.md#providers).

Check a configuration without starting Tern:

```bash
npm run build
node dist/bin/tern.js config check --config config/tern.yaml
```

It prints each profile's resolved models, sandbox and tool policy, and where each secret
comes from (never its value), or every problem found, with exit code 1.

See what Tern has spent, also while it runs:

```bash
node dist/bin/tern.js usage                                # spend per day and profile, last 7 days
node dist/bin/tern.js usage --profile assistant --since 2026-12-01   # tokens and cost per model and day
node dist/bin/tern.js usage --conversation 42              # one conversation; /usage shows its ID
```

## Running

```bash
npm run build
node dist/bin/tern.js start --config config/tern.yaml
```

Tern keeps its state in `<instance.dataDir>/tern.db` and takes a lock on the data
directory, so a second instance on the same directory exits with an error. Logs are
JSON lines on stdout. `http://127.0.0.1:<instance.healthPort>/healthz` (default port
8090) answers while the process is alive, and `/readyz` once it can serve. SIGTERM or
SIGINT shuts down without losing committed work; the next start resumes it.

### Chatting locally

```bash
node dist/bin/tern.js chat --config config/tern.yaml --profile assistant
```

`tern chat` runs Tern with a chat in the terminal; logs go to stderr. A status line shows
what Tern is doing ("Thinking…", "Running `tool`…"), then the whole answer appears. A message sent while Tern is still answering is answered next. Commands:

| Command | What it does | Who |
| --- | --- | --- |
| `/new` | Starts a fresh conversation | anyone allowed |
| `/stop` | Stops the current answer | anyone allowed |
| `/steer <text>` | Changes the current answer | anyone allowed |
| `/model` | Shows the profile's models and which one answered last | anyone allowed |
| `/profile [name\|default]` | Shows the profiles; with a name, switches this conversation to it | owners, to switch |
| `/usage` | Spend today and over the last 7 days, and this conversation's tokens and cost | owners |
| `/status` | Version, uptime, sandbox, provider results and budget left | owners |

In Discord they are slash commands, answered only to you; in `tern chat` type them with a `/`. The conversation survives restarts, and an answer cut off by a crash
finishes when `tern chat` starts again. Each tool call follows the profile's `tools` policy:
allowed calls run, denied and unlisted ones are refused, and calls that need approval appear
as a yes/no question.
Like `tern start` it takes the data directory lock, so it cannot run beside a running
`tern start` on the same data directory; use a separate config for that.

### Running on Discord

With a `discord` section in `tern.yaml`, `tern start` runs Tern as a Discord bot.

1. Create an application and its bot in the Discord Developer Portal. Copy the bot
   token into `TERN_DISCORD_TOKEN`, or into a file named by `TERN_DISCORD_TOKEN_FILE` or
   `discord.tokenFile`. It is never logged.
2. If any channel has `freeResponse: true`, turn on the bot's **Message Content Intent**:
   without a mention Discord sends the bot no message text otherwise. DMs and messages that
   mention the bot need no privileged intent.
3. Invite the bot to your server with the `bot` scope and the permissions to view
   channels, send messages, send messages in threads, read message history and attach files.
4. List the users in `discord.ownerIds` (who may also approve tool calls) and
   `discord.allowedUserIds`, set `discord.dm.enabled`, and list each guild's channels with
   their profile. Use Discord's Developer Mode to copy IDs.

Tern ignores everyone else, and every other server and channel. Each DM, thread, and user
in a shared channel gets its own conversation (or one per channel with
`sessions.perUserInSharedChannels: false`). Channels without `freeResponse` answer only
when Tern is mentioned; their threads need no mention. A conversation starts afresh, with
a notice, after `sessions.idleResetHours` without messages, once compaction no longer keeps
its context under `sessions.resetAtContextFraction` of the model's window, or when the
channel's profile changes. Each user may send 15 messages a minute. Approval requests appear
as buttons that only owners can answer. While Tern works, one status message shows what it
is doing; it is deleted once the answer is posted. Answers over 2,000 characters are split
into several messages, and answers over `discord.attachAboveChars` (default 10,000) are
sent as `answer.md`. If Discord is unreachable, the answer is retried until it is accepted.
Everything Tern sends, in Discord or the terminal, has Tern's own secrets and common
credential formats masked as `[redacted <kind>]`. If Discord rejects the login or ends the session,
`tern start` exits with status 1, so a restart policy reconnects it.

### Running in a container

```bash
podman build --format docker --target tern -t tern .
```

`--format docker` keeps the image's health check, which Podman drops from OCI-format
images; released images are pushed in Docker format for the same reason. The image runs as UID 10001 with a read-only root: state goes to the `/data` volume, tool
files to `/workspaces`, and config is read from `/config/tern.yaml`. It needs a tmpfs on
`/tmp`. `deploy/compose.yaml` runs it with `podman compose` or `docker compose`, and
`deploy/quadlet/` runs it as a rootless systemd service under Podman. Each file says how
to set it up. Both pass the model key as a file under `/run/secrets`, named by the
provider's `apiKeyFile`, and both check `/healthz`.

## CI

Every pull request runs lint, typecheck, the offline tests with the coverage gate, the
durability and sandbox suites, and the security scans (CodeQL, dependency review,
gitleaks), and builds the image for amd64 and arm64, failing on critical
vulnerabilities with a fix available (Trivy). A nightly live test answers one tool-calling question through OpenRouter and
through a local llama.cpp server. Releases come from release-please: merging its release PR
pushes a signed image with provenance and an SBOM to `ghcr.io/mille535/tern`. See
`.github/workflows/` and the spec's CI pipeline section.

## License

MIT
