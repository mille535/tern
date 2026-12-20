# feat(core): Harness bootstrap on SQLite
Labels: M0, feature

**Spec:** Architecture (How durable state is laid out), NFR-1, NFR-3. **Depends on:** #4.

## Tasks
- Open pi durable on SQLite at `<dataDir>/tern.db`; refuse to start if another process holds it (lock file).
- Extension registry bootstrap; wrapper interfaces in `src/core/` around the pi durable APIs we use.
- Graceful shutdown on SIGTERM/SIGINT (no lost commits); restart resumes in-flight work.
- Health endpoint (`/healthz`, `/readyz`) on a configurable local port; structured JSON logs with no message content.

## Acceptance criteria
- [ ] Start, stop, restart cycle keeps state; a second instance on the same data dir exits with a clear error.
- [ ] Idle memory under 200 MB and cold start under 5 seconds, measured in the test log.
