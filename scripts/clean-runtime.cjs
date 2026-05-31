#!/usr/bin/env node
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const appDataRoot = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
const runtimeRoot = path.join(appDataRoot, "Zenoa");
const keepEntries = new Set(["user-data", "logs", "output", "models"]);

function ensureSafeRuntimeRoot(dirPath) {
  const normalized = path.normalize(dirPath);
  const baseName = path.basename(normalized);
  if (baseName !== "Zenoa") {
    throw new Error(`Refusing to clean unexpected path: ${normalized}`);
  }
}

function removePath(targetPath) {
  try {
    fs.rmSync(targetPath, { recursive: true, force: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`Could not remove ${targetPath}: ${message}`);
  }
}

function main() {
  if (!fs.existsSync(runtimeRoot)) {
    console.log("No runtime folder found. Nothing to clean.");
    return;
  }
  ensureSafeRuntimeRoot(runtimeRoot);
  const entries = fs.readdirSync(runtimeRoot, { withFileTypes: true });
  let totalRemoved = 0;
  for (const entry of entries) {
    if (keepEntries.has(entry.name)) {
      continue;
    }
    removePath(path.join(runtimeRoot, entry.name));
    totalRemoved += 1;
  }
  console.log(`Runtime cleanup complete. Removed ${totalRemoved} runtime entries.`);
  console.log("Kept: <runtime>/user-data, <runtime>/logs, <runtime>/output, <runtime>/models");
}

main();
