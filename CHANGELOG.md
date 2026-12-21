# Changelog

## [0.2.0](https://github.com/mille535/tern/compare/v0.1.1...v0.2.0) (2026-12-21)


### Features

* **approvals:** enforce profile tool policy on every tool call ([#47](https://github.com/mille535/tern/issues/47)) ([9967dfb](https://github.com/mille535/tern/commit/9967dfb809bb1038e35a074bab45e1d763526172))
* **chat:** slash commands for M1 ([#54](https://github.com/mille535/tern/issues/54)) ([8b944b0](https://github.com/mille535/tern/commit/8b944b0447dbcf407fc5576712cd87b912e8c753))
* **chat:** status message, durable delivery and outbound redaction ([#53](https://github.com/mille535/tern/issues/53)) ([ede1f9f](https://github.com/mille535/tern/commit/ede1f9f7cbb17a85ffc422fdbcad98a77dfce313))
* **discord:** add the Discord adapter with allowlists and buttons ([#49](https://github.com/mille535/tern/issues/49)) ([eb4697f](https://github.com/mille535/tern/commit/eb4697f68fcb160c15b1e9fbd6fd614c402655ac))
* **discord:** route Discord messages and run them in tern start ([#50](https://github.com/mille535/tern/issues/50)) ([b43e1f4](https://github.com/mille535/tern/commit/b43e1f46241999b31343471d06f1f971f255ff92))
* **spend:** keep daily spend history and cache-token prices ([#55](https://github.com/mille535/tern/issues/55)) ([37bfe5a](https://github.com/mille535/tern/commit/37bfe5abe479ce9fb4dc4dd670b7e83b5376694d))
* **usage:** add tern usage, read beside a running Tern ([#56](https://github.com/mille535/tern/issues/56)) ([a918c58](https://github.com/mille535/tern/commit/a918c58676705ae8e6180aac92153d6205974c74))


### Bug Fixes

* **chat:** reuse the status message after a restart mid-answer ([#58](https://github.com/mille535/tern/issues/58)) ([b52a507](https://github.com/mille535/tern/commit/b52a507aa92bc453b9ad43c25e6aef116e0a6b06))

## [0.1.1](https://github.com/mille535/tern/compare/v0.1.0...v0.1.1) (2026-12-21)


### Bug Fixes

* **release:** push Docker-format images so Podman keeps the health check ([#35](https://github.com/mille535/tern/issues/35)) ([7a17f55](https://github.com/mille535/tern/commit/7a17f554ced9c76cf9eeddaf2de9bb3d23fac5e0))

## 0.1.0 (2026-12-21)


### Features

* **approvals:** land the tern.approval gate on main ([#29](https://github.com/mille535/tern/issues/29)) ([bf2e1a9](https://github.com/mille535/tern/commit/bf2e1a930ab400cfd9f05738242706ba631d656a))
* **chat:** add ChatAdapter, the chat service and tern chat ([#27](https://github.com/mille535/tern/issues/27)) ([ec2f7d4](https://github.com/mille535/tern/commit/ec2f7d48995799d3c26fdec0ec594f986fabd47b))
* **config:** add tool policy compiler and tern config check ([#18](https://github.com/mille535/tern/issues/18)) ([7b2e1d1](https://github.com/mille535/tern/commit/7b2e1d1af3076ec0679d6c7eeaf1d97f08243377))
* **config:** load and validate config, profiles, env and secrets ([#17](https://github.com/mille535/tern/issues/17)) ([b87c838](https://github.com/mille535/tern/commit/b87c838579653abc0328e0e77c64abd4781e8413))
* **core:** start Tern on durable SQLite with lock, health and logs ([#19](https://github.com/mille535/tern/issues/19)) ([fac187f](https://github.com/mille535/tern/commit/fac187fe062543c233507765d3000f87fe8767da))
* **models:** add profile fallback chains and daily budgets ([#26](https://github.com/mille535/tern/issues/26)) ([3ac0311](https://github.com/mille535/tern/commit/3ac03116315b17958fdab6dca8a86a0cc3c80809))
* **models:** build providers through pi-ai with Tern-only auth ([#25](https://github.com/mille535/tern/issues/25)) ([9524037](https://github.com/mille535/tern/commit/9524037c7abfb8a20467be61f66960c6ce45cd13))


### Bug Fixes

* **release:** start versions at 0.1.0, not 1.0.0 ([#34](https://github.com/mille535/tern/issues/34)) ([9f2cb4d](https://github.com/mille535/tern/commit/9f2cb4d1a116d911477236a7f566f034ee26b7f8))
* **sandbox:** lower the Landlock floor to ABI 6 ([#21](https://github.com/mille535/tern/issues/21)) ([eb1526b](https://github.com/mille535/tern/commit/eb1526bfd177997e810777b33a521369a9604f74))
* **sandbox:** require Landlock ABI 10 for the local sandbox ([#16](https://github.com/mille535/tern/issues/16)) ([9df6cfe](https://github.com/mille535/tern/commit/9df6cfe1a98363e67c439cb65145fffa76a8fa92))
