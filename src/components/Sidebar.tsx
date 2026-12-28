import { useEffect, useRef, useState } from "react";
import type { FleetView } from "../bindings/FleetView";
import type { MachineView } from "../bindings/MachineView";
import type { RunnerView } from "../bindings/RunnerView";
import { formatClock } from "../lib/format";
import { useUpdateStatus } from "../hooks";
import { selectionId, type Selection } from "../lib/nav";
import { diagnosticWarnings } from "../lib/diagnostics";
import { machineNeedsChanges, runnerNeedsChanges } from "../lib/desired";
import { activityCounts, busySince, hasWarning, machineDot, machineStatus, machineTooltip, runnerStatus, tailnetState } from "../lib/status";
import { emitEvent } from "../lib/tauri";
import { DEFAULT_SIDEBAR_WIDTH, useUi } from "../store";
import { Icon } from "./icons";
import { Elapsed, EmptyLine, StatusDot, TimeAgo } from "./ui";

/** `filtered` is `view` narrowed by the search query. */
export function Sidebar({ view, filtered, selection }: { view: FleetView; filtered: FleetView; selection: Selection }) {
  const collapsed = useUi((s) => s.collapsed);
  const open = useUi((s) => s.open);
  const setOpen = useUi((s) => s.setOpen);
  const query = useUi((s) => s.query);
  const setQuery = useUi((s) => s.setQuery);
  const sidebarWidth = useUi((s) => s.sidebarWidth);
  const setSidebarWidth = useUi((s) => s.setSidebarWidth);
  const [resizing, setResizing] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const selectedId = selectionId(selection);
  const searching = !!query.trim();
  const orgs = view.orgs.map((o) => o.login).join(", ") || view.plan.organization?.name;
  const isSelected = (sel: Selection) => selectionId(sel) === selectedId;

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = sidebarWidth;
    setResizing(true);
    const onMove = (ev: PointerEvent) => setSidebarWidth(startWidth + (ev.clientX - startX));
    const onUp = () => {
      setResizing(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  useEffect(() => {
    scrollRef.current?.querySelector(`[data-nav="${CSS.escape(selectedId)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selectedId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <aside aria-label="Fleet navigation" style={{ width: sidebarWidth }} className="relative flex h-full shrink-0 flex-col border-r border-line bg-sidebar">
      <div data-tauri-drag-region="deep" className="shrink-0 px-3 pt-[44px] pb-2">
        <svg
          viewBox="0 5 201 54"
          className="block h-[20px] w-auto text-ink"
          role="img"
          aria-label="Fleet"
        >
          <path fill="currentColor" d="M0 5H14V59H0ZM20 5H49A18 18 0 0 1 31 23H20Z" />
          <path fill="var(--accent)" d="M20 29H41A14 14 0 0 1 27 43H20Z" />
          <path
            fill="currentColor"
            fillRule="evenodd"
            d="M55 5H69V59H55ZM113.9 42A19 19 0 1 0 112.2 48H94A6 6 0 0 1 88 42ZM88 36A7 7 0 0 1 102 36ZM157.9 42A19 19 0 1 0 156.2 48H138A6 6 0 0 1 132 42ZM132 36A7 7 0 0 1 146 36ZM171 9H185V21H201A13 13 0 0 1 188 34H185V59H171V34H163V21H171Z"
          />
        </svg>
        <div className="mt-1.5 truncate text-[11.5px] text-ink-2" title={orgs}>{orgs ? `${orgs} · self-hosted` : "Self-hosted runners"}</div>
      </div>
      <div className="px-2 pt-2 pb-1">
        <label className="relative block">
          <span className="sr-only">Find a machine or runner</span>
          <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3"><Icon name="search" size={13} /></span>
          <input
            ref={searchRef}
            className="input !h-[28px] !rounded-[7px] !pl-7 !pr-9 text-[12px] shadow-2xs"
            placeholder="Find a machine or runner"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape") { setQuery(""); e.currentTarget.blur(); } }}
          />
          {!query && <kbd className="pointer-events-none absolute top-1/2 right-1.5 -translate-y-1/2 rounded-[4px] border border-line bg-sidebar px-1 font-sans text-[10px] font-medium text-ink-3">⌘K</kbd>}
        </label>
        {query && <button aria-label="Clear filter" className="float-right relative -mt-[28px] flex h-[28px] w-7 items-center justify-center text-ink-2 hover:text-ink" onClick={() => setQuery("")}><Icon name="x" size={12} /></button>}
      </div>
      <nav className="space-y-0.5 px-2 py-0.5" aria-label="Overview">
        <Row sel={{ kind: "overview" }} selected={isSelected({ kind: "overview" })} icon={<Icon name="grid" size={15} />} label="Overview" trailing={view.monitoring.alerts.length > 0 ? <span className="rounded-full bg-warn/15 px-1.5 py-px text-[11px] font-medium text-warn">{view.monitoring.alerts.length}</span> : undefined} />
        <Row sel={{ kind: "queue" }} selected={isSelected({ kind: "queue" })} icon={<Icon name="queue" size={15} />} label="Queued jobs" trailing={view.queue.jobs.length} />
      </nav>
      <nav ref={scrollRef} className="scroll min-h-0 flex-1 px-2 pb-2" aria-label="Machines and runners">
        <Heading title="Machines" count={filtered.machines.length} />
        {view.machines.length === 0 && !searching && <EmptyLine>{view.tailnet.available ? "Add runner machines to the inventory to see them here." : tailnetState(view.tailnet).text}</EmptyLine>}
        {filtered.machines.map((m) => <MachineRows key={m.id} m={m} open={searching || !collapsed.has(m.id)} searching={searching} isSelected={isSelected} />)}
        {filtered.unmatchedRunners.length > 0 && <>
          <Heading title="Not linked to a machine" count={filtered.unmatchedRunners.length} open={searching || open.unlinked} onToggle={() => setOpen("unlinked", !open.unlinked)} />
          {(searching || open.unlinked) && filtered.unmatchedRunners.map((r) => <RunnerRow key={r.key} r={r} isSelected={isSelected} />)}
        </>}
        {filtered.otherMachines.length > 0 && <>
          <Heading title="Other machines" count={filtered.otherMachines.length} open={searching || open.other} onToggle={() => setOpen("other", !open.other)} />
          {(searching || open.other) && filtered.otherMachines.map((m) => {
            const status = machineStatus(m.connection);
            const sel: Selection = { kind: "machine", id: m.id };
            return <Row key={m.id} sel={sel} selected={isSelected(sel)} icon={<StatusDot tone={status.tone} hollow={status.hollow} />} label={m.displayName} title={machineTooltip(m)} trailing={status.label} />;
          })}
        </>}
        {filtered.ignored.length > 0 && <Row sel={{ kind: "ignored" }} selected={isSelected({ kind: "ignored" })} icon={<Icon name="eye-off" />} label="Ignored" trailing={filtered.ignored.length} />}
        {searching && !filtered.machines.length && !filtered.otherMachines.length && !filtered.unmatchedRunners.length && !filtered.ignored.length && <EmptyLine>No machines or runners match “{query}”.</EmptyLine>}
      </nav>
      <Footer view={view} />
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
        title="Drag to resize sidebar (double-click to reset)"
        onPointerDown={startResize}
        onDoubleClick={() => setSidebarWidth(DEFAULT_SIDEBAR_WIDTH)}
        className="resize-handle group absolute top-0 -right-[3px] bottom-0 z-10 w-[6px]"
      >
        <div className={`mx-auto h-full w-[2px] transition-colors ${resizing ? "bg-accent" : "bg-transparent group-hover:bg-accent/60"}`} />
      </div>
    </aside>
  );
}

function MachineRows({ m, open, searching, isSelected }: { m: MachineView; open: boolean; searching: boolean; isSelected: (sel: Selection) => boolean }) {
  const toggle = useUi((s) => s.toggleCollapsed);
  const baseDot = machineDot(m);
  const hasAlert = m.monitoring.alerts.length > 0 || m.connection.kind === "offline" || m.connection.kind === "error";
  const hasWarn = diagnosticWarnings(m).length > 0 || machineNeedsChanges(m) || m.connection.kind === "stale";
  const dot = hasAlert ? { tone: "bad" as const, hollow: baseDot.hollow }
    : hasWarn && baseDot.tone === "ok" ? { tone: "warn" as const, hollow: baseDot.hollow }
    : baseDot;
  const total = m.runners.length;
  const counts = activityCounts(m.runners);
  const online = counts.busy + counts.idle;
  const countLabel = total === 0 ? machineStatus(m.connection).label
    : online < total ? `${online}/${total}` : `${total}`;
  const sel: Selection = { kind: "machine", id: m.id };
  return (
    <div>
      <Row
        sel={sel}
        selected={isSelected(sel)}
        icon={<StatusDot tone={dot.tone} hollow={dot.hollow} size={7} />}
        label={m.displayName}
        title={machineTooltip(m)}
        trailing={countLabel}
        disclosure={m.runners.length ? { open, onToggle: () => { if (!searching) toggle(m.id); } } : undefined}
      />
      {open && m.runners.map((r) => <RunnerRow key={r.key} r={r} isSelected={isSelected} nested />)}
    </div>
  );
}

function RunnerRow({ r, isSelected, nested }: { r: RunnerView; isSelected: (sel: Selection) => boolean; nested?: boolean }) {
  const status = runnerStatus(r);
  const since = busySince(r);
  const sel: Selection = { kind: "runner", key: r.key };
  return (
    <div className={nested ? "tree-child" : undefined}>
      <Row
        sel={sel}
        selected={isSelected(sel)}
        label={r.name}
        indent={nested}
        warn={hasWarning(r) || runnerNeedsChanges(r)}
        title={`${r.name}: ${status.label}${status.hollow ? " (last known state)" : ""}`}
        trailing={<span className={`flex items-center gap-1.5 ${status.tone === "busy" ? "text-accent" : ""}`}>
          {since ? <span title={`Working since ${formatClock(since)}`}><Elapsed since={since} /></span> : status.tone === "busy" ? status.label : <span className="sr-only">{status.label}</span>}
          <StatusDot tone={status.tone} hollow={status.hollow} size={6} />
        </span>}
      />
    </div>
  );
}

function Row({ sel, selected, icon, label, trailing, indent, warn, disclosure, title }: {
  sel: Selection; selected: boolean; icon?: React.ReactNode; label: string; trailing?: React.ReactNode; indent?: boolean; warn?: boolean;
  disclosure?: { open: boolean; onToggle: () => void }; title?: string;
}) {
  const select = useUi((s) => s.select);
  return (
    <div className={`group flex rounded-md ${indent ? "ml-4 h-[22px]" : "h-[26px]"} ${selected ? "bg-selected" : "hover:bg-hover"}`}>
      {disclosure && <button type="button" aria-label={`${disclosure.open ? "Collapse" : "Expand"} ${label}`} aria-expanded={disclosure.open} onClick={disclosure.onToggle} className="flex w-5 shrink-0 items-center justify-center text-ink-2">
        <span style={{ transform: disclosure.open ? "rotate(90deg)" : undefined, transition: "transform 120ms" }}><Icon name="chevron" size={12} /></span>
      </button>}
      <button data-nav={selectionId(sel)} type="button" title={title} aria-current={selected ? "page" : undefined} onClick={() => select(sel)} className={`flex min-w-0 flex-1 items-center gap-1.5 pr-2 text-left ${disclosure ? "" : "pl-2"} ${selected ? "font-medium" : ""}`}>
        {icon && <span className="flex size-4 shrink-0 items-center justify-center text-ink-2">{icon}</span>}
        <span className={`min-w-0 flex-1 truncate ${sel.kind === "runner" ? "text-[11.5px]" : "text-[12.5px]"}`}>{label}</span>
        {warn && <span className="text-warn" title="Needs attention"><Icon name="alert" size={12} /></span>}
        {trailing != null && <span className="shrink-0 text-[11px] text-ink-2 tabular">{trailing}</span>}
      </button>
    </div>
  );
}

function Heading({ title, count, open, onToggle }: { title: string; count: number; open?: boolean; onToggle?: () => void }) {
  const content = <><span className="truncate">{title}</span><span className="ml-auto tabular">{count}</span>{onToggle && <span style={{ transform: open ? "rotate(90deg)" : undefined }}><Icon name="chevron" size={12} /></span>}</>;
  const className = "mt-1.5 flex h-6 w-full items-center gap-2 px-2 text-left text-[10.5px] font-medium tracking-wide text-ink-2 uppercase";
  return onToggle ? <button type="button" onClick={onToggle} aria-expanded={open} className={className}>{content}</button> : <div className={className}>{content}</div>;
}

function Footer({ view }: { view: FleetView }) {
  const { data: update } = useUpdateStatus();
  const checked = view.orgs.map((o) => o.runnersAsOf).filter((t): t is string => !!t).sort()[0];
  const problem = view.orgs.some((o) => o.error) || !view.tailnet.available || !view.orgs.length;
  const text = view.source === "demo" ? "Demo · fictional machines"
    : !view.tailnet.available ? tailnetState(view.tailnet).text
    : checked ? <>GitHub checked <TimeAgo iso={checked} /></>
    : view.orgs.length ? "Waiting for GitHub" : "No GitHub org · using last check";
  return (
    <div className="shrink-0">
      {update?.available && update.newVersion && (
        <button
          type="button"
          onClick={() => emitEvent("open-settings", "General")}
          className="flex w-full items-center justify-between gap-2 border-t border-line bg-accent/10 px-2.5 py-1.5 text-left text-[11px] font-medium text-accent hover:bg-accent/15"
        >
          <span className="truncate">Update v{update.newVersion} available</span>
          <span className="shrink-0 text-[10.5px]">Settings →</span>
        </button>
      )}
      <div className="flex h-8 items-center gap-2 border-t border-line px-2.5 text-[11px] text-ink-2">
        <StatusDot tone={problem ? "warn" : "ok"} size={6} />
        <span className="min-w-0 flex-1 truncate" title={typeof text === "string" ? text : undefined}>{text}</span>
        <button type="button" aria-label="Settings" title="Settings (⌘,)" onClick={() => emitEvent("open-settings")} className="flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-hover"><Icon name="settings" /></button>
      </div>
    </div>
  );
}
