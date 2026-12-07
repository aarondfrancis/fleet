import { useConfig, useFleet } from "../hooks";
import { GeneralSettings } from "./GeneralSettings";
import { GitHubSettings } from "./GitHubSettings";
import { MachinePreferences } from "./MachinePreferences";
import { Tabs } from "./Tabs";

export function Settings() {
  const { data: config } = useConfig();
  const { data: view } = useFleet();
  if (!config || !view) return null;
  return (
    <Tabs
      label="Settings sections"
      panels={{
        Machines: {
          icon: "machine",
          content: <MachinePreferences view={view} />,
        },
        GitHub: {
          icon: "code",
          content: <GitHubSettings orgs={config.orgs} status={view.orgs} />,
        },
        General: {
          icon: "settings",
          content: <GeneralSettings config={config} effectiveInventoryPath={view.plan.inventoryPath} />,
        },
      }}
    />
  );
}
