---- MODULE ChangeLocks ----
\* Formal model of fleet-change and app-update serialization for one macOS user account
\* on one machine (all copies of Runner Dashboard and direct Terminal installs share that
\* account's `change.lock`, while per-DEST_DIR `.install-lock` also coordinates across accounts).
\*
\* Covered code:
\*   - crates/fleet/src/engine_desired.rs:
\*       ChangeLock, Engine::desired_execute, Engine::hold_changes_for_update,
\*       Engine::take_change_lock, Engine::take_review, Engine::spawn_change
\*   - crates/fleet/src/desired/mod.rs:
\*       real_boundaries_with_lock
\*   - crates/fleet/src/desired/process.rs:
\*       LockedSubprocessRunner::run (Perl supervisor in process_group(0) holds inherited
\*       change.lock fd >= 3 and marks it CLOEXEC before fork/exec so neither ssh nor any
\*       background descendant can retain it past supervisor exit; reports exec failures
\*       over an O_CLOEXEC pipe; enforces the command deadline internally via
\*       `kill("KILL", -$$)` — verified by runtime tests in process.rs, not TLA+ liveness)
\*   - src-tauri/src/commands.rs:
\*       commands::desired_execute, commands::install_app_update
\*   - src-tauri/src/app_update.rs:
\*       app_update::install (lock.share() on stdin, CHANGE_LOCK env, process_group(0))
\*   - src-tauri/src/app_update.sh:
\*       git fetch/checkout/clean -> exec sh scripts/install-app.sh (keeps stdin fd 0)
\*   - src-tauri/src/lib.rs:
\*       Tauri app lifecycle (macOS quit cannot be vetoed by tao 0.37)
\*   - scripts/install-app.sh:
\*       verifies inherited change.lock on fd 0 or acquires change.lock on fd 8 via perl flock,
\*       then acquires per-DEST_DIR .$APP.install-lock on fd 9, builds/stages, runs osascript
\*       quit, swaps bundle, relaunches via open, and exits releasing all fds.

EXTENDS Naturals, FiniteSets

CONSTANTS
    Apps,           \* e.g. {"app1", "app2"} — app copies / restarted instances on this machine
    SshSlots,       \* e.g. {"s1", "s2"} — LockedSubprocessRunner `/bin/sh`+ssh child slots
    UpdSlots,       \* e.g. {"u1", "u2"} — in-app update child processes (app_update.sh -> install-app.sh)
    TermSlots,      \* e.g. {"t1", "t2"} — direct Terminal runs of scripts/install-app.sh
    InstallDirs,    \* e.g. {"d1", "d2"} — target INSTALL_DIR folders on this machine
    AppDir          \* Function [Apps -> InstallDirs] — folder each app copy runs from

ASSUME
    /\ IsFiniteSet(Apps) /\ Apps /= {}
    /\ IsFiniteSet(SshSlots) /\ SshSlots /= {}
    /\ IsFiniteSet(UpdSlots) /\ UpdSlots /= {}
    /\ IsFiniteSet(TermSlots)
    /\ IsFiniteSet(InstallDirs) /\ InstallDirs /= {}

VARIABLES
    appState,           \* [Apps -> {"stopped", "idle", "rechecking", "change_running",
                        \*           "change_finishing", "update_pre_spawn", "update_waiting"}]
    sshState,           \* [SshSlots -> {"none", "running"}]
    sshParent,          \* [SshSlots -> Apps \cup {"detached"}]
    updState,           \* [UpdSlots -> {"none", "fetching", "installing", "relaunching"}]
    updDir,             \* [UpdSlots -> InstallDirs]
    updParent,          \* [UpdSlots -> Apps \cup {"detached"}]
    termState,          \* [TermSlots -> {"idle", "locking_dir", "installing"}]
    termDir,            \* [TermSlots -> InstallDirs]
    changeLockHolders,  \* SUBSET (({"app"} \X Apps) \cup ({"ssh"} \X SshSlots)
                        \*         \cup ({"upd"} \X UpdSlots) \cup ({"term"} \X TermSlots))
                        \*   Models flock(2) open-file-description refcount on change.lock.
                        \*   Locked iff non-empty; released only when last holder closes/exits.
    installLockHolders  \* [InstallDirs -> SUBSET (({"upd"} \X UpdSlots) \cup ({"term"} \X TermSlots))]
                        \*   Models per-DEST_DIR .$APP.install-lock held via perl flock on fd 9.

vars == <<appState, sshState, sshParent, updState, updDir, updParent,
          termState, termDir, changeLockHolders, installLockHolders>>

\* ---------------------------------------------------------------------------
\* Helpers
\* ---------------------------------------------------------------------------

ChangeLockFree == changeLockHolders = {}
InstallLockFree(d) == installLockHolders[d] = {}

\* Active remote fleet-change mutations currently executing on worker machines (via ssh).
ActiveFleetChanges ==
    Cardinality({s \in SshSlots : sshState[s] = "running"})

\* Active app installs (scripts/install-app.sh after acquiring both change.lock and its
\* folder install-lock: building, staging, quitting the app, swapping the bundle, relaunching).
ActiveAppUpdates ==
    Cardinality({u \in UpdSlots : updState[u] \in {"installing", "relaunching"}})
    + Cardinality({t \in TermSlots : termState[t] = "installing"})

\* Active app installs targeting a specific DEST_DIR.
ActiveAppUpdatesInDir(d) ==
    Cardinality({u \in UpdSlots : updState[u] \in {"installing", "relaunching"} /\ updDir[u] = d})
    + Cardinality({t \in TermSlots : termState[t] = "installing" /\ termDir[t] = d})

\* Active in-app updates (from hold_changes_for_update until install-app.sh exits).
ActiveInAppUpdates ==
    Cardinality({a \in Apps : appState[a] = "update_pre_spawn"})
    + Cardinality({u \in UpdSlots : updState[u] /= "none"})

\* ---------------------------------------------------------------------------
\* Initial State
\* ---------------------------------------------------------------------------

Init ==
    /\ appState = [a \in Apps |-> IF a = CHOOSE x \in Apps : TRUE THEN "idle" ELSE "stopped"]
    /\ sshState = [s \in SshSlots |-> "none"]
    /\ sshParent = [s \in SshSlots |-> "detached"]
    /\ updState = [u \in UpdSlots |-> "none"]
    /\ updDir = [u \in UpdSlots |-> CHOOSE d \in InstallDirs : TRUE]
    /\ updParent = [u \in UpdSlots |-> "detached"]
    /\ termState = [t \in TermSlots |-> "idle"]
    /\ termDir = [t \in TermSlots |-> CHOOSE d \in InstallDirs : TRUE]
    /\ changeLockHolders = {}
    /\ installLockHolders = [d \in InstallDirs |-> {}]

\* ---------------------------------------------------------------------------
\* App Lifecycle (Launch / Restart / Quit)
\* ---------------------------------------------------------------------------

\* A stopped copy of Runner Dashboard starts (user launch, second copy, or relaunch).
AppStart(a) ==
    /\ appState[a] = "stopped"
    /\ appState' = [appState EXCEPT ![a] = "idle"]
    /\ UNCHANGED <<sshState, sshParent, updState, updDir, updParent,
                   termState, termDir, changeLockHolders, installLockHolders>>

\* An app quits (user Cmd+Q, crash, or osascript quit from scripts/install-app.sh).
\* - OS closes the app's fd to change.lock, removing <<"app", a>> from changeLockHolders.
\* - If a fleet change was running ("change_running"), LockedSubprocessRunner's `/bin/sh`
\*   supervisor holds its own inherited fd >= 3 (<<"ssh", s>>) in changeLockHolders and keeps
\*   running detached until ssh finishes.
\* - If an in-app update child was spawned ("update_waiting"), that child holds its own
\*   inherited fd 0 (<<"upd", u>>) in changeLockHolders and keeps running detached.
AppQuit(a) ==
    /\ appState[a] /= "stopped"
    /\ appState' = [appState EXCEPT ![a] = "stopped"]
    /\ changeLockHolders' = changeLockHolders \ {<<"app", a>>}
    /\ sshParent' = [s \in SshSlots |-> IF sshParent[s] = a THEN "detached" ELSE sshParent[s]]
    /\ updParent' = [u \in UpdSlots |-> IF updParent[u] = a THEN "detached" ELSE updParent[u]]
    /\ UNCHANGED <<sshState, updState, updDir, termState, termDir, installLockHolders>>

\* A detached LockedSubprocessRunner Perl supervisor finishes (either ssh exits normally or
\* the supervisor's own monotonic deadline kills the process group) and releases <<"ssh", s>>.
DetachedSshFinishes(s) ==
    /\ sshState[s] = "running"
    /\ sshParent[s] = "detached"
    /\ sshState' = [sshState EXCEPT ![s] = "none"]
    /\ changeLockHolders' = changeLockHolders \ {<<"ssh", s>>}
    /\ UNCHANGED <<appState, sshParent, updState, updDir, updParent,
                   termState, termDir, installLockHolders>>

\* ---------------------------------------------------------------------------
\* Fleet Changes (crates/fleet/src/engine_desired.rs + desired/process.rs)
\* ---------------------------------------------------------------------------

\* desired_execute (engine_desired.rs:457-465):
\* take_change_lock() succeeds -> lock.share() -> take_review() -> enters recheck(&review).await.
FleetChangeBegin(a) ==
    /\ appState[a] = "idle"
    /\ ChangeLockFree
    /\ appState' = [appState EXCEPT ![a] = "rechecking"]
    /\ changeLockHolders' = changeLockHolders \cup {<<"app", a>>}
    /\ UNCHANGED <<sshState, sshParent, updState, updDir, updParent,
                   termState, termDir, installLockHolders>>

\* desired_execute: recheck fails or is cancelled ->
\* Starting guard drops, lock drops (releases change.lock), user can retry.
FleetChangeRecheckFail(a) ==
    /\ appState[a] = "rechecking"
    /\ appState' = [appState EXCEPT ![a] = "idle"]
    /\ changeLockHolders' = changeLockHolders \ {<<"app", a>>}
    /\ UNCHANGED <<sshState, sshParent, updState, updDir, updParent,
                   termState, termDir, installLockHolders>>

\* desired_execute -> spawn_change -> LockedSubprocessRunner::run:
\* recheck passed -> start_operation(Running) -> spawns `/bin/sh` supervisor running ssh
\* with an inherited fd >= 3 sharing change.lock.
FleetChangeStartRemote(a, s) ==
    /\ appState[a] = "rechecking"
    /\ sshState[s] = "none"
    /\ appState' = [appState EXCEPT ![a] = "change_running"]
    /\ sshState' = [sshState EXCEPT ![s] = "running"]
    /\ sshParent' = [sshParent EXCEPT ![s] = a]
    /\ changeLockHolders' = changeLockHolders \cup {<<"ssh", s>>}
    /\ UNCHANGED <<updState, updDir, updParent, termState, termDir, installLockHolders>>

\* spawn_change: ssh + `/bin/sh` supervisor finish -> run_blocking returns -> drop(lock)
\* releases both <<"ssh", s>> and <<"app", a>> BEFORE store.operation status updates.
FleetChangeRemoteDoneDropLock(a, s) ==
    /\ appState[a] = "change_running"
    /\ sshState[s] = "running"
    /\ sshParent[s] = a
    /\ appState' = [appState EXCEPT ![a] = "change_finishing"]
    /\ sshState' = [sshState EXCEPT ![s] = "none"]
    /\ sshParent' = [sshParent EXCEPT ![s] = "detached"]
    /\ changeLockHolders' = changeLockHolders \ {<<"app", a>>, <<"ssh", s>>}
    /\ UNCHANGED <<updState, updDir, updParent, termState, termDir, installLockHolders>>

\* spawn_change: updates store.operation from Running to Succeeded/Failed -> app returns to idle.
FleetChangeRecordDone(a) ==
    /\ appState[a] = "change_finishing"
    /\ appState' = [appState EXCEPT ![a] = "idle"]
    /\ UNCHANGED <<sshState, sshParent, updState, updDir, updParent,
                   termState, termDir, changeLockHolders, installLockHolders>>

\* ---------------------------------------------------------------------------
\* In-App Update (commands.rs:251, app_update.rs:135, app_update.sh, install-app.sh)
\* ---------------------------------------------------------------------------

\* install_app_update (commands.rs:255): hold_changes_for_update() acquires change.lock.
AppUpdateBegin(a) ==
    /\ appState[a] = "idle"
    /\ ChangeLockFree
    /\ appState' = [appState EXCEPT ![a] = "update_pre_spawn"]
    /\ changeLockHolders' = changeLockHolders \cup {<<"app", a>>}
    /\ UNCHANGED <<sshState, sshParent, updState, updDir, updParent,
                   termState, termDir, installLockHolders>>

\* app_update::install fails before spawning /bin/sh: lock drops cleanly, UI allows retry.
AppUpdateFailBeforeSpawn(a) ==
    /\ appState[a] = "update_pre_spawn"
    /\ appState' = [appState EXCEPT ![a] = "idle"]
    /\ changeLockHolders' = changeLockHolders \ {<<"app", a>>}
    /\ UNCHANGED <<sshState, sshParent, updState, updDir, updParent,
                   termState, termDir, installLockHolders>>

\* app_update::install: spawns /bin/sh -c UPDATE_SCRIPT with .stdin(lock.share()?),
\* CHANGE_LOCK env, and .process_group(0). Child u shares change.lock with app a.
AppUpdateSpawnScript(a, u) ==
    /\ appState[a] = "update_pre_spawn"
    /\ updState[u] = "none"
    /\ appState' = [appState EXCEPT ![a] = "update_waiting"]
    /\ updState' = [updState EXCEPT ![u] = "fetching"]
    /\ updDir' = [updDir EXCEPT ![u] = AppDir[a]]
    /\ updParent' = [updParent EXCEPT ![u] = a]
    /\ changeLockHolders' = changeLockHolders \cup {<<"upd", u>>}
    /\ UNCHANGED <<sshState, sshParent, termState, termDir, installLockHolders>>

\* app_update.sh fails during git fetch/checkout/clean (or install-app.sh hits busy install-lock):
\* child exits, releases its change.lock fd. If parent app is still waiting, parent returns & drops lock.
AppUpdateFetchOrLockFail(u) ==
    /\ updState[u] = "fetching"
    /\ updState' = [updState EXCEPT ![u] = "none"]
    /\ updParent' = [updParent EXCEPT ![u] = "detached"]
    /\ IF updParent[u] /= "detached" /\ appState[updParent[u]] = "update_waiting"
       THEN /\ appState' = [appState EXCEPT ![updParent[u]] = "idle"]
            /\ changeLockHolders' = changeLockHolders \ {<<"upd", u>>, <<"app", updParent[u]>>}
       ELSE /\ UNCHANGED appState
            /\ changeLockHolders' = changeLockHolders \ {<<"upd", u>>}
    /\ UNCHANGED <<sshState, sshParent, updDir, termState, termDir, installLockHolders>>

\* app_update.sh -> exec sh scripts/install-app.sh:
\* verifies inherited change.lock on fd 0 via stat+flock, then acquires per-DEST_DIR
\* .$APP.install-lock on fd 9 while keeping fd 0 (change.lock).
AppUpdateAcquireInstallLock(u) ==
    /\ updState[u] = "fetching"
    /\ InstallLockFree(updDir[u])
    /\ updState' = [updState EXCEPT ![u] = "installing"]
    /\ installLockHolders' = [installLockHolders EXCEPT ![updDir[u]] = @ \cup {<<"upd", u>>}]
    /\ UNCHANGED <<appState, sshState, sshParent, updDir, updParent,
                   termState, termDir, changeLockHolders>>

\* scripts/install-app.sh (running under in-app update u):
\* osascript quits a running app copy before swapping the bundle.
AppUpdateQuitsApp(u, a) ==
    /\ updState[u] = "installing"
    /\ appState[a] /= "stopped"
    /\ appState' = [appState EXCEPT ![a] = "stopped"]
    /\ changeLockHolders' = changeLockHolders \ {<<"app", a>>}
    /\ sshParent' = [s \in SshSlots |-> IF sshParent[s] = a THEN "detached" ELSE sshParent[s]]
    /\ updParent' = [x \in UpdSlots |-> IF updParent[x] = a THEN "detached" ELSE updParent[x]]
    /\ UNCHANGED <<sshState, updState, updDir, termState, termDir, installLockHolders>>

\* scripts/install-app.sh: swap finished, RELAUNCH=1 opens the installed app
\* BEFORE install-app.sh exits (u still holds change.lock fd 0 and install-lock fd 9).
AppUpdateRelaunch(u, a) ==
    /\ updState[u] = "installing"
    /\ appState[a] = "stopped"
    /\ AppDir[a] = updDir[u]
    /\ updState' = [updState EXCEPT ![u] = "relaunching"]
    /\ appState' = [appState EXCEPT ![a] = "idle"]
    /\ UNCHANGED <<sshState, sshParent, updDir, updParent,
                   termState, termDir, changeLockHolders, installLockHolders>>

\* scripts/install-app.sh exits (build failure, swap failure, or after relaunch):
\* closes fd 9 (install-lock) and fd 0 (change.lock). If parent was still waiting, parent returns.
AppUpdateInstallerExit(u) ==
    /\ updState[u] \in {"installing", "relaunching"}
    /\ updState' = [updState EXCEPT ![u] = "none"]
    /\ updParent' = [updParent EXCEPT ![u] = "detached"]
    /\ installLockHolders' = [installLockHolders EXCEPT ![updDir[u]] = @ \ {<<"upd", u>>}]
    /\ IF updParent[u] /= "detached" /\ appState[updParent[u]] = "update_waiting"
       THEN /\ appState' = [appState EXCEPT ![updParent[u]] = "idle"]
            /\ changeLockHolders' = changeLockHolders \ {<<"upd", u>>, <<"app", updParent[u]>>}
       ELSE /\ UNCHANGED appState
            /\ changeLockHolders' = changeLockHolders \ {<<"upd", u>>}
    /\ UNCHANGED <<sshState, sshParent, updDir, termState, termDir>>

\* ---------------------------------------------------------------------------
\* Direct Terminal Install (sh scripts/install-app.sh)
\* ---------------------------------------------------------------------------

\* scripts/install-app.sh invoked from Terminal into folder d:
\* Step 1: acquires change.lock on fd 8 via perl flock (blocks overlap with fleet changes,
\* in-app updates, and other Terminal installs in any folder).
TerminalInstallAcquireChangeLock(t, d) ==
    /\ termState[t] = "idle"
    /\ ChangeLockFree
    /\ termState' = [termState EXCEPT ![t] = "locking_dir"]
    /\ termDir' = [termDir EXCEPT ![t] = d]
    /\ changeLockHolders' = changeLockHolders \cup {<<"term", t>>}
    /\ UNCHANGED <<appState, sshState, sshParent, updState, updDir, updParent, installLockHolders>>

\* scripts/install-app.sh Step 2a: folder install-lock is busy (or script killed before fd 9):
\* exits immediately, releasing fd 8 (change.lock).
TerminalInstallDirLockFail(t) ==
    /\ termState[t] = "locking_dir"
    /\ termState' = [termState EXCEPT ![t] = "idle"]
    /\ changeLockHolders' = changeLockHolders \ {<<"term", t>>}
    /\ UNCHANGED <<appState, sshState, sshParent, updState, updDir, updParent,
                   termDir, installLockHolders>>

\* scripts/install-app.sh Step 2b: acquires per-DEST_DIR .$APP.install-lock on fd 9
\* while holding fd 8 (change.lock), then builds, stages, quits app, swaps.
TerminalInstallAcquireDirLock(t) ==
    /\ termState[t] = "locking_dir"
    /\ InstallLockFree(termDir[t])
    /\ termState' = [termState EXCEPT ![t] = "installing"]
    /\ installLockHolders' = [installLockHolders EXCEPT ![termDir[t]] = @ \cup {<<"term", t>>}]
    /\ UNCHANGED <<appState, sshState, sshParent, updState, updDir, updParent,
                   termDir, changeLockHolders>>

\* scripts/install-app.sh invoked from Terminal:
\* sends osascript quit to running Runner Dashboard app before swapping bundle.
TerminalInstallQuitsApp(t, a) ==
    /\ termState[t] = "installing"
    /\ appState[a] /= "stopped"
    /\ appState' = [appState EXCEPT ![a] = "stopped"]
    /\ changeLockHolders' = changeLockHolders \ {<<"app", a>>}
    /\ sshParent' = [s \in SshSlots |-> IF sshParent[s] = a THEN "detached" ELSE sshParent[s]]
    /\ updParent' = [u \in UpdSlots |-> IF updParent[u] = a THEN "detached" ELSE updParent[u]]
    /\ UNCHANGED <<sshState, updState, updDir, termState, termDir, installLockHolders>>

\* Terminal scripts/install-app.sh exits (success, failure, or killed):
\* closes fd 9 (install-lock) and fd 8 (change.lock).
TerminalInstallExit(t) ==
    /\ termState[t] = "installing"
    /\ termState' = [termState EXCEPT ![t] = "idle"]
    /\ changeLockHolders' = changeLockHolders \ {<<"term", t>>}
    /\ installLockHolders' = [installLockHolders EXCEPT ![termDir[t]] = @ \ {<<"term", t>>}]
    /\ UNCHANGED <<appState, sshState, sshParent, updState, updDir, updParent, termDir>>

\* ---------------------------------------------------------------------------
\* Next-State Relation (named disjunctions for TLC / /statechart traces)
\* ---------------------------------------------------------------------------

Next ==
    \/ \E a \in Apps : AppStart(a)
    \/ \E a \in Apps : AppQuit(a)
    \/ \E s \in SshSlots : DetachedSshFinishes(s)
    \/ \E a \in Apps : FleetChangeBegin(a)
    \/ \E a \in Apps : FleetChangeRecheckFail(a)
    \/ \E a \in Apps, s \in SshSlots : FleetChangeStartRemote(a, s)
    \/ \E a \in Apps, s \in SshSlots : FleetChangeRemoteDoneDropLock(a, s)
    \/ \E a \in Apps : FleetChangeRecordDone(a)
    \/ \E a \in Apps : AppUpdateBegin(a)
    \/ \E a \in Apps : AppUpdateFailBeforeSpawn(a)
    \/ \E a \in Apps, u \in UpdSlots : AppUpdateSpawnScript(a, u)
    \/ \E u \in UpdSlots : AppUpdateFetchOrLockFail(u)
    \/ \E u \in UpdSlots : AppUpdateAcquireInstallLock(u)
    \/ \E u \in UpdSlots, a \in Apps : AppUpdateQuitsApp(u, a)
    \/ \E u \in UpdSlots, a \in Apps : AppUpdateRelaunch(u, a)
    \/ \E u \in UpdSlots : AppUpdateInstallerExit(u)
    \/ \E t \in TermSlots, d \in InstallDirs : TerminalInstallAcquireChangeLock(t, d)
    \/ \E t \in TermSlots : TerminalInstallDirLockFail(t)
    \/ \E t \in TermSlots : TerminalInstallAcquireDirLock(t)
    \/ \E t \in TermSlots, a \in Apps : TerminalInstallQuitsApp(t, a)
    \/ \E t \in TermSlots : TerminalInstallExit(t)

Spec == Init /\ [][Next]_vars

\* ---------------------------------------------------------------------------
\* Invariants (Safety Properties)
\* ---------------------------------------------------------------------------

TypeOK ==
    /\ appState \in [Apps -> {"stopped", "idle", "rechecking", "change_running",
                              "change_finishing", "update_pre_spawn", "update_waiting"}]
    /\ sshState \in [SshSlots -> {"none", "running"}]
    /\ sshParent \in [SshSlots -> Apps \cup {"detached"}]
    /\ updState \in [UpdSlots -> {"none", "fetching", "installing", "relaunching"}]
    /\ updDir \in [UpdSlots -> InstallDirs]
    /\ updParent \in [UpdSlots -> Apps \cup {"detached"}]
    /\ termState \in [TermSlots -> {"idle", "locking_dir", "installing"}]
    /\ termDir \in [TermSlots -> InstallDirs]
    /\ changeLockHolders \subseteq (({"app"} \X Apps) \cup ({"ssh"} \X SshSlots)
                                    \cup ({"upd"} \X UpdSlots) \cup ({"term"} \X TermSlots))
    /\ \A d \in InstallDirs :
         installLockHolders[d] \subseteq (({"upd"} \X UpdSlots) \cup ({"term"} \X TermSlots))

\* Property 1: No two fleet changes run on remote machines at the same time from this machine.
NoOverlappingFleetChanges ==
    ActiveFleetChanges <= 1

\* Property 2: No two app updates install at the same time on this machine.
NoOverlappingAppUpdates ==
    ActiveAppUpdates <= 1

\* Property 2b (folder-scoped): No two app updates install into the same folder at once.
NoOverlappingSameDirAppUpdates ==
    \A d \in InstallDirs : ActiveAppUpdatesInDir(d) <= 1

\* Property 2c (in-app update handoff): No two in-app updates overlap across app copies,
\* quits, restarts, or retries (what change.lock + lock.share() on stdin guards).
NoOverlappingInAppUpdates ==
    ActiveInAppUpdates <= 1

\* Property 3: No fleet change overlaps with an app update on this machine.
NoChangeAndUpdateOverlap ==
    ~(ActiveFleetChanges >= 1 /\ ActiveAppUpdates >= 1)

\* Property 4: Neither lock stays held when all processes that could hold it are gone/idle.
NoStuckLocks ==
    /\ ((\A a \in Apps : appState[a] \in {"stopped", "idle", "change_finishing"})
        /\ (\A s \in SshSlots : sshState[s] = "none")
        /\ (\A u \in UpdSlots : updState[u] = "none")
        /\ (\A t \in TermSlots : termState[t] = "idle"))
       => changeLockHolders = {}
    /\ \A d \in InstallDirs :
       ((\A u \in UpdSlots : updState[u] \notin {"installing", "relaunching"} \/ updDir[u] /= d)
        /\ (\A t \in TermSlots : termState[t] /= "installing" \/ termDir[t] /= d))
       => installLockHolders[d] = {}

\* Property 5: No two distinct app acquisitions of change.lock can coexist.
ChangeLockConsistent ==
    \A a1, a2 \in Apps :
        (<<"app", a1>> \in changeLockHolders /\ <<"app", a2>> \in changeLockHolders) => a1 = a2

====
