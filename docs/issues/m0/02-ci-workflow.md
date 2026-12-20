# ci: pull-request workflow and security scans
Labels: M0, ci

**Spec:** CI pipeline (GitHub Actions), Testing strategy. **Depends on:** #1.

## Tasks
- `ci.yml` on `pull_request` and `push` to `main`: lint, typecheck, unit tests with coverage gate (70% lines for `src/`).
- `security.yml` on PRs and weekly: CodeQL (javascript-typescript), `actions/dependency-review-action`, gitleaks, OpenSSF Scorecard.
- Every action pinned to a full commit SHA with a version comment.
- `permissions:` set per job to the minimum (default `contents: read`).
- No secrets available to workflows triggered from forks.
- Placeholder jobs for `test:durability` and `test:sandbox` that become required once #8 and #3 land.

## Acceptance criteria
- [ ] A PR shows the lint, typecheck, test and security checks; a failing test blocks merge.
- [ ] Coverage below the gate fails the job.
- [ ] `grep -R "uses:" .github/workflows` shows only SHA-pinned actions.

## Kirk (manual, repo settings)
- Branch protection on `main`: PR required, 1 approval, required checks, linear history, no force push.
- Enable private vulnerability reporting and Dependabot alerts.
