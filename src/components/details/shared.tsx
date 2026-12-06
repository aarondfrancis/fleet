import { useMutation } from "@tanstack/react-query";
import type { FleetView } from "../../bindings/FleetView";
import type { JobView } from "../../bindings/JobView";
import type { RunnerView } from "../../bindings/RunnerView";
import { useNow } from "../../hooks";
import { formatClock, timeAgo } from "../../lib/format";
import { driftText, isBuiltinLabel } from "../../lib/desired";
import { busySince, runnerAsOf, runnerStatus } from "../../lib/status";
import { commands } from "../../lib/tauri";
import { findMachine } from "../../lib/fleet";
import { useUi } from "../../store";
import { Card, Elapsed, ErrorText, StatusDot } from "../ui";
import { Icon } from "../icons";
import { CopyValue } from "../CopyValue";

export function PageHeader({
  title,
  titleText,
  subtitle,
  status,
  actions,
  icon,
}: {
  title: React.ReactNode;
  titleText?: string;
  subtitle?: React.ReactNode;
  status?: React.ReactNode;
  actions?: React.ReactNode;
  icon?: React.ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-start gap-3">
      {icon && (
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-line bg-card text-ink-2 shadow-xs">
          {icon}
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <h1 aria-label={titleText} className="break-words text-[20px] font-semibold tracking-tight selectable">{title}</h1>
          {status}
        </div>
        {subtitle && <div className="mt-1 break-words text-[13px] text-ink-2">{subtitle}</div>}
      </div>
      {actions && <div className="ml-auto flex max-w-full flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

/** One runner as a list row: status, name, what it's doing, steady timer. */
export function RunnerLine({ r, view, showMachine, compact }: { r: RunnerView; view: FleetView; showMachine?: boolean; compact?: boolean }) {
  const select = useUi((s) => s.select);
  const now = useNow();
  const status = runnerStatus(r);
  const since = busySince(r);
  const machine = showMachine ? findMachine(view, r.machineId)?.displayName : null;
  const drift = driftText(r);
  const asOf = runnerAsOf(r);
  const detail = r.currentJob
    ? `${r.currentJob.repo} · ${r.name}`
    : r.activity.kind === "busy"
      ? "Job details unavailable"
      : drift ?? (r.github?.labels.filter((l) => !isBuiltinLabel(l)).join(", ") || null);
  return (
    <button type="button"
      className={`flex w-full items-center gap-2.5 border-b border-line text-left last:border-b-0 hover:bg-hover ${compact ? "min-h-[38px] px-3 py-1.5" : "min-h-[52px] px-4 py-2"}`}
      onClick={() => select({ kind: "runner", key: r.key })}
    >
      <StatusDot tone={status.tone} hollow={status.hollow} size={compact ? 6 : 8} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className={`truncate font-medium ${compact ? "text-[12.5px]" : ""}`}>{r.currentJob?.workflowName ?? r.currentJob?.name ?? r.name}</span>
          {machine && <span className="truncate text-[11px] text-ink-3">{machine}</span>}
        </div>
        {detail && <div className={`truncate font-mono ${compact ? "text-[11px]" : "text-[12px]"} ${detail === drift ? "text-warn" : "text-ink-2"}`}>{detail}</div>}
      </div>
      <span className="shrink-0 text-[11.5px] text-ink-2 tabular">
        {since ? <Elapsed since={since} /> : status.label}
        {asOf && <span className="ml-1 text-ink-3">· {timeAgo(asOf, now)}</span>}
      </span>
      <span className="text-ink-3">
        <Icon name="chevron" size={11} />
      </span>
    </button>
  );
}

export function List({ children }: { children: React.ReactNode }) {
  return <Card className="overflow-hidden">{children}</Card>;
}

/** Opens a GitHub page in the browser, showing why if it can't. */
export function GitHubLink({ url, className, label, children }: { url: string; className: string; label?: string; children: React.ReactNode }) {
  const open = useMutation({ mutationFn: () => commands.openGithubUrl(url) });
  return (
    <>
      <button className={className} aria-label={label} onClick={() => open.mutate()}>{children}</button>
      {open.isError && <ErrorText error={open.error} className="w-full" />}
    </>
  );
}

export function JobCard({ job, since }: { job: JobView; since: string | null }) {
  return (
    <Card className="border-busy/25 bg-busy/5 px-4 py-3">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 text-busy"><Icon name="runner" size={16} /></span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-medium selectable">{job.name}</div>
          <div className="mt-0.5 truncate font-mono text-[12px] text-ink-2 selectable">
            {job.workflowName && <>{job.workflowName} · </>}<CopyValue value={job.repo} label="Repository" />{job.branch && <> · <CopyValue value={job.branch} label="Branch" /></>}
          </div>
        </div>
        <div className="text-right">
          <div className="text-[20px] font-semibold tabular">{since ? <Elapsed since={since} /> : "—"}</div>
          <div className="text-[11px] text-ink-3">{since ? `since ${formatClock(since)}` : ""}</div>
        </div>
      </div>
      {job.htmlUrl && (
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <GitHubLink url={job.htmlUrl} className="inline-flex items-center gap-1 text-[12px] text-accent hover:underline">
            Open on GitHub <Icon name="external" size={11} />
          </GitHubLink>
        </div>
      )}
    </Card>
  );
}
