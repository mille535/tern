# feat(chat): slash commands for M1
Labels: M1, feature

**Spec:** CHAT-5 (M1 subset). **Depends on:** the Discord adapter and routing issues, #24.

## Tasks
- Register and handle these Discord application commands. The CLI keeps its `/`-prefixed equivalents.
  - `/new`: fresh conversation on this route
  - `/stop`: abort the current run
  - `/profile <name>`: rebind the route to another profile and start fresh; owners only
  - `/model`: show the route's profile model chain and which member answered last
  - `/usage`: today's spend and tokens for this profile and in total (with #24)
  - `/status`: version, uptime, sandbox mode and ABI, providers reachable, budget left
- Command replies go through redaction and are visible only to the caller (ephemeral) where Discord allows it.
- `/cron`, `/tasks`, `/memory` and `/skills` arrive with their features (M3 to M5).

## Acceptance criteria
- [ ] Each command is tested through the fake gateway, including a non-owner trying `/profile`.
- [ ] `/status` shows no secret, path to a secret file, or message content.
