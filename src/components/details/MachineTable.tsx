import type { MachineView } from "../../bindings/MachineView";
import { useNow } from "../../hooks";
import { diagnosticWarnings } from "../../lib/diagnostics";
import { machineNeedsChanges } from "../../lib/desired";
import { formatBytes, timeAgo } from "../../lib/format";
import { diskUsedFraction, primaryDisk } from "../../lib/health";
import { activityCounts } from "../../lib/status";
import { useUi } from "../../store";
import { Card, EmptyLine } from "../ui";
import { Icon } from "../icons";

const OS_LABEL = { macos: "macOS", linux: "Linux", windows: "Windows", other: "Other" } as const;

export type MachineSeverity = "alert" | "warn" | "ok";

export interface MachineRowStatus {
  severity: MachineSeverity;
  rank: number;
  label: string;
  note?: string;
}

export function machineRowStatus(m: MachineView, now: number): MachineRowStatus {
  if (m.connection.kind === "offline") {
    return { severity: "alert", rank: 0, label: "Offline", note: "no response" };
  }
  if (m.connection.kind === "error") {
    return { severity: "alert", rank: 0, label: "SSH error" };
  }
  const alert = m.monitoring.alerts[0];
  if (alert) {
    const label = alert.kind === "offline" ? "Offline" : "Low disk";
    return { severity: "alert", rank: 1, label, note: shortAge(alert.since, now) };
  }
  const warns = diagnosticWarnings(m);
  if (warns.length > 0) {
    const tsWarn = warns.find((w) => w.id === "tailscale-version");
    if (tsWarn) return { severity: "warn", rank: 2, label: "Update Tailscale" };
    return { severity: "warn", rank: 2, label: warns[0].title };
  }
  if (m.connection.kind === "stale") {
    return { severity: "warn", rank: 3, label: "Stale" };
  }
  if (machineNeedsChanges(m)) {
    return { severity: "warn", rank: 3, label: "Needs update" };
  }
  if (m.connection.kind === "disabled") {
    return { severity: "ok", rank: 5, label: "Disabled" };
  }
  if (m.connection.kind === "pending") {
    return { severity: "ok", rank: 4, label: "Checking…" };
  }
  return { severity: "ok", rank: 4, label: "Healthy" };
}

function shortAge(iso: string, now: number): string {
  const secs = Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function tailscaleInfo(m: MachineView): { text: string; outdated: boolean } {
  const ver = m.diagnostics?.checks.find((c) => c.id === "tailscale-version");
  if (ver && ver.value && ver.status !== "unknown") {
    const match = ver.value.match(/\d+\.\d+(?:\.\d+)?/);
    return { text: match ? match[0] : ver.value, outdated: ver.status === "warn" && !m.diagnostics?.stale };
  }
  if (m.tailnet) return { text: m.tailnet.online ? "Online" : "Offline", outdated: false };
  return { text: "—", outdated: false };
}

function lastSeenIso(m: MachineView): string | null {
  switch (m.connection.kind) {
    case "connected":
    case "stale":
      return m.connection.checkedAt;
    case "offline":
      return m.connection.lastSeen ?? m.tailnet?.lastSeen ?? null;
    default:
      return m.health?.asOf ?? m.tailnet?.lastSeen ?? null;
  }
}

export function sortMachinesBySeverity(machines: MachineView[], now: number): MachineView[] {
  return [...machines].sort((a, b) => {
    const sa = machineRowStatus(a, now).rank;
    const sb = machineRowStatus(b, now).rank;
    if (sa !== sb) return sa - sb;
    return a.displayName.localeCompare(b.displayName);
  });
}

function shortOsLabel(m: MachineView): string | null {
  const raw = m.osVersion ?? (m.os ? OS_LABEL[m.os] : null);
  if (!raw) return null;
  return raw.replace(/^Microsoft\s+/i, "").replace(/\s+\d+\.\d+\.\d+$/, "");
}

export function MachineTable({ machines, totalCount }: { machines: MachineView[]; totalCount?: number }) {
  const select = useUi((s) => s.select);
  const now = useNow();
  const sorted = sortMachinesBySeverity(machines, now);

  if (!sorted.length) {
    return (
      <Card className="overflow-hidden">
        <EmptyLine>No machines match the current filter.</EmptyLine>
      </Card>
    );
  }

  return (
    <Card className="overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[660px] border-collapse text-[12.5px]">
          <thead>
            <tr className="border-b border-line text-left text-[11.5px] font-medium text-ink-2">
              <th scope="col" className="py-2 pr-3 pl-3.5 font-medium">Machine</th>
              <th scope="col" className="px-2.5 py-2 font-medium">
                <span className="inline-flex items-center gap-1 text-ink">Status <Icon name="chevron-down" size={11} /></span>
              </th>
              <th scope="col" className="px-2.5 py-2 text-right font-medium">Runners</th>
              <th scope="col" className="px-2.5 py-2 text-right font-medium">Working</th>
              <th scope="col" className="px-2.5 py-2 font-medium">Tailscale</th>
              <th scope="col" className="px-2.5 py-2 text-right font-medium">Disk free</th>
              <th scope="col" className="px-2.5 py-2 text-right font-medium">Last seen</th>
              <th scope="col" className="w-8 pr-2.5 pl-1"><span className="sr-only">Open</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {sorted.map((m) => {
              const st = machineRowStatus(m, now);
              const counts = activityCounts(m.runners);
              const total = m.runners.length;
              const online = counts.busy + counts.idle;
              const ts = tailscaleInfo(m);
              const disk = primaryDisk(m.health);
              const usedFrac = diskUsedFraction(disk);
              const freePct = usedFrac == null ? null : Math.max(0, Math.min(100, (1 - usedFrac) * 100));
              const diskLow = freePct != null && freePct < 10;
              const seen = lastSeenIso(m);
              const offline = m.connection.kind === "offline";
              const osLabel = shortOsLabel(m);

              return (
                <tr
                  key={m.id}
                  className="group hover:bg-hover"
                  onClick={() => select({ kind: "machine", id: m.id })}
                >
                  <td className="h-[34px] py-0 pr-3 pl-3.5 whitespace-nowrap">
                    <button
                      type="button"
                      className="flex max-w-[280px] items-baseline gap-1.5 text-left"
                      onClick={(e) => { e.stopPropagation(); select({ kind: "machine", id: m.id }); }}
                    >
                      <span className="shrink-0 font-medium text-ink">{m.displayName}</span>
                      {osLabel && <span className="min-w-0 truncate text-[11.5px] text-ink-3">{osLabel}</span>}
                    </button>
                  </td>
                  <td className="h-[34px] px-2.5 py-0 whitespace-nowrap">
                    <span className={st.severity === "alert" ? "font-medium text-bad" : st.severity === "warn" ? "font-medium text-warn" : "text-ink-2"}>
                      {st.label}
                    </span>
                    {st.note && <span className="ml-1.5 text-[11.5px] text-ink-3">{st.note}</span>}
                  </td>
                  <td className={`h-[34px] px-2.5 py-0 text-right tabular whitespace-nowrap ${offline || online < total ? "text-ink-3" : "text-ink"}`}>
                    {total > 0 ? `${online} / ${total}` : "—"}
                  </td>
                  <td className="h-[34px] px-2.5 py-0 text-right tabular whitespace-nowrap text-ink-3">
                    {offline || total === 0 ? "—" : (
                      <span>
                        <span className={counts.busy > 0 ? "font-medium text-accent" : "text-ink-2"}>{counts.busy}</span>
                        {" of "}
                        {total}
                      </span>
                    )}
                  </td>
                  <td className={`h-[34px] px-2.5 py-0 font-mono text-[11.5px] whitespace-nowrap ${ts.outdated ? "text-warn" : "text-ink-2"}`}>
                    {ts.text}
                  </td>
                  <td className="h-[34px] px-2.5 py-0 text-right tabular whitespace-nowrap">
                    {disk && freePct != null ? (
                      <div className="inline-flex items-center justify-end gap-2">
                        <div className="h-1 w-12 overflow-hidden rounded-full bg-sunken">
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${Math.max(4, freePct)}%`,
                              background: diskLow ? "var(--bad)" : "var(--muted)",
                            }}
                          />
                        </div>
                        <span className={`min-w-[94px] text-right text-[12px] ${diskLow ? "font-medium text-bad" : "text-ink"}`}>
                          {formatBytes(disk.availableBytes)} · {freePct < 10 ? freePct.toFixed(1) : Math.round(freePct)}%
                        </span>
                      </div>
                    ) : (
                      <span className="text-ink-3">—</span>
                    )}
                  </td>
                  <td className={`h-[34px] px-2.5 py-0 text-right text-[12px] tabular whitespace-nowrap ${offline ? "font-medium text-bad" : "text-ink-3"}`}>
                    {seen ? timeAgo(seen, now) : "—"}
                  </td>
                  <td className="h-[34px] py-0 pr-2.5 pl-1 text-right text-ink-3">
                    <span className="inline-flex size-5 items-center justify-center rounded-md opacity-60 group-hover:opacity-100">
                      <Icon name="ellipsis" size={13} />
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-3.5 py-2 text-[11.5px] text-ink-3">
        <span>
          {sorted.length}{totalCount != null && totalCount !== sorted.length ? ` of ${totalCount}` : ""} {sorted.length === 1 ? "machine" : "machines"} · sorted by severity
        </span>
        <span>Checked every 60s</span>
      </div>
    </Card>
  );
}
