# docs: operator guide (running, CLI, configuration, environment, containers)
Labels: M1, documentation

**Spec:** Running it, Configuration, Environment variables and secrets; NFR-5. **Depends on:** nothing; update it as each M1 issue lands.

## Tasks
- `docs/running.md`:
  - **Native:** Node 22.19+, `npm ci --ignore-scripts`, build, `tern start` under a systemd user unit (example unit included).
  - **`podman run` / `docker run`:** a complete command with every hardening flag (`--read-only`, `--cap-drop ALL`, `--security-opt no-new-privileges`, `--tmpfs /tmp`, pids and memory limits), the `/data`, `/workspaces` and `/config` volumes, and secrets as files or Podman secrets. Plus how to check health and read logs.
  - **Compose:** walking through `deploy/compose.yaml`: directory layout, secrets folder, start, stop, upgrade to a new tag.
  - **Quadlet:** walking through `deploy/quadlet/`: install paths, `podman secret create`, `systemctl --user`, `loginctl enable-linger`, upgrades.
  - **Upgrading and backups:** stopping cleanly, where state lives (`tern.db`), and verifying a release's signature and attestations (cosign and `gh attestation verify` commands).
- `docs/cli.md`: every command and switch (`tern start`, `tern chat`, `tern config check`, `--config`, `--profile`, `--help`), exit codes, and what goes to stdout and stderr. Plus a test that fails if `tern --help` lists a command or switch the page doesn't.
  Also fix `tern --help`, which prints Node's SQLite `ExperimentalWarning` as a JSON log line in the help text.
- `docs/configuration.md`: a reference for every key in `tern.yaml` and the profile files, giving type, default, allowed values and what it does. With the precedence rules, and an example for each section.
  - A test walks the config schema and fails if a key is missing from the page, so the reference can't drift.
- `docs/environment.md`: `TERN_<SECTION>__<KEY>` mapping rules with examples, which settings can't be set from the environment (lists and maps), every secret's value and `_FILE` variable, conflict rules and errors.
- The README keeps a short quick start and links to these pages. The spec stays the design document; the guides are for operators.
- All examples are generic: no personal hosts, IDs or keys.

## Acceptance criteria
- [ ] Every command in `docs/running.md` is run on the VM, and the PR pastes the output: `podman run` reaching healthy, compose up, Quadlet start, signature verification.
- [ ] The CLI and configuration drift tests pass, and fail when a key or switch is added without docs.
- [ ] The README quick start works from a fresh clone.
