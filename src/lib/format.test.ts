import { describe, expect, it } from "vitest";
import { byteUnits, elapsedSince, formatBytes, formatElapsed, formatUptime, timeAgo } from "./format";

describe("formatElapsed", () => {
  it("uses m:ss under an hour and h:mm:ss above", () => {
    expect(formatElapsed(0)).toBe("0:00");
    expect(formatElapsed(42_000)).toBe("0:42");
    expect(formatElapsed(12 * 60_000 + 5_000)).toBe("12:05");
    expect(formatElapsed(3_729_000)).toBe("1:02:09");
  });

  it("never goes negative (clock skew)", () => {
    expect(formatElapsed(-5_000)).toBe("0:00");
  });
});

describe("elapsedSince", () => {
  it("times from a timestamp", () => {
    expect(elapsedSince("2026-10-03T12:00:00Z", Date.parse("2026-10-03T12:12:05Z"))).toBe("12:05");
  });
});

describe("timeAgo", () => {
  const now = Date.parse("2026-10-03T12:00:00Z");
  it("buckets", () => {
    expect(timeAgo("2026-10-03T12:00:00Z", now)).toBe("just now");
    expect(timeAgo("2026-10-03T11:59:18Z", now)).toBe("42s ago");
    expect(timeAgo("2026-10-03T11:55:00Z", now)).toBe("5m ago");
    expect(timeAgo("2026-10-03T09:00:00Z", now)).toBe("3h ago");
    expect(timeAgo("2026-09-30T12:00:00Z", now)).toBe("3d ago");
    expect(timeAgo(null, now)).toBe("never");
  });
});

describe("formatBytes", () => {
  it("uses decimal units", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(14_000_000_000)).toBe("14.0 GB");
    expect(formatBytes(312_000_000_000)).toBe("312 GB");
    expect(formatBytes(null)).toBe("—");
  });

  it("matches each OS's own tools", () => {
    const mem48 = 48 * 1024 ** 3;
    expect(formatBytes(mem48, byteUnits("macos", "memory"))).toBe("48.0 GB");
    expect(formatBytes(mem48, byteUnits("windows", "memory"))).toBe("48.0 GB");
    expect(formatBytes(mem48, byteUnits("linux", "memory"))).toBe("48.0 GiB");
    expect(formatBytes(500_000_000_000, byteUnits("macos", "disk"))).toBe("500 GB");
    expect(formatBytes(500_000_000_000, byteUnits("windows", "disk"))).toBe("466 GB");
    expect(formatBytes(500_000_000_000, byteUnits("linux", "disk"))).toBe("466 GiB");
    expect(formatBytes(mem48, byteUnits(null, "memory"))).toBe("51.5 GB");
  });
});

describe("formatUptime", () => {
  it("is compact", () => {
    expect(formatUptime(9 * 86400 + 4 * 3600)).toBe("9d 4h");
    expect(formatUptime(3 * 3600 + 120)).toBe("3h 2m");
    expect(formatUptime(300)).toBe("5m");
  });
});
