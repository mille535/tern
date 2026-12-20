# feat(config): config and profile loading and validation
Labels: M0, feature

**Spec:** Configuration, PROF-1, PROF-4, NFR-5, MODEL-7. **Depends on:** #1.

## Tasks
- Schemas (pi-schema) for `config/tern.yaml` and `config/profiles/*.yaml`, matching the examples in `config/`.
- Loader: YAML parse, schema validation, `<provider>/<model>` reference checks (split on the first slash;
  `default` and `default-side` resolve to `defaults.model` / `defaults.sideModel`), profile cross-references
  (`allowedProfiles`, channel bindings, default profile).
- Personal config lives in `config/tern.yaml` (gitignored); repo examples stay generic.
- Secrets: `*File` keys and `*_FILE` env overrides only; reject any inline value that looks like a secret.
- Tool policy compiler: `allow | approve | deny`, object form with regex lists, `task_*` families,
  evaluation order deny → approve → default, unlisted = deny.
- `tern config check`: validates and prints the resolved policy per profile.

## Acceptance criteria
- [ ] The three example files validate; each class of error (unknown key, bad model ref,
  missing profile, inline secret, invalid regex) has a unit test with a clear message.
- [ ] Policy compiler has table-driven tests and ≥ 90% line coverage.
- [ ] Startup refuses to run on any invalid file.
