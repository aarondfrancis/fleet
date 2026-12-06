import { create } from "zustand";
import type { OpenGroups, Selection } from "./lib/nav";

export const DEFAULT_SIDEBAR_WIDTH = 256;
export const MIN_SIDEBAR_WIDTH = 200;
export const MAX_SIDEBAR_WIDTH = 420;

/** UI-only state. Server data lives in TanStack Query. */
interface UiStore {
  selection: Selection;
  query: string;
  setQuery: (query: string) => void;
  sidebarWidth: number;
  setSidebarWidth: (width: number) => void;
  collapsed: Set<string>;
  /** Collapsible sidebar groups. */
  open: OpenGroups;
  select: (s: Selection) => void;
  toggleCollapsed: (machineId: string, collapse?: boolean) => void;
  setOpen: (group: keyof OpenGroups, open: boolean) => void;
}

const COLLAPSED_KEY = "rd.collapsed";
const SIDEBAR_WIDTH_KEY = "rd.sidebarWidth";

function clampSidebarWidth(width: number): number {
  return Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, Math.round(width)));
}

function loadSidebarWidth(): number {
  try {
    const raw = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY));
    return Number.isFinite(raw) && raw > 0 ? clampSidebarWidth(raw) : DEFAULT_SIDEBAR_WIDTH;
  } catch {
    return DEFAULT_SIDEBAR_WIDTH;
  }
}

function loadCollapsed(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]"));
  } catch {
    return new Set();
  }
}

export const useUi = create<UiStore>((set, get) => ({
  selection: { kind: "overview" },
  query: "",
  setQuery: (query) => set({ query }),
  sidebarWidth: loadSidebarWidth(),
  setSidebarWidth: (width) => {
    const clamped = clampSidebarWidth(width);
    try {
      localStorage.setItem(SIDEBAR_WIDTH_KEY, String(clamped));
    } catch {
      // Non-essential.
    }
    set({ sidebarWidth: clamped });
  },
  collapsed: loadCollapsed(),
  open: { unlinked: false, other: false },
  select: (selection) => set({ selection }),
  toggleCollapsed: (id, collapse) => {
    const next = new Set(get().collapsed);
    const shouldCollapse = collapse ?? !next.has(id);
    if (shouldCollapse) next.add(id);
    else next.delete(id);
    try {
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
    } catch {
      // Non-essential.
    }
    set({ collapsed: next });
  },
  setOpen: (group, open) => set((s) => ({ open: { ...s.open, [group]: open } })),
}));
