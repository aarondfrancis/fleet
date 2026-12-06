import { useMemo, useState } from "react";
import type { FleetView } from "../bindings/FleetView";
import type { MachineView } from "../bindings/MachineView";
import { Card, EmptyLine } from "../components/ui";
import { Icon } from "../components/icons";
import { allMachines } from "../lib/fleet";
import { isLive } from "../lib/tauri";
import { defaultMachineName, MachinePreferencesForm } from "../components/MachinePreferencesForm";

const OS_TAG = { macos: "macOS", linux: "Linux", windows: "Windows", other: "Other" } as const;

export function MachinePreferences({ view }: { view: FleetView }) {
  const [search, setSearch] = useState("");
  const machines = allMachines(view);
  const editable = isLive(view);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return machines;
    return machines.filter((m) =>
      m.displayName.toLowerCase().includes(q)
      || m.host.toLowerCase().includes(q)
      || (m.desired?.host.id.toLowerCase().includes(q) ?? false)
      || (m.description?.toLowerCase().includes(q) ?? false),
    );
  }, [machines, search]);

  return (
    <section>
      <div className="mb-2 flex flex-wrap items-end justify-between gap-3 px-1">
        <div>
          <h2 className="text-[13px] font-semibold text-ink">
            Machines <span className="ml-0.5 font-normal text-ink-3 tabular">{machines.length}</span>
          </h2>
          <p className="mt-0.5 text-[12px] text-ink-2">
            Names and notes are personal, saved only on this Mac.
          </p>
        </div>
        <label className="relative block">
          <span className="sr-only">Search machines</span>
          <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3"><Icon name="search" size={13} /></span>
          <input
            className="input !h-[26px] !w-[200px] !pl-7 text-[12.5px]"
            placeholder="Search machines"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
      </div>
      {view.source === "demo" && (
        <p className="mb-2.5 px-1 text-[12px] text-ink-3">Turn off demo data in General to label your own machines.</p>
      )}
      <Card className="divide-y divide-line overflow-hidden">
        {filtered.length === 0 && (
          <EmptyLine>
            {machines.length === 0
              ? "Machines appear here when they're found on your tailnet or in the inventory."
              : `No machines match “${search}”.`}
          </EmptyLine>
        )}
        {filtered.map((machine) => <MachineRow key={machine.id} machine={machine} editable={editable} />)}
      </Card>
    </section>
  );
}

function MachineRow({ machine: m, editable }: { machine: MachineView; editable: boolean }) {
  const [editing, setEditing] = useState(false);
  const originalName = defaultMachineName(m);
  const hostId = m.desired?.host.id ?? originalName;
  const showAddress = m.host && m.host !== hostId;
  const osLabel = m.os ? OS_TAG[m.os] : null;

  return (
    <div>
      <button
        type="button"
        disabled={!editable}
        onClick={() => setEditing((v) => !v)}
        aria-expanded={editing}
        aria-label={`Edit ${m.displayName}`}
        className="flex w-full items-center justify-between gap-4 px-3.5 py-2.5 text-left hover:bg-hover disabled:opacity-75"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-[7px] bg-sunken text-ink-2">
            <Icon name="machine" size={15} />
          </span>
          <div className="min-w-0">
            <div className="truncate text-[13px] font-medium text-ink" title={m.displayName}>{m.displayName}</div>
            <div className="mt-0.5 truncate font-mono text-[11px] text-ink-2" title={m.host}>
              {hostId}
              {showAddress && <span className="text-ink-3"> · {m.host}</span>}
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2.5">
          {osLabel && (
            <span className="inline-flex h-[18px] min-w-[60px] items-center justify-center rounded-full bg-sunken px-2 text-[11.5px] font-medium text-ink-2">
              {osLabel}
            </span>
          )}
          <span className="text-ink-3" style={{ transform: editing ? "rotate(90deg)" : undefined, transition: "transform 120ms" }}>
            <Icon name="chevron" size={13} />
          </span>
        </div>
      </button>
      {editing && editable && (
        <div className="border-t border-line bg-sunken/30 px-4 py-3">
          <MachinePreferencesForm machine={m} close={() => setEditing(false)} />
        </div>
      )}
    </div>
  );
}
