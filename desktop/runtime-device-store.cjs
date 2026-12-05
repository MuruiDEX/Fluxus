const { safeStorage } = require("electron");
const { createHash, randomBytes } = require("node:crypto");
const { readFile, writeFile, unlink } = require("node:fs/promises");
const { join } = require("node:path");

function deviceStore(profile, origin) {
  const file = (user, business) => join(profile, "runtime-device-" +
    createHash("sha256").update(JSON.stringify([origin, user, business])).digest("hex") + ".bin");
  async function read(user, business) {
    const location = file(user, business);
    let encrypted;
    try { encrypted = await readFile(location); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
    return JSON.parse(safeStorage.decryptString(encrypted));
  }

  async function enroll(user, business) {
    if (!safeStorage.isEncryptionAvailable()
      || safeStorage.getSelectedStorageBackend?.() === "basic_text") {
      throw new Error("OS-protected credential storage is unavailable.");
    }
    const existing = await read(user, business);
    if (existing) return existing;
    const device = { id: randomBytes(16).toString("hex"), proof: randomBytes(32).toString("hex") };
    await writeFile(file(user, business), safeStorage.encryptString(JSON.stringify(device)), { flag: "wx" });
    return device;
  }

  async function forget(user, business) {
    await unlink(file(user, business)).catch(error => { if (error.code !== "ENOENT") throw error; });
  }
  return { read, enroll, forget };
}

module.exports = { deviceStore };
