#!/usr/bin/env node
const cp = require("node:child_process");
const electronBinary = require("electron");

delete process.env.ELECTRON_RUN_AS_NODE;
const childEnv = { ...process.env };
delete childEnv.ELECTRON_RUN_AS_NODE;

const args = process.argv.slice(2);
const child = cp.spawn(electronBinary, args, {
  stdio: "inherit",
  windowsHide: false,
  env: childEnv
});

child.on("close", (code, signal) => {
  if (code === null) {
    console.error(`Electron exited with signal: ${signal}`);
    process.exit(1);
  }
  process.exit(code);
});
