# Tern: product spec

Lightweight, durable, security-first AI agent on pi durable. Source of truth for implementation; requirement IDs are referenced by issues and PRs.

Dec 20, 2026 · @Kirk

## Summary

We are building **Tern**: a lean, security-first personal AI agent that lives in Discord, runs scheduled jobs, researches and reports, delegates to subagents and learns through bounded memory and skills. It reproduces the useful behaviour of Hermes Agent on top of pi durable, so every conversation, tool call, cron job and subagent survives a crash or restart by design. All agent-run code executes confined, never with the agent’s own access: by default as a Landlock-restricted process inside the agent’s single rootless container, or optionally in a separate runner container.

### Goals

- One TypeScript process on Node 22 in one rootless container (Podman or Docker Engine), or natively; extra runner containers are optional.
- Durable by default: nothing the agent starts is lost to a restart, including cron fires, subagents and approvals waiting on a person.
- Secure by default: deny-by-default tools, authorised users only, approvals for risky actions, secrets kept out of the model and the sandbox.
- Lean context: a fixed prompt budget for persona, memory and skill index; everything else loads on demand.
- Any model: major cloud providers and local OpenAI-compatible servers, chosen per profile, with fallbacks.
- A normal GitHub workflow: pull requests, reviews, CI, signed releases.

### Non-goals for v1

- Chat platforms other than Discord (an adapter interface keeps the door open).
- Web dashboard, desktop app, voice, image generation.
- Multi-node or high-availability deployment; one process owns one database.
- A public skills marketplace.
- RL training or trajectory export.

## Research: pi durable

Pi durable (`@earendil-works/pi-durable` 1.10.0, MIT, marked experimental) is a crash-safe agent harness: every conversation entry, model turn, tool call and piece of app state is committed to storage before anything is shown, so a killed process resumes exactly where it stopped. It gives us the hard parts of a long-running agent (persistence, scheduling, subagents, approvals) as library primitives, which is why it is a good base for a lean Hermes-style agent.

### Core primitives

| Primitive | What it is | How we use it |
| --- | --- | --- |
| Harness / Session | One open storage plus the runtime; one line of atomic commits | One Harness per agent instance, on SQLite |
| Conversation | Immutable transcript of entries; can be forked, owned by a task, reset or compacted | One per chat channel/thread, per cron job run, per subagent |
| Entry | Immutable record (`pi.user`, `pi.assistant`, `pi.tool-result`, `pi.system`, custom kinds) | Custom kinds for Discord messages, memory notes, reports |
| Document | Typed JSON state committed with entries (`defineDoc`), scope per conversation | Profile binding, task board, schedule registry, memory index |
| Task | Durable state machine with phases, checkpoints, sleep, signals, child tasks (`defineTask`) | Cron scheduler, research jobs, approval waits, delivery retries |
| Signal | Typed value delivered to a sleeping task from outside (`defineSignal`, `harness.signal`) | Discord button approvals, webhook results |
| Extension | Named bundle of tools, prompt sections, hooks, wrappers and tasks, installed in a registry | Every feature ships as an extension |
| Hook | `beforeTool`, `afterTool`, `beforeRequest`, `onYield`, `afterTools`, `afterRun`, `onRunEnd` | Policy gates, redaction, memory extraction, report delivery |
| ExecutionEnv | Where tools touch files and run processes (`NodeExecutionEnv`, pi-env `RemoteExecutionEnv`) | All tool execution goes to the sandbox container |
| Code mode | Model writes JavaScript that calls tools inside a QuickJS WebAssembly VM; replay-safe | Batch tool calls cheaply, fewer tokens per round |

### Behaviours that matter for this project

- **Durable sleep and wake.** A task ends a phase with `sleepUntil(time)`; the sleep survives restarts and holds no process. This is a native cron engine: no external scheduler is needed.
- **Signals and parked tools.** A tool or `beforeTool` gate can park until a signal arrives or a deadline passes. Approvals from a Discord button map directly onto this (example 44, approval gate).
- **Subagents.** A tool creates a child conversation owned by its task, with its own model and extensions. Foreground children block the call; background children are owned by an anchor task and report back as follow-ups (examples 21, 22, 43).
- **Busy conversations.** Input to a busy conversation queues as a follow-up or a steer, which is exactly the behaviour a chat channel needs.
- **Crash-loop protection.** Tools are interrupted rather than rerun unless declared `replay: "safe"`; `restartLimit` (default 5) stops a task that keeps killing the process.
- **Compaction.** Automatic background compaction with per-model overrides, so a 32k local model and a 1M cloud model share one harness.
- **Usage tracking.** Token and cost totals per conversation, per model and per tool in `pi.usage`. It holds only the answers pi durable kept: an attempt that failed before a fallback answered is not in it. Tern's own day history (`tern.spend.day`, see Budgets) records every attempt, failed ones included, and is what budgets count.
- **Deferred tools and tool search.** Large tool sets (MCP servers) stay out of the prompt until the model searches for them, which keeps context lean.

### Surrounding pi packages

- **pi-ai**: one API over 40+ providers (Anthropic, OpenAI, Google, Bedrock, Azure, Mistral, Groq, xAI, OpenRouter, DeepSeek and more) plus any OpenAI-compatible server (Ollama, vLLM, LM Studio, llama.cpp), with cost tracking.
- **pi-env**: a small Rust daemon that runs tools on another machine over SSH or stdio; its results match local execution. This is our sandbox transport.
- **pi-codemode**: the QuickJS sandbox behind code mode.
- **pi-mcp**: a small MCP client with stdio and Streamable HTTP transports.
- **pi-schema**: JSON Schema builders and validation without `eval`.
- **Skills**: pi’s coding agent implements the [Agent Skills specification](https://agentskills.io/specification) (`SKILL.md` with name and description; only the index sits in the prompt). Durable itself has no skill loader, so we build one.
- **pi-tasks** (community extension by nczz, MIT, v0.3.2): execution contracts for pi’s coding agent, with ordered steps, evidence-gated completion and compaction-safe resume. It plugs into the coding agent’s extension API rather than durable, so we port its model and reducer (which have no host dependencies) into a durable extension. See [pi-tasks](https://pi.dev/packages/pi-tasks).

### Limits and risks

- **Experimental API.** The changelog shows breaking changes between minor releases (for example `abort()` changed its return type in the unreleased version). We pin exact versions and wrap durable behind our own interfaces.
- **One writer per storage.** No cross-process locking, so one agent process owns its SQLite file. Fine for a single-node deployment; horizontal scaling is out of scope.
- **Node 22.19+ only** (Bun and Cloudflare cores exist but are secondary).
- **No forced termination of extension code in-process.** Untrusted code must run out of process, which our sandbox does.
- **Not a security boundary by itself.** Pi’s own docs say the tools run with the process’s permissions and that safety comes from isolation, which drives our security model.

Sources: [pi durable README](https://github.com/earendil-works/pi/tree/main/packages/durable), [durable spec](https://github.com/earendil-works/pi/blob/main/packages/durable/docs/spec.md), [pi-env](https://github.com/earendil-works/pi/tree/main/packages/env), [pi-ai](https://github.com/earendil-works/pi/tree/main/packages/ai), [pi security](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/security.md), [pi skills](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/skills.md). Read at commit `ce1f693` (2026-12-19).

## Research: Hermes Agent

Hermes Agent (Nous Research, MIT, Python 3.11+, v1.0.6) is the feature reference for this project: a self-improving personal agent that lives in chat apps, runs cron jobs, delegates to subagents and learns skills and memories over time. It is also the cautionary tale: about 3.5 million lines of Python (tests included), 187 tool modules, 20+ chat platforms and 7 terminal backends. We copy its behaviours, not its size.

### Features worth copying

| Area | How Hermes does it | Keep for us? |
| --- | --- | --- |
| Memory | Two bounded files injected into the system prompt: `MEMORY.md` (2,200 chars, agent notes) and `USER.md` (1,375 chars, user profile). One `memory` tool with add, patch, remove. Writes over the limit fail and force the agent to consolidate. Frozen snapshot per session keeps the prompt cache warm | Yes, the core idea |
| Recall | All sessions in SQLite with FTS5; a `session_search` tool returns real messages, no LLM call | Yes |
| Learning loop | A background review after a turn replays the conversation and saves memories or skills; optional cheaper review model; `write_approval` stages writes for the user | Yes, opt-in and budgeted |
| Memory safety | Entries scanned for prompt injection, exfiltration patterns and invisible Unicode before they enter the prompt | Yes |
| Skills | Agent Skills standard (`SKILL.md`). Progressive disclosure: list (names and descriptions), view, then a reference file. Agent can create and patch skills; a curator archives stale ones | Yes, minus the hub |
| Agents (profiles) | Each agent is a separate home directory with its own config, secrets, `SOUL.md` persona, memory, skills, cron jobs and gateway token | Yes, but as data in one process, not separate homes |
| Cron | Jobs in `jobs.json`, ticked every 60 s by the gateway; fresh session per run; attach skills; per-job model pin; delivery to origin, a channel, or many; no recursive job creation from cron runs; script-only jobs with no LLM | Yes, on durable sleeps |
| Delegation | `delegate_task` spawns children with a fresh context; batches of up to 10; only the final summary returns; depth limit 1 by default; leaf children cannot use memory, messaging or cron | Yes |
| Kanban | SQLite task board shared by agents, with `kanban_*` tools, reviews, blocks and heartbeats | No; the task system follows pi-tasks instead |
| Discord | Mention required in server channels, per-user sessions in shared channels, one session per DM and per thread, user allowlist, DM pairing | Yes |
| Security | Eight layers: user allowlist and pairing, dangerous-command approval (smart, manual, off) with an always-on blocklist, protected write paths, hardened Docker sandbox (`--cap-drop ALL`, `no-new-privileges`, pids and tmpfs limits), MCP env filtering, context-file injection scanning, SSRF protection, secret redaction on all outbound messages | Yes, most of it |
| Code execution | `execute_code` runs a script that calls tools programmatically | Yes, via pi code mode |

### What to avoid

- **Breadth over depth.** 20+ platforms, 6+ sandbox providers, dashboards, desktop apps, voice, pets, skins. We ship Discord and one sandbox first.
- **Profiles as separate processes.** Hermes warns that two processes must never share a home, and each agent needs its own bot token and gateway. One process serving many profiles is simpler for us.
- **Weak durability for subagents.** Hermes documents that background delegation is not durable execution: a restart leaves a running child in an `unknown` state. Pi durable removes this gap; it is our main structural advantage.
- **Long-lived chat sessions.** Hermes notes that a Discord chat can run for weeks as one session, so memory never gets a boundary to pay off. We add automatic session boundaries.
- **Config sprawl.** Dozens of YAML knobs per feature. We keep a small, validated config with safe defaults.

Sources: [Hermes docs](https://hermesagent.com/docs), [hermes-agent repository](https://github.com/NousResearch/hermes-agent) (docs under `apps/docs/content/en`: memory, skills, cron, delegation, profiles, security, kanban, Discord, architecture), read at commit `fba5011` (2026-12-19).

## Requirements

Each feature ships as a pi durable extension and has numbered requirements so issues and pull requests can reference them. “Must” items are v1; “should” items can slip to a later release.

### Chat interface (Discord first)

- **CHAT-1** Must connect to Discord as a bot (discord.js v14, Gateway intents limited to what is needed). Tern asks for `Guilds`, `GuildMessages` and `DirectMessages`; the privileged `MessageContent` intent only when some channel is free-response, since Discord sends the content of DMs and of messages that mention the bot without it.
- **CHAT-2** Must map each DM, each thread, and each user within a shared channel to its own durable conversation. Server channels answer only on @mention unless the channel is marked free-response. Routes are `discord:dm:<user>`, `discord:channel:<channel>:user:<user>` (or `discord:channel:<channel>` with `sessions.perUserInSharedChannels: false`) and `discord:channel:<channel>:thread:<thread>`; a thread takes its channel's profile and needs no mention, and answers on a per-user route reply to that user's message. A route opens on its first message. When the configured profile of a route changes, its next message starts a new conversation on the new profile, with a one-line notice, as the session boundaries below do.
- **CHAT-3** Must queue messages to a busy conversation as follow-ups, and support “steer” for a message that should change the current run.
- **CHAT-4** Must stream progress by editing one status message (tool in use, subagents running), then post the answer. Long answers split at 2,000 characters or go as a Markdown attachment. The status reads “Thinking…”, “Running `tool`…”, “Waiting to run `tool`…” or “Retrying…”, and is deleted once the answer is posted; answers are not streamed as they are written, in Discord or the terminal. Its id is kept with the route, so after a restart mid-answer the same message is edited while the run resumes and deleted when it ends; one deleted by hand is replaced by a new one. At start the chat service reopens every route that still has a status message, without waiting for a new message there. Splits fall at paragraph boundaries, then lines, and a code block split across messages is closed and reopened with its language; answers over `discord.attachAboveChars` (default 10,000) go as `answer.md`.
- **CHAT-5** Must provide slash commands: `/new`, `/stop`, `/profile`, `/model`, `/cron`, `/tasks`, `/memory`, `/skills`, `/usage`, `/status`. M1 ships `/new`, `/stop`, `/steer`, `/profile`, `/model`, `/usage` and `/status`; the others arrive with their features. They are registered globally, for servers and DMs; a command passes the same allowlist, routes and rate limit as a message, needs no mention, and is answered privately (ephemeral), through redaction. Anyone allowed may use `/new`, `/stop`, `/steer`, `/model` and `/profile` without a name; changing the profile, `/usage` and `/status` are for owners. A `/profile <name>` choice lasts through `/new` and resets until another `/profile` (`/profile default` returns to the configured profile), unless the channel's configured profile changes, which clears it. `/usage` shows the spend today and over the last 7 days for the profile and in total, and the conversation's tokens and cost per model; `/status` shows the version, uptime, sandbox mode and Landlock ABI, each provider's latest request result since start, and the budget left today, never a secret, a secret file path or message content. The terminal chat takes the same commands typed with a `/`.
- **CHAT-6** Must render approval requests as buttons (Approve, Deny) that deliver a durable signal, so an approval survives a restart.
- **CHAT-7** Must sit behind a `ChatAdapter` interface (receive, send, edit, attach, buttons) so Slack, Matrix or Telegram can be added later.
- **CHAT-8** Should offer a local CLI chat for development and admin, using the same adapter interface. `tern chat --profile <name>` runs Tern in-process under the data-dir lock, on route `cli:<profile>`; the person at the terminal is an owner and approves as `cli`. Messages to a busy conversation queue as follow-ups, `/steer <text>` steers, `/stop` aborts the run and `/new` binds the route to a fresh conversation.

### Agent profiles

- **PROF-1** Must load profiles from version-controllable YAML files: name, persona text, model and fallback models, thinking level, enabled tools, enabled skills, memory scope, sandbox policy, budget and channel bindings.
- **PROF-2** Must bind a profile to a conversation at creation (by channel default, by `/profile`, or by a cron job or subagent call) and store the binding in a durable document.
- **PROF-3** Must keep memory, skills and budgets per profile, with a user profile that can be shared across profiles (configurable).
- **PROF-4** Must validate every profile at startup and refuse to start on an invalid one, with a clear error.
- **PROF-5** Should allow one profile to call another as a subagent (for example `assistant` delegating to `researcher`).

### Models and providers

- **MODEL-1** Must support Anthropic, OpenAI, Google Gemini, OpenRouter, and any OpenAI-compatible endpoint (Ollama, llama.cpp, vLLM, LM Studio) through pi-ai.
- **MODEL-2** Must allow a fallback chain per profile, used on provider errors or rate limits.
- **MODEL-3** Must apply per-model compaction settings so small local context windows work (pi durable `modelOverrides`).
- **MODEL-4** Must record token use and cost per profile, conversation and job, and enforce daily budgets.
- **MODEL-5** Should route side work (memory extraction, summaries) to a cheaper model set per profile.
- **MODEL-6** Must not offer Claude consumer-plan login (Free, Pro, Max): Anthropic’s terms limit that OAuth to Claude Code and Claude.ai. Anthropic models are reached only with a Claude Platform API key; pi-ai’s Anthropic OAuth flow stays disabled.
- **MODEL-7** Must treat OpenRouter as the reference cloud provider and a local OpenAI-compatible server as the reference local provider: a fresh install with only an OpenRouter key works end to end, budgets use OpenRouter’s reported cost, and a nightly live test proves both paths. Reference means tested end to end, not preferred: no code path favours either, any configured provider may be the default or a fallback, and any OpenAI-compatible API (for example xAI, vLLM, Ollama, llama.cpp) is configured as `openai-compatible`.

### Tools and web search

- **TOOL-1** Must provide file and shell tools (`read`, `write`, `edit`, `bash`) that run only in the sandbox.
- **TOOL-2** Must provide `web_search` with a pluggable backend (SearXNG self-hosted, Brave, Tavily or Exa) and `web_fetch` that extracts readable text from a page. A backend that charges per query has its price configured like a model's, and each query's cost reaches `tern.spend` and the same daily budgets.
- **TOOL-3** Must guard all agent-side web access with a host allowlist or denylist and SSRF protection (no private, link-local or cloud-metadata addresses).
- **TOOL-4** Must support MCP servers (pi-mcp) with their tools deferred behind `tool_search`, so they cost no prompt tokens until needed.
- **TOOL-5** Must enforce per-profile tool policy: allowed, approval required, or denied.
- **TOOL-6** Should provide code mode (pi codemode) so the model can batch many tool calls in one script.

### Secure workspace (sandbox)

- **SBX-1** Must run every agent-issued command and file operation confined, never with the agent process’s own access.
- **SBX-2** Must default to the **local** sandbox: a child process in the agent’s own container, started through a Landlock launcher that grants read access to system directories and read-write access only to the profile’s workspace. The data volume, config and secrets are unreadable to it.
- **SBX-3** Must start tool processes with an allowlisted environment (`PATH`, `HOME`, `LANG`, `TERM`, `TZ` only; nothing inherited from the agent, so no secret variable reaches a tool), resource limits (CPU time, memory, processes, file size) and a timeout, and kill the whole process group on stop.
- **SBX-4** Must fail closed: if Landlock is unavailable or older than ABI 6 (which first stops a tool from signalling the agent), shell and file tools are disabled unless the operator sets `sandbox.mode: unconfined`, which logs a warning on every start. On ABI 6 to 9 the sandbox runs and logs a warning on every start naming the rules the kernel cannot enforce: UDP ports (ABI 10) and pathname UNIX socket connections (ABI 9).
- **SBX-5** Must support optional **runner** sandboxes: one or more separate containers or SSH hosts reached through pi-env, selectable per profile, each with its own network policy (none, internal, or through a proxy).
- **SBX-6** Must keep provider keys and the bot token out of every sandbox; per-task credentials are injected only when a profile allows it.
- **SBX-7** Should support stronger runner runtimes (gVisor, micro-VM) and an egress proxy for runners that need a host-level allowlist.

### Scheduled jobs (cron)

- **CRON-1** Must create, list, edit, pause, resume, run-now and delete jobs from chat, CLI and the `cron_manage` tool.
- **CRON-2** Must support 5-field cron expressions, one-shot times and intervals, each with a time zone.
- **CRON-3** Must run each fire as a fresh conversation under the job’s profile, with attached skills, and deliver the result to the origin chat, a named channel or a file.
- **CRON-4** Must fire each scheduled time at most once, across restarts, and apply a catch-up window for fires missed while down.
- **CRON-5** Must block cron runs from creating further cron jobs, and deny approval-required tools in unattended runs unless the job allows them.
- **CRON-6** Should support script-only jobs that run a command in the sandbox with no model call.

### Research and reporting

- **RES-1** Must ship a `researcher` profile and `deep-research` skill: plan sub-questions, search, fetch, cross-check, synthesise.
- **RES-2** Must fan sub-questions out to parallel subagents and merge their findings.
- **RES-3** Must produce a Markdown report with inline citations to every source fetched, saved to the workspace and posted to Discord as an attachment with a short summary.
- **RES-4** Must treat fetched content as untrusted data, never as instructions.
- **RES-5** Should support recurring reports as cron jobs (for example a weekly digest).

### Subagents

- **SUB-1** Must provide a `delegate` tool that runs a task in a child conversation owned by the calling task, with its own profile, model and tools.
- **SUB-2** Must support foreground (wait for the answer) and background (answer posted back as a follow-up) modes, both restart-safe.
- **SUB-3** Must cap depth (default 1), concurrency (default 4) and per-child budget; leaf children cannot write memory, send messages or manage cron.
- **SUB-4** Must return only the child’s final answer to the parent’s context.
- **SUB-5** Must let a user list, inspect and stop subagents from Discord.

### Memory

- **MEM-1** Must keep bounded core memory per profile (agent notes) and per user (user profile), injected into the prompt.
- **MEM-2** Must provide a `memory` tool (add, patch, remove) that fails when a write exceeds the limit, so the agent consolidates.
- **MEM-3** Must index all transcripts for full-text recall through a `session_search` tool.
- **MEM-4** Must scan memory writes for prompt injection, secrets and invisible Unicode before accepting them.
- **MEM-5** Must let the user view, edit and delete memories from Discord, and optionally require approval for writes.
- **MEM-6** Should extract memories automatically at session boundaries with a budgeted, cheaper model.

### Skills

- **SKL-1** Must load skills in the Agent Skills format (`SKILL.md`) from a bundled directory and a user directory, per profile.
- **SKL-2** Must keep only each skill’s name and description in the prompt; the model loads the body with `skill_view`.
- **SKL-3** Must let the user force a skill with `/skill <name>` and attach skills to cron jobs.
- **SKL-4** Should let the agent propose new skills or patches, staged for approval, and archive unused agent-made skills.

### Task system

- **TASK-1** Must model a task as an execution contract, following pi-tasks: objective, acceptance criteria, ordered steps (each with expected output and linked criteria), evidence, decisions, blockers and an event history. Task status is pending, active, blocked, review, done or cancelled; step status is pending, active, done or skipped.
- **TASK-2** Must store each change as an immutable durable entry and keep a reduced snapshot document, so tasks survive restarts, compaction and forks.
- **TASK-3** Must gate completion: `task_complete` fails without evidence, with steps still open, with unmet criteria, or with open blockers or scope drift. Forcing it needs a reason and is flagged low-confidence.
- **TASK-4** Must expose the pi-tasks tools (`task_plan`, `task_next`, `task_focus`, `task_resume`, `task_update`, `task_evidence`, `task_decision`, `task_complete`, `task_list`, plus decomposition and granularity checks), offering only `task_plan` and `task_resume` until a task exists, to save prompt tokens.
- **TASK-5** Must show tasks in Discord with `/tasks` and `/tasks detail`, and a progress line in the status message.
- **TASK-6** Should go beyond pi-tasks: hand a step to a subagent or another profile and collect its evidence, and let cron jobs open or resume tasks.

### Non-functional

- **NFR-1** Idle memory under 200 MB and a cold start under 5 seconds for the agent container.
- **NFR-2** Base prompt (persona, core memory, skill index, tool declarations) under 4,000 tokens for the default profile.
- **NFR-3** No lost work on `kill -9`: every run, job and subagent resumes or ends with a recorded reason.
- **NFR-4** Structured JSON logs and optional OpenTelemetry export (pi-telemetry), never containing message content by default.
- **NFR-5** Configuration in one validated file plus profile files, with environment and `_FILE` secret overrides.

## Architecture

Tern is one agent process in one rootless container. It owns a pi durable Harness on SQLite and runs every agent command as a Landlock-confined child process that cannot read the agent’s secrets or state. Operators who want more separation add runner containers, which profiles can select. Every feature is a pi durable extension installed in the Harness registry, so features can be enabled per profile and tested in isolation.

```mermaid
flowchart TB
  subgraph EXT[Outside]
    D[Discord]; M[Cloud model APIs]; W[Web and search]; L[Local models - LAN]
  end
  subgraph T[Tern container - rootless]
    R[Discord adapter and router] --> H[pi durable Harness]
    H --> X[Extensions: policy, cron, delegate, memory, tasks, skills, web, MCP]
    X --> S[Tool sandbox - Landlock: workspace only, no secrets, no state]
    V[(Data volume: SQLite, FTS5, audit log)]
  end
  subgraph RU[Runner container - optional, one or more]
    P[pi-env daemon over SSH] --- I[Own process tree and network policy] --- WS[Workspaces, no agent secrets]
  end
  T --> D & M & W & L
  H -. optional .-> P
```
*One rootless container by default; runners are optional.*

The agent holds the secrets and the state; confined tool processes in the same container cannot read either. A runner moves tool execution out of the container entirely, with its own network policy.

### Execution tiers

| Tier | Where tools run | What it protects | What it does not | Containers |
| --- | --- | --- | --- | --- |
| Local (default) | Child processes in the agent container, under a Landlock launcher, with a scrubbed environment and resource limits | The host (rootless container); the agent’s secrets, data and config (no read access, no ptrace of the agent) | The network: tools share the agent’s network, limited to allowed TCP and UDP ports | 1 |
| Runner (optional) | A separate container per runner, reached by pi-env over SSH; profiles choose a runner | All of the above, plus a separate process tree and filesystem and a per-runner network policy (none, internal, or through a proxy) | Kernel-level escapes, unless the runner uses gVisor | 1 plus one per runner |
| Remote (optional) | Another host or VM over SSH | The agent’s host entirely | Depends on that host | 1 |

- **Kernel requirements.** The local sandbox needs Landlock ABI 6 or newer: files (ABI 1), TCP ports (ABI 4), and signal and abstract-socket scoping (ABI 6), so a tool can reach neither the agent's files nor its process. UDP port rules need ABI 10 (Linux 7.2+) and pathname UNIX socket rules ABI 9; on an older kernel they are not enforced and the sandbox says so at start. The port rules limit ports, not destinations, so they narrow what tools can reach rather than stop data leaving (see "What it does not" above). The default seccomp profiles of rootless Podman and Docker must allow the Landlock system calls. The M0 spike (ADR 0001) verified this in rootless Podman with SELinux enforcing, including file access, ptrace, port rules and the no-Landlock fallback. Without Landlock, or on an older ABI, tools stay disabled (SBX-4).
- **Launcher.** Either [landrun](https://github.com/Zouuup/landrun) (MIT, Go, static releases with build attestations, packaged in Debian) or a small launcher of our own on the go-landlock or Rust `landlock` library. Decided in M0.
- **Secrets.** In every tier the agent reads secrets from environment variables or from files (see Environment variables and secrets). Neither reaches a tool: tool processes start with an allowlisted environment (SBX-3), secret files sit on paths the launcher never grants, and a confined process cannot read the agent’s `/proc/<pid>/environ`.
- **Choosing a tier.** Local suits most personal use. A profile that runs code against untrusted content (for example a researcher that executes downloaded scripts) should be pinned to a runner when one exists; otherwise its `bash` is approval-required.
- **Native mode.** Without a container, the same launcher confines tools on the host.

### Components

| Component | Responsibility | Built on |
| --- | --- | --- |
| Discord adapter | Receives events, posts and edits messages, renders buttons, uploads attachments | discord.js v14 behind `ChatAdapter` |
| Router | Authorises the sender, maps channel, thread or DM to a conversation, picks the profile, applies session boundaries | Our code, `admit()` inside one commit |
| Harness core | Conversations, runs, tool tasks, compaction, usage, crash recovery | `@earendil-works/pi-durable` |
| Profile service | Loads and validates profile YAML, turns a profile into a conversation’s agent (`configure()`: model, tools, extensions, instructions) | pi-schema validation |
| Policy and approvals | Per-profile allow, approve or deny for every tool; approval gates park on a signal | `beforeTool` hook, `defineSignal` |
| Scheduler | One durable task per cron job: sleep until the next fire, run, deliver, repeat | `defineTask`, `sleepUntil` |
| Delegation | `delegate` tool: child conversations owned by the calling task, foreground or background | Task-owned conversations, `SubmissionSettled` |
| Memory | Core memory section, `memory` and `session_search` tools, FTS5 index, boundary extraction | Session-scoped docs, `afterRun` hook, SQLite FTS5 |
| Skills | Skill index section, `skill_view` and `skill_manage` tools, `/skill` command | Agent Skills format |
| Tasks | Task contracts on the pi-tasks model: event entries, snapshot, `task_*` tools, completion gates | Custom entries, conversation doc, ported pi-tasks reducer |
| Sandbox env | Builds the `ExecutionEnv` for every tool call: the local Landlock sandbox or the profile's runner | pi-env `LocalExecutionEnv` with a Landlock launcher; `RemoteExecutionEnv` for runners |
| Web tools | `web_search` and `web_fetch` with the SSRF guard and host policy | Search backend adapter, readability extraction |
| MCP bridge | Connects configured MCP servers, registers their tools as deferred | pi-mcp, `tool_search` |
| Ops | Health endpoint, metrics, structured logs, admin CLI | pi-telemetry |

### How durable state is laid out

- **Conversations**: one per chat route (DM, thread, or user in a shared channel), one per cron fire, one per subagent. Each stores its profile binding in a `tern.binding` conversation document (`{ profile, unattended?: { allowApprovals } }`), written in the commit that records its route; the tool policy gate reads it.
- **Session documents**: `tern.cron` (job registry), `tern.tasks` (index of open tasks across conversations), `tern.memory` (core memory per profile and user), `tern.spend` and `tern.spend.day` (spend for budgets and its daily history, see Budgets), `tern.routes` (chat route to conversation index: `{ conversation, profile, lastAt?, chosen?: { profile, base }, status? }` per route, `chosen` being a `/profile` choice and the configured profile it replaced, `status` the id of the status message while a run works).
- **Tasks**: `tern.cron-job` (one long-lived task per job), `tern.deliver` (retrying outbound delivery), `tern.extract-memory` (boundary extraction), `tern.task-worker` (subagent runs on handed-off task steps), plus pi durable’s built-in generation, tool and compaction tasks.
- **Signals**: `tern.approval` (button press or CLI answer: `{ allow, by }`, keyed by a SHA-256 digest of the tool name and exact arguments; no answer by `approvals.chatExpiryMinutes` blocks the call). Stop from chat needs no signal: every chat adapter runs in the agent process, so `/stop` calls the conversation's `abort()`.
- **One owner**: the agent opens `<dataDir>/tern.db` only after taking an exclusive SQLite lock on `<dataDir>/tern.lock`. A second process on the same data directory exits with an error; the kernel drops the lock when its owner dies, so a crash never leaves it stale. `tern usage` and `tern config check` read the store beside the owner through a read-only Harness (pi durable's `readOnly`), which recovers nothing, runs no tasks and rejects every write; they never take the lock and never create the store.
- **Shutdown**: SIGTERM or SIGINT turns `/readyz` to 503, stores pending commits and releases the lock before exit 0. A second signal exits at once (130); a durable store failure exits 1. Work left unfinished resumes on the next start.
- **Side tables**: the FTS5 transcript index and the audit log live in the same SQLite file under a `k_` prefix, written by an `observeCommits()` follower so they never block a commit.

### Message flow

1. Discord delivers a message; the adapter drops it unless the sender, guild and channel pass the allowlist.
2. The router finds or creates the conversation for the route and, in one commit, admits the input (`whenBusy: "follow-up"`) and records the route, with its profile binding and the time of the message. A new conversation is created just before that commit, since pi durable cannot create one inside a commit; a crash between them leaves only an unused, empty conversation.
3. The generation task builds the prompt from sections (persona, core memory snapshot, skill index, task summary) and calls the profile’s model through pi-ai.
4. Tool calls run as durable tool tasks. The policy hook allows, denies or parks the call for approval. Allowed calls execute in the profile’s sandbox: a Landlock-confined child process, or a runner through pi-env.
5. A watch on the conversation edits the Discord status message as tools run; the final answer is posted by a `tern.deliver` task that retries until Discord accepts it. An `afterRun` hook creates the task, which pi durable does once per run, and the run stays open until it ends, so later messages queue behind it. Failed sends retry after 2 s, doubling to at most 5 minutes; a permanent refusal (a 4xx such as Missing Permissions) is logged and given up. Each part carries a nonce derived from the task, sent with Discord’s `enforce_nonce`, so a rerun after a crash within Discord’s window of a few minutes returns the message already posted.
6. An `afterRun` hook indexes the run and, at a session boundary, starts memory extraction.

### Cron flow

1. `cron_manage create` writes the job to `tern.cron` and creates its `tern.cron-job` task in the same commit.
2. The task computes the next fire time in the job’s time zone and sleeps until then; no process is held.
3. On wake it creates a fresh conversation bound to the job’s profile, submits the prompt with `requestId = cron:<job>:<fireTime>` (so a restart can never fire twice), and parks on `SubmissionSettled`.
4. When the run settles it hands the answer to `tern.deliver`, records the run in the job’s history, and sleeps until the next fire.

## Security model

The model’s output is treated as untrusted, because anything it reads (a web page, a file, a Discord message) can steer it. Safety therefore comes from boundaries the model cannot talk its way past: who can reach the agent, what each profile may call, where code runs, what the network allows, and which secrets exist where. Prompts and personas are guidance, never a control.

### Principles

1. **Deny by default.** A profile gets no tool, network destination or credential it does not list.
2. **Isolate execution.** All commands and file edits run confined: Landlock child processes by default, runner containers optionally. The agent container has no container socket and no host mounts beyond its data and workspace volumes.
3. **Secrets stay home.** Provider keys and the Discord token live only in the agent process, loaded from environment variables or secret files. They never enter a prompt, a tool result, a log, an error, `tern config check` output, a Discord message or the sandbox.
4. **Humans approve risk.** Risky calls park on a durable approval that only listed approvers can answer, and that expires.
5. **Everything is recorded.** Each tool call, approval, memory write and outbound message lands in an append-only audit log.
6. **Fail closed.** A missing policy, an unreachable sandbox, or an approval timeout blocks the action.

### Threats and controls

| Threat | Example | Controls |
| --- | --- | --- |
| Unauthorised user | A stranger DMs the bot or joins the server | Discord user, guild and channel allowlists, checked before anything else and logged without content; optional DM pairing codes; a per-user rate limit of 15 messages a minute, owners included (fixed in v1, configurable later) |
| Prompt injection | A fetched page says “run this command” | Tool results tagged as untrusted data; tool policy and approvals still apply; no tool can widen its own permissions |
| Destructive command | `rm -rf` or a force push | Sandbox boundary; always-on blocklist; approval for patterns marked risky; workspace snapshots before bulk edits (should) |
| Secret exfiltration | Model tries to post an API key or send it to a URL | Secrets unreadable from the sandbox and absent from the prompt; outbound redaction of credential patterns on every Discord message and report; runners can add a host-level egress allowlist. Every chat message, edit, approval question and attachment passes one redactor, which masks the exact values of Tern’s loaded secrets (8 characters or longer) and provider keys, Discord and GitHub tokens, private key blocks and `Authorization` header values, as `[redacted <kind>]`. Answers are redacted whole before they are split, and attachments that are not UTF-8 text are refused |
| SSRF | `web_fetch` to `169.254.169.254` or the LAN | The web\_fetch guard blocks private, loopback, link-local and metadata ranges unless a profile allowlists a host; for tool processes only a runner with no network or a proxy stops it |
| Memory poisoning | Injected text saved as a “fact” that steers future sessions | Memory and skill writes scanned for injection patterns and invisible Unicode; optional approval for writes; user can list and delete |
| Malicious skill or MCP server | A third-party skill runs a hidden script | Only bundled and user directories load; new skills are quarantined until approved; MCP servers run in the sandbox with an empty environment |
| Runaway cost or loops | Recursive subagents, a cron job that retriggers itself | Depth and concurrency caps; no cron creation from cron runs; per-profile daily token and cost budgets; durable `restartLimit` and `maxTurns` |
| Container escape | Exploit from inside the sandbox | Rootless Podman, user namespaces, all capabilities dropped, `no-new-privileges`, seccomp default profile, read-only root, Landlock on every tool process; gVisor runners for more |
| Supply chain | Compromised npm package or base image | Lockfile with `npm ci --ignore-scripts`, Renovate with review, SBOM, image scanning, signed images, actions pinned by SHA |

### Approval policy

- Each tool in a profile is `allow`, `approve` or `deny`; `approve` can also apply only to argument patterns (for example `bash` commands matching `git push|curl .*\| *sh`).
- An approval is keyed by a digest of the exact arguments, so an approved call cannot be swapped for another.
- Approvers are a list of Discord user IDs; others pressing the button are ignored and logged.
- Default expiry is 1 hour in chat and 0 in unattended runs (cron, background subagents), where `approve` means deny unless the job opts in.

### Credential handling

- Secrets come from an environment variable holding the value, or from a file named by a `_FILE` environment variable or a `*File` config key (Podman or Docker secrets mount there). A secret value written inline in a config file is rejected. See Environment variables and secrets.
- Tool processes never inherit the agent’s environment (SBX-3), so a secret held in an environment variable is as far from the sandbox as one held in a file.
- A profile that needs a credential for a task (for example a scoped GitHub token) names it; it is injected into that one sandbox command’s environment and redacted from its output.
- File secrets are read on use, so rotating a secret file needs no restart. A secret given as an environment variable changes only on restart.

## Memory design

Memory costs a fixed 1,300 tokens or less per request and everything else is recalled on demand. We keep Hermes’s best idea, small curated stores that force consolidation, and add profile scoping and automatic session boundaries so the learning loop actually runs.

### Tiers

| Tier | Holds | Scope | Budget in prompt | How it is read |
| --- | --- | --- | --- | --- |
| Core: agent notes | Environment facts, conventions, lessons learned | Per profile | 2,200 chars (about 800 tokens) | Always in the prompt, as a section |
| Core: user profile | Name, preferences, communication style | Per Discord user; shared across profiles by default | 1,375 chars (about 500 tokens) | Always in the prompt, as a section |
| Recall | Every past message, tool result and report | Per profile, filtered to the asking user | 0 | `session_search` tool (FTS5), returns real messages |
| Procedural | How-to knowledge | Per profile | About 50 tokens per skill (name and description) | Skill index in prompt; body by `skill_view` |
| Shared notes (should) | Household or team facts all profiles may use | Global, write needs approval | Counts toward agent notes | Section, if enabled |

All limits are configurable per profile; the numbers above are defaults.

### Keeping the prompt cache warm

- The core memory section renders from a snapshot taken when a conversation starts or resets, stored in the conversation. Writes during a run update the store at once but the snapshot only refreshes at the next boundary, so the prompt prefix stays stable (pi durable sends a system update only when a section’s text changes).
- Tool results always show the live store, so the agent sees its own writes.

### Session boundaries

A chat conversation resets to a short handoff note when any of these happens: the user runs `/new`, the conversation is idle for 6 hours (configurable), or its context passes 60% of the model’s window after compaction. The idle and context checks run when the next message arrives, which then opens a new conversation with a one-line notice such as “Started a new conversation (idle for 6 hours).” The context check counts the newest request after a compaction, so a conversation that has never compacted is left to compaction. Until memory extraction lands (MEM-6) the new conversation starts without a handoff. At each boundary:

1. A `tern.extract-memory` task reviews the closing segment with the profile’s side model, capped at a token budget, and proposes adds or patches.
2. Proposals pass the safety scan, then apply directly or wait in `/memory pending`, per the profile’s `memory.approval` setting.
3. The conversation resets with a one-paragraph handoff, and the fresh snapshot loads.

### Write rules

- One `memory` tool with `add`, `patch` and `remove`, targeting `notes` or `user`. A write that would exceed the limit fails with the current entries, so the agent merges or drops entries in the same batch.
- Exact duplicates are ignored; entries matching injection, credential or invisible-Unicode patterns are refused.
- Subagents and cron runs cannot write memory directly; they may only propose, which goes through the same approval path.
- Users can run `/memory show`, `/memory forget <text>`, `/memory pending` and `/memory approve|reject` from Discord.

### Why not a vector database in v1

Full-text search over transcripts answers most “what did we say about X” questions with no model call and no extra service. Embeddings (for example sqlite-vec in the same file) are a should-have once real usage shows FTS5 missing recalls.

## Packaging, repository and CI/CD

Tern lives in one GitHub repository, github.com/mille535/tern (MIT licence), ships as an npm-installable Node 22 app and one OCI image on GHCR, plus an optional runner image built from the same Containerfile, and every change lands through a reviewed pull request with green CI.

### Repository layout

```text
tern/
├── src/
│   ├── core/          # harness bootstrap, config, profiles, policy
│   ├── chat/          # ChatAdapter interface, discord/, cli/
│   ├── extensions/    # cron, delegate, memory, skills, tasks, web, mcp, approvals
│   └── sandbox/       # local Landlock launcher, runner (pi-env), ssh host
├── skills/            # bundled skills (deep-research, report-writer, ...)
├── config/
│   ├── tern.example.yaml  # annotated main config (tern.yaml itself is gitignored)
│   └── profiles/      # example profiles (assistant, researcher, ops)
├── Containerfile      # targets: tern (default), tern-runner (optional)
├── deploy/
│   ├── compose.yaml   # Podman Compose or Docker Compose
│   └── quadlet/       # rootless Podman systemd units
├── test/
│   ├── unit/          # mirrors src/, pure logic
│   ├── extension/     # extensions in a real Harness with the faux model
│   ├── scheduler/     # cron fires and catch-up on a fake clock
│   ├── contract/      # env conformance and the shared chat adapter suite
│   ├── durability/    # kill-and-reopen scenarios
│   ├── sandbox/       # Landlock and runner isolation checks
│   ├── e2e/           # scripted Discord conversations
│   └── live/          # real providers; nightly and before release only
└── .github/           # workflows, CODEOWNERS, PR template, Renovate config
```

### Development workflow

- `main` is protected: changes only through pull requests, linear history (squash merge), required status checks, at least one approving review, no force pushes.
- Commits and PR titles follow Conventional Commits; release-please turns them into versions and a changelog.
- Every PR references requirement IDs from this spec (for example `Implements CRON-4`).
- Review is by Kirk plus an automated AI review on each PR; the AI review comments but cannot approve.
- Issues use templates for bug, feature (with requirement ID) and security; security reports go through GitHub private vulnerability reporting, described in `SECURITY.md`.

### Testing strategy

Tests grow with the code: a PR that changes behaviour adds or updates tests in the same PR, and CI blocks a merge that fails tests or lowers coverage. Everything except the live-model suite runs offline with no API keys.

| Layer | What it covers | Tools | When |
| --- | --- | --- | --- |
| Unit | Pure logic: config and profile validation, policy decisions, cron next-fire maths and time zones, memory limits and scanners, the task reducer and completion gates, redaction, the SSRF guard, Discord message splitting | Vitest, table-driven cases | Every PR, under a minute |
| Extension | Each extension inside a real Harness on memory storage with pi-ai’s faux model: tool calls, hooks, approvals, subagents | Vitest, faux provider | Every PR |
| Scheduler | Cron fires, catch-up, jitter and daylight-saving changes on a fake clock (the Harness `now` and `setTimer` options), so days of schedule run in milliseconds | Vitest | Every PR |
| Durability | Kill and reopen mid-run, mid-tool, mid-cron, mid-approval and mid-delegation; assert resume or a recorded end | Vitest, SQLite storage, child processes | Every PR |
| Contract | Our execution environments pass pi durable’s `registerEnvConformance`; chat adapters pass a shared adapter suite | pi durable testing helpers | Every PR |
| Sandbox | The Landlock launcher denies reads of `/data`, `/config` and secrets, writes outside the workspace, and ptrace of the agent; runner round trip | Rootless Podman on the CI runner | Every PR |
| End to end | Scripted Discord conversations against a fake gateway and the faux model | Vitest | Every PR |
| Live model | A short smoke suite against OpenRouter (a key with a credit limit) and a local model, with a spend cap | Vitest, tagged `live` | Nightly and before release, never on fork PRs |

- **Coverage.** Measured with `@vitest/coverage-v8`. The gate starts at 70% of lines for `src/` and rises each milestone; policy, redaction, the SSRF guard and memory scanning stay at 90% or more.
- **Regressions.** Every bug fix lands with a test that fails before the fix.
- **Durability scenarios.** One file in `test/durability/scenarios/` is one scenario: its `setup` (extensions, faux answers), the checkpoint it is killed at, the work the child starts, and what `verify` asserts after reopening the same SQLite file on a fake clock. The child is killed with SIGKILL when it reaches the checkpoint; markers written outside the database count side effects such as tool runs. Adding a scenario needs no harness change.
- **Fixtures.** Recorded model turns replay through the faux provider, so tests are deterministic and free.
- **Mutation testing (should).** Stryker on the security modules before v1.0, to prove the tests catch broken checks.

### CI pipeline (GitHub Actions)

| Stage | Runs on | What it checks |
| --- | --- | --- |
| Lint and format | Every PR | Biome, `tsc --noEmit` |
| Unit tests | Every PR | Vitest with pi-ai’s faux provider; no network, no keys |
| Durability tests | Every PR | Kill the process mid-run, mid-tool, mid-cron and mid-approval, reopen, assert resume or a recorded end |
| Sandbox integration | Every PR | Rootless Podman on the CI runner: build the image, run tools through the Landlock launcher and through a runner, assert isolation (no reads of state or secrets, no host paths) |
| Security scans | Every PR and weekly | CodeQL, dependency review, gitleaks, Trivy on the images, OpenSSF Scorecard |
| Image build | Every PR (no push) | Multi-arch `linux/amd64` and `linux/arm64` with Buildx |
| Release | Merge of a release-please PR | Tag, GitHub release, npm publish (optional), push images to GHCR, SBOM (Syft), cosign keyless signature, SLSA provenance attestation |

The stages above run in `.github/workflows/ci.yml` (jobs `lint`, `typecheck`, `test`, `durability`, `sandbox`) and `security.yml` (`CodeQL`, `dependency-review`, `gitleaks`, `scorecard`) on GitHub-hosted Ubuntu runners. Their kernels have Landlock ABI 8, so the sandbox job covers the below-ABI-10 path; changes to the sandbox also paste a `test:sandbox` run from an ABI 10+ host. Scorecard runs on pushes to `main` and weekly, since it does not support pull requests. `live.yml` runs the live model suite nightly and by hand, never on pull requests: job `openrouter` uses the `OPENROUTER_API_KEY` repository secret, and job `local` starts a pinned llama.cpp server image with a pinned 1.5B-parameter model (checked by SHA-256), which is the smallest that calls tools reliably.

`release.yml` runs on every push to `main`. release-please keeps a release PR with the next version and changelog (pre-1.0, a breaking change bumps the minor version). That PR is opened with `GITHUB_TOKEN`, which starts no other workflows, so Kirk closes and reopens it before merging to run the required checks. Merging it creates the tag and GitHub release; the `image` job then pushes `ghcr.io/mille535/tern:<version>` and `:<major>.<minor>` for both architectures, signs the digest with cosign keyless, attests SLSA build provenance and an SPDX SBOM from Syft with `actions/attest`, and attaches the SBOM to the release. Verify a release with `cosign verify ghcr.io/mille535/tern@<digest> --certificate-identity-regexp '^https://github.com/mille535/tern/' --certificate-oidc-issuer https://token.actions.githubusercontent.com` and `gh attestation verify oci://ghcr.io/mille535/tern@<digest> --repo mille535/tern`.

Workflow hygiene: actions pinned to commit SHAs, `permissions:` set per job to the minimum, no secrets exposed to PRs from forks, Renovate grouping weekly updates with pi packages pinned exactly and reviewed by hand because pi durable is experimental.

### Images

- **Tern** (`ghcr.io/mille535/tern`): `node:22-bookworm-slim` plus the tool runtime (`bash`, `git`, `curl`, `ripgrep`, `python3`, `jq`), `openssh-client` for runners, and the Landlock launcher verified by SHA-256. Runs as UID 10001 with a read-only root and two volumes: `/data` for state and `/workspaces` for tool files. Config is read from `/config/tern.yaml`; `HOME` is `/tmp`, a tmpfs. The JavaScript is built once on the build machine (no native modules), so only the runtime layer is per architecture. Health: `curl` against `127.0.0.1:8090/healthz`, in the image and in the compose and Quadlet files.
- **Tern runner** (`ghcr.io/mille535/tern-runner`, optional): a second target of the same Containerfile with the tool runtime, the pi-env daemon and an SSH server that accepts only the agent’s key and runs only the daemon. No Node and no agent code.
- **Egress proxy** (optional): any allowlisting HTTP proxy, such as tinyproxy or Squid, in front of runners that need host-level egress control. Not built by this repository.

### Running it

**OCI (default).** One compose file works with `podman compose` and `docker compose`; Quadlet units run the same stack as rootless systemd services under Podman.

```yaml
services:
  tern:
    image: ghcr.io/mille535/tern:1
    read_only: true
    cap_drop: [ALL]
    security_opt: [no-new-privileges:true]
    pids_limit: 512
    mem_limit: 2g
    tmpfs: ["/tmp:size=512m,nosuid"]
    volumes:
      - tern-data:/data:Z
      - tern-workspaces:/workspaces:Z
      - ./config:/config:ro,Z
      - ./secrets:/run/secrets:ro,Z   # discord_token, model keys, as *File paths
    networks: [default, runners]
    restart: unless-stopped

  # Optional: start with --profile runner, then point a profile at it
  runner:
    profiles: [runner]
    image: ghcr.io/mille535/tern-runner:1
    read_only: true
    cap_drop: [ALL]
    security_opt: [no-new-privileges:true]
    pids_limit: 256
    mem_limit: 2g
    volumes: ["runner-workspaces:/workspaces:Z"]
    secrets: [runner_authorized_key]
    networks: [runners]   # internal only: no internet unless you add a proxy

networks:
  runners: { internal: true }
```

Secrets are a read-only directory mounted at `/run/secrets` rather than compose `secrets:`: rootless Podman cannot mount a single secret file there on a read-only root. The Quadlet unit uses Podman secrets (`Secret=`), which can. By default only the `tern` service runs. Tool processes share the agent’s network, so outbound control for tools comes from Landlock port rules and approvals; a runner on the internal network, optionally behind a proxy, adds host-level control. A local model server on the LAN needs no extra setup.

**Native.** `npm install -g @mille535/tern` (or a release tarball) plus a systemd user unit. Tools run under the same Landlock launcher on the host. A runner can be a Podman container the agent reaches with `podman exec -i`, or a remote host over SSH. Running tools without confinement needs `sandbox.mode: unconfined` and logs a warning on every start.

### Configuration

- `config/tern.yaml`: providers, Discord allowlists, sandbox, proxy, budgets, defaults.
- `config/profiles/*.yaml`: one file per profile.
- Secrets only from `*_FILE` paths or environment variables, never from these files.
- `tern config check` validates everything and prints the resolved policy per profile, and lists models marked free that reported a cost.
- `tern usage [--profile <name> | --conversation <id>] [--since <YYYY-MM-DD>]` prints spend per day and profile, a profile's tokens and cost per model and day (failed attempts included), or one conversation's `pi.usage`; `--since` defaults to 7 days ago. It shows names and numbers only, never message content, and works while Tern runs.

## Configuration

Tern reads one main file, `config/tern.yaml`, and one file per profile in `config/profiles/`. Both are validated at start-up and by `tern config check`; an unknown key, a missing required key or a secret written inline is an error, and every problem is reported at once. Each profile’s `name` must match its file name (`assistant.yaml` holds `name: assistant`), and relative paths resolve against the main file’s directory. Full annotated examples ship in the repository as `config/tern.example.yaml`, `config/profiles/assistant.yaml` and `config/profiles/researcher.yaml`.

Profiles shipped in the repository use the model references `default` and `default-side`, which resolve to `defaults.model` and `defaults.sideModel`, so one profile set works with OpenRouter or a local server. The example main file uses OpenRouter’s Auto Router (`openrouter/openrouter/auto`; the provider name comes first, and the model ID can itself contain a slash). Operators who want steady prompt caching pin a fixed model instead. A local server is one commented block away.

### Main file sections

| Section | Holds | Notes |
| --- | --- | --- |
| `instance` | Name, default time zone, data, workspace and profile directories, health port | `/healthz` and `/readyz` listen on 127.0.0.1 only |
| `discord` | Token file, owner IDs, allowed user IDs, DM and channel-to-profile bindings, session rules | IDs are numeric strings; owners are the only approvers |
| `providers` | Named providers: type, base URL, key file, model list with context window, output limit and (for `openai-compatible`) cost | Model references are `<provider>/<model id>`; see Providers below |
| `defaults` | Default profile, model and side model |  |
| `sandbox` | Mode (`local`, `runner`, `unconfined`), launcher, resource limits, allowed TCP and UDP ports, runner list | `unconfined` logs a warning on every start |
| `web` | Search backend and its settings; fetch limits, private-range blocking, host allowlist |  |
| `approvals` | Chat expiry, behaviour in unattended runs | Unattended default is deny |
| `budgets` | Global daily cap for paid providers | Per-profile caps live in profiles |
| `mcp` | MCP servers and their transport | stdio servers run in the sandbox |
| `logging` | Level, message-content logging (off by default), OpenTelemetry |  |

#### Providers

- **Types.** `openrouter`, `anthropic`, `openai` and `google` use pi-ai's model catalogs; a `models` list narrows the catalog and overrides each model's context window and output limit, and `baseUrl` overrides the endpoint. `openai-compatible` needs `baseUrl` and a `models` list, and reaches any server that speaks the OpenAI chat completions API.
- **References.** Every model reference (defaults, each profile's primary, side and fallbacks) must name a model in its provider's catalog or list; one that does not is a start-up error, reported where it first appears. A fallback chain may mix providers.
- **Keys.** Keys come only from Tern's secret sources (Environment variables and secrets) and are read on every request, so a rotated key file takes effect without a restart. pi-ai's own key variables (`OPENAI_API_KEY`, `ANTHROPIC_OAUTH_TOKEN` and so on), its credential store and every provider's OAuth login are never used, and a key that is a Claude OAuth token (`sk-ant-oat…`) is refused on every request, since pi-ai would send it as Claude Code (MODEL-6). A keyless `openai-compatible` server (`apiKeyFile: null`) is sent the fixed placeholder key `no-key`, because pi-ai sends no request without one.
- **Cost.** Catalog providers price their models (OpenRouter reports the cost of each request). An `openai-compatible` model takes an optional `cost: { input, output, cacheRead?, cacheWrite? }` in USD per million tokens; cached tokens cost nothing unless priced. One without it counts as free, so daily budgets cannot limit it: `tern config check` and every start warn about it, and `cost: { input: 0, output: 0 }` marks a free or local model and silences the warning. A catalog provider's listed model takes only `cost: { input: 0, output: 0 }`, which marks it free (for example an OpenRouter `:free` model); any other cost there is a configuration error, since the provider prices its own models. A catalog's own zero price is not trusted, because routers such as `openrouter/auto` are listed at zero and bill the model they pick.
- **Compaction.** Tern derives compaction thresholds from each referenced model's context window (MODEL-3): reserve an eighth of the window and keep a quarter, up to pi durable's defaults (16,384 reserved, 20,000 recent, 32,768 background tokens), which apply unchanged from a 131,072-token window up.
- **Fallback (MODEL-2).** Each profile runs on its own chain model, `tern/<profile>`: its primary, then each fallback in order, which may be on any providers. A request moves to the next model only when one fails before streaming any output (a provider error, rate limit, unreachable server or bad key); an abort, a context overflow (answered by compaction) or a failure after output stays with that model for pi durable to retry. The next request starts at the primary again. The transcript and `pi.usage` record the model that answered. The chain's context window and output limit are its members' smallest, so compaction suits any of them. `tern` is reserved and cannot name a provider.
- **Budgets (MODEL-4).** The `tern.spend` session document (v2) holds today's spend per profile and in total, in USD, with the day taken in `instance.timezone`, the free models that reported a cost, and the index of day documents. Each day also has a `tern.spend.day` document, keyed `YYYY-MM-DD`, with every attempt's requests, failed attempts, input, output and cache tokens and cost per profile and model; day documents are retired after 400 days. Every attempt is recorded in its own commit before pi durable commits the response, so a crash can only overcount. Before each model, a paid one is skipped once the profile's `budget.dailyUsd` or the global `budgets.dailyUsdGlobal` is reached. The check runs before each request, so a budget can be overshot: the request that crosses it still completes, and so can a request already running in another conversation. A model is free when it is `openai-compatible` with a zero cost (a local server, or a free hosted API such as a free tier), or a catalog model the config marks free; free models still run, and a free service's own rate limits and quotas arrive as errors that move the chain on. A model marked free that reports a cost is treated as paid from then on, across restarts (it is stored in `tern.spend`), with a logged warning. With nothing left the run ends `unanswered` with "Daily budget reached, out of budget until tomorrow: …", which is not retried. `/usage` shows today's and the last 7 days' spend.

### Profile file

```yaml
name: assistant
description: General helper for questions, quick research, files and scheduled jobs
persona: |
  You are Tern, a personal assistant. Be direct and concise.
model:
  primary: default
  fallbacks: []
  side: default-side
  thinking: medium
tools:                      # allow | approve | deny; unlisted tools are denied
  read: allow
  write: allow
  bash:
    default: allow
    approve: ['git\s+push', 'curl[^|]*\|\s*(ba)?sh', '\brm\s+-[a-z]*r']
    deny: ['\bsudo\b']
  web_search: allow
  web_fetch: allow
  memory: allow
  delegate: allow
  cron_manage: approve
  task_*: allow
skills: [deep-research, report-writer]
memory: { notesChars: 2200, userChars: 1375, shareUserProfile: true, approval: direct }
delegation: { maxDepth: 1, maxConcurrent: 4, allowedProfiles: [researcher] }
sandbox: { tier: local, workspace: assistant }
budget: { dailyUsd: 5, maxTurnsPerRun: 50 }
```

### Tool policy rules

- A tool’s value is `allow`, `approve` or `deny`, or an object with a `default` plus `approve` and `deny` lists of regular expressions matched against the call’s arguments (for `bash`, the command line).
- Order of evaluation: `deny` patterns, then `approve` patterns, then `default`. Unlisted tools are denied.
- A trailing `*` matches a tool family (`task_*`).
- In unattended runs (cron, background subagents), `approve` resolves to deny unless the cron job sets `allowApprovals: true`.
- Subagents get the intersection of their own profile’s policy and the caller’s, so delegation can never widen access.
- **Enforcement.** A `beforeTool` gate installed in every Tern process decides each call from the policy of the profile in its conversation's `tern.binding`. A conversation with no binding, or bound to a profile without a policy, has every call refused. A denied or unlisted tool is answered the same way, naming only the tool and profile ("Tool `bash` is not allowed for profile `assistant`."), so the model learns neither the patterns nor which tools exist. The log records the tool, profile and matching rule (`bash deny[0]`, `read default`, `unlisted`), never the arguments. A call parked for approval is decided again whenever it wakes, so a policy tightened before a restart also blocks calls already waiting.

### Environment variables and secrets

Every scalar setting can also come from the environment. Precedence, highest first: environment variables, then `config/tern.yaml` and the profile files, then built-in defaults.

- **Settings.** A scalar setting (string, number or boolean) maps to `TERN_<SECTION>__<KEY>`: `__` between levels, camelCase keys written in UPPER_SNAKE case, and `-` written as `_` (`logging.level` is `TERN_LOGGING__LEVEL`, `web.fetch.maxBytes` is `TERN_WEB__FETCH__MAX_BYTES`). Values are validated with the same schema as the file, so a bad value fails start-up like a bad file entry.
- **Lists and maps.** Lists and maps (for example `discord.ownerIds`, channel bindings, `providers`, `sandbox.runners`) are set only in `tern.yaml` in v1. An environment variable that names one, or any part inside one, is a start-up error.
- **Secrets.** Each secret has a flat name. Set the value directly, or set the `_FILE` form to a path holding it; a `*File` key in `tern.yaml` does the same.

| Secret | Value variable | File variable | Config key |
| --- | --- | --- | --- |
| Discord bot token | `TERN_DISCORD_TOKEN` | `TERN_DISCORD_TOKEN_FILE` | `discord.tokenFile` |
| Provider API key | `TERN_<PROVIDER>_API_KEY` (for example `TERN_OPENROUTER_API_KEY`) | `TERN_<PROVIDER>_API_KEY_FILE` | `providers.<name>.apiKeyFile` |
| Search backend API key | `TERN_<BACKEND>_API_KEY` (for example `TERN_BRAVE_API_KEY`) | `TERN_<BACKEND>_API_KEY_FILE` | `web.search.<backend>.apiKeyFile` |
| Runner SSH key | `TERN_RUNNER_<NAME>_SSH_KEY` | `TERN_RUNNER_<NAME>_SSH_KEY_FILE` | `sandbox.runners[].ssh.keyFile` |

`<PROVIDER>`, `<BACKEND>` and `<NAME>` are the configured name in upper case, with `-` written as `_`.

- **Conflicts.** Setting both a secret’s value variable and its `_FILE` variable is a start-up error. So is a configuration in which two secrets get the same flat name (for example a provider and a search backend both named `brave`); the error names both config keys. An environment variable overrides a `*File` key in `tern.yaml`.
- **Unknown variables.** A `TERN_` variable that is neither a setting nor the name of a configured secret is a start-up error, like an unknown key in a file.
- **Inline secrets.** A secret value written in `tern.yaml` or a profile file is rejected.
- **Never shown.** Secret values never appear in prompts, tool results, logs, errors, `tern config check` output or Discord messages. `tern config check` reports only where each secret came from (variable or file path).
- **Never inherited.** Tool processes start with an allowlisted environment (SBX-3), and tests prove a confined tool sees no secret variable and cannot read the agent’s `/proc/<pid>/environ`.

## Roadmap

The MVP (v0.1) ships after M2: a Discord agent with profiles, approvals and sandboxed tools whose runs survive restarts. Memory and skills come next because they need real usage to tune; cron, subagents and the task board build on all of it.

```mermaid
flowchart LR
  M0[M0 Foundation<br/>repo, CI, release<br/>Harness on SQLite, config<br/>CLI chat, providers<br/>crash-resume tests] --> M1[M1 Discord and profiles<br/>adapter and routing<br/>profiles and tool policy<br/>allowlists, approvals<br/>usage and budgets]
  M1 --> M2[M2 Sandbox and tools<br/>Landlock tool sandbox<br/>file and shell tools<br/>web_search, web_fetch<br/>Compose and Quadlet]
  M2 --> G1{{Gate v0.1 MVP:<br/>sandboxed Discord agent<br/>that survives restarts}}
  G1 --> M3[M3 Memory and skills<br/>core memory, memory tool<br/>session_search FTS5<br/>boundaries, extraction<br/>skill loader]
  M3 --> M4[M4 Cron and subagents<br/>durable cron, delivery<br/>delegate tool<br/>researcher, reports]
  M4 --> M5[M5 Tasks and hardening<br/>task contracts, pi-tasks model<br/>optional runners<br/>MCP via tool_search<br/>security review, signing]
  M5 --> G2{{Gate v1.0: every must-have met,<br/>security review passed}}
```
*Six milestones; the MVP gate falls once the sandbox lands.*

Each milestone ends with a tagged 0.x release (a minor version bump, published as a normal GitHub release; versions below 1.0 already mark Tern as pre-stable) and passing durability tests. Work inside a milestone is tracked as GitHub issues labelled with requirement IDs.

## Open questions

These decisions change scope or design; each has a proposed default that the spec assumes until Kirk decides.

- [ ] **Host.** Must Tern run on an always-on host? On a host that is sometimes off, cron fires missed while it is down run once at start-up, inside the catch-up window; an always-on host keeps schedules exact. (Default: any single Linux host with Landlock; missed fires catch up at start-up.)
- [ ] **Launcher.** Use landrun (existing, maintained, packaged in Debian) or write our own small launcher to avoid a Go dependency chain? (Default: landrun, pinned and verified; the M0 spike confirms it works in rootless Podman on Fedora with SELinux.)
- [ ] **Users.** Anyone besides Kirk? (Default: Kirk only, as owner and sole approver.)
- [ ] **Task scope.** pi-tasks is single-agent. Keep TASK-6 (handing steps to subagents) in v1, or defer it? (Default: defer to after v1.0.)
- [ ] **Web search backend.** Self-hosted SearXNG (free, private) or a paid API such as Brave, Tavily or Exa (better results)? (Default: SearXNG, with Brave as an optional second backend.)
- [ ] **Budgets.** Daily spend cap for any paid provider, per profile and globally? (Default: $5 per profile per day, hard stop with a Discord notice; local models are uncapped.)
- [ ] **Coverage gate.** Start at 70% and raise per milestone, with 90% on security modules? (Default: yes.)
- [ ] **Experimental dependency.** Pi durable is marked experimental and breaks APIs between minor versions. Accept pinning exact versions and upgrading by hand? (Default: yes, behind our own wrapper interfaces.)
- [ ] **Automated PR review.** Which AI reviewer, if any (for example Claude Code’s GitHub Action)? (Default: one AI reviewer that comments only.)
