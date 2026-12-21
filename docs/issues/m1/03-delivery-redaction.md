# feat(chat): status message, durable delivery and outbound redaction
Labels: M1, feature, security

**Spec:** CHAT-4; Message flow step 5; Security model (Secret exfiltration). **Depends on:** the Discord adapter issue.

## Tasks
- While a run works, one status message is edited with progress (thinking, tool in use, subagents running). The answer is then posted, not streamed into the status message.
- A `tern.deliver` durable task posts each answer and retries until Discord accepts it, so an answer finished just before a crash is still delivered once.
- Answers over 2,000 characters are split at paragraph or code-block boundaries, or sent as a Markdown attachment past a configurable size.
- **Redaction:** every outbound message, edit, attachment and report goes through one redaction function. It masks:
  - credential patterns: provider keys, Discord tokens, GitHub tokens, private key blocks, `Authorization` headers
  - the exact values of Tern's own loaded secrets

  Coverage of 90% or more (AGENTS.md §14).
- The CLI adapter uses the same redaction.

## Acceptance criteria
- [ ] A kill between an answer's completion and its delivery still delivers it exactly once after restart: a durability scenario in `test/durability/scenarios/`.
- [ ] Table-driven redaction tests: each pattern, secrets split across chunk boundaries, and no false positives on ordinary text and code.
- [ ] A 10,000-character answer arrives as correctly split messages, and a larger one as an attachment.
