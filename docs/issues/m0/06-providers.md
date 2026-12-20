# feat(models): providers through pi-ai
Labels: M0, feature

**Spec:** MODEL-1, MODEL-2, MODEL-3, MODEL-4, MODEL-6, MODEL-7. **Depends on:** #4.

## Tasks
- Build the pi-ai `Models` collection from `providers` config:
  - `openrouter` (reference cloud provider): models resolve from pi-ai's OpenRouter catalog;
    cost comes from the cost OpenRouter reports (`usage.cost.total`).
  - `openai-compatible` (reference local provider): llama.cpp, Strata, Ollama, vLLM, LM Studio;
    models, context window and output limits from config.
  - `anthropic`: API key file only.
- Model references `<provider>/<model id>`, split on the first slash (`openrouter/openrouter/auto`).
  `default` and `default-side` resolve to `defaults.model` and `defaults.sideModel`.
- Per-model compaction overrides; fallback chain per profile on provider errors and rate limits.
- Record usage (tokens, cost) per profile and conversation; enforce daily budgets for paid providers.
- No OAuth login flow is registered or reachable; Anthropic accepts an API key only (MODEL-6).
- Nightly `live.yml` workflow (schedule + manual dispatch only, never on PRs or forks): one short
  conversation with a tool call through OpenRouter, using the `OPENROUTER_API_KEY` repo secret.
  Kirk creates that key with a small credit limit.

## Acceptance criteria
- [ ] Faux-provider tests cover primary success, fallback on error, an exhausted chain, and budget stop.
- [ ] A fresh install whose config has only an `openrouter` provider passes the e2e suite with recorded fixtures.
- [ ] A test asserts that no OAuth credential type is accepted for `anthropic`.
- [ ] `live.yml` passes once against OpenRouter; manual check in the PR that one prompt is
  answered by a local OpenAI-compatible server.
