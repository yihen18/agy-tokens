import { useEffect, useState } from "react";

export function useContainerWidth(
  fallback = 640,
): [(node: HTMLElement | null) => void, number] {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [width, setWidth] = useState<number>(fallback);

  useEffect(() => {
    if (!el) return;

    const update = (next: number) => {
      const rounded = Math.max(260, Math.round(next));
      setWidth((prev) => (prev === rounded ? prev : rounded));
    };

    update(el.getBoundingClientRect().width || fallback);

    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0) {
          update(entry.contentRect.width);
        }
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [el, fallback]);

  return [setEl, width];
}
