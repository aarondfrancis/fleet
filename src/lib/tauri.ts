/**
 * Typed wrappers over Tauri commands and events.
 *
 * Outside Tauri (plain `pnpm dev` in a browser) everything is served from the
 * demo fixture so layouts can be iterated on; the view is marked `demo`.
 */
import type { LocalApiStatus } from "../bindings/LocalApiStatus";
import type { AppConfig } from "../bindings/AppConfig";
import type { FleetView } from "../bindings/FleetView";
import type { FleetMachineEvent } from "../bindings/FleetMachineEvent";
import type { ChangeRequest } from "../bindings/ChangeRequest";
import type { ChangeSecrets } from "../bindings/ChangeSecrets";
import type { ReviewView } from "../bindings/ReviewView";
import type { GhStatus } from "../bindings/GhStatus";
import type { OrgAuth } from "../bindings/OrgAuth";
import type { RepoScope } from "../bindings/RepoScope";
import type { UpdateDownloadProgress } from "../bindings/UpdateDownloadProgress";
import type { UpdateInfo } from "../bindings/UpdateInfo";
import { previewFleet } from "./preview";

const previewConfigEvents = new EventTarget();

export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Live data in the desktop app, where commands can act on it. */
export function isLive(view: FleetView): boolean {
  return isTauri && view.source === "live";
}

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri) throw new Error(`"${cmd}" is only available in the desktop app`);
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

export const commands = {
  getFleet: (): Promise<FleetView> => (isTauri ? invoke("get_fleet") : Promise.resolve(previewFleet())),
  getConfig: (): Promise<AppConfig> =>
    isTauri ? invoke("get_config") : Promise.resolve({ orgs: [], ignoredPeers: [], machinePreferences: {}, demoMode: true, localApi: false, desktopNotifications: false, inventoryPath: null }),
  refreshNow: () => invoke<void>("refresh_now"),
  addOrg: (login: string, auth: OrgAuth, token: string | null, repoScope: RepoScope) =>
    invoke<void>("add_org", { login, auth, token, repoScope }),
  getGhStatus: (): Promise<GhStatus> =>
    isTauri
      ? invoke("get_gh_status")
      : Promise.resolve({ installed: false, path: null, host: "github.com", login: null, scopes: [], missingRunnersScope: false, problem: "Only in the desktop app", fix: null }),
  useGhForOrg: (login: string) => invoke<void>("use_gh_for_org", { login }),
  updateOrgToken: (login: string, token: string) => invoke<void>("update_org_token", { login, token }),
  setOrgScope: (login: string, repoScope: RepoScope) => invoke<void>("set_org_scope", { login, repoScope }),
  removeOrg: (login: string) => invoke<void>("remove_org", { login }),
  ignorePeer: (nodeId: string) => invoke<void>("ignore_peer", { nodeId }),
  unignorePeer: (nodeId: string) => invoke<void>("unignore_peer", { nodeId }),
  setMachinePreferences: (id: string, displayName: string, description: string) =>
    invoke<void>("set_machine_preferences", { id, displayName, description }),
  setDemoMode: (on: boolean) => invoke<void>("set_demo_mode", { on }),
  setMachineMaintenance: (id: string, paused: boolean) => invoke<void>("set_machine_maintenance", { id, paused }),
  getMonitoringEvents: (machineKey: string | null, before: string | null) =>
    invoke<FleetMachineEvent[]>("get_monitoring_events", { machineKey, before }),
  setDesktopNotifications: (enabled: boolean) => invoke<void>("set_desktop_notifications", { enabled }),
  testDesktopNotification: () => invoke<void>("test_desktop_notification"),
  openGithubUrl: (url: string) => (isTauri ? invoke<void>("open_github_url", { url }) : Promise.resolve(void window.open(url))),

  // Desired state (inventory/fleet.toml). Checks only read; changes run from a
  // review, and only if the host still matches it.
  desiredRefresh: (host: string | null = null) => invoke<void>("desired_refresh", { host }),
  desiredDoctor: (host: string | null = null) => invoke<void>("desired_doctor", { host }),
  desiredLogs: (runner: string, lines: number) => invoke<string>("desired_logs", { runner, lines }),
  desiredReview: (request: ChangeRequest) => invoke<ReviewView>("desired_review", { request }),
  desiredExecute: (reviewId: string, secrets: ChangeSecrets, confirmation: string | null) =>
    invoke<void>("desired_execute", { reviewId, secrets, confirmation }),
  desiredDismissOperation: () => invoke<void>("desired_dismiss_operation"),

  // Local read-only API for agents
  getLocalApiStatus: (): Promise<LocalApiStatus> =>
    isTauri
      ? invoke("get_local_api_status")
      : Promise.resolve({ enabled: false, url: null, error: "Only in the desktop app", discoveryFile: null }),
  setLocalApi: (on: boolean) => invoke<void>("set_local_api", { on }),
  setInventoryPath: (path: string | null) => invoke<void>("set_inventory_path", { path }),

  // Auto-updater (GitHub Releases latest.json)
  getUpdateStatus: (): Promise<UpdateInfo | null> =>
    isTauri ? invoke("get_update_status") : Promise.resolve(null),
  checkForUpdates: (): Promise<UpdateInfo> =>
    isTauri
      ? invoke("check_for_updates")
      : Promise.resolve({
          available: false,
          currentVersion: "preview",
          newVersion: null,
          pubDate: null,
          releaseNotes: null,
          downloadUrl: null,
          dmgUrl: null,
          error: "Only available in the desktop app",
        }),
  installUpdate: (expectedVersion: string | null = null) =>
    invoke<void>("install_update", { expectedVersion }),
};

export async function onUpdateAvailable(handler: (info: UpdateInfo) => void): Promise<() => void> {
  if (!isTauri) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  return listen<UpdateInfo>("update-available", (e) => handler(e.payload));
}

export async function onUpdateDownloadProgress(
  handler: (progress: UpdateDownloadProgress) => void,
): Promise<() => void> {
  if (!isTauri) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  return listen<UpdateDownloadProgress>("update-download-progress", (e) => handler(e.payload));
}

export async function onFleetUpdated(handler: (view: FleetView) => void): Promise<() => void> {
  if (!isTauri) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  return listen<FleetView>("fleet-updated", (e) => handler(e.payload));
}

export async function onConfigUpdated(handler: () => void): Promise<() => void> {
  if (!isTauri) {
    previewConfigEvents.addEventListener("config-updated", handler);
    return () => previewConfigEvents.removeEventListener("config-updated", handler);
  }
  const { listen } = await import("@tauri-apps/api/event");
  return listen("config-updated", handler);
}

/** The Settings tab to show, sent when another window asks for a specific one. */
export async function onSettingsSection(handler: (section: string) => void): Promise<() => void> {
  if (!isTauri) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  return listen<string>("settings-section", (e) => handler(e.payload));
}

export async function emitEvent(name: string, payload?: unknown): Promise<void> {
  if (!isTauri) {
    if (name === "config-updated") previewConfigEvents.dispatchEvent(new Event(name));
    return;
  }
  const { emit } = await import("@tauri-apps/api/event");
  await emit(name, payload);
}

export function errorText(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return String(e);
}
