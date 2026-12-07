import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildUpdateManifest, sha256File } from "./generate-update-manifest.mjs";

test("sha256File hashes file contents deterministically", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "manifest-test-"));
  try {
    const file = path.join(dir, "sample.bin");
    writeFileSync(file, "hello world");
    assert.equal(
      sha256File(file),
      "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("buildUpdateManifest produces valid manifest and rejects bad inputs", () => {
  const manifest = buildUpdateManifest({
    version: "0.2.0",
    url: "https://github.com/aarondfrancis/fleet/releases/download/v0.2.0/Fleet_0.2.0_universal.app.tar.gz",
    dmgUrl: "https://github.com/aarondfrancis/fleet/releases/download/v0.2.0/Fleet_0.2.0_universal.dmg",
    sha256: "B94D27B9934D3E08A52E52D7DA7DABFAC484EFE37A5380EE9088F7ACE2EFCDE9",
    notes: "First DMG release",
    pubDate: "2026-12-06T00:00:00Z",
  });

  assert.deepEqual(manifest, {
    version: "0.2.0",
    pubDate: "2026-12-06T00:00:00Z",
    url: "https://github.com/aarondfrancis/fleet/releases/download/v0.2.0/Fleet_0.2.0_universal.app.tar.gz",
    sha256: "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9",
    dmgUrl: "https://github.com/aarondfrancis/fleet/releases/download/v0.2.0/Fleet_0.2.0_universal.dmg",
    notes: "First DMG release",
  });

  assert.throws(() =>
    buildUpdateManifest({
      version: "not-semver",
      url: "https://example.com/a.tar.gz",
      sha256: "a".repeat(64),
    }),
  );

  assert.throws(() =>
    buildUpdateManifest({
      version: "0.2.0",
      url: "http://example.com/a.tar.gz",
      sha256: "a".repeat(64),
    }),
  );

  assert.throws(() =>
    buildUpdateManifest({
      version: "0.2.0",
      url: "https://example.com/a.tar.gz",
      sha256: "short",
    }),
  );
});
