import type { FleetView } from "../bindings/FleetView";
import type { MachineView } from "../bindings/MachineView";
import type { RunnerView } from "../bindings/RunnerView";

/** Every machine: runner machines, then other tailnet machines. */
export function allMachines(view: FleetView): MachineView[] {
  return [...view.machines, ...view.otherMachines];
}

export function findMachine(view: FleetView, id: string | null): MachineView | undefined {
  return id ? allMachines(view).find((m) => m.id === id) : undefined;
}

/** Every runner: those on machines, then those not linked to one. */
export function allRunners(view: FleetView): RunnerView[] {
  return [...view.machines.flatMap((m) => m.runners), ...view.unmatchedRunners];
}

export function findRunner(view: FleetView, key: string): RunnerView | undefined {
  return allRunners(view).find((r) => r.key === key);
}
