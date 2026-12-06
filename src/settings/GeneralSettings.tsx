import { useMutation, useQuery } from "@tanstack/react-query";
import type { AppConfig } from "../bindings/AppConfig";
import { Button, Card, ErrorText, Pill, Switch } from "../components/ui";
import { Icon } from "../components/icons";
import { copyText } from "../lib/clipboard";
import { commands, isTauri } from "../lib/tauri";
import { Notifications } from "./Notifications";

export function GeneralSettings({ config }: { config: AppConfig }) {
  const demo = useMutation({ mutationFn: () => commands.setDemoMode(!config.demoMode) });
  return (
    <div className="space-y-6">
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
