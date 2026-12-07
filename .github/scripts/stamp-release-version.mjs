#!/usr/bin/env node
/**
 * Stamps the release version (from a `vX.Y.Z` tag) into Cargo.toml,
 * package.json, and src-tauri/tauri.conf.json during CI release builds.
 */
import { readFileSync, writeFileSync } from "node:fs";

const rawTag = process.argv[2];
if (!rawTag || !/^v?\d+\.\d+\.\d+$/.test(rawTag)) {
  console.error("Usage: stamp-release-version.mjs <vX.Y.Z>");
  process.exit(2);
}
const version = rawTag.replace(/^v/, "");

// 1. Cargo.toml ([workspace.package] version)
const cargoPath = "Cargo.toml";
const cargo = readFileSync(cargoPath, "utf8");
const updatedCargo = cargo.replace(
  /(\[workspace\.package\][\s\S]*?^version\s*=\s*)"[^"]+"/m,
  `$1"${version}"`,
);
if (updatedCargo === cargo && !cargo.includes(`version = "${version}"`)) {
  throw new Error("Could not find [workspace.package] version in Cargo.toml");
}
writeFileSync(cargoPath, updatedCargo, "utf8");

// 2. package.json
const pkgPath = "package.json";
const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
pkg.version = version;
writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");

// 3. src-tauri/tauri.conf.json
const tauriPath = "src-tauri/tauri.conf.json";
const tauri = JSON.parse(readFileSync(tauriPath, "utf8"));
tauri.version = version;
writeFileSync(tauriPath, `${JSON.stringify(tauri, null, 2)}\n`, "utf8");

console.log(`Stamped version ${version} into Cargo.toml, package.json, and src-tauri/tauri.conf.json`);
