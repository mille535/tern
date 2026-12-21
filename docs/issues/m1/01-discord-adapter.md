# feat(discord): Discord adapter with allowlists
Labels: M1, feature, security

**Spec:** CHAT-1, CHAT-6, CHAT-7; Security model (Unauthorised user); Message flow step 1. **Depends on:** nothing new.

## Tasks
- `src/chat/discord/`: a `ChatAdapter` on discord.js v14, with only the Gateway intents it needs (guilds, guild messages, DMs, message content for allowed channels).
  Pin the version exactly, with a one-line justification in the PR.
- The token comes from Tern's secret sources (`TERN_DISCORD_TOKEN`, `_FILE` or `discord.tokenFile`). It never appears in logs or errors.
- Allowlists run before anything else: a message is dropped unless its sender is in `discord.ownerIds` or `allowedUserIds`, and its guild and channel are configured (or it is a DM with `dm.enabled`).
  Dropped messages are logged without their content.
- Per-user rate limit on inbound messages, so one allowed user can't flood a conversation.
- `ask()` renders Approve and Deny buttons. A press arrives as a `choice` event with `owner: true` only for `ownerIds`; other presses are ignored and logged (Approval policy).
- `send`, `edit`, `attach` map to Discord messages and attachments. `ended` resolves when the gateway closes for good.
- `tern start` runs the chat service with the Discord adapter when `discord` is configured.

## Acceptance criteria
- [ ] The Discord adapter passes the shared adapter conformance suite (`test/unit/chat/conformance.ts`) against a fake gateway.
- [ ] Tests show messages from a non-allowlisted user, guild or channel are dropped with no model call. A button press from a non-owner doesn't answer the approval.
- [ ] No test or log line contains the token or message content.
