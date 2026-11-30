import { useState } from "react";
import type { FleetView } from "../../bindings/FleetView";
import type { MachineView } from "../../bindings/MachineView";
import { useNow } from "../../hooks";
import { operationRunning, requestTargetsMachine } from "../../lib/desired";
import { timeAgo } from "../../lib/format";
import { activityCounts, machineStatus, THIS_MAC } from "../../lib/status";
import { isLive } from "../../lib/tauri";
import { Button, Callout, Card, Pill, Section } from "../ui";
import { Icon } from "../icons";
import { OperationCard, operationIssue, useChange } from "./changes";
import { ChangePanel } from "./ReviewCard";
import { HealthMeters, PageHeader } from "./shared";
import { MachineChanges } from "./MachineChanges";
import { MachineDiagnostics } from "./MachineDiagnostics";
import { MachineFacts } from "./MachineFacts";
import { MachineGlance } from "./MachineGlance";
import { MachinePreferencesForm } from "../MachinePreferencesForm";
import { MachineMonitoring } from "./Monitoring";
import { RunnerChecks } from "./RunnerChecks";
import { RunnerTable } from "./RunnerTable";
import { ActionText, Attention } from "./Attention";
import { CopyValue } from "../CopyValue";

const OS_NAME = { macos: "macOS", linux: "Linux", windows: "Windows", other: "Other" } as const;

export function MachineDetail({ machine: m, view }: { machine: MachineView; view: FleetView }) {
  const [editing, setEditing] = useState(false);
  const change = useChange();
  const st = machineStatus(m.connection);
  const d = m.desired;
  const op = view.plan.operation;
  const busy = operationRunning(view);
  const live = isLive(view);
  const hostname = m.tailnet?.hostname !== m.displayName ? m.tailnet?.hostname : null;
  const address = m.tailnet?.dnsName ?? m.host;
  const os = m.osVersion ?? (m.os ? OS_NAME[m.os] : null);
  const subtitle = <>
    {hostname && <><CopyValue value={hostname} label="Hostname" /> · </>}
    <CopyValue value={address} label="Address" />{os && ` · ${os}`}{m.thisMac && ` · ${THIS_MAC}`}
  </>;

  return (
    <div>
      <PageHeader
        titleText={m.displayName}
        icon={<Icon name="machine" size={18} />}
        title={<CopyValue value={m.displayName} label="Machine name" showIcon={false} />}
        status={<>
          <Pill tone={st.tone} hollow={st.hollow}>{st.label}</Pill>
          {live && !editing && <Button small variant="ghost" aria-label={`Edit ${m.displayName}`} onClick={() => setEditing(true)}>Edit…</Button>}
        </>}
        subtitle={subtitle}
      />
      {editing && live ? <Card className="mt-4 px-4 py-3">
        <p className="text-[12px] text-ink-2">Personal name and description, saved only on this Mac.</p>
        <MachinePreferencesForm machine={m} close={() => setEditing(false)} />
      </Card> : m.description && <p className="mt-3 whitespace-pre-wrap break-words text-[12.5px] text-ink-2 selectable">{m.description}</p>}
      <div className="mt-8 space-y-3"><MachineGlance m={m} />
        {m.health && <HealthMeters h={m.health} os={m.os} />}
      </div>

      {op && requestTargetsMachine(op.request, m) && <OperationCard op={op} issue={operationIssue(view)} />}
      {d && <MachineChanges d={d} change={change} live={live && !busy} />}
      <ChangePanel change={change} busy={busy} />
      <Attention machineId={m.id} issues={view.issues.filter((i) => i.machineId === m.id && i.category !== "connection")} />
      <ConnectionNotice m={m} action={view.issues.find((i) => i.id === `${m.id}:connection` && !i.cleared)?.action} />
      <MachineMonitoring key={`${view.source}:${m.id}`} machine={m} view={view} />
      <MachineDiagnostics machine={m} />

      <Section title="Runners" count={m.runners.length} action={<span className="font-mono text-[12px] text-ink-2">{runnerSummary(m)}</span>}>
        <RunnerTable m={m} />
      </Section>

      <MachineFacts m={m} inFleet={view.machines.some((x) => x.id === m.id)} />
      {d && (
        <RunnerChecks
          host={d.host.id}
          checks={d.checks}
          checkedAt={d.checksAt}
          running={view.plan.doctorRunning}
          live={live}
          notRun={m.thisMac
            ? "Read-only on this Mac, without SSH: identity, prerequisites, disk and power settings."
            : "Read-only over SSH: identity, prerequisites, disk and power settings (and auto-logon for logon-task hosts)."}
        />
      )}

      {m.warnings.length > 0 && (
        <Section title={m.thisMac ? "Check notes" : "SSH check notes"} count={m.warnings.length}>
          <Card className="px-4 py-3 text-[12px] text-ink-2 selectable">
            {m.warnings.map((w) => (
              <div key={w}>{w}</div>
            ))}
          </Card>
        </Section>
      )}
    </div>
  );
}

function runnerSummary(m: MachineView): string {
  const c = activityCounts(m.runners);
  return `${c.busy} working · ${c.idle} idle · ${c.offline} offline${c.unknown ? ` · ${c.unknown} unknown` : ""}`;
}

/** The connection state, with what to do from its attention item. */
function ConnectionNotice({ m, action }: { m: MachineView; action?: string }) {
  const now = useNow();
  const c = m.connection;
  switch (c.kind) {
    case "stale":
      return (
        <Callout tone="warn" title={`Showing the last ${m.thisMac ? "local" : "SSH"} read, from ${timeAgo(c.checkedAt, now)}`}>
          {c.reason} Health below is not current.
          {action && <ActionText action={action} />}
        </Callout>
      );
    case "offline":
      return (
        <Callout tone="warn" title="Offline on the tailnet">
          {c.lastSeen ? `Last seen ${timeAgo(c.lastSeen, now)}.` : "Not seen recently."} Runners show their last known state.
          {action && <ActionText action={action} />}
        </Callout>
      );
    case "error":
      // The inventory check reports the same failure above.
      if (m.desired?.error === c.detail) return null;
      return <Callout tone="bad" title={m.thisMac ? "Couldn't read this Mac" : "Couldn't read this machine over SSH"}>{c.detail}{action && <ActionText action={action} />}</Callout>;
    default:
      return null;
  }
}
