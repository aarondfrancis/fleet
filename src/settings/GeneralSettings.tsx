import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AppConfig } from "../bindings/AppConfig";
import type { UpdateDownloadProgress } from "../bindings/UpdateDownloadProgress";
import { Button, Card, ErrorText, Pill, Switch } from "../components/ui";
import { Icon } from "../components/icons";
import { useUpdateStatus } from "../hooks";
import { copyText } from "../lib/clipboard";
import { commands, isTauri, onUpdateDownloadProgress } from "../lib/tauri";
import { Notifications } from "./Notifications";

export function GeneralSettings({ config, effectiveInventoryPath }: { config: AppConfig; effectiveInventoryPath: string }) {
  const demo = useMutation({ mutationFn: () => commands.setDemoMode(!config.demoMode) });
  return (
    <div className="space-y-6">
      <AppUpdates />

      <InventorySection configuredPath={config.inventoryPath} effectivePath={effectiveInventoryPath} />

      <Notifications enabled={config.desktopNotifications} demo={config.demoMode} />

      <section>
        <h2 className="mb-2 px-1 text-[13px] font-semibold text-ink">Alert rules</h2>
        <Card className="divide-y divide-line overflow-hidden">
          <RuleRow label="Machine offline" help="Alert when a machine stops reporting" value="After 3 minutes" />
          <RuleRow label="Low disk space" help="Two checks at least a minute apart · clears at 12%" value="Below 10% free" />
          <RuleRow label="History" help="Saved on this Mac while the app is running · up to 5,000 events" value="30 days" />
        </Card>
      </section>

      <section>
        <div className="mb-2 px-1">
          <h2 className="text-[13px] font-semibold text-ink">Local API for agents</h2>
          <p className="mt-0.5 text-[12px] text-ink-2">
            Read-only JSON on 127.0.0.1. It can't change anything and never returns tokens.
          </p>
        </div>
        <LocalApi enabled={config.localApi} />
      </section>

      <section>
        <h2 className="mb-2 px-1 text-[13px] font-semibold text-ink">Demo data</h2>
        <Card className="px-3.5 py-2.5">
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="text-[13px] text-ink">Show a fictional fleet</div>
              <div className="mt-0.5 text-[11.5px] text-ink-3">Live polling pauses while it's on, and every screen is labeled</div>
            </div>
            <Switch checked={config.demoMode} label="Demo data" disabled={!isTauri || demo.isPending} onChange={() => demo.mutate()} />
          </div>
          {demo.isError && <ErrorText error={demo.error} className="mt-2" />}
        </Card>
      </section>
    </div>
  );
}

function RuleRow({ label, help, value }: { label: string; help: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-4 px-3.5 py-2.5">
      <div className="min-w-0">
        <div className="text-[13px] text-ink">{label}</div>
        <div className="mt-0.5 text-[11.5px] text-ink-3">{help}</div>
      </div>
      <span className="shrink-0 rounded-[6px] border border-line bg-sunken/50 px-2.5 py-1 text-[12px] text-ink-2">
        {value}
      </span>
    </div>
  );
}

function LocalApi({ enabled }: { enabled: boolean }) {
  const { data: status } = useQuery({ queryKey: ["local-api"], queryFn: commands.getLocalApiStatus });
  const toggle = useMutation({
    mutationFn: () => commands.setLocalApi(!enabled),
  });
  const pendingRestart = status && status.enabled !== enabled;
  const examples = status?.url ? `curl -s ${status.url}/v1/summary\ncurl -s ${status.url}/v1/runners` : null;

  return (
    <Card className="divide-y divide-line overflow-hidden text-[12.5px]">
      <div className="px-3.5 py-2.5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="text-[13px] text-ink">Enable local API</span>
            {status?.url ? (
              <Pill tone="ok">Listening</Pill>
            ) : status?.error ? (
              <Pill tone="bad">Not running</Pill>
            ) : (
              <Pill tone="muted">Off</Pill>
            )}
          </div>
          <Switch checked={enabled} label="Local API" disabled={!isTauri || toggle.isPending} onChange={() => toggle.mutate()} />
        </div>
        {toggle.isError && <ErrorText error={toggle.error} className="mt-1.5" />}
        {pendingRestart && <div className="mt-1.5 text-[11.5px] text-warn">Takes effect the next time the app starts.</div>}
        {status?.error && !status.url && <div className="mt-1.5 text-[11.5px] text-bad selectable">{status.error}</div>}
      </div>

      {status?.url && (
        <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
          <span className="text-[13px] text-ink">Address</span>
          <div className="flex min-w-0 items-center gap-2">
            <span className="mono truncate text-ink-2 selectable">{status.url}</span>
            <Button small onClick={() => void copyText(status.url!)}>
              <Icon name="copy" size={12} />
              Copy
            </Button>
          </div>
        </div>
      )}

      {status?.url && examples && (
        <div className="flex items-start justify-between gap-3 px-3.5 py-2.5">
          <div className="mono min-w-0 flex-1 overflow-x-auto rounded-[6px] border border-line bg-sunken/70 px-2.5 py-1.5 text-[11.5px] leading-5 text-ink selectable">
            <div><span className="text-ink-3">$</span> curl -s {status.url}/v1/summary</div>
            <div><span className="text-ink-3">$</span> curl -s {status.url}/v1/runners</div>
          </div>
          <Button small onClick={() => void copyText(examples)}>
            <Icon name="copy" size={12} />
            Copy
          </Button>
        </div>
      )}

      {status?.discoveryFile && (
        <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
          <div className="min-w-0">
            <div className="text-[13px] text-ink">Discovery file</div>
            <div className="mono mt-0.5 truncate text-[11px] text-ink-3 selectable" title={status.discoveryFile}>
              {status.discoveryFile}
            </div>
          </div>
          <Button small onClick={() => void copyText(status.discoveryFile!)}>
            <Icon name="copy" size={12} />
            Copy
          </Button>
        </div>
      )}
    </Card>
  );
}

function AppUpdates() {
  const qc = useQueryClient();
  const { data: update } = useUpdateStatus();
  const [progress, setProgress] = useState<UpdateDownloadProgress | null>(null);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    void onUpdateDownloadProgress((p) => {
      if (active) setProgress(p);
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const check = useMutation({
    mutationFn: () => commands.checkForUpdates(),
    onSuccess: (info) => {
      qc.setQueryData(["update-status"], info);
    },
  });

  const install = useMutation({
    mutationFn: (version: string | null) => {
      setProgress(null);
      return commands.installUpdate(version);
    },
    onSettled: () => setProgress(null),
  });

  const busy = check.isPending || install.isPending;

  return (
    <section>
      <div className="mb-2 px-1">
        <h2 className="text-[13px] font-semibold text-ink">Updates</h2>
        <p className="mt-0.5 text-[12px] text-ink-2">
          Checks GitHub Releases for signed macOS updates.
        </p>
      </div>
      <Card className="divide-y divide-line overflow-hidden text-[12.5px]">
        <div className="flex items-center justify-between gap-4 px-3.5 py-2.5">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-[13px] text-ink">
                {update?.currentVersion ? `Fleet ${update.currentVersion}` : "Fleet"}
              </span>
              {update?.available && update.newVersion ? (
                <Pill tone="ok">v{update.newVersion} available</Pill>
              ) : update && !update.error ? (
                <Pill tone="muted">Up to date</Pill>
              ) : null}
            </div>
            {update?.error && <div className="mt-1 text-[11.5px] text-bad">{update.error}</div>}
          </div>
          <Button small disabled={!isTauri || busy} onClick={() => check.mutate()}>
            {check.isPending ? "Checking…" : "Check for updates"}
          </Button>
        </div>

        {update?.available && update.newVersion && (
          <div className="space-y-2.5 px-3.5 py-3">
            {update.releaseNotes && (
              <div className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded-[6px] border border-line bg-sunken/60 px-2.5 py-2 text-[11.5px] leading-5 text-ink-2 selectable">
                {update.releaseNotes}
              </div>
            )}
            {install.isPending && (
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11.5px] text-ink-2">
                  <span>{progress ? `Downloading update… ${Math.round(progress.percent)}%` : "Preparing update…"}</span>
                  {progress?.total ? (
                    <span className="tabular">
                      {(progress.downloaded / (1024 * 1024)).toFixed(1)} / {(progress.total / (1024 * 1024)).toFixed(1)} MB
                    </span>
                  ) : null}
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-sunken">
                  <div
                    className="h-full bg-accent transition-[width] duration-150"
                    style={{ width: `${Math.max(4, Math.round(progress?.percent ?? 0))}%` }}
                  />
                </div>
              </div>
            )}
            <div className="flex items-center gap-2">
              <Button
                variant="primary"
                small
                disabled={!isTauri || busy}
                onClick={() => install.mutate(update.newVersion)}
              >
                {install.isPending ? "Installing…" : `Install v${update.newVersion} & Relaunch`}
              </Button>
              {update.dmgUrl && (
                <Button small onClick={() => void commands.openGithubUrl(update.dmgUrl!)}>
                  Download DMG
                </Button>
              )}
            </div>
            {install.isError && <ErrorText error={install.error} />}
          </div>
        )}
      </Card>
    </section>
  );
}

function InventorySection({ configuredPath, effectivePath }: { configuredPath: string | null; effectivePath: string }) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState(configuredPath ?? "");

  useEffect(() => {
    setDraft(configuredPath ?? "");
  }, [configuredPath]);

  const save = useMutation({
    mutationFn: (next: string | null) => commands.setInventoryPath(next),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["config"] });
    },
  });

  const trimmed = draft.trim();
  const dirty = trimmed !== (configuredPath ?? "");

  return (
    <section>
      <div className="mb-2 px-1">
        <h2 className="text-[13px] font-semibold text-ink">Inventory file</h2>
        <p className="mt-0.5 text-[12px] text-ink-2">
          Path to your <span className="mono">fleet.toml</span> for desired-state checks and runner management.
        </p>
      </div>
      <Card className="space-y-2.5 px-3.5 py-3 text-[12.5px]">
        <div className="flex items-center gap-2">
          <input
            type="text"
            aria-label="Inventory path"
            className="input mono min-w-0 flex-1 text-[12px]"
            placeholder={effectivePath}
            value={draft}
            disabled={!isTauri || save.isPending}
            onChange={(e) => setDraft(e.target.value)}
          />
          <Button
            small
            variant="primary"
            disabled={!isTauri || !dirty || save.isPending}
            onClick={() => save.mutate(trimmed || null)}
          >
            Save
          </Button>
          {configuredPath && (
            <Button
              small
              disabled={!isTauri || save.isPending}
              onClick={() => {
                setDraft("");
                save.mutate(null);
              }}
            >
              Reset
            </Button>
          )}
        </div>
        <div className="mono truncate text-[11px] text-ink-3 selectable" title={effectivePath}>
          Active: {effectivePath}
        </div>
        {save.isError && <ErrorText error={save.error} />}
      </Card>
    </section>
  );
}
