import { useEffect, useState } from "react";
import { useConfig, useFleet } from "../hooks";
import { subscribeToUpdates } from "../lib/subscription";
import { onSettingsSection } from "../lib/tauri";
import { GeneralSettings } from "./GeneralSettings";
import { GitHubSettings } from "./GitHubSettings";
import { MachinePreferences } from "./MachinePreferences";
import { Tabs } from "./Tabs";

export function Settings() {
  const { data: config } = useConfig();
  const { data: view } = useFleet();
  // The window opens on the tab named after `#settings/`, and switches when asked for another.
  const [section, setSection] = useState(() => decodeURIComponent(window.location.hash.replace(/^#settings\/?/, "")));
  useEffect(() => subscribeToUpdates(onSettingsSection, setSection, () => {}), []);
  if (!config || !view) return null;
  return (
    <Tabs
      label="Settings sections"
      selected={section}
      onSelect={setSection}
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
