# Security policy

Tern is pre-alpha. Only the latest commit on `main` receives security fixes.

## Reporting a vulnerability

Please do not open a public issue, pull request or discussion for a security problem.

Report it privately through GitHub's private vulnerability reporting:
[Report a vulnerability](https://github.com/mille535/tern/security/advisories/new)
(the **Security** tab, then **Report a vulnerability**).

Include what you found, how to reproduce it, and the impact you expect. You will get an
acknowledgement, and the fix and any advisory will be coordinated with you before
disclosure.

## Scope

Of particular interest: sandbox escapes (Landlock launcher or runners), secrets reaching a
prompt, tool result, log or chat message, SSRF guard bypasses, approval bypasses, and
authorisation bypasses in the Discord adapter. The security model is described in
[docs/spec.md](docs/spec.md#security-model).
