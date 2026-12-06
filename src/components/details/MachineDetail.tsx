import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import type { FleetMachineEvent } from "../../bindings/FleetMachineEvent";
import type { FleetView } from "../../bindings/FleetView";
import type { HealthView } from "../../bindings/HealthView";
import type { MachineView } from "../../bindings/MachineView";
import type { RunnerView } from "../../bindings/RunnerView";
import { useNow } from "../../hooks";
import { changes, isBuiltinLabel, operationRunning, requestTargetsMachine } from "../../lib/desired";
import { diagnosticWarnings } from "../../lib/diagnostics";
import { formatBytes, formatClock, formatPercent, timeAgo } from "../../lib/format";
import { diskUsedFraction, memoryUsedFraction, primaryDisk } from "../../lib/health";
import { busySince, runnerStatus } from "../../lib/status";
import { commands, emitEvent, isLive } from "../../lib/tauri";
import { useUi } from "../../store";
import { Button, Callout, Card, Elapsed, EmptyLine, ErrorText, Label, Meter, Pill, Section, StatusDot } from "../ui";
import { Icon } from "../icons";
import { OperationCard, useChange } from "./changes";
import { ChangePanel } from "./ReviewCard";
import { GitHubLink } from "./shared";
import { MachineChanges } from "./MachineChanges";
import { MachineDiagnostics } from "./MachineDiagnostics";
import { MachineFacts } from "./MachineFacts";
import { MachineGlance } from "./MachineGlance";
import { MachinePreferencesForm } from "../MachinePreferencesForm";
import { ActiveAlerts, EventTimeline, MonitoringError } from "./Monitoring";
import { RunnerChecks } from "./RunnerChecks";
import { CopyValue } from "../CopyValue";

const OS_NAME = { macos: "macOS", linux: "Linux", windows: "Windows", other: "Other" } as const;

export function MachineDetail({
  machine: m,
  view,
  onCheck,
  checking,
}: {
  machine: MachineView;
  view: FleetView;
  onCheck?: () => void;
  checking?: boolean;
}) {
  const now = useNow();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [showChecksDetail, setShowChecksDetail] = useState(false);
  const [showAllEvents, setShowAllEvents] = useState(false);
  const change = useChange();
  const d = m.desired;
  const op = view.plan.operation;
  const busy = operationRunning(view);
  const live = isLive(view);

  const until = m.monitoring.maintenanceUntil;
  const pausedUntil = until && Date.parse(until) > now ? until : null;
  const disabled = m.connection.kind === "disabled";
  const maintenance = useMutation({
    mutationFn: () => commands.setMachineMaintenance(m.id, !pausedUntil),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["fleet"] }),
  });

  const hostname = m.tailnet?.hostname !== m.displayName ? m.tailnet?.hostname : null;
  const address = m.tailnet?.dnsName ?? m.host;
  const os = m.osVersion ?? (m.os ? OS_NAME[m.os] : null);

  const pendingChanges = d ? changes(d.plan).length : 0;
  const diagWarns = diagnosticWarnings(m);
  const allChecksPassing =
    m.connection.kind === "connected"
    && (m.tailnet?.online ?? true)
    && !d?.error
    && pendingChanges === 0
    && diagWarns.length === 0
    && m.monitoring.alerts.length === 0;

  const incidents = useMemo(() => groupIncidents(m.monitoring.events), [m.monitoring.events]);
  const checkedAt = m.connection.kind === "connected" || m.connection.kind === "stale" ? m.connection.checkedAt : m.health?.asOf ?? null;
  const inventoryFile = view.plan.inventoryPath?.split("/").pop() ?? "fleet.toml";

  return (
    <div>
      {/* Header */}
      <header className="flex flex-wrap items-center gap-4">
        <div className="flex size-12 shrink-0 items-center justify-center rounded-xl border border-line bg-card text-ink-2 shadow-2xs">
          <Icon name="machine" size={22} />
        </div>
        <div className="min-w-0 flex-1">
          <h1 aria-label={m.displayName} className="truncate text-[24px] leading-[30px] font-semibold tracking-tight selectable">
            <CopyValue value={m.displayName} label="Machine name" showIcon={false} />
          </h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-[13px] text-ink-2">
            {hostname && <><CopyValue value={hostname} label="Hostname" className="font-mono text-[12px]" /><span className="text-ink-3">·</span></>}
            <CopyValue value={address} label="Address" className="font-mono text-[12px]" />
            {os && <><span className="text-ink-3">·</span><span>{os}</span></>}
          </div>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {onCheck && (
            <Button small disabled={!live || checking} onClick={onCheck}>
              <Icon name="refresh" size={13} />
              {checking ? "Checking…" : "Check now"}
            </Button>
          )}
          {live && !disabled && (
            <Button small disabled={maintenance.isPending} onClick={() => maintenance.mutate()}>
              <Icon name="pause" size={13} />
              {maintenance.isPending ? "Saving…" : pausedUntil ? "End maintenance" : "Maintenance for 1 hour"}
            </Button>
          )}
          {live && !editing && (
            <Button small aria-label={`Edit ${m.displayName}`} onClick={() => setEditing(true)}>
              <Icon name="edit" size={13} />
              Edit
            </Button>
          )}
          {live && <IgnoreMachine m={m} view={view} />}
        </div>
      </header>

      {maintenance.isError && <ErrorText error={maintenance.error} className="mt-2" />}
      {pausedUntil && (
        <p className="mt-2 text-[12px] text-ink-2">
          Desktop notifications paused until {formatClock(pausedUntil)}. History and alerts continue.
        </p>
      )}
      {editing && live ? (
        <Card className="mt-4 px-4 py-3">
          <p className="text-[12px] text-ink-2">Personal name and description, saved only on this Mac.</p>
          <MachinePreferencesForm machine={m} close={() => setEditing(false)} />
        </Card>
      ) : m.description && (
        <p className="mt-3 whitespace-pre-wrap break-words text-[12.5px] text-ink-2 selectable">{m.description}</p>
      )}

      {/* Health checks line (collapsed when all passing, expanded when any check fails/warns) */}
      {allChecksPassing ? (
        <div className="mt-5">
          <Card className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3.5 py-2.5 text-[12px] text-ink-2">
            <span className="flex size-[18px] shrink-0 items-center justify-center rounded-full bg-ok/15 text-ok-ink">
              <Icon name="check" size={11} />
            </span>
            <span className="text-[13px] font-medium text-ink">All checks passing</span>
            {m.tailnet && (
              <span className="inline-flex items-center gap-1"><span className="text-ok-ink"><Icon name="check" size={12} /></span>Tailnet online</span>
            )}
            <span className="inline-flex items-center gap-1"><span className="text-ok-ink"><Icon name="check" size={12} /></span>SSH connected</span>
            {d && (
              <span className="inline-flex items-center gap-1"><span className="text-ok-ink"><Icon name="check" size={12} /></span>Inventory matches {inventoryFile}</span>
            )}
            <span className="ml-auto flex items-center gap-3 text-ink-3">
              {checkedAt && <span>Checked {timeAgo(checkedAt, now)}</span>}
              <button
                type="button"
                className="inline-flex items-center gap-1 font-medium text-ink-2 hover:text-ink"
                onClick={() => setShowChecksDetail((v) => !v)}
              >
                {showChecksDetail ? "Hide details" : "Details"}
                <Icon name="chevron-down" size={12} />
              </button>
            </span>
          </Card>
          {showChecksDetail && (
            <div className="mt-3 space-y-4">
              <MachineGlance m={m} />
              <MachineDiagnostics machine={m} />
            </div>
          )}
        </div>
      ) : (
        <div className="mt-5 space-y-3">
          <MachineGlance m={m} />
          <ConnectionNotice m={m} />
        </div>
      )}

      {/* Resources 3-column card */}
      {m.health && <div className="mt-4"><ResourceCard h={m.health} /></div>}

      {op && requestTargetsMachine(op.request, m) && <OperationCard op={op} />}
      {d && <MachineChanges d={d} change={change} live={live && !busy} />}
      <ChangePanel change={change} busy={busy} />
      <MonitoringError view={view} />

      {/* Lower 2-column split: Runners + diagnostics/facts/checks on left, Incidents + Monitoring on right */}
      <div className="mt-5 grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0">
          <div className="mb-2.5 flex items-center gap-2">
            <h2 className="text-[14px] font-semibold text-ink">{m.runners.length === 1 ? "Runner" : "Runners"}</h2>
            <span className="text-[12px] text-ink-3 tabular">{m.runners.length}</span>
          </div>
          {m.runners.length === 0 ? (
            <Card><EmptyLine>No runners on this machine.</EmptyLine></Card>
          ) : (
            <Card className="divide-y divide-line overflow-hidden">
              {m.runners.map((r) => <RunnerSummaryRow key={r.key} runner={r} />)}
            </Card>
          )}

          {!allChecksPassing && <MachineDiagnostics machine={m} />}
          <MachineFacts m={m} inFleet={view.machines.some((x) => x.id === m.id)} />
          {d && (
            <RunnerChecks
              host={d.host.id}
              checks={d.checks}
              checkedAt={d.checksAt}
              running={view.plan.doctorRunning}
              live={live}
              notRun="Read-only over SSH: identity, prerequisites, disk and power settings (and auto-logon for logon-task hosts)."
            />
          )}

          {m.warnings.length > 0 && (
            <Section title="SSH check notes" count={m.warnings.length}>
              <Card className="px-4 py-3 text-[12px] text-ink-2 selectable">
                {m.warnings.map((w) => (
                  <div key={w}>{w}</div>
                ))}
              </Card>
            </Section>
          )}
        </div>

        <div className="min-w-0 space-y-5">
          {/* Incidents */}
          <div>
            <div className="mb-2.5 flex items-center gap-2">
              <h2 className="text-[14px] font-semibold text-ink">Incidents</h2>
              <span className="text-[12px] text-ink-3 tabular">
                {incidents.length > 0 ? `${incidents.length} in 30 days` : "None in 30 days"}
              </span>
            </div>
            <Card className="overflow-hidden">
              {m.monitoring.alerts.length > 0 && <ActiveAlerts alerts={m.monitoring.alerts} view={view} embedded />}
              {incidents.length === 0 ? (
                m.monitoring.alerts.length === 0 && <EmptyLine>No incidents recorded in the last 30 days.</EmptyLine>
              ) : (
                <div className="divide-y divide-line">
                  {incidents.slice(0, 4).map((inc) => (
                    <div
                      key={inc.id}
                      className={`grid grid-cols-[20px_1fr_auto] items-start gap-2.5 px-3.5 py-2.5 ${inc.major ? "bg-warn/5" : ""}`}
                    >
                      <span className="mt-0.5 flex size-5 items-center justify-center rounded-full bg-warn/15 text-warn">
                        <Icon name="alert" size={11} />
                      </span>
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-medium text-ink">{inc.title}</div>
                        <div className="mt-0.5 text-[11.5px] text-ink-2">{inc.window}</div>
                        {inc.detail && <div className="mt-0.5 text-[11.5px] text-ink-3">{inc.detail}</div>}
                      </div>
                      {inc.duration && (
                        <div className="text-right tabular">
                          <div className={`text-[14px] leading-5 font-semibold ${inc.major ? "text-warn" : "text-ink"}`}>{inc.duration}</div>
                          <div className="text-[11px] text-ink-3">{inc.durationUnit}</div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
              <div className="flex items-center justify-between border-t border-line px-3.5 py-2 text-[11.5px] text-ink-3">
                <span>Events kept 30 days, up to 5,000</span>
                <button
                  type="button"
                  className="font-medium text-ink hover:underline"
                  onClick={() => setShowAllEvents((v) => !v)}
                >
                  {showAllEvents ? "Hide events" : "View all events"}
                </button>
              </div>
            </Card>
          </div>

          {showAllEvents && (
            <EventTimeline key={`${view.source}:${m.monitoring.machineKey}`} view={view} machineKey={m.monitoring.machineKey} latest={m.monitoring.events} />
          )}

          {/* Monitoring rules */}
          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <h2 className="text-[14px] font-semibold text-ink">Monitoring</h2>
              <button
                type="button"
                className="inline-flex items-center gap-1 text-[12px] font-medium text-ink hover:underline"
                onClick={() => emitEvent("open-settings")}
              >
                <Icon name="edit" size={12} />
                Settings
              </button>
            </div>
            <Card className="divide-y divide-line overflow-hidden">
              <div className="flex items-center gap-2.5 px-3.5 py-2.5 text-[12.5px]">
                <span className="text-ink-3"><Icon name="wifi-off" size={14} /></span>
                <span className="min-w-0 flex-1 text-ink">Alert after 3 minutes offline</span>
                <span className="text-[11.5px] text-ink-3">
                  {pausedUntil ? "Paused" : view.monitoring.desktopNotifications ? "Desktop" : "In-app"}
                </span>
              </div>
              <div className="flex items-center gap-2.5 px-3.5 py-2.5 text-[12.5px]">
                <span className="text-ink-3"><Icon name="disk" size={14} /></span>
                <span className="min-w-0 flex-1 text-ink">Alert when disk free is below 10%</span>
                <span className="text-[11.5px] text-ink-3">
                  {pausedUntil ? "Paused" : view.monitoring.desktopNotifications ? "Desktop" : "In-app"}
                </span>
              </div>
            </Card>
          </div>
        </div>
      </div>
    </div>
  );
}

function ResourceCard({ h }: { h: HealthView }) {
  const now = useNow();
  const memUsed = memoryUsedFraction(h);
  const disk = primaryDisk(h);
  const usedBytes = h.memoryTotalBytes != null && h.memoryAvailableBytes != null
    ? Math.max(0, h.memoryTotalBytes - h.memoryAvailableBytes)
    : null;
  const alertThreshold = disk ? disk.totalBytes * 0.1 : null;
  const staleNote = h.stale ? <span className="text-[11px] text-warn">as of {timeAgo(h.asOf, now)}</span> : null;

  return (
    <Card className="grid grid-cols-1 divide-y divide-line overflow-hidden md:grid-cols-3 md:divide-x md:divide-y-0">
      <div className="flex min-w-0 flex-col gap-1.5 px-4 py-3">
        <div className="flex items-baseline justify-between gap-2 text-[12px] text-ink-2">
          <span>CPU</span>
          {staleNote ?? (h.logicalCores != null && <span className="text-ink-3">{h.logicalCores} cores</span>)}
        </div>
        <div className={`text-[20px] leading-6 font-semibold tracking-tight tabular ${h.stale ? "opacity-50" : ""}`}>
          {h.cpuPercent == null ? "—" : formatPercent(h.cpuPercent)}
        </div>
        {h.cpuPercent != null && <Meter fraction={h.cpuPercent / 100} stale={h.stale} />}
        <div className="text-[11.5px] text-ink-2">
          {h.loadAverage ? `Load ${h.loadAverage.map((l) => l.toFixed(1)).join(" · ")}` : "Load unavailable"}
        </div>
      </div>

      <div className="flex min-w-0 flex-col gap-1.5 px-4 py-3">
        <div className="flex items-baseline justify-between gap-2 text-[12px] text-ink-2">
          <span>Memory</span>
          {staleNote}
        </div>
        <div className={`text-[20px] leading-6 font-semibold tracking-tight tabular ${h.stale ? "opacity-50" : ""}`}>
          {memUsed == null ? "—" : formatPercent(memUsed * 100)}
        </div>
        {memUsed != null && <Meter fraction={memUsed} stale={h.stale} />}
        <div className="truncate text-[11.5px] text-ink-2">
          {usedBytes != null && h.memoryAvailableBytes != null && h.memoryTotalBytes != null
            ? `${formatBytes(usedBytes)} used · ${formatBytes(h.memoryAvailableBytes)} free of ${formatBytes(h.memoryTotalBytes)}`
            : "Memory unavailable"}
        </div>
      </div>

      <div className="flex min-w-0 flex-col gap-1.5 px-4 py-3">
        <div className="flex items-baseline justify-between gap-2 text-[12px] text-ink-2">
          <span>Disk free</span>
          {staleNote}
        </div>
        <div className={`flex items-baseline gap-1.5 text-[20px] leading-6 font-semibold tracking-tight tabular ${h.stale ? "opacity-50" : ""}`}>
          <span>{disk ? formatBytes(disk.availableBytes) : "—"}</span>
          {disk && <span className="text-[12.5px] font-normal text-ink-3">of {formatBytes(disk.totalBytes)}</span>}
        </div>
        {disk && <Meter fraction={diskUsedFraction(disk) ?? 0} stale={h.stale} />}
        <div className="truncate text-[11.5px] text-ink-2">
          {alertThreshold != null ? `Alert below ${formatBytes(alertThreshold)}` : "Disk not reported"}
        </div>
      </div>
    </Card>
  );
}

function RunnerSummaryRow({ runner: r }: { runner: RunnerView }) {
  const select = useUi((s) => s.select);
  const st = runnerStatus(r);
  const since = busySince(r);
  const version = r.github?.version ?? r.local?.version ?? r.desired?.status?.version;
  const customLabels = (r.desired?.desiredLabels ?? r.github?.labels ?? []).filter((l) => !isBuiltinLabel(l));
  const pillLabel = st.label === "Idle" ? "Ready" : st.label;

  return (
    <div className="px-3.5 py-2 hover:bg-hover/60">
      <button
        type="button"
        onClick={() => select({ kind: "runner", key: r.key })}
        className="flex w-full items-center gap-2.5 text-left"
      >
        <StatusDot tone={st.tone} hollow={st.hollow} size={7} />
        <span className="shrink-0 font-mono text-[12.5px] font-medium text-ink">{r.name}</span>
        {(version || r.github) && (
          <span className="hidden shrink-0 text-[11.5px] text-ink-3 sm:inline">
            {version ? `v${version}` : ""}
            {version && r.github ? " · " : ""}
            {r.github ? `ID ${r.github.id}` : ""}
          </span>
        )}
        {customLabels.length > 0 && (
          <span className="hidden min-w-0 flex-1 flex-wrap items-center gap-1 md:flex">
            {customLabels.map((l) => <Label key={l}>{l}</Label>)}
          </span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-2">
          {since && <span className="font-mono text-[11.5px] font-medium text-busy tabular"><Elapsed since={since} /></span>}
          <Pill tone={st.tone} hollow={st.hollow}>{pillLabel}</Pill>
          <span className="text-ink-3"><Icon name="chevron" size={12} /></span>
        </span>
      </button>
      {r.activity.kind === "busy" && r.currentJob && (
        <div className="mt-1.5 ml-[17px] flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md bg-busy/6 px-2.5 py-1 text-[11.5px]">
          <span className="text-busy"><Icon name="runner" size={12} /></span>
          <span className="truncate font-medium text-ink selectable">{r.currentJob.name}</span>
          <span className="truncate font-mono text-[11px] text-ink-2 selectable">
            {r.currentJob.repo}{r.currentJob.branch ? ` · ${r.currentJob.branch}` : ""}
          </span>
          {r.currentJob.htmlUrl && (
            <GitHubLink url={r.currentJob.htmlUrl} className="ml-auto inline-flex shrink-0 items-center gap-1 text-[11px] text-accent hover:underline">
              GitHub <Icon name="external" size={10} />
            </GitHubLink>
          )}
        </div>
      )}
    </div>
  );
}

interface Incident {
  id: string;
  title: string;
  window: string;
  detail?: string;
  duration?: string;
  durationUnit?: string;
  major: boolean;
}

/** Group consecutive problem/recovery pairs from newest-first events into incidents. */
function groupIncidents(events: FleetMachineEvent[]): Incident[] {
  // Events arrive newest-first; walk chronologically to pair start -> recovery.
  const asc = [...events].reverse();
  const out: Incident[] = [];
  let openOffline: FleetMachineEvent | null = null;
  let openSsh: FleetMachineEvent | null = null;
  let openDisk: FleetMachineEvent | null = null;

  const fmtTime = (iso: string) =>
    new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

  const fmtDuration = (ms: number): { text: string; major: boolean } => {
    const mins = Math.max(1, Math.round(ms / 60_000));
    if (mins < 60) return { text: `${mins}m`, major: false };
    const hours = Math.floor(mins / 60);
    if (hours < 24) return { text: `${hours}h${mins % 60 ? ` ${mins % 60}m` : ""}`, major: hours >= 1 };
    const days = Math.floor(hours / 24);
    return { text: `${days}d${hours % 24 ? ` ${hours % 24}h` : ""}`, major: true };
  };

  for (const ev of asc) {
    if (ev.kind === "offline") {
      openOffline = ev;
    } else if (ev.kind === "online" && openOffline) {
      const dur = fmtDuration(Math.max(0, Date.parse(ev.at) - Date.parse(openOffline.at)));
      out.push({
        id: openOffline.id,
        title: "Offline",
        window: `${fmtTime(openOffline.at)} → ${fmtTime(ev.at)}`,
        detail: openOffline.detail,
        duration: dur.text,
        durationUnit: "down",
        major: dur.major,
      });
      openOffline = null;
    } else if (ev.kind === "sshUnavailable") {
      openSsh = ev;
    } else if (ev.kind === "sshRecovered" && openSsh) {
      const dur = fmtDuration(Math.max(0, Date.parse(ev.at) - Date.parse(openSsh.at)));
      out.push({
        id: openSsh.id,
        title: "SSH unavailable",
        window: `${fmtTime(openSsh.at)} → ${fmtTime(ev.at)}`,
        detail: openSsh.detail,
        duration: dur.text,
        durationUnit: "down",
        major: dur.major,
      });
      openSsh = null;
    } else if (ev.kind === "lowDisk") {
      openDisk = ev;
    } else if (ev.kind === "diskRecovered" && openDisk) {
      const dur = fmtDuration(Math.max(0, Date.parse(ev.at) - Date.parse(openDisk.at)));
      out.push({
        id: openDisk.id,
        title: "Low disk space",
        window: `${fmtTime(openDisk.at)} → ${fmtTime(ev.at)}`,
        detail: openDisk.detail,
        duration: dur.text,
        durationUnit: "low",
        major: dur.major,
      });
      openDisk = null;
    } else if (ev.kind === "rebooted") {
      out.push({
        id: ev.id,
        title: "Machine restarted",
        window: fmtTime(ev.at),
        detail: ev.detail,
        major: false,
      });
    }
  }
  if (openOffline) {
    out.push({
      id: openOffline.id,
      title: "Offline (ongoing)",
      window: `Since ${fmtTime(openOffline.at)}`,
      detail: openOffline.detail,
      major: true,
    });
  }
  if (openSsh) {
    out.push({
      id: openSsh.id,
      title: "SSH unavailable (ongoing)",
      window: `Since ${fmtTime(openSsh.at)}`,
      detail: openSsh.detail,
      major: true,
    });
  }
  if (openDisk) {
    out.push({
      id: openDisk.id,
      title: "Low disk space (ongoing)",
      window: `Since ${fmtTime(openDisk.at)}`,
      detail: openDisk.detail,
      major: true,
    });
  }
  return out.reverse();
}

function ConnectionNotice({ m }: { m: MachineView }) {
  const now = useNow();
  const c = m.connection;
  switch (c.kind) {
    case "stale":
      return (
        <Callout tone="warn" title={`Showing the last SSH read, from ${timeAgo(c.checkedAt, now)}`}>
          {c.reason} Health below is not current.
        </Callout>
      );
    case "offline":
      return (
        <Callout tone="warn" title="Offline on the tailnet">
          {c.lastSeen ? `Last seen ${timeAgo(c.lastSeen, now)}.` : "Not seen recently."} Runners show their last known state.
        </Callout>
      );
    case "error":
      if (m.desired?.error === c.detail) return null;
      return <Callout tone="bad" title="Couldn't read this machine over SSH">{c.detail}</Callout>;
    default:
      return null;
  }
}

/** Other tailnet machines can be hidden from the dashboard. */
function IgnoreMachine({ m, view }: { m: MachineView; view: FleetView }) {
  const select = useUi((s) => s.select);
  const tailnet = m.tailnet;
  const ignore = useMutation({
    mutationFn: (nodeId: string) => commands.ignorePeer(nodeId),
    onSuccess: () => select({ kind: "overview" }),
  });
  if (!tailnet || !view.otherMachines.some((x) => x.id === m.id)) return null;
  return (
    <>
      {ignore.isError && <ErrorText error={ignore.error} />}
      <Button small variant="ghost" disabled={ignore.isPending} onClick={() => ignore.mutate(tailnet.nodeId)}>
        Ignore
      </Button>
    </>
  );
}
