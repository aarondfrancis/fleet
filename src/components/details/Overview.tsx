import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import type { FleetIssue } from "../../bindings/FleetIssue";
import type { FleetIssueCategory } from "../../bindings/FleetIssueCategory";
import type { FleetMachineAlert } from "../../bindings/FleetMachineAlert";
import type { FleetView } from "../../bindings/FleetView";
import type { OsFamily } from "../../bindings/OsFamily";
import { useNow } from "../../hooks";
import { changes } from "../../lib/desired";
import { plural, timeAgo } from "../../lib/format";
import { allMachines, allRunners } from "../../lib/fleet";
import { diskUsedFraction, primaryDisk } from "../../lib/health";
import { monitoringMachine } from "../../lib/monitoring";
import { activityCounts } from "../../lib/status";
import { commands, emitEvent, isLive } from "../../lib/tauri";
import { useUi } from "../../store";
import { Button, calloutSurface, Card, ErrorText, Section, StatusDot } from "../ui";
import { Icon } from "../icons";
import { OperationCard } from "./changes";
import { RunnerLine } from "./shared";
import { machineRowStatus, MachineTable } from "./MachineTable";
import { MonitoringError } from "./Monitoring";
import { RunnerChecks } from "./RunnerChecks";
import { Unlinked } from "./Unlinked";
import { Welcome } from "./Welcome";

type FilterTab = "all" | "issues" | "healthy" | "offline";
type OsFilter = "all" | OsFamily;
const OS_CYCLE: OsFilter[] = ["all", "macos", "linux", "windows"];
const OS_DISPLAY: Record<OsFilter, string> = { all: "All", macos: "macOS", linux: "Linux", windows: "Windows", other: "Other" };

export function Overview({ view }: { view: FleetView }) {
  const now = useNow();
  const select = useUi((s) => s.select);
  const [tab, setTab] = useState<FilterTab>("all");
  const [filterText, setFilterText] = useState("");
  const [osFilter, setOsFilter] = useState<OsFilter>("all");

  const s = view.summary;
  const machines = allMachines(view);
  const runners = allRunners(view);
  const working = runners.filter((r) => r.activity.kind === "busy");
  const counts = activityCounts(runners);
  const onlineRunners = counts.busy + counts.idle;

  const statuses = useMemo(
    () => new Map(machines.map((m) => [m.id, machineRowStatus(m, now)])),
    [machines, now],
  );

  const issueMachines = useMemo(
    () => machines.filter((m) => statuses.get(m.id)?.severity !== "ok"),
    [machines, statuses],
  );
  const healthyMachines = useMemo(
    () => machines.filter((m) => statuses.get(m.id)?.severity === "ok"),
    [machines, statuses],
  );
  const offlineMachines = useMemo(
    () => machines.filter((m) => m.connection.kind === "offline"),
    [machines],
  );

  const filteredMachines = useMemo(() => {
    const base = tab === "issues" ? issueMachines : tab === "healthy" ? healthyMachines : tab === "offline" ? offlineMachines : machines;
    const q = filterText.trim().toLowerCase();
    return base.filter((m) => {
      if (osFilter !== "all" && m.os !== osFilter) return false;
      if (!q) return true;
      return m.displayName.toLowerCase().includes(q)
        || m.host.toLowerCase().includes(q)
        || (m.osVersion?.toLowerCase().includes(q) ?? false);
    });
  }, [tab, issueMachines, healthyMachines, offlineMachines, machines, filterText, osFilter]);

  if (view.orgs.length === 0 && machines.length === 0 && view.source === "live") {
    return (
      <div className="scroll h-full px-6 py-8 xl:px-8">
        <div className="mx-auto max-w-[1200px]"><Welcome view={view} /></div>
      </div>
    );
  }

  const orgs = view.orgs.map((o) => o.login).join(", ");
  const warnings = view.issues.filter((i) => !SHOWN_ELSEWHERE.includes(i.category));
  const totalIssues = view.monitoring.alerts.length + warnings.length;
  const onlinePct = s.runners ? Math.round((onlineRunners / s.runners) * 100) : 0;

  return (
    <div className="grid h-full min-h-0 grid-cols-1 xl:grid-cols-[minmax(0,1fr)_300px] 2xl:grid-cols-[minmax(0,1fr)_340px]">
      <div className="scroll min-h-0 px-5 py-4">
        {/* Page header */}
        <header className="flex flex-wrap items-end gap-3">
          <div className="min-w-0">
            <h1 className="text-[20px] leading-6 font-semibold tracking-tight text-ink">Fleet overview</h1>
            <p className="mt-0.5 text-[12px] text-ink-2">
              {plural(machines.length, "machine")} · {plural(s.runners, "runner")}{orgs ? ` · ${orgs}` : ""}
            </p>
          </div>
          <div className="ml-auto flex items-center gap-2">
            <InventoryBadge view={view} />
          </div>
        </header>

        {view.plan.operation && <OperationCard op={view.plan.operation} />}

        {/* Compact inline stats strip */}
        <Card className="mt-3.5 flex flex-wrap items-center divide-x divide-line px-1 py-1.5">
          <div className="flex items-center gap-2 px-2.5 py-0.5">
            <span className="text-[11.5px] text-ink-2">Runners online</span>
            <span className="text-[14px] font-semibold tabular">
              {onlineRunners}<span className="ml-0.5 text-[11.5px] font-medium text-ink-3">/ {s.runners}</span>
            </span>
            <span className="flex h-1.5 w-[52px] overflow-hidden rounded-full bg-sunken" aria-hidden="true">
              <span className="h-full bg-ok" style={{ width: `${onlinePct}%` }} />
              <span className="h-full bg-muted/50" style={{ width: `${100 - onlinePct}%` }} />
            </span>
          </div>
          <StatItem label="Working" value={s.runnersBusy} />
          <StatItem label="Idle" value={counts.idle} />
          <StatItem label="Queued jobs" value={view.queue.jobs.length} />
          <StatItem label="Alerts" value={view.monitoring.alerts.length} tone={view.monitoring.alerts.length > 0 ? "bad" : undefined} />
          <StatItem label="Warnings" value={warnings.length} />
        </Card>

        <MonitoringError view={view} />

        {/* Jobs section */}
        <section className="mt-4 min-w-0">
          <div className="mb-1.5 flex flex-wrap items-center gap-2">
            <h2 className="text-[13px] font-semibold text-ink">Jobs</h2>
            <span className="text-[11.5px] text-ink-3 tabular">{working.length} running · {view.queue.jobs.length} queued</span>
            <span className="ml-auto text-[11.5px] text-ink-2">
              {view.queue.complete ? "Across scanned repos" : "Partial job scan"}
            </span>
          </div>
          <Card className="grid grid-cols-1 divide-y divide-line overflow-hidden md:grid-cols-2 md:divide-x md:divide-y-0">
            <div className="min-w-0">
              {working.length === 0 ? (
                <div className="flex items-center gap-2.5 px-3.5 py-2.5">
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-sunken text-ink-3">
                    <Icon name="play" size={13} />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-medium text-ink">No jobs running</div>
                    <div className="text-[11.5px] text-ink-3">All {counts.idle} idle {counts.idle === 1 ? "runner is" : "runners are"} ready for work</div>
                  </div>
                </div>
              ) : (
                <div className="divide-y divide-line">
                  {working.slice(0, 3).map((r) => <RunnerLine key={r.key} r={r} view={view} showMachine compact />)}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => select({ kind: "queue" })}
              className="flex min-w-0 items-center gap-2.5 px-3.5 py-2.5 text-left hover:bg-hover"
            >
              <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-sunken text-ink-3">
                <Icon name="queue" size={14} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-[12.5px] font-medium text-ink">
                  {view.queue.jobs.length === 0 ? "Queue is clear" : `${plural(view.queue.jobs.length, "queued job")}`}
                </div>
                <div className="truncate text-[11.5px] text-ink-3">
                  {view.queue.jobs.length === 0
                    ? "Self-hosted queue across scanned repositories"
                    : view.queue.jobs.slice(0, 2).map((j) => j.job.name).join(" · ")}
                </div>
              </div>
              <span className="shrink-0 text-ink-3"><Icon name="chevron" size={12} /></span>
            </button>
          </Card>
        </section>

        {/* Machines toolbar + table */}
        <section className="mt-4 min-w-0">
          <div className="flex flex-wrap items-end justify-between gap-2 border-b border-line">
            <nav className="flex gap-3.5" aria-label="Filter machines by status">
              <FilterTabButton active={tab === "all"} label="All machines" count={machines.length} onClick={() => setTab("all")} />
              <FilterTabButton active={tab === "issues"} label="With issues" count={issueMachines.length} onClick={() => setTab("issues")} />
              <FilterTabButton active={tab === "healthy"} label="Healthy" count={healthyMachines.length} onClick={() => setTab("healthy")} />
              <FilterTabButton active={tab === "offline"} label="Offline" count={offlineMachines.length} onClick={() => setTab("offline")} />
            </nav>
            <div className="flex items-center gap-1.5 pb-1.5">
              <label className="relative block">
                <span className="sr-only">Filter machines</span>
                <span className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-ink-3"><Icon name="search" size={12} /></span>
                <input
                  className="input !h-[26px] !w-[144px] !pl-6 text-[12px]"
                  placeholder="Filter machines"
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                />
              </label>
              <Button
                small
                onClick={() => setOsFilter((cur) => OS_CYCLE[(OS_CYCLE.indexOf(cur) + 1) % OS_CYCLE.length])}
              >
                <Icon name="filter" size={12} />
                OS: {OS_DISPLAY[osFilter]}
              </Button>
            </div>
          </div>

          <div className="mt-2.5">
            <MachineTable machines={filteredMachines} totalCount={machines.length} />
          </div>
        </section>

        {view.unmatchedRunners.length > 0 && <Unlinked view={view} />}
        {(view.plan.organization || view.plan.controlChecks.length > 0) && (
          <RunnerChecks
            host={null}
            checks={view.plan.controlChecks}
            checkedAt={view.plan.checksAt}
            running={view.plan.doctorRunning}
            live={isLive(view)}
            notRun="Read-only: GitHub access and the inventory here, and each machine over SSH. Each machine's results appear on its page."
          />
        )}
      </div>

      {/* Right Issues rail */}
      <IssuesRail
        view={view}
        warnings={warnings}
        totalIssues={totalIssues}
        affectedMachines={issueMachines.length}
        healthyCount={healthyMachines.length}
        now={now}
      />
    </div>
  );
}

function StatItem({ label, value, tone }: { label: string; value: number; tone?: "bad" }) {
  return (
    <div className="flex items-baseline gap-1.5 px-2.5 py-0.5">
      <span className="text-[11.5px] text-ink-2">{label}</span>
      <span className={`text-[14px] font-semibold tabular ${tone === "bad" ? "text-bad" : "text-ink"}`}>{value}</span>
    </div>
  );
}

function FilterTabButton({ active, label, count, onClick }: { active: boolean; label: string; count: number; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`-mb-px flex h-8 items-center gap-1.5 border-b-2 text-[12.5px] font-medium transition-colors ${
        active ? "border-ink text-ink" : "border-transparent text-ink-2 hover:text-ink"
      }`}
    >
      {label}
      <span className="rounded-full bg-sunken px-1.5 py-px text-[10.5px] font-normal text-ink-2 tabular">{count}</span>
    </button>
  );
}

export function InventoryBadge({ view }: { view: FleetView }) {
  const now = useNow();
  const p = view.plan;
  if (!p.organization && !p.inventoryError) return null;
  const file = p.inventoryPath?.split("/").pop() ?? "fleet.toml";
  const machines = allMachines(view);
  const pending = machines.reduce((sum, m) => sum + (m.desired ? changes(m.desired.plan).length : 0), 0);
  const hostError = machines.some((m) => Boolean(m.desired?.error));
  const text = p.refreshing ? `${file} · checking…`
    : p.inventoryError ? `${file} · error`
    : p.checkedAt && pending > 0 ? `${file} · ${plural(pending, "change")}`
    : p.checkedAt && hostError ? `${file} · checked ${timeAgo(p.checkedAt, now)}`
    : p.checkedAt ? `${file} · in sync ${timeAgo(p.checkedAt, now)}`
    : `${file} · not checked yet`;
  return (
    <span className="inline-flex h-[30px] items-center gap-1.5 rounded-[7px] border border-line bg-card px-2.5 text-[12.5px] font-medium text-ink shadow-2xs">
      <span className={pending > 0 ? "text-warn" : "text-ink-2"}><Icon name="plan" size={13} /></span>
      {text}
    </span>
  );
}

function IssuesRail({
  view,
  warnings,
  totalIssues,
  affectedMachines,
  healthyCount,
  now,
}: {
  view: FleetView;
  warnings: FleetIssue[];
  totalIssues: number;
  affectedMachines: number;
  healthyCount: number;
  now: number;
}) {
  const alerts = view.monitoring.alerts;
  return (
    <aside aria-label="Issues" className="flex min-h-0 flex-col border-t border-line bg-sidebar/60 xl:border-t-0 xl:border-l">
      <div className="flex h-[42px] shrink-0 items-center gap-2 border-b border-line px-4">
        <h2 className="text-[13px] font-semibold text-ink">Issues</h2>
        <span className="text-[11.5px] text-ink-3 tabular">{totalIssues}</span>
        {affectedMachines > 0 && (
          <span className="ml-auto text-[11.5px] text-ink-2">Affecting {plural(affectedMachines, "machine")}</span>
        )}
      </div>

      <div className="scroll min-h-0 flex-1 px-2.5 py-2.5">
        {alerts.length > 0 && (
          <div className="mb-3">
            <div className="flex items-center gap-1.5 px-1.5 pb-1.5 text-[11px] font-medium text-ink-3">
              <StatusDot tone="bad" size={6} />
              <span>Alerts</span>
              <span className="ml-auto tabular">{alerts.length}</span>
            </div>
            <Card className="divide-y divide-line overflow-hidden">
              {alerts.map((alert) => <AlertCard key={alert.id} alert={alert} view={view} now={now} />)}
            </Card>
          </div>
        )}

        {warnings.length > 0 && (
          <div className="mb-2.5">
            <div className="flex items-center gap-1.5 px-1.5 pb-1.5 text-[11px] font-medium text-ink-3">
              <StatusDot tone="warn" size={6} />
              <span>Warnings</span>
              <span className="ml-auto tabular">{warnings.length}</span>
            </div>
            <Card className="divide-y divide-line overflow-hidden">
              {warnings.map((issue) => <WarningCard key={issue.id} issue={issue} />)}
            </Card>
          </div>
        )}

        {totalIssues === 0 && (
          <div className="px-2 py-5 text-center text-[12px] text-ink-3">
            No active alerts or warnings.
          </div>
        )}
      </div>

      <div className="mt-auto flex shrink-0 items-center gap-2 border-t border-line px-4 py-2 text-[11.5px] text-ink-2">
        <span className="text-ok"><Icon name="check-circle" size={13} /></span>
        <span>{plural(healthyCount, "machine")} fully healthy · nothing else to review</span>
      </div>
    </aside>
  );
}

function AlertCard({ alert, view, now }: { alert: FleetMachineAlert; view: FleetView; now: number }) {
  const select = useUi((s) => s.select);
  const qc = useQueryClient();
  const machine = monitoringMachine(view, alert.machineKey);
  const live = isLive(view);
  const snooze = useMutation({
    mutationFn: () => commands.setMachineMaintenance(machine!.id, true),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["fleet"] }),
  });
  const disk = alert.kind === "lowDisk" && machine ? primaryDisk(machine.health) : undefined;
  const usedFrac = diskUsedFraction(disk);
  const title = alert.kind === "offline"
    ? `${machine?.displayName ?? alert.machineName} is offline`
    : `${machine?.displayName ?? alert.machineName} is low on disk`;

  return (
    <div className="p-2.5">
      <div className="flex items-start gap-2.5">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-bad/10 text-bad">
          <Icon name={alert.kind === "offline" ? "wifi-off" : "disk"} size={13} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <span className="truncate text-[12.5px] font-medium text-ink">{title}</span>
            <span className="ml-auto shrink-0 text-[10.5px] text-ink-3 tabular">{timeAgo(alert.since, now)}</span>
          </div>
          <p className="mt-0.5 break-words text-[11.5px] leading-snug text-ink-2">{alert.detail}</p>
          {usedFrac != null && (
            <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-sunken">
              <div className="h-full rounded-full bg-bad" style={{ width: `${Math.min(100, Math.round(usedFrac * 100))}%` }} />
            </div>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {machine && (
              <Button small onClick={() => select({ kind: "machine", id: machine.id })}>Open machine</Button>
            )}
            {machine && live && !alert.muted && (
              <Button small disabled={snooze.isPending} onClick={() => snooze.mutate()}>
                {snooze.isPending ? "Snoozing…" : "Snooze"}
              </Button>
            )}
            {alert.muted && <span className="text-[11px] text-ink-3">Snoozed</span>}
          </div>
          {snooze.isError && <ErrorText error={snooze.error} className="mt-1" />}
        </div>
      </div>
    </div>
  );
}

function WarningCard({ issue }: { issue: FleetIssue }) {
  const select = useUi((s) => s.select);
  const onOpen = issue.fix ? () => emitEvent("open-settings")
    : issue.runnerKey ? () => select({ kind: "runner", key: issue.runnerKey! })
    : issue.machineId ? () => select({ kind: "machine", id: issue.machineId! })
    : issue.category === "queue" ? () => select({ kind: "queue" })
    : undefined;
  const actionLabel = issue.fix === "addOrganization" ? "Add organization"
    : issue.fix ? "Open settings"
    : issue.runnerKey ? "Open runner"
    : issue.machineId ? "Open machine"
    : issue.category === "queue" ? "Open queue"
    : null;

  return (
    <div className="p-2.5">
      <div className="flex items-start gap-2.5">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-warn/12 text-warn">
          <Icon name="alert" size={13} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[12.5px] font-medium text-ink">{issue.title}</div>
          <p className="mt-0.5 break-words text-[11.5px] leading-snug text-ink-2">{issue.detail}</p>
          {onOpen && actionLabel && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              <Button small onClick={onOpen}>{actionLabel}</Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Findings shown elsewhere on the overview: alerts, history storage and the running change. */
const SHOWN_ELSEWHERE: FleetIssueCategory[] = ["alert", "storage", "operation"];

export function Attention({ issues }: { issues: FleetIssue[] }) {
  const select = useUi((s) => s.select);
  const items = issues
    .filter((issue) => !SHOWN_ELSEWHERE.includes(issue.category))
    .map((issue) => {
      const { runnerKey, machineId } = issue;
      return {
        key: issue.id,
        text: issue.title,
        sub: issue.detail,
        action: issue.fix === "addOrganization" ? "Add organization" : undefined,
        onClick: issue.fix ? () => emitEvent("open-settings")
          : runnerKey ? () => select({ kind: "runner", key: runnerKey })
          : machineId ? () => select({ kind: "machine", id: machineId })
          : issue.category === "queue" ? () => select({ kind: "queue" })
          : undefined,
      };
    });
  if (items.length === 0) return null;
  return (
    <Section title="Needs attention" count={items.length}>
      <Card className={`divide-y divide-warn/15 overflow-hidden ${calloutSurface.warn}`}>
        {items.map((i) => {
          const content = (
            <>
              <span className="text-warn"><Icon name="alert" size={13} /></span>
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{i.text}</div>
                <div className="mt-0.5 line-clamp-2 break-words text-[13px] text-ink-2" title={i.sub}>{i.sub}</div>
              </div>
              {i.onClick && (i.action
                ? <span className="flex shrink-0 items-center gap-1.5 rounded-md border border-line bg-card px-2.5 py-1 text-[12.5px] font-medium">{i.action}<Icon name="chevron" size={12} /></span>
                : <span className="text-ink-3"><Icon name="chevron" size={11} /></span>)}
            </>
          );
          const className = "flex min-h-[40px] w-full items-center gap-3 px-4 py-3 text-left";
          return i.onClick
            ? <button key={i.key} type="button" onClick={i.onClick} className={`${className} hover:bg-warn/5`}>{content}</button>
            : <div key={i.key} className={className}>{content}</div>;
        })}
      </Card>
    </Section>
  );
}
