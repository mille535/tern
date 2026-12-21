# feat(approvals): enforce profile tool policy
Labels: M1, feature, security

**Spec:** TOOL-5; Tool policy rules; Approval policy; Security principles 1, 4 and 6. **Depends on:** #29 (approval gate, merged).

## Tasks
- A `beforeTool` policy hook driven by the profile's compiled policy (`compilePolicy`, `src/core/config/policy.ts`):
  - `deny` blocks with a reason the model sees
  - `approve` parks on `tern.approval`
  - `allow` runs
  - unlisted tools are denied
  - argument patterns are matched against `policySubject` (for `bash`, the command line)
- The profile is resolved from the conversation's route. A conversation with no resolvable profile or policy is refused (fail closed).
- Unattended runs (no chat route): `approve` resolves to deny unless the run opts in (`allowApprovals`, used by cron in M4).
- Approval expiry from `approvals.chatExpiryMinutes`. Only owners approve (already enforced by the chat service).
- `tern chat` uses the same hook in place of today's `needsApproval: () => false`.

## Acceptance criteria
- [ ] Extension tests in a real Harness with the faux model:
  - allow, deny, approve then approved, approve then denied, approve then expired
  - an argument pattern that turns `allow` into `approve` and `deny`
  - an unlisted tool
  - a tool family (`task_*`)
  - unattended deny
- [ ] The policy module keeps 90% or more coverage (AGENTS.md §14).
