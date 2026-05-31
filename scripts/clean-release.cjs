#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");

const releaseRoots = [path.join(process.cwd(), "release"), path.join(process.cwd(), "release-bundle")];
let removedAny = false;

for (const releasePath of releaseRoots) {
  if (!fs.existsSync(releasePath)) {
    continue;
  }
  try {
    fs.rmSync(releasePath, { recursive: true, force: true });
    removedAny = true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Clean release failed for ${releasePath}: ${message}`);
    console.error("Close any running packaged Zenoa instances and retry.");
    process.exit(1);
  }
}

if (removedAny) {
  console.log("Clean release: complete");
} else {
  console.log("Clean release: nothing to remove");
}
