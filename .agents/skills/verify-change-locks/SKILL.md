---
name: verify-change-locks
description: Formally verify that no two fleet changes or app updates overlap on the same machine across app quits, restarts, retries, change.lock, and the installer lock. Use whenever editing fleet change execution, change.lock, app_update, install-app.sh, SubprocessRunner process lifecycle, or Tauri app quit handling.
---

# Verify Change Locks

Checks the TLA+ model of Runner Dashboard's `change.lock` and per-folder `.Runner Dashboard.app.install-lock` serialization protocol using TLC (`tla2tools 1.7.4`).

- **Property:** No two fleet changes, no two app updates, and no fleet change and app update may run at the same time on the same machine — even when Runner Dashboard quits, restarts, runs multiple copies, or retries after a failure — and neither lock may remain stuck after all holders exit.
- **Harm prevented:** Overlapping SSH fleet mutations corrupting a runner host, an installer quitting the app or swapping `/Applications/Runner Dashboard.app` out from under a running change or a second installer, or a stale lock permanently blocking changes and updates.

## Coverage record

**Synced commit:** `f4b31da80ea5c19a60c3d0b980aa03c2d6f5309f`

Check whether your change touches any of these files or symbols:

| File | Covered symbols / lines | What the model captures |
| --- | --- | --- |
| `crates/fleet/src/engine_desired.rs` | `ChangeLock`, `ChangeLock::path`, `ChangeLock::share`, `Engine::desired_execute`, `Engine::hold_changes_for_update`, `Engine::take_change_lock`, `Engine::take_review`, `Engine::spawn_change` | Acquiring `change.lock` (`flock` non-blocking) and cloning a shared handle before `take_review`, holding across `recheck().await` and `spawn_change`'s `run_blocking`, passing the shared lock to boundaries, dropping `lock` before updating `store.operation`, and releasing on error. |
| `crates/fleet/src/desired/mod.rs` | `real_boundaries_with_lock` | Wiring `LockedSubprocessRunner` into mutating fleet-change boundaries while read-only paths use `SubprocessRunner`. |
| `crates/fleet/src/desired/process.rs` | `LockedSubprocessRunner::run`, `run_subprocess` | Running fleet-change commands under a `/bin/sh` supervisor in `process_group(0)` with `change.lock` duplicated to an fd >= 3 (`FD_CLOEXEC` cleared), so `change.lock` stays held even if the app quits and `ssh` calls `closefrom(3)`. |
| `src-tauri/src/commands.rs` | `desired_execute`, `install_app_update` | Entry points acquiring `change.lock` via `Engine::desired_execute` and `Engine::hold_changes_for_update`. |
| `src-tauri/src/app_update.rs` | `install` | Sharing `change.lock` via `.stdin(lock.share()?)`, passing `CHANGE_LOCK`, setting `process_group(0)`, and awaiting `.status().await`. |
| `src-tauri/src/app_update.sh` | Entire script | Fetching `main` into `$SOURCE`, then `exec sh scripts/install-app.sh` (keeping stdin fd 0 = `change.lock`). |
| `src-tauri/src/lib.rs` | `run` (Tauri `Builder`) | App quit behavior (`tao 0.37` cannot veto macOS quit; safety relies on child processes inheriting `change.lock`). |
| `scripts/install-app.sh` | `change.lock` check/acquisition (lines 37-71), per-folder `.install-lock` (lines 73-83), `osascript` quit (lines 107-116), swap & `RELAUNCH` (lines 117-130) | Verifying inherited `change.lock` on fd 0 (`stat` + `flock`) or acquiring `change.lock` on fd 8 via Perl `flock` when run from Terminal, then acquiring per-`$DEST_DIR` `.Runner Dashboard.app.install-lock` on fd 9, quitting running copies, swapping, relaunching, and releasing all fds on exit. |

Check whether covered code drifted since the synced commit (including uncommitted edits):

```sh
git diff --stat f4b31da80ea5c19a60c3d0b980aa03c2d6f5309f -- \
  crates/fleet/src/engine_desired.rs \
  crates/fleet/src/desired/mod.rs \
  crates/fleet/src/desired/process.rs \
  src-tauri/src/commands.rs \
  src-tauri/src/app_update.rs \
  src-tauri/src/app_update.sh \
  src-tauri/src/lib.rs \
  scripts/install-app.sh
```

If that diff contains changes beyond what `.agents/skills/verify-change-locks/model/ChangeLocks.tla` describes, audit every changed line against the model **before** trusting the check result.

## Run the check

One command runs TLC (`tla2tools 1.7.4`) on deadlock freedom and every invariant individually:

```sh
sh .agents/skills/verify-change-locks/scripts/check.sh
```

To check a single invariant quickly (for example `NoOverlappingFleetChanges`):

```sh
sh .agents/skills/verify-change-locks/scripts/check.sh NoOverlappingFleetChanges
```

### Read results with `/statechart`

Always read every result with the pstack `/statechart` skill against:

- Spec: `.agents/skills/verify-change-locks/model/ChangeLocksMC.tla`
- Config: `.agents/skills/verify-change-locks/model/ChangeLocksMC.cfg`
- View: `.agents/skills/verify-change-locks/model/ChangeLocks.view.mjs`

`/statechart` translates each invariant violation into its shortest plain-English path through states and draws a Mermaid statechart when the model passes within its state budget.

## Baseline (all 9 checks pass)

The model explores **2,128 distinct states** and **all 9 checks pass**:

- `NoOverlappingFleetChanges` — `LockedSubprocessRunner`'s `/bin/sh` supervisor holds `change.lock` until `ssh` exits, even if the app quits and restarts mid-change.
- `NoOverlappingAppUpdates` — both in-app updates (fd 0) and Terminal installs (fd 8) hold `change.lock` before installing, even when targeting different `INSTALL_DIR`s.
- `NoChangeAndUpdateOverlap` — fleet changes, in-app updates, and Terminal installs all serialize on `change.lock`.
- `NoOverlappingSameDirAppUpdates` — per-folder `.Runner Dashboard.app.install-lock` (fd 9) also serializes installs into the same folder across macOS user accounts.
- `NoOverlappingInAppUpdates` — `change.lock` + `lock.share()` on stdin prevents two in-app updates from overlapping across app copies, quits, restarts, and retries.
- `NoStuckLocks`, `ChangeLockConsistent`, `TypeOK`, and `NoDeadlock`.

## Telling a real bug from a modeling error

When an invariant fails after your code change:

1. Read the shortest trace with `/statechart`.
2. Walk each step of the trace against the real code lines listed in the coverage record above.
3. **Replay the trace against the real code** (a unit/integration test or a local `/tmp` harness — never against a real remote host or `/Applications`, per `AGENTS.md`).
   - If every step in the trace is possible in the real code, **it is a real bug**. Report it or fix the product code; never weaken an invariant to make a bug pass.
   - If a step in the trace is impossible in the real code (for example, the code gained a new guard or lock handoff that `ChangeLocks.tla` does not model yet), **it is a modeling error**. Update `ChangeLocks.tla` to faithfully reflect that guard and re-run.

## Updating the verification for intended changes

When you intentionally change locking, process spawning, quit handling, or installer behavior:

1. Update `.agents/skills/verify-change-locks/model/ChangeLocks.tla` (and `ChangeLocks.view.mjs` if new visible states/steps were added) so every action matches the real code 1-to-1.
2. Verify any newly passing invariant **can still fail** by temporarily reverting your guard in a scratch test and watching TLC catch it.
3. Re-run `sh .agents/skills/verify-change-locks/scripts/check.sh` and read the result with `/statechart`.
4. Update the coverage record table, baseline section, and **Synced commit** in this file **only after** confirming that `ChangeLocks.tla` accurately describes the code at the new commit.

## Bounds and what is not covered

- **Bounds checked:** `Apps = {"app1", "app2"}` (2 app copies / restarts), `SshSlots = {"s1", "s2"}`, `UpdSlots = {"u1", "u2"}`, `TermSlots = {"t1", "t2"}`, `InstallDirs = {"d1", "d2"}`.
- **Assumptions:** macOS/Unix `flock(2)` semantics (locks attach to open file descriptions, survive `fork`/`exec` on inherited fds without `O_CLOEXEC`, release when the last fd closes); `change.lock` and `.install-lock` files are never unlinked; `open "$DEST_DIR/$APP"` launches via LaunchServices without inheriting installer fds; `git fetch` in `$cache_dir/source` does not touch `$DEST_DIR` or a Terminal checkout.
- **Not covered:** Windows `File::try_lock` / `windows-logon` locking, remote worker-side locking across two different operator machines, network/filesystem corruption (NFS/SMB `flock` quirks), or the internals of `Ops::apply_host` / `recheck` review validation.
