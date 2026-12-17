# Later

## Windows code signing (free option)
Goal: avoid the "unknown publisher" / untrusted exe warning.
- Apply to the SignPath Foundation (free for open source): https://signpath.io/product/open-source
- Needs: an OSI-approved license (replace the placeholder in `packaging/LICENSE.txt`, e.g. MIT/Apache-2.0),
  a published code signing policy with the attribution line
  "Free code signing provided by SignPath.io, certificate by SignPath Foundation",
  2FA for everyone on SignPath and the repo, builds on GitHub-hosted runners (already the case).
- Then adapt `.github/workflows/release.yml` to submit the built exe to SignPath.
- Caveat: SmartScreen may still warn until the app builds download reputation; publisher shown will be the SignPath Foundation.
- Fallback: document "More info -> Run anyway" in README.
