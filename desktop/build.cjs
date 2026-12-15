const { createHash } = require("node:crypto");
const { createReadStream } = require("node:fs");
const { writeFile } = require("node:fs/promises");
const { basename, resolve } = require("node:path");
const { Arch, Platform, build } = require("electron-builder");
const { devDependencies } = require("./package.json");
const electronChecksums = require("electron/checksums.json");
const { applicationOrigin } = require("./origin.cjs");

async function sha256(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function packageWindows() {
  const origin = applicationOrigin(process.env.FLUXUS_DESKTOP_ORIGIN);
  const output = process.env.FLUXUS_WINDOWS_OUTPUT || "../artifacts/demo-0.2/release-windows";
  const archive = `electron-v${devDependencies.electron}-win32-x64.zip`;
  const checksum = electronChecksums[archive];
  if (!checksum) throw new Error("The pinned Electron archive has no package checksum.");
  const localArchive = process.env.FLUXUS_ELECTRON_ARCHIVE;
  if (localArchive && await sha256(localArchive) !== checksum) {
    throw new Error("The local Electron archive does not match the pinned package checksum.");
  }
  const files = await build({
    targets: Platform.WINDOWS.createTarget("nsis", Arch.x64),
    config: {
      appId: "com.fluxus.businessos",
      ...(localArchive ? { electronDist: resolve(localArchive) } : {
        electronDownload: { checksums: { [archive]: checksum } },
      }),
      directories: { output },
      files: [
        "main.cjs", "origin.cjs", "workspaces.cjs", "workspace-window.cjs",
        "explorer.cjs", "explorer-preload.cjs", "explorer.html", "explorer.js", "explorer.css",
        "local-runtime.cjs", "runtime-device-store.cjs",
        "project-preload.cjs", "workspace-preload.cjs", "workspace.html", "workspace.css", "workspace-ui.js",
        "fluxus.ico", "package.json",
      ],
      extraMetadata: { fluxusOrigin: origin },
      win: { icon: "fluxus.ico", artifactName: "Fluxus-${version}-win-${arch}-setup.${ext}" },
      nsis: { perMachine: false, deleteAppDataOnUninstall: false },
    },
  });
  const installer = files.find((file) => file.endsWith("-setup.exe"));
  if (!installer) throw new Error("The Windows installer artifact was not produced.");
  await writeFile(`${installer}.sha256`, `${await sha256(installer)}  ${basename(installer)}\n`);
}

packageWindows().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
