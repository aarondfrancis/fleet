import type { OsFamily } from "../bindings/OsFamily";

/** Elapsed time as a steady timer: `0:42`, `12:05`, `1:02:09`. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** Time since `iso` as a steady timer. */
export function elapsedSince(iso: string, now: number): string {
  return formatElapsed(now - Date.parse(iso));
}

/** Wall-clock time without seconds: `3:07 PM`. */
export function formatClock(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** Relative age for "as of" labels: `just now`, `42s ago`, `5m ago`, `3h ago`, `2d ago`. */
export function timeAgo(iso: string | null | undefined, now: number): string {
  if (!iso) return "never";
  const secs = Math.round((now - Date.parse(iso)) / 1000);
  return secs < 5 ? "just now" : `${shortDuration(secs)} ago`;
}

/** A coarse duration: `42s`, `5m`, `3h`, `2d`. */
export function shortDuration(secs: number): string {
  if (secs < 60) return `${Math.max(0, secs)}s`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

export type ByteUnits = { base: 1000 | 1024; names: readonly string[] };

const DECIMAL: ByteUnits = { base: 1000, names: ["B", "KB", "MB", "GB", "TB", "PB"] };
/** Powers of 1024 under the GB names, as Activity Monitor, Task Manager and Explorer show them. */
const BINARY: ByteUnits = { base: 1024, names: DECIMAL.names };
/** Powers of 1024 under IEC names, as `free -h` and `df -h` show them. */
const IEC: ByteUnits = { base: 1024, names: ["B", "KiB", "MiB", "GiB", "TiB", "PiB"] };

/** The units each OS's own tools use, so a size matches what the machine itself shows. */
const OS_UNITS: Record<OsFamily, { memory: ByteUnits; disk: ByteUnits }> = {
  macos: { memory: BINARY, disk: DECIMAL },
  windows: { memory: BINARY, disk: BINARY },
  linux: { memory: IEC, disk: IEC },
  other: { memory: DECIMAL, disk: DECIMAL },
};

export function byteUnits(os: OsFamily | null | undefined, kind: "memory" | "disk"): ByteUnits {
  return OS_UNITS[os ?? "other"][kind];
}

export function formatBytes(bytes: number | null | undefined, units: ByteUnits = DECIMAL): string {
  if (bytes == null) return "—";
  let v = bytes;
  let i = 0;
  while (v >= units.base && i < units.names.length - 1) {
    v /= units.base;
    i++;
  }
  const digits = v >= 100 || i === 0 ? 0 : 1;
  return `${v.toFixed(digits)} ${units.names[i]}`;
}

export function formatPercent(p: number): string {
  return `${Math.round(p)}%`;
}

export function formatUptime(secs: number): string {
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  if (d > 0) return `${d}d ${h}h`;
  const m = Math.floor((secs % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
