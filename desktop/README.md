# Fluxus for Windows

The desktop client opens the existing Fluxus LIVE site in a native Electron
window. Electron uses the current Next.js site with its server-rendered routes,
session cookies and API. The Windows builder runs without a Rust toolchain.
The client requires an HTTPS frontend and its hosted API. No local web server
or database is needed on the desktop.

## Build

From `desktop/` on Windows x64:

```powershell
npm ci
$env:FLUXUS_DESKTOP_ORIGIN = 'https://your-fluxus-live.example'
npm test
npm run build:windows
```

For development use `npm start` with the same environment variable. The
installer embeds the configured origin. Output is under
`artifacts/demo-0.2/release-windows/` with a versioned setup executable and SHA-256 file.
If the builder's download stalls, set `FLUXUS_ELECTRON_ARCHIVE` to an official
Windows x64 Electron release ZIP for the exact version in `package.json`.
The builder checks it against the pinned package checksum.
Install per user. The installer preserves the Electron profile on uninstall.
Business and project records live on the hosted service. Workspace files stay
on the device and belong to the selected signed-in account, business and project.

## Desktop 0.2 scope

The window persists its maximized state and uses a dedicated browser session.
It accepts same-origin HTTPS navigation, blocks child windows and denies web
permissions. The hosted renderer has no desktop bridge. The native **Fluxus →
Project workspace** menu opens a separate local panel. The panel checks the
LIVE session against the same HTTPS API origin and only exposes scoped
file operations. Select an existing business and project to initialize
`inputs`, `outputs` and `reports` in a managed workspace under the local
Windows user profile. External folder controls are disabled. Existing external
mappings and their files are left on disk and ignored.

The filesystem boundary relies on a private Windows profile with its standard
access controls and trusts processes running as that Windows user or an
administrator. Shared folders, redirected network profiles and directories
writable by untrusted processes are unsupported. The desktop checks for a
local user-profile path, rejects junctions, symlinks and hard-linked project
files, and binds agent grants to the managed project directory identity.
These checks do not provide handle-relative isolation against another program
with permission to modify that profile.
The panel shows both managed paths. Use **Open project folder in Explorer** to
open the selected project. Use **Revoke project access** to remove both grants
for that project while keeping the desktop enrolled.

The panel supports text preview, file and folder creation, rename, and
confirmed removal of files or empty folders to the Recycle Bin. Text edits
show the current content and a proposed replacement. Saving compares a
revision hash and rejects stale changes. Exports save the project goal under
`inputs`, completed task summaries with source task and agent IDs under
`outputs`, and the persisted final report under `reports`. Storage checks
apply a 100 MiB and 5,000-entry project limit to writes made by Fluxus. Files
modified by other local programs are counted on the next check. Keep folders
under the signed-in Windows user's control. Local paths and file bytes never
go to the hosted renderer. Ollama requires a separate connector.

For the automated native smoke test, set `FLUXUS_ELECTRON_BINARY` to the
official unpacked Electron executable and run
`node desktop/workspace-smoke.cjs` from the repository root. It uses the
repository's Playwright installation, synthetic LIVE API responses and a
disposable local profile.

## Local Runtime enrollment

Open **Fluxus → Project workspace**, select a business, and register this
desktop. The desktop keeps the device proof in OS-protected storage. The
backend binds the device to the current account and business membership. The
panel shows the last authenticated status check and can revoke this desktop.

Choose the project and explicitly enable read or write permission for its
managed workspace. Earlier external-folder grants require renewed consent.
Replacing the managed directory invalidates its existing grant. Removing
registration leaves workspace files intact.

The local operation module reads and changes bounded project files. It
requires confirmation of each proposed write, rejects expired operations and
stale edits, and remembers completed write outcomes after restart. An
interrupted write without a recorded result stays unknown. On history refresh,
Desktop can remove a leftover publication link when the operation journal,
project and file identities, link count and revision all agree. If evidence
is missing or mismatched, the panel indicates that review is required.
A verified local file leaves the server outcome unchanged.

For Engine delivery, use the same signed-in account to bind the project in
Desktop and authorize its managed run in Fluxus. As the business owner, grant
the agent its exact `workspace.*` capabilities in **Agents → Execution
capabilities → Local Runtime access**. Grant the device access to the
project's managed folder in Desktop. Apply Alembic `0025_runtime_operations` and configure the
existing server-side integration encryption key in both API and worker.
Click **Start project runtime** and leave the native workspace panel open
with that project selected while the run executes. Pause/resume controls and
budgets still belong to the existing run. The task can wait up to 85 seconds
for an operation. The server does not deliver writes again after start.
Desktop confirmation currently handles small text changes whose preview fits
in the native dialog. Stopping polling does not interrupt a write already
authorized and started.

Device history shows operation status and task generation after re-opening
the panel. The final report lists artifacts from successful writes of the
completed attempt. File contents never appear in history or the report.

To run the connected acceptance test on Windows, set `FLUXUS_ELECTRON_BINARY`
to the pinned unpacked `electron.exe` and use the repository's isolated
PostgreSQL test setup. From the repository root, run
`py -3 -m pytest --pg-base-url <isolated-loopback-url> backend/tests/test_runtime_workforce.py -q -s`.
The acceptance test starts an isolated HTTPS API, uses deterministic model
responses and verifies that the real workspace panel reopens the files and
operation history after restart. The harness supplies the test session and
responses to native dialogs. Optionally set `FLUXUS_RUNTIME_EVIDENCE_DIR` to
an existing directory and `FLUXUS_RUNTIME_SCREENSHOT` to a PNG output path.

To include the conversational web UI in the same test, build the LIVE frontend
with `NEXT_PUBLIC_API_URL=https://127.0.0.1:3288` and
`NEXT_PUBLIC_ALLOW_INSECURE_API=1` for the local fixture. Start it on a local
port and set `FLUXUS_ACCEPTANCE_WEB_UI_PORT` to that port. The test serves the
web build and API under its ephemeral loopback HTTPS origin. With a screenshot
path configured, it saves the Business Architect and the desktop and mobile
project dialogue alongside the workspace capture.

The builder produces unsigned test artifacts. Signing, updates and public
distribution are outside this build. Before distribution, test installation,
login, navigation, restart and uninstall in a disposable Windows profile
against an authorized LIVE HTTPS origin. Preserve the profile during uninstall.
