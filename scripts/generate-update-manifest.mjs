#!/usr/bin/env node
/**
 * Generates and validates `latest.json` for Fleet's custom GitHub
 * Releases auto-updater.
 *
 * Usage:
 *   node scripts/generate-update-manifest.mjs \
 *     --version 0.2.0 \
 *     --archive path/to/Fleet_0.2.0_universal.app.tar.gz \
 *     --url https://github.com/owner/repo/releases/download/v0.2.0/Fleet_0.2.0_universal.app.tar.gz \
 *     --dmg-url https://github.com/owner/repo/releases/download/v0.2.0/Fleet_0.2.0_universal.dmg \
 *     --notes "Release notes" \
 *     --output path/to/latest.json
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SEMVER_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

const SHA256_PATTERN = /^[0-9a-f]{64}$/;

export function sha256File(filePath) {
  const hash = createHash("sha256");
  hash.update(readFileSync(filePath));
  return hash.digest("hex");
}

function assertHttpsUrl(value, label) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${label} is not a valid URL: ${value}`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`${label} must use https: ${value}`);
  }
}

export function buildUpdateManifest({ version, url, sha256, dmgUrl, notes, pubDate }) {
  if (typeof version !== "string" || !SEMVER_PATTERN.test(version)) {
    throw new Error(`Invalid SemVer version: ${version}`);
  }
  assertHttpsUrl(url, "url");
  if (dmgUrl !== undefined && dmgUrl !== "") {
    assertHttpsUrl(dmgUrl, "dmgUrl");
  }
  const normalizedSha = typeof sha256 === "string" ? sha256.trim().toLowerCase() : "";
  if (!SHA256_PATTERN.test(normalizedSha)) {
    throw new Error(`Invalid SHA-256 checksum: ${sha256}`);
  }

  const manifest = {
    version,
    pubDate: pubDate ?? new Date().toISOString(),
    url,
    sha256: normalizedSha,
  };
  if (dmgUrl) {
    manifest.dmgUrl = dmgUrl;
  }
  if (notes !== undefined && notes !== "") {
    manifest.notes = notes;
  }
  return manifest;
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith("--")) {
      throw new Error(`Unexpected positional argument: ${key}`);
    }
    const value = argv[i + 1];
    if (value === undefined) {
      throw new Error(`Missing value for ${key}`);
    }
    args[key.slice(2)] = value;
    i += 1;
  }
  return args;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.version || !args.archive || !args.url || !args.output) {
    console.error(
      "Usage: generate-update-manifest.mjs --version <semver> --archive <path> --url <https-url> --output <path> [--dmg-url <https-url>] [--notes <text>] [--pub-date <rfc3339>]",
    );
    process.exit(2);
  }

  const sha256 = sha256File(args.archive);
  const manifest = buildUpdateManifest({
    version: args.version,
    url: args.url,
    sha256,
    dmgUrl: args["dmg-url"],
    notes: args.notes,
    pubDate: args["pub-date"],
  });
  writeFileSync(args.output, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  console.log(`Wrote update manifest to ${args.output} (v${manifest.version}, sha256=${manifest.sha256})`);
}
