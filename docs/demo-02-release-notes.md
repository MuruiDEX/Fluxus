# Fluxus Demo 0.2 for Windows

Demo 0.2 adds account registration and recovery, managed AI providers, and a
Windows workspace for files created by users and agents. Each project has
managed `inputs`, `outputs`, and `reports` folders. Desktop shows their location
and opens the project folder in Explorer.

Agent read access and approval-required write access are granted separately.
Revoking project access leaves the desktop enrolled. Revoking the desktop
ends delivery for that device. A write interrupted in transit can require
manual review. Compare the local file and task proposal before deciding
whether to retry. External folders are outside the release's filesystem model.
Local Ollama connectivity remains a separate milestone.

## LIVE environment

Use the owner's authorized HTTPS origin. The hosted Next.js frontend must
serve LIVE and expose the Fluxus API under the same origin for Desktop.
Point the FastAPI service and worker at the same PostgreSQL database, apply
migrations through `0028_conversations`, and configure the managed
provider and runtime encryption settings on both processes. Provide the
allowlisted origin, secure sessions, and the versioned API contract.
Configure the account email transport for registration and recovery. Keep
Google OAuth disabled until it is configured. Follow the
[deployment guide](deployment.md#demo-02-account-access-and-managed-providers).
For the loopback Windows rehearsal, follow [Native local LIVE](demo-02-local-live.md).

## Build and verify Windows x64

Follow the [Desktop build instructions](../desktop/README.md#build) using the
approved LIVE origin. The per-user NSIS setup program lands at
`artifacts/demo-0.2/release-windows/Fluxus-0.2.0-win-x64-setup.exe` with a
`.sha256` sidecar. Use `Get-FileHash -Algorithm SHA256` on the executable
and compare the digest with the sidecar before transferring it.

Use a disposable Windows profile or test VM with the normal security
settings. Check the signature with `Get-AuthenticodeSignature`. An unsigned
build can be blocked by Windows or enterprise policy and carries no verified
publisher identity. Stop if normal policy blocks installation.

1. Run the installer in the disposable profile. Launch Fluxus using its Start
   menu shortcut and confirm that it opens the approved LIVE origin.
2. Register, verify email, sign in and create an isolated business and project.
   Open **Fluxus → Project workspace**, confirm that both paths are inside the
   test's Windows profile, and open the project in Explorer.
3. Follow the [OpenRouter acceptance scenario](demo-02-provider-acceptance.md)
   after approval of provider, model and total spend. Inspect the agent files,
   report, Brain entry and provider charges. Enter any key through Settings.
4. Close and reopen Fluxus. Check sign-in persistence, operation history, and
   file bytes. Record the files' SHA-256 digests.
5. Uninstall through Windows Settings. Verify shortcut and application removal,
   then confirm the managed project files are still present with the same hashes.

Keep test screenshots, hashes and provider request IDs with the acceptance
record. Exclude credentials, session material and provider payloads.
