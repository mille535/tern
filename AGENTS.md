# AGENTS.md — working on Tern

Read this file before every task. **Working code only. Finish the job. Plausibility is not correctness.**

Tern is a lean, security-first personal AI agent built on pi durable. It lives in
Discord, runs scheduled jobs, researches and reports, delegates to subagents, and
learns through bounded memory, skills and pi-tasks-style task contracts.

**The spec is the source of truth:** `docs/spec.md`. Every requirement has an ID
(`CHAT-3`, `SBX-4`, `TASK-2`, ...). Issues and PRs reference those IDs.

---

## 0. Non-negotiables

These override everything else in this file when in conflict.

1. **Never fabricate.** Not file paths, commit hashes, API names, pi durable functions,
   test results or command output. If you don't know, read the file, run the command,
   or say so.
2. **Never weaken security or tests to get green.** No softened policy checks, skipped
   tests, loosened sandbox rules or edited CI to pass. Fix the cause or stop and ask.
3. **Stop when confused.** If a task or the spec has two plausible readings, ask
   (see section 6). Do not pick one silently.
4. **Disagree when you disagree.** If an issue, the spec or Kirk's request looks wrong,
   say so with the reason before doing the work.
5. **Touch only what you must.** Every changed line traces to the issue you are working
   on. No drive-by refactors, reformatting or "while I was in there" cleanups.

---

## 1. Before writing code

- Read the issue, the spec sections and requirement IDs it cites, and the files you will
  touch plus the files that call them.
- Post your plan as a comment on the issue (or the top of the PR description): a numbered
  list of steps, each with how you will verify it. Trivial changes need one sentence.
- Match existing patterns in the codebase, even where you would choose differently.
- State assumptions out loud ("Assuming X because the spec says Y"). Don't bury them in code.
- If two approaches have real tradeoffs, present both and recommend one before building.

## 2. Simplicity first

- The minimum code that meets the acceptance criteria. No features, options, hooks or
  abstractions that were not asked for. "Future extensibility" is a future decision.
- No error handling for impossible cases; handle the failures that can actually happen.
  Security checks are never "impossible cases": fail closed (section 13).
- If it runs 200 lines and could be 50, rewrite it before opening the PR.
- Prefer deleting code to adding it. Test: would a senior reviewer call the diff overcomplicated?

## 3. Surgical changes

- Don't "improve" adjacent code, comments, formatting or imports outside the task.
- Don't delete pre-existing dead code unless asked; mention it in the PR instead.
- Do remove orphans your own change created (unused imports, variables, functions).
- Match the project's style exactly; Biome settles formatting.

## 4. Goal-driven execution

Turn every task into something you can verify, then loop until it is verified:

- "Add validation" → tests for empty, malformed and oversized input, then make them pass.
- "Fix the bug" → a failing test that reproduces it, then the fix.
- "Make it durable" → a kill-and-reopen scenario that fails today, then the fix.
- "Refactor X" → the suite passes before and after; no public interface changes.

For every task: state success criteria first, write the check, run it, read the output.
If the check fails, fix the cause, not the check.

## 5. Verification and tools

- Run things instead of guessing: tests, lint, typecheck, the binary itself.
- Never report done from a plausible-looking diff. Paste the command and its result
  summary into the PR.
- Debug root causes. Suppressing an error is not fixing it.
- Read whole logs and stack traces before acting on them.
- Use `gh` for issues, PRs and CI logs.

## 6. When to ask, when to proceed

**Ask first** (comment on the issue, label it `question`, and stop that thread of work) when:
- the issue or spec has two plausible readings that change the result;
- the change touches security, the sandbox, approvals, durable storage formats or anything
  versioned or migrated;
- you need a credential, secret or resource you don't have;
- the issue's goal and its literal wording conflict, or the spec is silent.

**Proceed** when the change is trivial and reversible, when reading code or running a command
resolves the doubt, or when Kirk has already answered the question.

## 7. Session hygiene and commits

- Context is the constraint. After two failed attempts at the same problem, stop, write
  what you learned on the issue, and ask for a fresh session with a sharper prompt.
- Use subagents (where your tool has them) for broad exploration, to keep the main context clean.
- Conventional Commits; subject under 72 characters; the body explains why.
  No "update file" or "fix bug" messages.

## 8. Communication

- Direct and concise. No flattery, filler or ceremonial openers and closings.
- PR descriptions and issue comments: what changed, why, how it was verified, open questions.
- When there is a clear answer, give it; when there isn't, say so and give your best read.

---

## 9. Stack

- Node.js 22.19+ (LTS), TypeScript with `strict: true`, ES modules only.
- `@earendil-works/pi-durable`, `pi-ai`, `pi-env`, `pi-schema`, `pi-mcp`,
  `pi-codemode`, `pi-telemetry`: **pinned to exact versions** (pi-durable `1.10.0`).
  Pi durable is experimental and its changelog already lists breaking changes.
  Upgrade only in a dedicated PR that reads the changelog and runs every test layer.
- Wrap pi APIs behind small interfaces in `src/core/` so upgrades touch one place.
- discord.js v14 for Discord. Vitest for tests. Biome for lint and format.
- New runtime dependencies need a one-line justification in the PR. Prefer the Node
  standard library and pi packages.

## 10. Providers and portable defaults

- OpenRouter is the reference cloud provider and a local OpenAI-compatible server is the
  reference local provider (MODEL-7). Both must keep working end to end.
- Everything committed is generic: no personal hostnames, IP addresses, Discord IDs, keys
  or model servers, and no mention of Kirk's own machines or network in code, docs, issues
  or PRs. Personal settings live in `config/tern.yaml`, which is gitignored.
- Shipped profiles reference `default` and `default-side`, never a specific provider.

## 11. Your environment

- You work in a dedicated VM (Fedora with rootless Podman). Install what you need there;
  nothing you do should require changes on Kirk's own machines.
- All development and testing, sandbox tests included, run on this VM; it is the only
  host the project's docs and tests assume.
- GitHub access in this VM is the machine account `mille535-agent`, a Write collaborator on
  `mille535/tern` only. Never merge or approve PRs, push to `main`, or change repository
  settings, rules or secrets; Kirk reviews and merges. Use only the credentials already set
  up in the VM; never ask for, store or use Kirk's personal credentials or keys.
- Tests use the faux provider; live tests run only in CI with repository secrets.

## 12. Commands

```bash
npm ci --ignore-scripts        # install (never run install scripts)
npm run lint                   # biome check
npm run typecheck              # tsc --noEmit
npm test                       # unit + extension + scheduler + contract + e2e (offline)
npx vitest run test/unit/path/to/file.test.ts   # one file while iterating
npm run test:durability        # kill-and-reopen scenarios
npm run test:sandbox           # Landlock and runner isolation (needs rootless Podman)
npm run test:live              # real providers; never in PR CI
npm run build
podman build --format docker -t tern:dev --target tern .
```

Iterate on single files; run the full set before opening or updating a PR.

## 13. Architecture and security rules

- Every feature is a pi durable extension under `src/extensions/<name>/`.
- Durable names (entries, docs, tasks, signals) use the `tern.` prefix.
- Side effects happen only inside durable tools or tasks, never during prompt rendering.
- Tools default to `replay: "unsafe"` (an interrupted call is not rerun); use `replay: "safe"`
  only when a rerun is harmless.
- Time comes from the Harness clock (`now`, `setTimer`) so tests can use a fake clock.
- One process owns one SQLite file. Never open the database from a second process, except
  read-only through `openViewer` (pi durable's `readOnly` Harness) for `tern usage` and
  `tern config check`.
- Chat platforms sit behind `ChatAdapter`; Discord code stays in `src/chat/discord/`.
- Configuration comes from environment variables, then `config/tern.yaml` and profile
  files, then built-in defaults (highest precedence first). Settings map to
  `TERN_<SECTION>__<KEY>` (e.g. `TERN_LOGGING__LEVEL`).
- Secrets come from an env var holding the value (`TERN_DISCORD_TOKEN`), or a path to a
  file given by a `_FILE` env var or a `*File` config key. Setting both a value and its
  `_FILE` form is a start-up error. Secret values written inline in config files are rejected.
- Secret values never appear in prompts, tool results, logs, errors, `tern config check`
  output or Discord messages.
- Tool processes never inherit the agent's environment: they start with an allowlist
  (PATH, HOME, LANG, TERM, TZ). Tests must prove a confined tool sees no secret variable
  and cannot read the agent's `/proc/<pid>/environ`.
- Every agent-issued command and file operation goes through the sandbox (Landlock
  launcher locally, or a runner). No `child_process` calls anywhere else.
- Fail closed: missing policy, unavailable sandbox or expired approval means refusal.
- Treat model output and all tool results (web pages, files, messages) as untrusted data.
- All agent web access goes through the SSRF guard (TOOL-3); all outbound Discord
  messages and reports go through redaction.
- No `eval`, `new Function`, or dynamic `import()` of user-controlled paths.

## 14. Testing rules

- Every PR that changes behaviour adds or updates tests in the same PR.
- Every bug fix includes a regression test that fails without the fix.
- Tests run offline with no API keys (faux provider, recorded fixtures). Only `test:live`
  touches the network.
- Coverage gate: 70% of lines for `src/`, rising each milestone; 90% for policy,
  redaction, the SSRF guard and memory scanning.
- Test layout mirrors `src/` under `test/unit/`; other layers are in the spec's Testing strategy.

## 15. Workflow and definition of done

- One issue per branch: `feat/<issue-number>-<slug>`, `fix/...`, `chore/...`.
- PR description: what changed, requirement IDs (`Implements CRON-4`), verification output,
  any new dependency and why. Aim for under 400 changed lines excluding tests and lockfile.
- CI must be green. Never merge or approve PRs; Kirk reviews and merges.
- Never edit `.github/workflows/` to skip, soften or bypass checks.

Done means: acceptance criteria met; lint, typecheck and all offline test layers pass with
the coverage gate holding; spec, README and config examples updated where behaviour
changed; no new secrets, message-content logging or disabled checks.

## 16. Out of scope for v1

Chat platforms other than Discord, web dashboards, desktop apps, voice, image generation,
multi-node deployment, a public skills marketplace. Do not start these.

---

## 17. Project learnings

Accumulated corrections, maintained by the agent as well as Kirk. When Kirk corrects your
approach, add a one-line concrete rule here in the same PR ("Always use X for Y", never
"be careful with Y"). If a line already covers it, tighten that line instead. Remove lines
whose cause has gone away. Keep this whole file under about 250 lines; prune rules that
no longer prevent mistakes.

- (empty)

---

Sections 0–8 and 17 are adapted from [FerroxLabs/agents-md](https://github.com/FerroxLabs/agents-md)
(MIT, © 2026 Sean Donahoe).
