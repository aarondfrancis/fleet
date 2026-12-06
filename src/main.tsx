import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
});

// Reveal reserved scrollbar thumbs only while a .scroll container is actively scrolling.
const scrollTimers = new WeakMap<Element, number>();
document.addEventListener(
  "scroll",
  (event) => {
    const target = event.target;
    if (!(target instanceof Element) || !target.classList.contains("scroll")) return;
    target.classList.add("is-scrolling");
    const prev = scrollTimers.get(target);
    if (prev !== undefined) window.clearTimeout(prev);
    scrollTimers.set(
      target,
      window.setTimeout(() => {
        target.classList.remove("is-scrolling");
        scrollTimers.delete(target);
      }, 700),
    );
  },
  { capture: true, passive: true },
);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
