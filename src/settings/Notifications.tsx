import { useMutation } from "@tanstack/react-query";
import { Button, Card, ErrorText, Switch } from "../components/ui";
import { Icon } from "../components/icons";
import { commands, isTauri } from "../lib/tauri";

export function Notifications({ enabled, demo }: { enabled: boolean; demo: boolean }) {
  const toggle = useMutation({
    mutationFn: () => commands.setDesktopNotifications(!enabled),
  });
  const test = useMutation({ mutationFn: () => commands.testDesktopNotification() });

  return (
    <section>
      <h2 className="mb-2 px-1 text-[13px] font-semibold text-ink">Notifications</h2>
      <Card className="divide-y divide-line overflow-hidden">
        <div className="px-3.5 py-2.5">
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="text-[13px] text-ink">Desktop notifications</div>
              <div className="mt-0.5 text-[11.5px] text-ink-3">Once when an alert starts, and again when it recovers</div>
            </div>
            <Switch
              checked={enabled}
              label="Desktop notifications"
              disabled={!isTauri || toggle.isPending}
              onChange={() => { test.reset(); toggle.mutate(); }}
            />
          </div>
          {toggle.isError && <ErrorText error={toggle.error} className="mt-2" />}
        </div>

        <div className="px-3.5 py-2.5">
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="text-[13px] text-ink">Send a test</div>
              <div className="mt-0.5 text-[11.5px] text-ink-3">Check that macOS and Focus let notifications through</div>
            </div>
            <Button small disabled={!isTauri || !enabled || test.isPending} onClick={() => test.mutate()}>
              <Icon name="bell" size={13} />
              {test.isPending ? "Requesting…" : "Test notification"}
            </Button>
          </div>
          {test.isSuccess && <p role="status" className="mt-1.5 text-[11.5px] text-ink-2">Test notification requested.</p>}
          {test.isError && <ErrorText error={test.error} className="mt-1.5" />}
        </div>
      </Card>
      <p className="mt-2 px-1 text-[11.5px] text-ink-3">
        To pause alerts for one machine, open it and choose Maintenance for 1 hour.
        {demo ? " Demo events never send notifications." : ""}
      </p>
    </section>
  );
}
