#!/usr/bin/env node
import { copyFileSync, existsSync, lstatSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

function run(command, args, options = {}) {
  return execFileSync(command, args, {
    encoding: "utf8",
    ...options,
  });
}

function runLogged(command, args) {
  execFileSync(command, args, {
    stdio: "inherit",
  });
}

function collectDmgPaths(inputPath, output) {
  if (!existsSync(inputPath)) {
    return;
  }

  const stats = lstatSync(inputPath);
  if (stats.isFile()) {
    if (inputPath.endsWith(".dmg")) {
      output.add(path.resolve(inputPath));
    }
    return;
  }

  if (!stats.isDirectory()) {
    return;
  }

  const discoveredPaths = run("find", [
    inputPath,
    "-type",
    "f",
    "-path",
    "*/bundle/dmg/*.dmg",
  ]);

  for (const discoveredPath of discoveredPaths.split(/\r?\n/)) {
    if (discoveredPath) {
      output.add(path.resolve(discoveredPath));
    }
  }
}

function readDmgFormat(dmgPath) {
  const imageInfo = run("hdiutil", ["imageinfo", dmgPath]);
  const formatMatch = imageInfo.match(/^Format:\s+(\S+)$/m);
  return formatMatch?.[1] ?? "UDZO";
}

function markInvisible(targetPath) {
  if (!existsSync(targetPath)) {
    return;
  }

  runLogged("xcrun", ["SetFile", "-a", "V", targetPath]);

  try {
    runLogged("chflags", ["hidden", targetPath]);
  } catch {
    // SetFile carries the important Finder invisibility bit. chflags is best-effort.
  }
}

function markInvisibleRecursive(targetPath) {
  if (!existsSync(targetPath)) {
    return;
  }

  markInvisible(targetPath);
  if (!lstatSync(targetPath).isDirectory()) {
    return;
  }

  for (const entry of readdirSync(targetPath, { withFileTypes: true })) {
    markInvisibleRecursive(path.join(targetPath, entry.name));
  }
}

function postprocessDmg(dmgPath) {
  const absoluteDmgPath = path.resolve(dmgPath);
  const tempDir = mkdtempSync(path.join(os.tmpdir(), "runner-dashboard-dmg-postprocess-"));
  const readWriteDmgPath = path.join(tempDir, "working.dmg");
  const fixedDmgPath = path.join(tempDir, "fixed.dmg");
  const mountPoint = path.join(tempDir, "mount");
  const originalFormat = readDmgFormat(absoluteDmgPath);
  let mounted = false;

  try {
    console.log(`Post-processing DMG metadata: ${absoluteDmgPath}`);
    runLogged("hdiutil", ["convert", absoluteDmgPath, "-format", "UDRW", "-ov", "-o", readWriteDmgPath]);

    runLogged("mkdir", ["-p", mountPoint]);
    runLogged("hdiutil", [
      "attach",
      readWriteDmgPath,
      "-readwrite",
      "-noverify",
      "-noautoopen",
      "-nobrowse",
      "-mountpoint",
      mountPoint,
    ]);
    mounted = true;

    markInvisibleRecursive(path.join(mountPoint, ".background"));
    markInvisible(path.join(mountPoint, ".VolumeIcon.icns"));
    markInvisible(path.join(mountPoint, ".DS_Store"));

    runLogged("hdiutil", ["detach", mountPoint, "-quiet"]);
    mounted = false;

    runLogged("hdiutil", [
      "convert",
      readWriteDmgPath,
      "-format",
      originalFormat,
      "-ov",
      "-o",
      fixedDmgPath,
    ]);

    copyFileSync(fixedDmgPath, absoluteDmgPath);
  } finally {
    if (mounted) {
      try {
        runLogged("hdiutil", ["detach", mountPoint, "-quiet"]);
      } catch {
        // Best-effort cleanup for a partially processed image.
      }
    }

    rmSync(tempDir, { recursive: true, force: true });
  }
}

if (process.platform !== "darwin") {
  console.log("Skipping DMG post-processing on non-macOS host.");
  process.exit(0);
}

const requestedPaths = process.argv.slice(2);
const searchRoots = requestedPaths.length > 0 ? requestedPaths : [path.join(process.cwd(), "target")];
const dmgPaths = new Set();

for (const searchRoot of searchRoots) {
  collectDmgPaths(searchRoot, dmgPaths);
}

if (dmgPaths.size === 0) {
  console.log("No DMG files found to post-process.");
  process.exit(0);
}

for (const dmgPath of [...dmgPaths].sort()) {
  postprocessDmg(dmgPath);
}
