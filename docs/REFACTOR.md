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

## Dependency and ownership map

```mermaid
flowchart TD
    Settings[Settings window] --> IPC[TypeScript IPC adapter]
    Dashboard[Dashboard window] --> IPC
    IPC --> Commands[Tauri commands]
    Browser[Browser preview] --> Fixture[Generated demo fixture]
    Fixture --> Demo[Demo observations and plan]
    Commands --> Engine
    Tray[Desktop poller and tray] --> Engine
    HTTP[HTTP reads and check registry] --> Engine
    CLI[Parity CLI] --> Desired[Desired state and operations]
    Engine --> Desired
    Engine --> Sources[GitHub HTTP, gh, Tailscale, machine SSH]
    Engine --> State[Config, observations, desired store, monitoring journal]
    Engine --> Derive[View derivation and attention findings]
    Demo --> Derive
    Derive --> View[FleetView]
    View --> Binding[ts-rs and OpenAPI schemas]
    Desired --> Adapters[GitHub CLI and native service scripts]
```

| Change | Implementation and callers |
| --- | --- |
| Desktop lifecycle | `src-tauri/src/lib.rs` registers IPC, windows and menu events. `tray` renders the summary, `poller` owns refresh generations and emission order, and `notifications` delivers the core journal's requests. |
| Rendering and interaction | `App` reconciles navigation against the current view. `Sidebar`, `DetailPane`, their detail components and the settings panels consume it. `ui.tsx`, `Table.tsx`, icons and CSS own presentation. `status`, `format`, `health` and `diagnostics` format view fields. `store.ts` persists collapsed navigation in local storage. |
| Settings and credentials | The engine writes local JSON through `atomic_write`. `engine_orgs` selects the organization credential source, `engine_secrets` defines the store and the desktop implements it in `keychain`. `gh` reads a CLI login. The desired-state adapter separately requires CLI authentication for reviewed changes. |
| Collection and caching | `github` bounds pagination and caches ETags, response bodies and next-page links. `tailscale` reads the tailnet. `engine_machines` selects targets and schedules SSH reads. `machine` interprets platform reports. `engine_desired_store` caches parsed inventory by path and modification time and tracks observation timestamps per host. |
| Derived data | `derive` indexes runner and job observations. `derive_machines` joins inventory and discovery. `machine_diagnostics` interprets clock, network, power and disk observations. `runner_version` compares release age, `labels` matches queue eligibility and `issues` projects attention findings. |
| History and notifications | `monitoring/state` decides transitions, `monitoring/store` owns persistence and delivery acknowledgement, and `engine_monitoring` coordinates local settings and history. `monitoring/demo` constructs fictional events. |
| API and command contracts | `local_api/queries` interprets IDs, filters and limits. `reads` projects snapshots, `checks` owns bounded background jobs, `common` handles metadata, errors and HTTP caching, and `schema` describes the routes. The Tauri server owns listener lifecycle and discovery. The CLI parity projections retain their own field names and exit codes. |
| Reviewed changes | `desired/inventory` parses declarations. `state` and `plan` classify drift and actions. `engine_desired_review` captures review preconditions, including SSH identity from `engine_desired_ssh`. `desired/operations` executes with fresh checks through `github`, `remote` and `process`. Embedded native scripts implement platform-specific service behavior. |
| Configuration and process environment | The inventory loader owns `RUNNER_DASHBOARD_INVENTORY` and SSH variable expansion. The GitHub CLI adapter owns `RUNNER_DASHBOARD_GH`. The desktop listener owns `RUNNER_DASHBOARD_API_PORT`. Persisted preferences belong to `AppConfig`. |
| Error reporting and observability | Adapters return typed failures to their callers. The engine retains polling errors alongside successful samples. Desktop tracing records lifecycle and delivery failures. The notification journal persists retries and acknowledgements. HTTP translates errors at its response boundary and the CLI owns stderr and exit status. |

### Implementations with distinct contracts

- The engine retains last-good organization observations for monitoring. The GitHub HTTP
  client owns its conditional response cache and backoff. The desired-state GitHub
  adapter reads through the CLI and validates the runner group before registration. Merging
  them would change authentication, rate-limit and mutation behavior.
- Scheduled machine polls can coalesce. On-demand HTTP checks wait for the running poll and
  then collect their requested scope. Their lock acquisition behavior is part of the contract.
- A fleet revision identifies a whole view. An ETag identifies a filtered response, including
  job progress. The underlying fingerprint algorithm is shared.
- A machine's current UI ID, persistent preferences key and effective SSH target have different
  lifetimes. Replacing a tailnet node preserves inventory history. Changing transport identity
  invalidates prior observations and pending review preconditions.
- The aggregate view references tailnet, issue and monitoring records directly. Their collectors
  and evaluators consume those records. Engine extensions share one state owner. The Cargo
  dependency direction is desktop → fleet.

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

8. Fail the production UI build on a runtime import cycle wholly within application source.
   The common check builds into its temporary directory. The real build passed, and a temporary
   two-module cycle failed with the import path. Independent review also verified that
   dependency-library cycles and type-only imports are outside this rule.

9. Publish a refreshed GitHub bearer token together with the refresh generation it satisfies
   under one mutex. An expired credential can be read concurrently by the job and runner polls.
   Independent review reproduced a duplicate completion overwriting the accepted credential.
   The HTTP regression now exercises older and duplicate completions. Existing tests cover
   retaining the ETag cache across refresh. The complete verification command passed.

10. Publish settings invalidation at the durable configuration write. Menu actions and IPC
    commands now reach the same desktop event bridge. Browser preview retains its local event
    target. A failed write leaves the old in-memory config and emits nothing. The engine and
    frontend regressions passed alongside full verification. Independent review traced native
    multiwindow delivery in source.

11. Both package manifests inherit the workspace Rust version. Cargo metadata previously
    reported no minimum for either crate. Both now report 1.93. The complete verification
    command passed on macOS under Rust 1.93.0, including 330 Rust tests and 51 frontend tests.
    Independent review checked metadata and the isolated build.

12. Desired-state SSH and tailnet discovery use the same local executable lookup and
    background-process settings. The public `tailscale::cli_path` name still resolves to the
    same implementation. The dependency on discovery from the desired-state adapter is gone.
    Independent review and Rust 1.93 verification covered fake subprocesses and Windows payload
    framing. Native Windows execution was reviewed in source.

13. The runner detail pane now renders declared and observed label presence from one row
    projection. A missing source yields an unknown cell. A present source with an empty list
    yields an absent label. Independent review compared the old and new output for 50 cases,
    including stale data, case differences and repeated labels. The full Rust 1.93 verification
    command passed.

14. Tailnet observations and the issue and monitoring records now live independently of their
    evaluators. The aggregate view no longer imports the evaluators to name their output.
    Independent review checked all eleven public Rust paths and generated artifacts. The full
    verification command passed on Rust 1.93. Engine extensions share one state owner and
    desired operations call pure planning rules and injected I/O in one direction.

15. A failed fresh runner install can be retried at the same inventory path. Systemd checks
    sudo before download. Both workers claim the exact target through service setup and clean
    up their own partial extraction when registration has not created `.runner`. Pre-existing
    nonempty directories still require inspection. The POSIX regression uses fake commands
    and independently passed on macOS. The Windows regression is wired into Windows verification
    and was reviewed in source. A hard kill can leave files for manual inspection, including
    a POSIX claim directory. Recovery never automatically deletes an earlier attempt.

16. Live monitoring now derives machine facts once, records transitions, then attaches history
    and issues once. Machine polling selects targets from the same observations. A deterministic
    regression enables demo mode during SSH resolution and verifies that the poll performs zero
    machine reads. The full verification command passed on Rust 1.93, including 331 Rust tests
    and 51 frontend tests.

17. A single account commit coordinates the Keychain, local settings, cached GitHub client
    and initial observations. Polls resolve credentials under a shared account lock and
    release it before fetching HTTP data. A settings write failure restores the previous
    credential. If restoration also fails, the engine reports both failures and evicts the
    uncertain client. Fake tests cover concurrent adds, successful and failed compensation,
    caller cancellation after a secret write, stale polls after removal or token rotation,
    and subsequent retry. The full verification command passed on Rust 1.93 with 337 Rust
    and 51 frontend tests. These guarantees apply within one running engine. Process death
    between durable writes would require a cross-store recovery protocol.

18. The parity script now asks Cargo to execute the fleet example. With an external Cargo
    target directory, the old script built successfully and then exited 127 trying to run a
    nonexistent checkout-local binary. Inventory, status, plan and doctor now match the Python
    CLI in JSON and exit status on an offline fictional fixture. The frontend cycle check
    normalizes its source path using Vite's module-ID convention, including the source
    directory separator. The common verification command passed.

19. The macOS installer passes one absolute Cargo target directory to Tauri and reads the
    app bundle reported by the successful Tauri build, including target-qualified layouts.
    Skip-build mode accepts a sole prebuilt bundle or an explicit selection.
    Recovery of an interrupted installation still runs first. A fake build with both a stale
    checkout-local bundle and a fresh external bundle verified the installed version and the
    missing-bundle failure path. Independent review ran the real Tauri CLI on a disposable
    native fixture and confirmed that version 2 was installed with a valid stale version 1
    present. The full macOS verification command passed.

## Verification coverage

| Contract | Evidence |
| --- | --- |
| Module direction | A source scan of explicit crate paths and grouped imports across the 22 production root modules of `fleet` found an acyclic graph after excluding test modules. Cargo builds both workspace crates. The Vite build rejects reachable application import cycles. |
| Serialized views and APIs | Workspace exports match the 64 checked-in bindings. The fixed-time demo test compares the complete browser fixture to Rust output. Router tests resolve every OpenAPI route and model reference and exercise conditional responses. |
| Machine operations and monitoring | Fake GitHub, SSH and native adapters exercise single-use review, transport and inventory rechecks, replacement health, failed reads and notification persistence. The POSIX worker retry and macOS bundle swap ran in disposable directories. Windows payload framing ran on macOS. Native Windows installation and Tauri multiwindow delivery received source review. |
| CLI compatibility | Both implementations produced matching JSON and exit codes for inventory, status, plan and doctor using the same offline fixture. The executable ran from a nondefault Cargo target directory. |
| Configuration and credentials | Old settings fixtures, failed writes and notification invalidation tests cover persisted preferences. Fake account and HTTP tests exercise rollback, caller cancellation, token refresh, conditional requests, backoff and stale poll rejection. |

## Work pool

| Status | Finding | Next evidence or decision |
| --- | --- | --- |
| Pending product decision | Removing an organization and switching to CLI auth save config before attempting Keychain deletion. A failed delete is logged. Settings describes the Keychain request. | Decide whether deletion failure should keep the original settings and allow retry, or commit the change and expose a cleanup warning with retry. |
| Pending API decision | The live HTTP adapter and checked-snapshot fallback both discard label type before constructing the public runner view. Two different GitHub responses can therefore yield identical label lists. | Adding a field breaks external Rust struct literals for `GhRunner` and `GithubRunnerFacts`. Choose an opt-in richer projection or an explicitly versioned model change before changing label classification. The current projection preserves display behavior and the CLI, JSON and queue contracts. |
