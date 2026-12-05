# Architecture audit

The dependency direction is React screens → typed IPC → desktop commands → fleet engine.
The HTTP router and desktop pollers are separate clients of the engine. The CLI drives the
desired-state library directly and projects its results into the original Runner Fleet JSON.
[Architecture](ARCHITECTURE.md) describes the polling, monitoring and mutation contracts.

| Boundary | State and responsibilities | Evidence for changes |
| --- | --- | --- |
| React | Zustand owns navigation. React Query caches fleet and configuration responses. Detail panes and settings render those responses. The preview shifts a fixed Rust fixture to the browser clock. | Navigation, subscription, status, overview and IPC tests |
| Desktop | Tauri owns window, tray and notification delivery, Keychain access, poll scheduling and local HTTP listener discovery. The poller orders emissions by derivation and compares view revisions. | Poller and notification tests, generated IPC bindings |
| Engine | Owns configuration, last successful observations and errors, GitHub clients, desired-operation gates and monitoring store. Derivation joins snapshots into the view. | Engine, machine poll and derivation tests |
| Desired state | Inventory, status and plan are the authority for changes. Review tokens bind an expiring plan to a target. Execution rechecks it and the operations layer checks remote preconditions. | Desired-engine integration tests and fake GitHub, SSH and service tests |
| Sources | GitHub owns pagination, backoff and conditional responses. Tailscale and SSH collect machine facts. Platform scripts obtain native measurements and manage services. | GitHub reliability and machine collector tests |
| Monitoring | The journal owns event IDs, alert baselines, retry deadlines and notification acknowledgement. The issues module combines alerts and observations for all consumers. | Journal persistence, issue derivation and HTTP tests |
| HTTP | Each request captures a snapshot. The router owns filters, pagination, response ETags, read-only checks, loopback restrictions and its published schema. | In-process router and loopback integration tests |
| Build | Cargo owns Rust dependencies and ts-rs generates view bindings. pnpm owns the frontend toolchain. Solo runs the repository verification commands. | Workspace format, Clippy, Rust tests, TypeScript and Vitest |

## Decisions and progress

1. Keep local API listener status in the desktop crate, which controls the listener's lifecycle.
   Derive its TypeScript representation there using ts-rs. Moving the type to the core would
   make the core responsible for desktop discovery-file state. The settings query and browser
   fallback now consume the generated type. The workspace binding command includes both crates.

2. Build complete fictional views in `demo::view(now)`. The desktop, poller tests and browser
   fixture generator use it. Tests that vary the observations or exercise live journal behavior
   still construct their own inputs. The workspace suite compares the full fixed-time fixture
   to the Rust view. The original generator output was byte-identical to the checked-in file.

Both batches passed independent review, workspace format, Clippy, Rust tests, typecheck and Vitest.

3. Move the fleet revision into core and re-export the previous HTTP entry point.
   HTTP representation ETags and desktop revisions still use the same fingerprint function.
   HTTP validates page size before requesting a journal page with one lookahead row. Removing
   the redundant inner clamp breaks the engine → HTTP → engine dependency. The desktop
   history command retains its fixed page size. Independent review, formatting, Clippy and
   workspace tests passed.

4. `FleetView::all_machines` owns borrowed, read-only traversal. Poll targets consume owned
   machine fields, and journal attachment mutates disjoint view fields, so those callers retain
   their native iterators. Frontend fleet selectors live independently of the sidebar. All five
   verification commands and independent review passed. A static import scan of 47 production
   UI modules before extraction found no runtime cycle.

5. Serialize installation to one destination with the macOS PID lock. Recover a previous
   bundle before attempting the build and restore it when the second rename fails. Independent
   review and `sh scripts/install-app.test.sh` verified recovery, contention and replacement
   using temporary bundles. Code signing and app shutdown were simulated.

6. Deserialize partial settings using `AppConfig::default`, which startup also uses for a
   missing file. Compatibility tests cover the historical local API default, explicit false,
   other missing fields and invalid null. Workspace tests, Clippy and independent review passed.
   The generated frontend type stayed byte-identical.

7. Solo and local checkouts now run `sh scripts/verify.sh`. It runs the complete workspace
   suite with bindings exported to a temporary directory, compares every file against the
   checked-in frontend types, then runs frontend and installer tests. Independent review
   exercised both a matching export and a deliberately stale binding. The full command passed
   with 64 generated types.

## Work pool

- Address partial GitHub organization mutations across config, Keychain and client cache.
- Check UI dependency cycles and repeated domain decisions in detail panes and settings.
- Audit remaining configuration, credentials, retries, logging, storage, module dependencies
  and build contracts against their callers before choosing further changes.
