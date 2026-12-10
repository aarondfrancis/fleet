import { useId, type ReactNode } from "react";
import { Icon, type IconName } from "../components/icons";

export interface TabSpec {
  icon: IconName;
  content: ReactNode;
}

/**
 * A macOS Settings-style centered icon tab bar over full-height scrollable panels.
 * `selected` names the open tab; an unknown name shows the first.
 */
export function Tabs<T extends string>({ label, panels, selected, onSelect }: {
  label: string;
  panels: Record<T, TabSpec>;
  selected: string;
  onSelect: (name: T) => void;
}) {
  const names = Object.keys(panels) as T[];
  const current = names.find((name) => name === selected) ?? names[0];
  const id = useId();
  const tabId = (name: T) => `${id}-tab-${name}`;
  const panelId = (name: T) => `${id}-panel-${name}`;

  return (
    <div className="flex h-full min-w-0 flex-col bg-sidebar">
      <header data-tauri-drag-region="deep" className="shrink-0 border-b border-line bg-bg/90 pt-1.5">
        <div className="text-center text-[13px] font-semibold text-ink">{current}</div>
        <nav role="tablist" aria-label={label} className="flex justify-center gap-1 py-2">
          {names.map((name, index) => {
            const active = current === name;
            return (
              <button
                key={name}
                id={tabId(name)}
                role="tab"
                aria-selected={active}
                aria-controls={panelId(name)}
                tabIndex={active ? 0 : -1}
                className={`flex h-[48px] w-[78px] flex-col items-center justify-center gap-1 rounded-[7px] text-[11.5px] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-accent ${
                  active ? "bg-selected text-ink" : "text-ink-2 hover:bg-hover hover:text-ink"
                }`}
                onClick={() => onSelect(name)}
                onKeyDown={(event) => {
                  const next = event.key === "ArrowRight" ? (index + 1) % names.length
                    : event.key === "ArrowLeft" ? (index + names.length - 1) % names.length
                    : event.key === "Home" ? 0 : event.key === "End" ? names.length - 1 : null;
                  if (next === null) return;
                  event.preventDefault();
                  onSelect(names[next]);
                  document.getElementById(tabId(names[next]))?.focus();
                }}
              >
                <span className={active ? "text-accent" : "text-ink-2"}>
                  <Icon name={panels[name].icon} size={19} />
                </span>
                <span>{name}</span>
              </button>
            );
          })}
        </nav>
      </header>
      <div className="min-h-0 min-w-0 flex-1">
        {names.map((name) => (
          <section key={name} id={panelId(name)} role="tabpanel" aria-labelledby={tabId(name)} hidden={current !== name} className="scroll h-full px-6 py-5">
            <div className="mx-auto w-full max-w-[620px]">
              {panels[name].content}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
