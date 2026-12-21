# Security policy

**[Report a vulnerability privately on GitHub](https://github.com/mako-code/vigil/security/advisories/new)**

You can also open the repository's **Security** tab and choose **Report a vulnerability**.
Keep reports out of public issues, discussions and pull requests.

## What to include

1. **Impact.** What could someone do, and what access would they need first?
2. **Reproduction.** Share the steps or a minimal proof of concept. Replace real credentials and private data with examples.
3. **Environment.** Include the version from **Settings → Core** or `GET /health` and how you run Vigil, such as a Docker image, Podman or a source checkout.

We'll confirm receipt, keep you informed about our investigation and tell you when a fix ships.
We'll credit you in the advisory unless you prefer to remain anonymous. Please give us time to release a fix before publishing details.

## Scope

Vigil controls Docker on each managed server. A vulnerability in Vigil can affect those servers as well as Core.

**Please report** any way to bypass permissions or approvals, impersonate another user, access a protected secret,
make Core or an agent run unintended code, or trick an agent into trusting the wrong Core.
Include accidental disclosures in logs, run output and the browser.

**Outside scope** are actions already possible with root access through the Docker socket, findings that require
an administrator to harm their own installation, and missing protections covered by the [hardening guide](docs/site/security/hardening.md).

## Supported versions

Security fixes ship on the newest minor line of the newest major release.
For example, 1.0.x is supported until 1.1.0 is released. Follow the [upgrade guide](docs/site/prologue/upgrade.md) to apply a fix.

## Verify a release

Published images include a software bill of materials and build provenance. Vigil signs the images and standalone
downloads with the same key. Use [cosign.pub](cosign.pub) and the [verification commands](README.md#verify-a-release)
to check an image or a download with its matching `.sigstore.json` bundle.
