export function Icon({ name, size = 14 }: { name: IconName; size?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.4,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  switch (name) {
    case "search":
      return <svg {...common}><circle cx="6.8" cy="6.8" r="4.3" /><path d="m10 10 3.5 3.5" /></svg>;
    case "server":
      return <svg {...common}><rect x="2" y="2" width="12" height="5" rx="1.5" /><rect x="2" y="9" width="12" height="5" rx="1.5" /><path d="M5 4.5h.01M5 11.5h.01" /></svg>;
    case "inbox":
      return <svg {...common}><path d="m2 9 2-6h8l2 6v4H2zM2 9h4l1 2h2l1-2h4" /></svg>;
    case "grid":
      return (
        <svg {...common}>
          <rect x="2" y="2" width="5" height="5" rx="1.2" />
          <rect x="9" y="2" width="5" height="5" rx="1.2" />
          <rect x="2" y="9" width="5" height="5" rx="1.2" />
          <rect x="9" y="9" width="5" height="5" rx="1.2" />
        </svg>
      );
    case "queue":
      return (
        <svg {...common}>
          <path d="M3 4h10M3 8h10M3 12h6" />
        </svg>
      );
    case "chevron":
      return (
        <svg {...common}>
          <path d="M6 4l4 4-4 4" />
        </svg>
      );
    case "refresh":
      return (
        <svg {...common}>
          <path d="M13 8a5 5 0 1 1-1.5-3.6M13 2.5V5h-2.5" />
        </svg>
      );
    case "machine":
      return (
        <svg {...common}>
          <rect x="2" y="3" width="12" height="8" rx="1.5" />
          <path d="M6 14h4M8 11v3" />
        </svg>
      );
    case "runner":
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="5.5" />
          <path d="M7 5.8l2.6 2.2L7 10.2z" fill="currentColor" stroke="none" />
        </svg>
      );
    case "eye-off":
      return (
        <svg {...common}>
          <path d="M2 8s2.2-4 6-4 6 4 6 4-2.2 4-6 4-6-4-6-4z" />
          <path d="M3 13L13 3" />
        </svg>
      );
    case "alert":
      return (
        <svg {...common}>
          <path d="M8 2.5l6 10.5H2z" />
          <path d="M8 7v2.5M8 11.2v.1" />
        </svg>
      );
    case "external":
      return (
        <svg {...common}>
          <path d="M9 3h4v4M13 3L7.5 8.5M11 9.5V13H3V5h3.5" />
        </svg>
      );
    case "settings":
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="2" />
          <path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1" />
        </svg>
      );
    case "check":
      return (
        <svg {...common}>
          <path d="M3.5 8.5l3 3 6-7" />
        </svg>
      );
    case "x":
      return (
        <svg {...common}>
          <path d="M4 4l8 8M12 4l-8 8" />
        </svg>
      );
    case "dash":
      return (
        <svg {...common}>
          <path d="M4.5 8h7" />
        </svg>
      );
    case "plan":
      return (
        <svg {...common}>
          <rect x="3" y="2.5" width="10" height="11" rx="1.5" />
          <path d="M5.5 6h5M5.5 8.5h5M5.5 11h3" />
        </svg>
      );
    case "bell":
      return (
        <svg {...common}>
          <path d="M4.5 10.5V7a3.5 3.5 0 0 1 7 0v3.5l1.3 1.5H3.2l1.3-1.5z" />
          <path d="M6.6 13.5a1.5 1.5 0 0 0 2.8 0" />
        </svg>
      );
    case "code":
      return (
        <svg {...common}>
          <rect x="2" y="2.5" width="12" height="11" rx="1.8" />
          <path d="M6.2 6.2 4.4 8l1.8 1.8M9.8 6.2 11.6 8l-1.8 1.8" />
        </svg>
      );
    case "lock":
      return (
        <svg {...common}>
          <rect x="3.5" y="7" width="9" height="6.5" rx="1.5" />
          <path d="M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7" />
        </svg>
      );
    case "copy":
      return (
        <svg {...common}>
          <rect x="5.5" y="5.5" width="7.5" height="8" rx="1.2" />
          <path d="M10.5 5.5V4a1.2 1.2 0 0 0-1.2-1.2H4.2A1.2 1.2 0 0 0 3 4v6.3a1.2 1.2 0 0 0 1.2 1.2h1.3" />
        </svg>
      );
    case "plus":
      return (
        <svg {...common}>
          <path d="M8 3.5v9M3.5 8h9" />
        </svg>
      );
    case "pause":
      return (
        <svg {...common}>
          <path d="M5.5 3.5v9M10.5 3.5v9" />
        </svg>
      );
    case "edit":
      return (
        <svg {...common}>
          <path d="M11 2.8l2.2 2.2-6.7 6.7-2.7.5.5-2.7L11 2.8z" />
          <path d="M3 13.5h10" />
        </svg>
      );
    case "power":
      return (
        <svg {...common}>
          <path d="M8 2.5v5" />
          <path d="M5 4.3a4.8 4.8 0 1 0 6 0" />
        </svg>
      );
    case "play":
      return (
        <svg {...common}>
          <path d="M5.5 3.8l7 4.2-7 4.2z" fill="currentColor" stroke="none" />
        </svg>
      );
    case "filter":
      return (
        <svg {...common}>
          <path d="M2.5 3.5h11l-4.2 5v4l-2.6-1.3V8.5l-4.2-5z" />
        </svg>
      );
    case "disk":
      return (
        <svg {...common}>
          <ellipse cx="8" cy="4.2" rx="5" ry="1.8" />
          <path d="M3 4.2v7.6c0 1 2.2 1.8 5 1.8s5-.8 5-1.8V4.2" />
          <path d="M3 8c0 1 2.2 1.8 5 1.8s5-.8 5-1.8" />
        </svg>
      );
    case "wifi-off":
      return (
        <svg {...common}>
          <path d="M2.5 6.2a8.2 8.2 0 0 1 11 0M5 9a4.8 4.8 0 0 1 6 0M8 12h.01" />
          <path d="M2.5 2.5l11 11" />
        </svg>
      );
    case "check-circle":
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="5.5" />
          <path d="M5.6 8.2l1.6 1.6 3.2-3.4" />
        </svg>
      );
    case "chevron-down":
      return (
        <svg {...common}>
          <path d="M4 6l4 4 4-4" />
        </svg>
      );
    case "ellipsis":
      return (
        <svg {...common}>
          <circle cx="3.8" cy="8" r=".9" fill="currentColor" stroke="none" />
          <circle cx="8" cy="8" r=".9" fill="currentColor" stroke="none" />
          <circle cx="12.2" cy="8" r=".9" fill="currentColor" stroke="none" />
        </svg>
      );
  }
}

export type IconName =
  | "search"
  | "server"
  | "inbox"
  | "grid"
  | "queue"
  | "chevron"
  | "chevron-down"
  | "refresh"
  | "machine"
  | "runner"
  | "eye-off"
  | "alert"
  | "external"
  | "settings"
  | "check"
  | "check-circle"
  | "x"
  | "dash"
  | "plan"
  | "bell"
  | "code"
  | "lock"
  | "copy"
  | "plus"
  | "pause"
  | "edit"
  | "power"
  | "play"
  | "filter"
  | "disk"
  | "wifi-off"
  | "ellipsis";
