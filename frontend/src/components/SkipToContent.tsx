"use client";

import type { MouseEvent, KeyboardEvent } from "react";

/**
 * #1391 — "Skip to main content" link. Rendered first in <body> by the root
 * layout so it is the first Tab stop on every page.
 *
 * Pages that render `<main id="main-content">` are targeted directly. Pages
 * that don't fall back to the first <main>, then to the layout's
 * `#app-content` wrapper, so the link works everywhere.
 */
export const MAIN_CONTENT_ID = "main-content";
export const APP_CONTENT_ID = "app-content";

export function findSkipTarget(doc: Document = document): HTMLElement | null {
  return (
    doc.getElementById(MAIN_CONTENT_ID) ??
    doc.querySelector<HTMLElement>("main") ??
    doc.getElementById(APP_CONTENT_ID)
  );
}

function skip(event: MouseEvent<HTMLAnchorElement> | KeyboardEvent<HTMLAnchorElement>) {
  const target = findSkipTarget();
  if (!target) return;
  event.preventDefault();
  if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
  target.focus();
  target.scrollIntoView?.({ block: "start" });
}

export function SkipToContent({ label = "Skip to main content" }: { label?: string }) {
  return (
    <a
      href={`#${MAIN_CONTENT_ID}`}
      className="skip-link"
      onClick={skip}
      onKeyDown={(e) => {
        // Anchors activate on Enter natively; also honour Space (#1391).
        if (e.key === " ") skip(e);
      }}
    >
      {label}
    </a>
  );
}

export default SkipToContent;
