# Optional workload sources for machines

Draft v0.1 for upstream discussion.

- **[Brief]** An operator should be able to open a machine in Fleet and see what is running there, including work outside GitHub Actions.
- **[Proposed]** Let the operator connect a local snapshot file to an existing machine. Fleet reads one format. Each provider owns its collector, credentials and release cycle.

| Where | Today [Exists] | First change [Proposed] |
| --- | --- | --- |
| Fleet | Machine health, GitHub runners and jobs, and reviewed changes to runners. [Architecture](ARCHITECTURE.md) | An optional Workloads section on a machine, including a discovered machine with no GitHub runner. |
| Working fork | On one Mac, RelayRunner went from two named GitHub Actions jobs to one and then zero while an Amp orb still reported CPU and memory. [Trial and implementation](https://github.com/fluentgroup/fleet/pull/1) | Other providers can supply the same view through the file format. |

## What a provider supplies

**[Proposed]** In local settings, an operator chooses a machine, gives the source an ID and selects a file on the dashboard Mac. Bind the source to the inventory ID when available, otherwise to the Tailscale node ID. This survives a display name change. A machine can have several sources. The first configured source enables the reader and Workloads section.

The collector dates the snapshot at collection time, writes it to a temporary file and renames it over the selected file. Here it saw one sandbox using part of one CPU core.

```json
{
  "version": 1,
  "observedAt": "2026-01-15T12:00:00Z",
  "workloads": [
    {
      "id": "sandbox-7",
      "label": "Development sandbox",
      "state": "running",
      "cpuPercent": 34.5,
      "memoryBytes": 536870912,
      "memoryLimitBytes": 2147483648
    }
  ]
}
```

**[Proposed]** Within the configured machine and source, `id` identifies one workload. Each valid snapshot replaces that source's list. A workload has a provider-reported `state` and can include an HTTPS `url` for opening it. CPU uses 100% per logical core. Missing metrics display as unknown. The machine pane and its existing [read-only API](HTTP_API.md) can show the same observations.

A source can include a top-level `activeSlots` count. If RelayRunner reports two occupied slots and names one job, show one job and the reported count. GitHub's runner and queue totals keep their own meaning. If `observedAt` is over two minutes old or the file is unreadable, invalid or from an unknown version, show the last valid sample as stale with its age. Until the first valid sample, show unavailable. A fresh empty list with zero occupied slots, where reported, means idle.

## Management

**[Proposed]** Start with the link to manage a workload in its provider. For a future action inside Fleet, follow the desktop's review flow. For example, a provider supporting *drain worker* would preview which worker would stop accepting jobs. On confirmation it would recheck the target and plan before draining. Running jobs would finish. The snapshot reader has no authority to execute an action. [Reviewed operations](ARCHITECTURE.md#desired-state-runner-fleet-merged)

## Decision and first check

Would a local snapshot reader fit Fleet's scope? If so, we can maintain the reader and our two collectors. The first implementation can be tested with a fictional machine and two files. Start with the existing GitHub-only view. Enable both files, reuse a workload ID across them and verify that both rows appear. Empty one snapshot, then let the other expire. Only the first source should report idle. GitHub's totals should match the starting view.
