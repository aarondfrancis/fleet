---
name: verify-change-locks
description: Formally verify that no two fleet changes or app updates overlap on the same machine across app quits, restarts, retries, change.lock, and the installer lock. Use whenever editing fleet change execution, change.lock, app_update, install-app.sh, SubprocessRunner process lifecycle, or Tauri app quit handling.
---

# Verify Change Locks

Checks the TLA+ model of Runner Dashboard's `change.lock` and per-folder `.Runner Dashboard.app.install-lock` serialization protocol using TLC (`tla2tools 1.7.4`).

- **Property:** For a given macOS user account on one machine, no two fleet changes, no two app updates, and no fleet change and app update may run at the same time — even when Runner Dashboard quits, restarts, runs multiple copies, or retries after a failure — and neither lock may remain stuck after all holders exit (detached fleet-change supervisors enforce their own deadline).
- **Harm prevented:** Overlapping SSH fleet mutations corrupting a runner host, an installer quitting the app or swapping `/Applications/Runner Dashboard.app` out from under a running change or a second installer, or a stale lock permanently blocking changes and updates.

## Coverage record

**Synced commit:** `f6e93843109d492a35e1a52c4372d8c142d08b9d`

Check whether your change touches any of these files or symbols:

| File | Covered symbols / lines | What the model captures |
| --- | --- | --- |
| `crates/fleet/src/engine_desired.rs` | `ChangeLock`, `ChangeLock::path`, `ChangeLock::share`, `Engine::desired_execute`, `Engine::hold_changes_for_update`, `Engine::take_change_lock`, `Engine::take_review`, `Engine::spawn_change` | Acquiring `change.lock` (`flock` non-blocking) and cloning a shared handle before `take_review`, holding across `recheck().await` and `spawn_change`'s `run_blocking`, passing the shared lock to boundaries, dropping `lock` before updating `store.operation`, and releasing on error. |
| `crates/fleet/src/desired/mod.rs` | `real_boundaries_with_lock` | Wiring `LockedSubprocessRunner` into mutating fleet-change boundaries while read-only paths use `SubprocessRunner`. |
| `crates/fleet/src/desired/process.rs` | `LockedSubprocessRunner::run`, `LOCK_SUPERVISOR_PERL`, `run_subprocess` | Running fleet-change commands under a Perl supervisor in `process_group(0)` with `change.lock` duplicated to an fd >= 3 (`FD_CLOEXEC` cleared across `exec` of Perl, then re-marked `FD_CLOEXEC` before `fork`/`exec` of the child so descendants never inherit `change.lock`) and `exec` errors reported over an `O_CLOEXEC` pipe. Deadline enforcement (`kill("KILL", -$$)`) is covered by runtime tests in `process.rs`, not by TLA+ liveness. |
| `src-tauri/src/commands.rs` | `desired_execute`, `install_app_update` | Entry points acquiring `change.lock` via `Engine::desired_execute` and `Engine::hold_changes_for_update`. |
| `src-tauri/src/app_update.rs` | `install` | Sharing `change.lock` via `.stdin(lock.share()?)`, passing `CHANGE_LOCK`, setting `process_group(0)`, and awaiting `.status().await`. |
| `src-tauri/src/app_update.sh` | Entire script | Fetching `main` into `$SOURCE`, then `exec sh scripts/install-app.sh` (keeping stdin fd 0 = `change.lock`). |
| `src-tauri/src/lib.rs` | `run` (Tauri `Builder`) | App quit behavior (`tao 0.37` cannot veto macOS quit; safety relies on child processes inheriting `change.lock`). |
| `scripts/install-app.sh` | `change.lock` check/acquisition (lines 37-71), per-folder `.install-lock` (lines 73-83), `osascript` quit (lines 107-116), swap & `RELAUNCH` (lines 117-130) | Verifying inherited `change.lock` on fd 0 (`stat` + `flock`) or acquiring `change.lock` on fd 8 via Perl `flock` when run from Terminal, then acquiring per-`$DEST_DIR` `.Runner Dashboard.app.install-lock` on fd 9, quitting running copies, swapping, relaunching, and releasing all fds on exit. |

Check whether covered code drifted since the synced commit (including uncommitted edits):

```sh
git diff --stat f6e93843109d492a35e1a52c4372d8c142d08b9d -- \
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

One command runs TLC (`tla2tools 1.7.4`) on deadlock freedom and every invariant individually. Set `TMPDIR` to a scratch directory on a mounted volume if your machine keeps agent scratch off the internal disk (`check.sh` passes `TMPDIR` straight to `mktemp -d`):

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

- `NoOverlappingFleetChanges` — `LockedSubprocessRunner`'s Perl supervisor holds `change.lock` (marked `FD_CLOEXEC` before `fork`/`exec` of the child) until `ssh` exits, even if the app quits and restarts mid-change.
- `NoOverlappingAppUpdates` — both in-app updates (fd 0) and Terminal installs (fd 8) hold `change.lock` before installing, even when targeting different `INSTALL_DIR`s.
- `NoChangeAndUpdateOverlap` — fleet changes, in-app updates, and Terminal installs all serialize on `change.lock`.
- `NoOverlappingSameDirAppUpdates` — per-folder `.Runner Dashboard.app.install-lock` (fd 9) serializes installs into the same folder within the model (and in `scripts/install-app.sh` also across macOS user accounts).
- `NoOverlappingInAppUpdates` — `change.lock` + `lock.share()` on stdin prevents two in-app updates from overlapping across app copies, quits, restarts, and retries.
- `NoStuckLocks`, `ChangeLockConsistent`, `TypeOK`, and `NoDeadlock` (safety only; detached deadline enforcement is covered by runtime tests in `crates/fleet/src/desired/process.rs`).

## Telling a real bug from a modeling error

When an invariant fails after your code change:

1. Read the shortest trace with `/statechart`.
2. Walk each step of the trace against the real code lines listed in the coverage record above.
3. **Replay the trace against the real code** (a unit/integration test or a scratch harness under `$TMPDIR` — never against a real remote host or `/Applications`, per `AGENTS.md`).
   - If every step in the trace is possible in the real code, **it is a real bug**. Report it or fix the product code; never weaken an invariant to make a bug pass.
   - If a step in the trace is impossible in the real code (for example, the code gained a new guard or lock handoff that `ChangeLocks.tla` does not model yet), **it is a modeling error**. Update `ChangeLocks.tla` to faithfully reflect that guard and re-run.

## Updating the verification for intended changes

When you intentionally change locking, process spawning, quit handling, or installer behavior:

1. Update `.agents/skills/verify-change-locks/model/ChangeLocks.tla` (and `ChangeLocks.view.mjs` if new visible states/steps were added) so every action matches the real code 1-to-1.
2. Verify any newly passing invariant **can still fail** by temporarily reverting your guard in a scratch test and watching TLC catch it.
3. Re-run `sh .agents/skills/verify-change-locks/scripts/check.sh` and read the result with `/statechart`.
4. Update the coverage record table, baseline section, and **Synced commit** in this file **only after** confirming that `ChangeLocks.tla` accurately describes the code at the new commit.

## Bounds and what is not covered

- **Bounds checked:** One macOS user account (`change.lock` under `~/Library/Application Support/dev.runnerdashboard.app/change.lock`), `Apps = {"app1", "app2"}` (2 app copies / restarts), `SshSlots = {"s1", "s2"}`, `UpdSlots = {"u1", "u2"}`, `TermSlots = {"t1", "t2"}`, `InstallDirs = {"d1", "d2"}`.
- **Assumptions:** macOS/Unix `flock(2)` semantics (locks attach to open file descriptions, survive `fork`/`exec` on inherited fds without `O_CLOEXEC`, release when the last fd closes); `change.lock` and `.install-lock` files are never unlinked; `open "$DEST_DIR/$APP"` launches via LaunchServices without inheriting installer fds; `git fetch` in `$cache_dir/source` does not touch `$DEST_DIR` or a Terminal checkout.
- **Not covered:** Temporal liveness / deadline enforcement of detached supervisors (covered instead by runtime tests `locked_supervisor_enforces_deadline_and_frees_lock_after_parent_exits` and `locked_subprocess_descendant_cannot_retain_lock_after_direct_child_exits` in `crates/fleet/src/desired/process.rs`); a second macOS user account running `scripts/install-app.sh` into shared `/Applications` while another account holds its own `change.lock` (only `.Runner Dashboard.app.install-lock` is shared across accounts); Windows `File::try_lock` / `windows-logon` locking; remote worker-side locking across two different operator machines; network/filesystem corruption (NFS/SMB `flock` quirks); or the internals of `Ops::apply_host` / `recheck` review validation.
