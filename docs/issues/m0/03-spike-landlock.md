# spike: Landlock tool sandbox in rootless Podman
Labels: M0, spike, security

Prove the default one-container design before anything builds on it. Target host:
Fedora 44 (mindflayer) with SELinux enforcing; `/sys/kernel/security/lsm` already
lists `landlock`.

**Spec:** Execution tiers, SBX-1 to SBX-4, Security model. **Depends on:** #1.

## Questions to answer
1. Does the Landlock launcher work inside a rootless Podman container with the default
   seccomp profile and SELinux (`container_t`)? Record the Landlock ABI version reported.
2. Can a confined child process be stopped from:
   - reading `/data`, `/config` and `/run/secrets` (files owned by the same UID);
   - writing outside its workspace;
   - reading `/proc/<agent pid>/environ` or `/proc/<agent pid>/mem` (ptrace restriction);
   - connecting to TCP ports outside the allowlist (ABI 4+)?
3. Does it still run normal tools: `bash`, `git`, `python3`, `curl`, `rg`, `jq`?
4. landrun (pinned release, SHA-256 and build attestation verified) or a small built-in
   launcher? Compare size, dependency chain, and control over the ruleset.
5. Behaviour on a kernel without Landlock: confirm the agent detects it and refuses tools (SBX-4).

## Deliverables
- `docs/adr/0001-tool-sandbox.md`: findings, ABI version, launcher decision, known gaps.
- `test/sandbox/landlock.test.ts` covering every check in question 2 (runs under `npm run test:sandbox`).
- A minimal `src/sandbox/local/` launcher wrapper used by the test.

## Acceptance criteria
- [ ] All question-2 checks pass in rootless Podman on Fedora with SELinux enforcing.
- [ ] Nothing in the result relies on disabling seccomp, SELinux or adding capabilities.
  If a check cannot pass without that, stop and report instead of working around it.
