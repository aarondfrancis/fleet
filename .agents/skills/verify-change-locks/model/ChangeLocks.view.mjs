export const title = "Runner Dashboard fleet changes and app updates";

function activeFleetChanges(v) {
  let n = 0;
  for (const s of Object.values(v.sshState)) {
    if (s === "running") n += 1;
  }
  return n;
}

function activeAppUpdates(v) {
  let n = 0;
  for (const s of Object.values(v.updState)) {
    if (s === "installing" || s === "relaunching") n += 1;
  }
  for (const s of Object.values(v.termState)) {
    if (s === "installing") n += 1;
  }
  return n;
}

function activeInAppUpdates(v) {
  let n = 0;
  for (const s of Object.values(v.appState)) {
    if (s === "update_pre_spawn") n += 1;
  }
  for (const s of Object.values(v.updState)) {
    if (s !== "none") n += 1;
  }
  return n;
}

function describeApp(name, s) {
  switch (s) {
    case "stopped": return null;
    case "idle": return `${name} idle`;
    case "rechecking": return `${name} rechecking fleet change`;
    case "change_running": return `${name} running fleet change`;
    case "change_finishing": return `${name} recording change result`;
    case "update_pre_spawn": return `${name} starting update`;
    case "update_waiting": return `${name} waiting on update`;
    default: return `${name} ${s}`;
  }
}

export const state = (v) => {
  const parts = [];
  const apps = Object.entries(v.appState)
    .map(([k, s]) => describeApp(k === "app1" ? "Copy 1" : "Copy 2", s))
    .filter(Boolean);
  parts.push(apps.length ? apps.join(", ") : "All copies quit");

  let detachedSsh = 0;
  for (const [s, st] of Object.entries(v.sshState)) {
    if (st === "running" && v.sshParent[s] === "detached") detachedSsh += 1;
  }
  if (detachedSsh > 0) {
    parts.push(`${detachedSsh} detached SSH supervisor${detachedSsh > 1 ? "s" : ""}`);
  }

  for (const [u, s] of Object.entries(v.updState)) {
    if (s !== "none") {
      const dir = v.updDir[u] === "d1" ? "Folder A" : "Folder B";
      const label = s === "fetching" ? "fetching source" : s === "installing" ? "installing" : "relaunching";
      parts.push(`In-app updater ${label} (${dir})`);
    }
  }

  for (const [t, s] of Object.entries(v.termState)) {
    if (s !== "idle") {
      const dir = v.termDir[t] === "d1" ? "Folder A" : "Folder B";
      const label = s === "locking_dir" ? "locking folder" : "installing";
      parts.push(`Terminal installer ${label} (${dir})`);
    }
  }

  const locks = [];
  if (v.changeLockHolders.length > 0) locks.push("change.lock held");
  const instDirs = Object.entries(v.installLockHolders)
    .filter(([, h]) => h.length > 0)
    .map(([d]) => (d === "d1" ? "Folder A" : "Folder B"));
  if (instDirs.length > 0) locks.push(`install-lock: ${instDirs.join("+")}`);
  parts.push(locks.length ? locks.join(", ") : "no locks held");

  return parts.join(" · ");
};

export const step = (action, from, to) => {
  switch (action) {
    case "AppStart": return "another copy opens or restarts";
    case "AppQuit": return "app quits";
    case "DetachedSshFinishes": return "detached SSH supervisor finishes and releases change.lock";
    case "FleetChangeBegin": return "app acquires change.lock and rechecks fleet change";
    case "FleetChangeRecheckFail": return "recheck fails and releases change.lock";
    case "FleetChangeStartRemote": return "app spawns SSH supervisor sharing change.lock";
    case "FleetChangeRemoteDoneDropLock": return "remote SSH finishes and releases change.lock";
    case "FleetChangeRecordDone": return "app records change finished";
    case "AppUpdateBegin": return "app acquires change.lock for update";
    case "AppUpdateFailBeforeSpawn": return "update fails before spawning script";
    case "AppUpdateSpawnScript": return "app spawns update script sharing change.lock";
    case "AppUpdateFetchOrLockFail": return "update script fails and releases change.lock";
    case "AppUpdateAcquireInstallLock": return "in-app installer acquires folder install-lock";
    case "AppUpdateQuitsApp": return "in-app installer quits running app";
    case "AppUpdateRelaunch": return "in-app installer relaunches app";
    case "AppUpdateInstallerExit": return "in-app installer exits and releases both locks";
    case "TerminalInstallAcquireChangeLock": return "Terminal installer acquires change.lock";
    case "TerminalInstallDirLockFail": return "Terminal installer hits busy folder lock and releases change.lock";
    case "TerminalInstallAcquireDirLock": return "Terminal installer acquires folder install-lock";
    case "TerminalInstallQuitsApp": return "Terminal installer quits running app";
    case "TerminalInstallExit": return "Terminal installer exits and releases both locks";
    default: return action;
  }
};

export const group = (v) => {
  const fc = activeFleetChanges(v);
  const au = activeAppUpdates(v);
  const iu = activeInAppUpdates(v);
  if (fc > 1 || au > 1 || iu > 1 || (fc >= 1 && au >= 1)) return "overlap";
  if (fc === 1) return "fleetChange";
  if (au === 1 || iu === 1) return "appUpdate";
  return "idle";
};

export const colors = {
  idle: "tan",
  fleetChange: "blue",
  appUpdate: "yellow",
  overlap: "pink",
};
