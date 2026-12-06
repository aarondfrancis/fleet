import { useState } from "react";
import type { FleetView } from "../../bindings/FleetView";
import type { RunnerView } from "../../bindings/RunnerView";
import { useNow } from "../../hooks";
import { changes, driftText, hasLogs, operationRunning, requestTargetsRunner, roleLabel, runnerActions, runnerLabelRows } from "../../lib/desired";
import { findMachine } from "../../lib/fleet";
import { formatUptime, timeAgo } from "../../lib/format";
import { busySince, runnerStatus } from "../../lib/status";
import { isLive } from "../../lib/tauri";
import { useUi } from "../../store";
import { Button, Callout, Card, EmptyLine, Label, Pill, Section } from "../ui";
import { Icon } from "../icons";
import { OperationCard, PlanItems, useChange } from "./changes";
import { LogsPanel } from "./LogsPanel";
import { ChangePanel } from "./ReviewCard";
import { JobCard } from "./shared";
import { CopyValue } from "../CopyValue";

type RunnerTab = "overview" | "labels" | "logs";

export function RunnerDetail({
  runner: r,
  view,
  onCheck,
  checking,
}: {
  runner: RunnerView;
  view: FleetView;
  onCheck?: () => void;
  checking?: boolean;
}) {
  const now = useNow();
  const select = useUi((s) => s.select);
  const [tab, setTab] = useState<RunnerTab>("overview");
  const [checksOpen, setChecksOpen] = useState(false);

  const st = runnerStatus(r);
  const machine = findMachine(view, r.machineId);
  const since = busySince(r);
  const gh = r.github;
  const local = r.local;
  const change = useChange();
  const op = view.plan.operation;
  const busy = operationRunning(view);
  const live = isLive(view);
  const actions = live ? runnerActions(r) : [];
  const labels = runnerLabelRows(r);
  const showLogs = live && hasLogs(r);

  const drift = driftText(r);
  const labelDrift = labels.some((l) => l.declared === false || l.github === false);
  const checks = [
    {
      label: "Installed",
      ok: r.installed === "yes",
      detail: local
        ? local.stale ? `Last read ${timeAgo(local.asOf, now)} (stale)` : local.configured ? "Configured on the machine" : "Not configured at its inventory path"
        : "No SSH read yet",
    },
    {
      label: "Online on GitHub",
      ok: r.connected === "yes",
      detail: gh ? `${gh.status}${gh.stale ? `, as of ${timeAgo(gh.asOf, now)} · stale` : ""}` : "Not in GitHub's list",
    },
    {
      label: "Matches inventory",
      ok: !r.desired || (!!r.desired.status && !drift),
      detail: !r.desired ? "Not in inventory" : !r.desired.status ? "Not checked yet" : drift ?? "In sync",
    },
    {
      label: "Labels in sync",
      ok: !labelDrift,
      detail: labelDrift ? "Declared and GitHub labels differ" : `${labels.length} ${labels.length === 1 ? "label" : "labels"} in sync`,
    },
  ];
  const allChecksPass = checks.every((c) => c.ok) && r.warnings.length === 0;
  const checkedAt = local?.asOf ?? gh?.asOf ?? null;

  const statusText = r.connected === "yes" && (st.label === "Idle" || st.label === "Working")
    ? `Online · ${st.label}`
    : st.label;

  const hostFact = machine?.tailnet?.hostname ?? machine?.host ?? r.desired?.hostId ?? "—";
  const osFact = machine?.osVersion ?? gh?.os ?? "—";
  const versionFact = gh?.version ?? local?.version ?? r.desired?.status?.version ?? "—";
  const uptimeFact = machine?.health?.uptimeSecs != null ? formatUptime(machine.health.uptimeSecs) : "—";
  const planItems = r.desired ? changes(r.desired.plan) : [];

  return (
    <div className="scroll h-full">
      {/* Header block with facts row and underline tabs */}
      <section className="border-b border-line bg-bg">
        <div className="mx-auto max-w-[1120px] px-5 pt-5 xl:px-8">
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex size-[52px] shrink-0 items-center justify-center rounded-xl border border-line bg-card text-ink-2 shadow-2xs">
              <Icon name="runner" size={22} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-3">
                <h1 aria-label={r.name} className="truncate font-mono text-[24px] leading-8 font-semibold tracking-tight selectable">
                  <CopyValue value={r.name} label="Runner name" showIcon={false} />
                </h1>
                <Pill tone={st.tone} hollow={st.hollow}>{statusText}</Pill>
              </div>
              <p className="mt-1 text-[13px] text-ink-2">
                Self-hosted runner{r.org ? <> for <CopyValue value={r.org} label="Organization" /></> : ""}
                {machine ? (
                  <>
                    , on{" "}
                    <button
                      type="button"
                      className="underline-offset-2 hover:text-ink hover:underline"
                      onClick={() => select({ kind: "machine", id: machine.id })}
                    >
                      {machine.displayName}
                    </button>
                  </>
                ) : " · not linked to a machine"}
              </p>
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {actions.map((a) => (
                <Button
                  key={a.label}
                  small
                  variant={a.danger ? "danger" : "default"}
                  disabled={busy || change.preparing}
                  onClick={() => change.open(a.request)}
                >
                  {a.request.kind === "restart" && <Icon name="power" size={13} />}
                  {a.label}…
                </Button>
              ))}
              {onCheck && (
                <Button small disabled={!live || checking} onClick={onCheck}>
                  <Icon name="refresh" size={13} />
                  {checking ? "Checking…" : "Check now"}
                </Button>
              )}
            </div>
          </div>

          {/* Static facts row */}
          <dl className="mt-4 flex flex-wrap divide-x divide-line">
            <FactCell label="Host" value={<CopyValue value={hostFact} label="Host" className="font-mono text-[13px]" />} first />
            <FactCell label="OS" value={osFact} />
            <FactCell
              label="Runner version"
              value={gh?.update ? (
                <span className={gh.update.overdue ? "text-bad" : "text-warn"}>
                  {versionFact} · {gh.update.latest} available
                </span>
              ) : versionFact}
            />
            <FactCell label="Uptime" value={uptimeFact} />
          </dl>

          {/* Underline tabs */}
          <nav className="mt-4 flex gap-5" role="tablist" aria-label="Runner sections">
            <TabButton active={tab === "overview"} onClick={() => setTab("overview")}>Overview</TabButton>
            <TabButton active={tab === "labels"} onClick={() => setTab("labels")} count={labels.length}>Labels</TabButton>
            {showLogs && <TabButton active={tab === "logs"} onClick={() => setTab("logs")}>Diagnostic log</TabButton>}
          </nav>
        </div>
      </section>

      {/* Tab content */}
      <div className="mx-auto max-w-[1120px] px-5 py-5 xl:px-8">
        {op && requestTargetsRunner(op.request, r) && <div className="mb-6"><OperationCard op={op} /></div>}
        <ChangePanel change={change} busy={busy} />

        {tab === "overview" && (
          <div>
            {/* Health checks strip */}
            <Card className="overflow-hidden">
              <div className="flex flex-wrap items-center gap-3 px-5 py-3.5 text-[13px]">
                <span className={`flex size-[22px] shrink-0 items-center justify-center rounded-full ${allChecksPass ? "bg-ok/15 text-ok-ink" : "bg-warn/15 text-warn"}`}>
                  <Icon name={allChecksPass ? "check" : "alert"} size={13} />
                </span>
                <span className="font-medium text-ink">
                  {allChecksPass ? `All ${checks.length} health checks pass` : `${checks.filter((c) => !c.ok).length} health ${checks.filter((c) => !c.ok).length === 1 ? "check needs" : "checks need"} attention`}
                </span>
                {allChecksPass && (
                  <span className="text-ink-2">Installed, online on GitHub, matches inventory, labels in sync</span>
                )}
                <span className="ml-auto flex items-center gap-3 text-[12px] text-ink-3">
                  {checkedAt && <span>Checked {timeAgo(checkedAt, now)}</span>}
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 font-medium text-ink-2 hover:text-ink"
                    onClick={() => setChecksOpen((v) => !v)}
                  >
                    {checksOpen || !allChecksPass ? "Hide" : "Details"}
                    <Icon name="chevron-down" size={13} />
                  </button>
                </span>
              </div>
              {(checksOpen || !allChecksPass) && (
                <div className="divide-y divide-line border-t border-line">
                  {checks.map((c) => (
                    <div key={c.label} className="flex items-center gap-3 px-5 py-3 text-[13px]">
                      <span className={`flex size-5 shrink-0 items-center justify-center rounded-full ${c.ok ? "bg-ok/15 text-ok-ink" : "bg-warn/15 text-warn"}`}>
                        <Icon name={c.ok ? "check" : "alert"} size={11} />
                      </span>
                      <span className="font-medium text-ink">{c.label}</span>
                      <span className="text-ink-2">{c.detail}</span>
                    </div>
                  ))}
                </div>
              )}
            </Card>

            {r.warnings.length > 0 && (
              <div className="mt-4 space-y-2">
                {r.warnings.map((w) => <Callout key={w} tone="warn" className="">{w}</Callout>)}
              </div>
            )}

            {planItems.length > 0 && (
              <Card className="mt-4 px-5 py-3.5">
                <div className="mb-2 text-[12px] font-medium text-ink-2">Pending inventory changes</div>
                <PlanItems items={planItems} />
              </Card>
            )}

            {r.activity.kind === "busy" && (
              <div className="mt-6">
                {r.currentJob ? (
                  <JobCard job={r.currentJob} since={since} />
                ) : (
                  <Card className="border-busy/25 bg-busy/5 px-4 py-3 text-[13px] text-ink-2">
                    GitHub reports this runner busy. Job details unavailable: the job's repository may be outside the scanned repositories, or the scan hasn't caught up yet.
                  </Card>
                )}
              </div>
            )}

            {/* Configuration 3x2 grid */}
            <Section title="Configuration">
              <Card className="grid grid-cols-1 divide-y divide-line overflow-hidden md:grid-cols-3 md:divide-y-0">
                <ConfigCell
                  label="Directory"
                  value={local?.installDir ? <CopyValue value={local.installDir} label="Install directory" className="font-mono text-[13px]" truncate /> : "—"}
                  col={0}
                  row={0}
                />
                <ConfigCell label="Organization" value={r.org ? <CopyValue value={r.org} label="Organization" /> : "—"} col={1} row={0} />
                <ConfigCell label="Runner ID" value={gh ? <CopyValue value={String(gh.id)} label="Runner ID" className="font-mono text-[13px]" /> : "—"} col={2} row={0} />
                <ConfigCell label="Service" value={local?.serviceState ?? r.desired?.status?.serviceState ?? "—"} col={0} row={1} />
                <ConfigCell
                  label="Inventory role"
                  value={r.desired ? `${roleLabel(r.desired.role)}${machine ? ` (${machine.displayName})` : ""}` : "Not in inventory"}
                  col={1}
                  row={1}
                />
                <ConfigCell label="Ephemeral" value={gh?.ephemeral == null ? "—" : gh.ephemeral ? "Yes" : "No"} col={2} row={1} />
              </Card>
            </Section>
          </div>
        )}

        {tab === "labels" && (
          <Card className="overflow-hidden">
            <div className="flex items-center justify-between border-b border-line bg-sunken/40 px-4 py-2.5 text-[12px] text-ink-2">
              <span className="font-medium text-ink">Labels</span>
              <span>declared vs GitHub{gh?.stale ? " · last known" : ""}</span>
            </div>
            {labels.length === 0 ? (
              <EmptyLine>No labels reported for this runner.</EmptyLine>
            ) : (
              <ul className="divide-y divide-line">
                {labels.map(({ label, declared, github }) => (
                  <li key={label} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-4 px-4 py-2.5 text-[13px]">
                    <span className="min-w-0"><Label>{label}</Label></span>
                    <Presence value={declared} label="Declared" />
                    <Presence value={github} label="GitHub" stale={gh?.stale} />
                  </li>
                ))}
              </ul>
            )}
          </Card>
        )}

        {tab === "logs" && showLogs && <LogsPanel runner={r.name} installDir={local?.installDir} />}
      </div>
    </div>
  );
}

function FactCell({ label, value, first }: { label: string; value: React.ReactNode; first?: boolean }) {
  return (
    <div className={first ? "pr-7" : "px-7"}>
      <dt className="text-[12px] text-ink-3">{label}</dt>
      <dd className="mt-1 font-medium text-ink whitespace-nowrap">{value}</dd>
    </div>
  );
}

function ConfigCell({ label, value, col, row }: { label: string; value: React.ReactNode; col: number; row: number }) {
  return (
    <div className={`min-w-0 px-4 py-2.5 ${col > 0 ? "md:border-l md:border-line" : ""} ${row > 0 ? "md:border-t md:border-line" : ""}`}>
      <div className="text-[11.5px] text-ink-3">{label}</div>
      <div className="mt-0.5 truncate font-medium text-ink">{value}</div>
    </div>
  );
}

function TabButton({ active, onClick, count, children }: { active: boolean; onClick: () => void; count?: number; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={`-mb-px flex h-10 items-center gap-1.5 border-b-2 text-[13px] font-medium transition-colors ${
        active ? "border-ink text-ink" : "border-transparent text-ink-2 hover:text-ink"
      }`}
    >
      {children}
      {count !== undefined && (
        <span className="rounded-full bg-sunken px-1.5 py-px text-[11px] font-normal text-ink-2 tabular">{count}</span>
      )}
    </button>
  );
}

function Presence({ value, label, stale }: { value: boolean | null; label: string; stale?: boolean }) {
  return <span className={`flex w-20 items-center gap-1.5 text-[12px] ${value === false ? "text-warn" : "text-ink-2"}`} title={stale ? "From the last GitHub read" : undefined}>
    <span className={value ? "text-ok" : undefined}><Icon name={value == null ? "dash" : value ? "check" : "alert"} size={12} /></span>{label}
    <span className="sr-only">{value == null ? "unknown" : value ? "present" : "missing"}{stale ? " (stale)" : ""}</span>
  </span>;
}
