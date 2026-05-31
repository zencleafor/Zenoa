#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");

const releaseBundleDir = path.join(process.cwd(), "release", "bundle");

if (!fs.existsSync(releaseBundleDir)) {
  console.log("Finalize release: bundle directory not found.");
  process.exit(0);
}

const entries = fs.readdirSync(releaseBundleDir, { withFileTypes: true });
let removedCount = 0;

for (const entry of entries) {
  const name = entry.name;
  const fullPath = path.join(releaseBundleDir, name);
  const keepSetupExe = /^Zenoa Setup .*\.exe$/i.test(name);
  const keepZip = /^Zenoa-.*-win\.zip$/i.test(name);
  const keep = keepSetupExe || keepZip;
  if (keep) {
    continue;
  }
  fs.rmSync(fullPath, { recursive: true, force: true });
  removedCount += 1;
}

console.log(`Finalize release: removed ${removedCount} non-final artifact entries.`);
