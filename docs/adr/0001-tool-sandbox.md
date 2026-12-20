# ADR 0001: Local tool sandbox with Landlock (landrun)

- Status: proposed (spike #3)
- Date: 2026-12-20
- Requirements: SBX-1, SBX-2, SBX-3 (environment part), SBX-4; Security model

## Context

The spec's default execution tier runs every agent-issued command as a child process of
the agent, inside the agent's single rootless container, confined by Landlock. Before
anything builds on that, this spike checks that it works in rootless Podman with SELinux
enforcing and the default seccomp profile, and chooses the launcher.

## Environment

The agent's development VM:
- Fedora 45, kernel 7.3.9, SELinux enforcing
- rootless Podman 6.2.1, default seccomp profile
- Yama `ptrace_scope` 1
- Landlock **ABI 11**, both on the host and inside the container

The test container matches the spec's compose service:
- `--read-only`, `--cap-drop=ALL`, `no-new-privileges`, UID 10001, `--pids-limit=512`
- tmpfs `/tmp`, and `:Z` volumes for `/data`, `/workspaces` and `/config` (read-only)
- a Podman secret at `/run/secrets/discord_token`
- `--network=none`, so the tests stay offline

Image: `node:22-bookworm-slim` (pinned by digest) with bash, git, curl, ripgrep, python3
and jq.

## Results

`npm run test:sandbox` runs `test/sandbox/landlock.test.ts`.

A probe "agent" in the container holds secrets in its environment and runs each check
through `src/sandbox/local`. It then reruns every denied check **without** the sandbox
(same UID, same container), so each denial is shown to be Landlock's and not caused by
file modes, SELinux or Yama.

| Question | Check | Confined | Unconfined control |
| --- | --- | --- | --- |
| 1 | Landlock in rootless Podman, default seccomp, SELinux `container_t` | Works, ABI 11 | n/a |
| 2 | Read `/data`, `/config`, `/run/secrets/*`, another profile's workspace (same UID) | Denied | Readable |
| 2 | Write `/tmp`, `/data`, another workspace | Denied | Writable |
| 2 | Write own workspace | Allowed | n/a |
| 2 | Read the agent's `/proc/<pid>/environ` with `/proc` granted read-only | Denied | Readable, secret visible |
| 2 | Open `/proc/<pid>/mem` of, or `ptrace` (seize), a helper that opted out of Yama (`PR_SET_PTRACER_ANY`) | Denied | Allowed |
| 2 | Same against the agent itself (PID 1, an ancestor of the tool) | Denied | Denied by Yama too |
| 2 | Signal the agent (`kill -0`) | Denied (scoping, ABI 6+) | Allowed |
| 2 | TCP connect: allowed port / other port | Allowed / denied | Both allowed |
| 2 | UDP send: allowed port / other port | Allowed / denied (ABI 10+) | Both allowed |
| SBX-3 | Tool environment | Only `PATH HOME LANG TERM TZ` (plus `PWD SHLVL _`, which bash sets itself); no secret in any output | n/a |
| 3 | `bash`, `git init` and `commit`, `python3`, `rg`, `jq`, `curl` to an allowed port | All work | n/a |
| 5 | No Landlock: default seccomp minus the `landlock_*` syscalls (ENOSYS) | `openLocalSandbox` throws `SandboxUnavailableError`; nothing runs | n/a |

**Seccomp, SELinux and capabilities:** nothing relies on turning off seccomp or SELinux, or
on adding capabilities. The only custom seccomp profile is the question 5 one, and it is
*stricter* than the default.

**Mutation checks:**
- Granting `/data` to tools fails the read test.
- Starting the launcher with the agent's environment fails the environment tests, in both
  the unit and sandbox layers.

## Decision

Use **landrun v0.2.0** as the local launcher.

**How it is pinned and verified:**
- A per-architecture SHA-256, taken from the release's `SHA256SUMS`, is checked at image
  build.
- `gh attestation verify landrun-linux-amd64 --repo Zouuup/landrun` passes: SLSA
  provenance from `.github/workflows/release.yml@refs/tags/v0.2.0`.

The wrapper in `src/sandbox/local/` is the only code that starts it.

**How the wrapper calls it:**
- **Strict mode.** Never `--best-effort` and never `--unrestricted-*`. With
  `--best-effort` and no Landlock, landrun runs the command with no sandbox at all
  (observed), which would break SBX-4.
- **Grants:**
  - `--rox /usr`
  - `--ro /etc /proc /dev`
  - `--rw /dev/null`
  - `--rwx <workspace>`
  - `--connect-tcp` and `--connect-udp` for each allowed port
- **Environment.** The launcher starts with only the five allowlisted variables
  (`HOME` = workspace). `--env NAME` passes exactly those on, and landrun passes nothing
  else.
- **Detection.** `landrun --log-level debug --rox /usr -- /usr/bin/true` in strict mode.
  A non-zero exit, or no "Detected Landlock ABI" line, means Landlock is unavailable.

**Why not a launcher of our own:**
- It would sit on the same library (`go-landlock`, or the Rust `landlock` crate) and need
  a Go or Rust toolchain in the build.
- The only dependency it would drop is landrun's CLI library (`urfave/cli`).
- landrun is MIT, maintained, ships 6 MB static binaries with build attestations, and its
  defaults match what we want: no environment, scoped signals and abstract sockets, and
  strict refusal.
- Revisit if landrun stops being maintained, or if we need rules it cannot express.

## Known gaps and follow-ups

1. **Kernels older than ABI 6: fail closed; ABI 6 to 9: run without UDP rules (decided by
   Kirk, #20; this replaces the earlier ABI 10 floor).**
   - Below ABI 10, landrun cannot restrict UDP: it refuses `--connect-udp`, and with no UDP
     ports listed it leaves UDP open with a warning. Below ABI 9 pathname UNIX socket
     connections are not restricted either.
   - The ABI 10 floor bought little: port rules do not limit destinations, and TCP 443 and
     UDP 53 stay open to any host. It disabled tools on current Ubuntu kernels (ABI 8) and
     kept the sandbox tests off GitHub-hosted runners.
   - `openLocalSandbox` refuses any ABI older than v6 (`MIN_LANDLOCK_ABI`), the first that
     scopes signals and abstract sockets (SBX-4). From v6 it passes `--connect-udp` only on
     v10+, and `LocalSandbox.unenforced` lists what the kernel cannot enforce, for the
     start-up warning.
   - A probe of landrun v0.2.0 in strict mode on hosted runners
     ([run](https://github.com/mille535/tern/actions/runs/50667048925)) confirmed this:
     - On ABI 8 it runs without UDP rules, refuses `--connect-udp`, denies unlisted TCP
       ports and denies signalling the parent.
     - On ABI 4 it lets a tool signal the parent.
2. **`/proc` is readable (accepted by Kirk).** Tools can read other processes' `cmdline`
   and `status`, but not `environ` or `mem`. The agent must never put a secret in a
   process's argv.
3. **`/tmp` is not writable.** Tools write temporary files in the workspace. `TMPDIR` is not
   in the allowlist; Python's `tempfile` falls back to the working directory. Revisit if a
   tool needs a writable `TMPDIR`.
4. **The rest of SBX-3 is deferred to the M2 sandbox issue:**
   - resource limits: `prlimit` from util-linux in the image, wrapping the launcher
   - the timeout
   - killing the whole process group: spawn `detached` and `kill(-pgid)`
5. **Pathname UNIX sockets** (ABI 9+) are not granted, so tools cannot reach host daemons
   such as `nscd` or D-Bus. Name resolution uses `/etc/resolv.conf` and UDP 53.
6. **landrun's ruleset.** Its debug log reports applying a "Landlock V10" ruleset on this
   ABI 11 kernel. Every check above passes; re-check after upgrades.
7. **First run needs the network.** Building the test image fetches the base image and
   landrun. The tests themselves are offline.
