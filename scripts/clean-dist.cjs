#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");

const repoRoot = process.cwd();
const distPath = path.join(repoRoot, "dist");

if (fs.existsSync(distPath)) {
  fs.rmSync(distPath, { recursive: true, force: true });
}

fs.mkdirSync(distPath, { recursive: true });
console.log("Clean dist: complete");
