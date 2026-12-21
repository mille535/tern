# feat(chat): Discord routing, channel profiles and session rules
Labels: M1, feature

**Spec:** CHAT-2, PROF-2; Message flow step 2; `discord.sessions`. **Depends on:** the Discord adapter issue.

## Tasks
- Routes:
  - each DM: `discord:dm:<user>`
  - each thread: `discord:thread:<id>`
  - each user in a shared channel, when `sessions.perUserInSharedChannels` is on: `discord:channel:<id>:user:<id>`
- Server channels answer only on @mention unless the channel has `freeResponse: true`.
- Each route is bound to a profile at creation, from the channel's `profile` or `dm.profile`, else `defaults.profile`, and the binding is stored in `tern.routes` (PROF-2).
- `sessions.idleResetHours`: the next message after that much idle time starts a fresh conversation on the route.
  `sessions.resetAtContextFraction`: a conversation past that share of its context window starts fresh after the current run.
- Admitting an input and recording its route happen in one commit, where pi durable allows it (Message flow step 2). Otherwise, record why in the PR.

## Acceptance criteria
- [ ] Tests cover each route kind, mention-only vs free-response channels, profile binding per channel, and both reset rules on a fake clock.
- [ ] A restart keeps every route's conversation and profile.
