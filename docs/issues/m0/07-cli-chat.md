# feat(chat): ChatAdapter interface and CLI chat
Labels: M0, feature

**Spec:** CHAT-3, CHAT-7, CHAT-8. **Depends on:** #5, #6.

## Tasks
- `ChatAdapter` interface: receive, send, edit, attach, buttons, with a shared conformance test suite.
- CLI adapter (`tern chat --profile assistant`): one durable conversation per CLI session, streaming
  output, follow-up queueing while busy, `/new` and `/stop`.
- Approval prompts rendered as a yes/no question in the CLI, delivered as the same durable signal Discord will use.

## Acceptance criteria
- [ ] The CLI adapter passes the adapter conformance suite.
- [ ] Killing the process mid-answer and restarting `tern chat` resumes the same conversation.
