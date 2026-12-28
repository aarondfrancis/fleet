import { useMutation } from "@tanstack/react-query";
import type { FleetView } from "../../bindings/FleetView";
import { plural } from "../../lib/format";
import { tailnetState } from "../../lib/status";
import { commands, emitEvent, isTauri } from "../../lib/tauri";
import { Button, Card, ErrorText } from "../ui";

/** First run: no organization and no machines yet. */
export function Welcome({ view }: { view: FleetView }) {
  const demo = useMutation({ mutationFn: () => commands.setDemoMode(true) });
  return (
    <div className="mx-auto mt-10 max-w-[520px] text-center">
      <h1 className="flex justify-center">
        <span className="sr-only">Fleet</span>
        <svg viewBox="0 5 201 54" className="block h-[28px] w-auto text-ink" aria-hidden="true">
          <path fill="currentColor" d="M0 5H14V59H0ZM20 5H49A18 18 0 0 1 31 23H20Z" />
          <path fill="var(--accent)" d="M20 29H41A14 14 0 0 1 27 43H20Z" />
          <path
            fill="currentColor"
            fillRule="evenodd"
            d="M55 5H69V59H55ZM113.9 42A19 19 0 1 0 112.2 48H94A6 6 0 0 1 88 42ZM88 36A7 7 0 0 1 102 36ZM157.9 42A19 19 0 1 0 156.2 48H138A6 6 0 0 1 132 42ZM132 36A7 7 0 0 1 146 36ZM171 9H185V21H201A13 13 0 0 1 188 34H185V59H171V34H163V21H171Z"
          />
        </svg>
      </h1>
      <p className="mt-2 text-ink-2">
        Watch your self-hosted GitHub runners: which machines are up, which runners are connected, and what they're
        working on.
      </p>
      <Card className="mt-6 px-5 py-4 text-left">
        <ol className="space-y-3 text-[12.5px]">
          <li>
            <span className="font-medium">1. Add a GitHub organization.</span>{" "}
            <span className="text-ink-2">It uses your GitHub CLI (gh) login; nothing is copied.</span>
          </li>
          <li>
            <span className="font-medium">2. Describe your machines in inventory/fleet.toml.</span>{" "}
            <span className="text-ink-2">
              {view.tailnet.available
                ? `Machines come from your tailnet (${plural(view.otherMachines.length, "machine")} found so far); the inventory says which run runners.`
                : tailnetState(view.tailnet).text}
            </span>
          </li>
          <li>
            <span className="font-medium">3. Connect over SSH.</span>{" "}
            <span className="text-ink-2">The app reads health and runner details every minute using your SSH access.</span>
          </li>
        </ol>
      </Card>
      <div className="mt-5 flex justify-center gap-2">
        <Button variant="primary" onClick={() => emitEvent("open-settings")}>
          Add organization
        </Button>
        {isTauri && <Button disabled={demo.isPending} onClick={() => demo.mutate()}>Explore demo data</Button>}
      </div>
      {demo.isError && <ErrorText error={demo.error} className="mt-3" />}
    </div>
  );
}
