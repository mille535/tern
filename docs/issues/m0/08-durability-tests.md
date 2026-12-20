# test: durability test harness
Labels: M0, test

**Spec:** Testing strategy (Durability, Scheduler), NFR-3. **Depends on:** #5.

## Tasks
- Helper that runs Tern (or a Harness with selected extensions) in a child process, kills it with
  SIGKILL at a named checkpoint, reopens the same SQLite file and asserts the outcome.
- Fake-clock helper using the Harness `now`/`setTimer` options for scheduler tests.
- First scenarios: kill mid-generation, kill mid-tool (`replay: "interrupt"` vs `"safe"`),
  kill during compaction. Each asserts resume or a recorded end reason.
- Wire `npm run test:durability` into CI as a required check.

## Acceptance criteria
- [ ] Scenarios are deterministic across 20 consecutive runs.
- [ ] Adding a new scenario takes one test file and no harness changes.
