# chore(deps): declare @earendil-works/pi-schema
Labels: M1, chore

**Spec:** Stack (pinned pi packages). **Depends on:** nothing.

## Tasks
- `src/` imports `@earendil-works/pi-schema`, but `package.json` doesn't declare it; it resolves only as a dependency of pi-durable. Add it as an exact pin matching the version in the lockfile (1.10.0).

## Acceptance criteria
- [ ] `npm ls @earendil-works/pi-schema` shows it as a direct dependency. All gates pass and the image builds.
