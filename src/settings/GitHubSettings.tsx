import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { OrgAuth } from "../bindings/OrgAuth";
import type { OrgConfig } from "../bindings/OrgConfig";
import type { OrgStatusView } from "../bindings/OrgStatusView";
import type { RepoScope } from "../bindings/RepoScope";
import { Button, Card, ErrorText, Pill, TimeAgo } from "../components/ui";
import { Icon } from "../components/icons";
import { CopyValue } from "../components/CopyValue";
import { commands, isTauri } from "../lib/tauri";

export function GitHubSettings({ orgs, status }: { orgs: OrgConfig[]; status: OrgStatusView[] }) {
  const [adding, setAdding] = useState(false);
  const statusFor = (login: string) => status.find((o) => o.login.toLowerCase() === login.toLowerCase());
  return (
    <section>
      <div className="mb-2 flex flex-wrap items-end justify-between gap-3 px-1">
        <div>
          <h2 className="text-[13px] font-semibold text-ink">Organizations</h2>
          <p className="mt-0.5 text-[12px] text-ink-2">
            Runner Dashboard reads jobs and runners. It never writes to GitHub.
          </p>
        </div>
        {!adding && (
          <Button small onClick={() => setAdding(true)} disabled={!isTauri}>
            <Icon name="plus" size={12} />
            Add organization…
          </Button>
        )}
      </div>

      <div className="space-y-3">
        {orgs.map((o) => (
          <OrgRow key={o.login} org={o} status={statusFor(o.login)} />
        ))}
        {orgs.length === 0 && !adding && (
          <Card className="px-4 py-3 text-[12.5px] text-ink-2">
            No GitHub organizations connected yet.
          </Card>
        )}
        {adding && <AddOrg close={() => setAdding(false)} />}
      </div>

      <p className="mt-2.5 flex items-center gap-1.5 px-1 text-[11.5px] text-ink-3">
        <Icon name="lock" size={12} />
        <span>Tokens are stored in your macOS Keychain and never sent to runner machines.</span>
      </p>
    </section>
  );
}

function scopeText(s: RepoScope): string {
  switch (s.kind) {
    case "recent":
      return `${s.maxRepos} most recently active`;
    case "selected":
      return s.repos.length ? s.repos.join(", ") : "No repositories";
    case "none":
      return "Runner status only";
  }
}

function OrgRow({ org, status }: { org: OrgConfig; status?: OrgStatusView }) {
  const [mode, setMode] = useState<"view" | "token" | "scope" | "remove">("view");
  const [token, setToken] = useState("");
  const [scope, setScope] = useState<RepoScope>(org.repoScope);
  const save = useMutation({
    mutationFn: (command: () => Promise<void>) => command(),
    onSuccess: () => {
      setMode("view");
      setToken("");
    },
  });
  const show = (next: typeof mode) => {
    save.reset();
    setToken("");
    setScope(org.repoScope);
    setMode(next);
  };

  const rl = status?.rateLimit;
  const rlPct = rl && rl.limit > 0 ? Math.max(0, Math.min(100, (rl.remaining / rl.limit) * 100)) : null;

  return (
    <Card className="divide-y divide-line overflow-hidden">
      {/* Row 1: Org identity + status */}
      <div className="flex items-center justify-between gap-4 px-3.5 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-[7px] bg-ink text-[13px] font-semibold text-bg">
            {org.login.slice(0, 1).toUpperCase()}
          </span>
          <div className="min-w-0">
            <CopyValue value={org.login} label="Organization" className="text-[13px] font-semibold text-ink" truncate />
            <div className="text-[11.5px] text-ink-3">
              {status?.runnersAsOf ? <>Runners checked <TimeAgo iso={status.runnersAsOf} /></> : "Waiting for first check"}
            </div>
          </div>
        </div>
        {status?.error ? <Pill tone="bad">Error</Pill> : status?.runnersAsOf ? <Pill tone="ok">Connected</Pill> : <Pill tone="muted">Pending</Pill>}
      </div>

      {/* Error / truncated notices */}
      {(status?.error || status?.jobsTruncated) && (
        <div className="space-y-1 px-3.5 py-2.5 text-[11.5px]">
          {status.error && <div className="break-words text-bad selectable">{status.error}</div>}
          {status.jobsTruncated && (
            <div className="text-warn">Some repositories couldn't be scanned for jobs (no access, or over the 50 repo cap).</div>
          )}
        </div>
      )}

      {/* Row 2: Sign-in method */}
      <div className="px-3.5 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[13px] text-ink">{org.auth === "ghCli" ? "Signed in with GitHub CLI" : "Token in macOS Keychain"}</div>
            <div className="mt-0.5 text-[11.5px] text-ink-3">
              {org.auth === "ghCli" ? <>Uses the <span className="font-mono text-[11px]">gh</span> login on this Mac</> : "Fine-grained personal access token"}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {org.auth === "token" && (
              <Button small disabled={save.isPending} onClick={() => save.mutate(() => commands.useGhForOrg(org.login))}>
                Use gh login
              </Button>
            )}
            <Button small onClick={() => show(mode === "token" ? "view" : "token")}>
              {org.auth === "token" ? "Update token…" : "Use a token instead…"}
            </Button>
          </div>
        </div>
        {mode === "token" && (
          <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); save.mutate(() => commands.updateOrgToken(org.login, token)); }}>
            <input className="input min-w-0 flex-1" type="password" placeholder="New token" value={token} onChange={(e) => setToken(e.target.value)} autoFocus />
            <Button small type="submit" variant="primary" disabled={!token || save.isPending}>
              {save.isPending ? "Checking…" : "Save"}
            </Button>
            <Button small variant="ghost" onClick={() => show("view")}>Cancel</Button>
          </form>
        )}
      </div>

      {/* Row 3: Repositories watched for jobs */}
      <div className="px-3.5 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[13px] text-ink">Repositories watched for jobs</div>
            <div className="mt-0.5 text-[11.5px] text-ink-3">Runners are listed for the whole organization</div>
          </div>
          <div className="flex items-center gap-2.5">
            <span className="text-[12.5px] text-ink-2">{scopeText(org.repoScope)}</span>
            <Button small onClick={() => show(mode === "scope" ? "view" : "scope")}>Change…</Button>
          </div>
        </div>
        {mode === "scope" && (
          <form className="mt-3" onSubmit={(e) => { e.preventDefault(); save.mutate(() => commands.setOrgScope(org.login, scope)); }}>
            <ScopePicker value={scope} onChange={setScope} />
            <div className="mt-2.5 flex gap-2">
              <Button small type="submit" variant="primary" disabled={save.isPending}>Save</Button>
              <Button small variant="ghost" onClick={() => show("view")}>Cancel</Button>
            </div>
          </form>
        )}
      </div>

      {/* Row 4: API rate limit */}
      {rl && rlPct != null && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5">
          <div>
            <div className="text-[13px] text-ink">API rate limit</div>
            <div className="mt-0.5 text-[11.5px] text-ink-3">Resets every hour</div>
          </div>
          <div className="flex items-center gap-2.5">
            <div className="h-[5px] w-[110px] overflow-hidden rounded-full bg-sunken">
              <div
                className="h-full rounded-full"
                style={{ width: `${rlPct}%`, background: rlPct < 15 ? "var(--bad)" : rlPct < 30 ? "var(--warn)" : "var(--ok)" }}
              />
            </div>
            <span className="text-[12.5px] text-ink-2 tabular">
              {rl.remaining.toLocaleString()} of {rl.limit.toLocaleString()} left
            </span>
          </div>
        </div>
      )}

      {/* Row 5: Remove footer */}
      <div className="bg-sunken/35 px-3.5 py-2.5">
        {mode === "remove" ? (
          <div className="flex flex-wrap items-center gap-2 text-[12px]">
            <span className="min-w-0 flex-1 text-ink-2">Remove {org.login}? Any stored Keychain token will be deleted.</span>
            <Button small variant="danger" disabled={save.isPending} onClick={() => save.mutate(() => commands.removeOrg(org.login))}>
              Remove
            </Button>
            <Button small variant="ghost" onClick={() => show("view")}>Cancel</Button>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-3">
            <span className="text-[11.5px] text-ink-3">Removing stops monitoring and deletes its token from the Keychain</span>
            <button type="button" className="shrink-0 text-[12.5px] text-bad hover:underline" onClick={() => show("remove")}>
              Remove organization…
            </button>
          </div>
        )}
        {save.isError && <ErrorText error={save.error} className="mt-2" />}
      </div>
    </Card>
  );
}

function ScopePicker({ value, onChange }: { value: RepoScope; onChange: (s: RepoScope) => void }) {
  const [max, setMax] = useState(value.kind === "recent" ? value.maxRepos : 20);
  const [repos, setRepos] = useState(value.kind === "selected" ? value.repos.join("\n") : "");
  const parseRepos = (t: string) =>
    t
      .split(/[\s,]+/)
      .map((r) => r.trim().split("/").pop()!)
      .filter(Boolean);
  return (
    <div className="space-y-1.5 text-[12.5px]">
      <label className="flex items-center gap-2">
        <input type="radio" checked={value.kind === "recent"} onChange={() => onChange({ kind: "recent", maxRepos: max })} />
        <span>The</span>
        <input
          className="input w-[56px]"
          type="number"
          min={1}
          max={50}
          value={max}
          onChange={(e) => {
            const n = Math.max(1, Math.min(50, Number(e.target.value) || 1));
            setMax(n);
            onChange({ kind: "recent", maxRepos: n });
          }}
        />
        <span>most recently active repositories</span>
      </label>
      <label className="flex items-start gap-2">
        <input className="mt-1" type="radio" checked={value.kind === "selected"} onChange={() => onChange({ kind: "selected", repos: parseRepos(repos) })} />
        <div className="flex-1">
          <span>These repositories</span>
          {value.kind === "selected" && (
            <textarea
              className="input mt-1 h-[64px] py-1"
              placeholder="web, api, ios-app"
              value={repos}
              onChange={(e) => {
                setRepos(e.target.value);
                onChange({ kind: "selected", repos: parseRepos(e.target.value) });
              }}
            />
          )}
        </div>
      </label>
      <label className="flex items-center gap-2">
        <input type="radio" checked={value.kind === "none"} onChange={() => onChange({ kind: "none" })} />
        <span>Runner status only (no jobs or queue)</span>
      </label>
      <p className="text-[11.5px] text-ink-3">
        GitHub has no organization-wide job list, so each repository in scope costs a few API calls per check. Unchanged
        responses don't count against the rate limit.
      </p>
    </div>
  );
}

function GhStatusLine() {
  const { data: gh, refetch, isFetching } = useQuery({ queryKey: ["gh-status"], queryFn: commands.getGhStatus });
  if (!gh) return <div className="text-[12px] text-ink-3">Checking the GitHub CLI…</div>;
  return (
    <div className="rounded-[8px] border border-line bg-sunken px-3 py-2 text-[12px]">
      <div className="flex items-center gap-2">
        {gh.login && !gh.missingRunnersScope ? (
          <Pill tone="ok">gh: {gh.login}</Pill>
        ) : gh.login ? (
          <Pill tone="warn">gh: {gh.login}</Pill>
        ) : (
          <Pill tone="bad">{gh.installed ? "gh not logged in" : "gh not installed"}</Pill>
        )}
        <span className="min-w-0 truncate text-ink-3">{gh.scopes.length ? `scopes: ${gh.scopes.join(", ")}` : gh.path}</span>
        <button className="ml-auto shrink-0 text-accent hover:underline" onClick={() => refetch()} disabled={isFetching}>
          {isFetching ? "Checking…" : "Check again"}
        </button>
      </div>
      {gh.problem && <div className="mt-1 text-ink-2">{gh.problem}</div>}
      {gh.fix && (
        <div className="mt-1 break-words">
          Run in Terminal: <CopyValue value={gh.fix} label="Command"><code className="rounded bg-card px-1">{gh.fix}</code></CopyValue>
        </div>
      )}
    </div>
  );
}

function AddOrg({ close }: { close: () => void }) {
  const [login, setLogin] = useState("");
  const [auth, setAuth] = useState<OrgAuth>("ghCli");
  const [token, setToken] = useState("");
  const [scope, setScope] = useState<RepoScope>({ kind: "recent", maxRepos: 20 });
  const add = useMutation({
    mutationFn: () => commands.addOrg(login, auth, auth === "token" ? token : null, scope),
    onSuccess: () => {
      setLogin("");
      setToken("");
      close();
    },
  });

  return (
    <Card className="px-4 py-3.5">
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate();
        }}
      >
        <Field label="Organization">
          <input className="input" placeholder="acme" value={login} onChange={(e) => setLogin(e.target.value)} autoFocus />
        </Field>
        <Field label="Sign in">
          <div className="space-y-2 text-[12.5px]">
            <label className="flex items-center gap-2">
              <input type="radio" checked={auth === "ghCli"} onChange={() => setAuth("ghCli")} />
              Use my GitHub CLI login (gh)
            </label>
            {auth === "ghCli" && <GhStatusLine />}
            <label className="flex items-center gap-2">
              <input type="radio" checked={auth === "token"} onChange={() => setAuth("token")} />
              Paste a token instead
            </label>
            {auth === "token" && (
              <>
                <input className="input" type="password" placeholder="github_pat_…" value={token} onChange={(e) => setToken(e.target.value)} />
                <p className="text-[11.5px] text-ink-2">
                  Fine-grained token with this organization as resource owner: organization permission{" "}
                  <b>Self-hosted runners: Read</b> and repository permission <b>Actions: Read</b>. Stored in your Keychain.
                </p>
              </>
            )}
          </div>
        </Field>
        <Field label="Jobs and queue">
          <ScopePicker value={scope} onChange={setScope} />
        </Field>
        <div className="flex items-center gap-2">
          <Button small type="submit" variant="primary" disabled={!login || (auth === "token" && !token) || add.isPending}>
            {add.isPending ? "Checking access…" : "Add"}
          </Button>
          <Button small variant="ghost" onClick={close}>Cancel</Button>
        </div>
        {add.isError && <ErrorText error={add.error} />}
      </form>
    </Card>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1 text-[12px] font-medium">{label}</div>
      {children}
    </div>
  );
}
