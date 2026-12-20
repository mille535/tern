# chore: repository scaffold and tooling
Labels: M0, chore

Set up the empty repository so every later issue has a consistent base.

**Spec:** Packaging, repository and CI/CD (Repository layout, Development workflow), NFR-5.

## Tasks
- `package.json` (ESM, `"engines": { "node": ">=22.19" }`), scripts from AGENTS.md (`lint`, `typecheck`, `test`, `test:durability`, `test:sandbox`, `test:live`, `build`).
- `tsconfig.json` with `strict: true`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`.
- Biome config; Vitest config with `@vitest/coverage-v8`.
- Directory layout from the spec: `src/{core,chat,extensions,sandbox}`, `skills/`, `config/`, `deploy/`, `test/{unit,extension,durability,sandbox,e2e}`.
- Pin pi packages to exact versions (pi-durable `1.10.0`); commit `package-lock.json`.
- `LICENSE` (MIT), `README.md` (one-paragraph overview + link to `docs/spec.md`), `SECURITY.md` (private vulnerability reporting), `CODEOWNERS` (`* @mille535`).
- `.github/pull_request_template.md` (what, requirement IDs, testing, new deps) and issue templates (bug, feature with requirement ID, question).
- `renovate.json`: weekly grouped updates; pi packages excluded from automerge and grouped separately.
- A trivial `src/index.ts` and one passing unit test so the pipeline has something to run.

## Acceptance criteria
- [ ] `npm ci --ignore-scripts && npm run lint && npm run typecheck && npm test` passes on a clean clone.
- [ ] Layout matches the spec; AGENTS.md and CLAUDE.md are at the root.
- [ ] No runtime dependencies other than the pinned pi packages.
