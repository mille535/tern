# build: container image and release pipeline
Labels: M0, build

**Spec:** Images, Running it, CI pipeline (Image build, Release). **Depends on:** #1, #3 (launcher choice).

## Tasks
- `Containerfile` with target `tern`: `node:22-bookworm-slim`, tool runtime (`bash`, `git`, `curl`,
  `ripgrep`, `python3`, `jq`, `openssh-client`), Landlock launcher verified by SHA-256,
  UID 10001, read-only root friendly, volumes `/data` and `/workspaces`. (Target `tern-runner` comes in M5.)
- `deploy/compose.yaml` and `deploy/quadlet/tern.container` matching the spec, with `:Z` volume labels.
- PR job: multi-arch build (`linux/amd64`, `linux/arm64`) without pushing, Trivy scan.
- release-please; on release: push `ghcr.io/mille535/tern`, SBOM (Syft), cosign keyless signature,
  SLSA provenance attestation.

## Acceptance criteria
- [ ] `podman build --target tern .` then `podman run --read-only --cap-drop ALL --security-opt no-new-privileges ...`
  starts and reports healthy as a rootless container on Fedora.
- [ ] Trivy reports no critical vulnerabilities with a fix available.
- [ ] A test release produces a signed, attested image on GHCR.
