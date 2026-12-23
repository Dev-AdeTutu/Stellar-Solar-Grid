"use client";

/**
 * #1394 — interactive, skippable onboarding tour for first-time users.
 *
 * Auto-starts on the first visit (when `onboarding_complete` is absent from
 * localStorage) and can be re-triggered from the "Take the Tour" link in the
 * help menu. Each step highlights a UI element (matched by `data-tour`
 * attribute) with a backdrop and a tooltip.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";

export const ONBOARDING_STORAGE_KEY = "onboarding_complete";

export type TourStepId = "connectWallet" | "viewMeter" | "checkBalance" | "makePayment" | "enableNotifications";

export interface TourStep {
  id: TourStepId;
  /** Value of the `data-tour` attribute on the element to highlight. */
  target: string;
}

export const TOUR_STEPS: readonly TourStep[] = [
  { id: "connectWallet", target: "connect-wallet" },
  { id: "viewMeter", target: "view-meter" },
  { id: "checkBalance", target: "check-balance" },
  { id: "makePayment", target: "make-payment" },
  { id: "enableNotifications", target: "enable-notifications" },
];

interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

const TOOLTIP_WIDTH = 320;
const TOOLTIP_GAP = 12;

function readComplete(): boolean {
  try {
    return localStorage.getItem(ONBOARDING_STORAGE_KEY) !== null;
  } catch {
    return true;
  }
}

function persistComplete(): void {
  try {
    localStorage.setItem(ONBOARDING_STORAGE_KEY, "true");
  } catch {
    // storage unavailable — tour simply re-appears next visit
  }
}

function measure(target: string): Rect | null {
  if (typeof document === "undefined") return null;
  const el = document.querySelector<HTMLElement>(`[data-tour="${target}"]`);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { top: r.top, left: r.left, width: r.width, height: r.height };
}

/** Position the tooltip below the target, clamped to the viewport (375px safe). */
function tooltipStyle(rect: Rect | null): React.CSSProperties {
  const vw = typeof window === "undefined" ? 375 : window.innerWidth;
  const vh = typeof window === "undefined" ? 667 : window.innerHeight;
  const width = Math.min(TOOLTIP_WIDTH, vw - 24);
  if (!rect) {
    return { position: "fixed", top: vh / 2 - 60, left: (vw - width) / 2, width };
  }
  const left = Math.max(12, Math.min(rect.left, vw - width - 12));
  const below = rect.top + rect.height + TOOLTIP_GAP;
  const top = below + 140 > vh ? Math.max(12, rect.top - 140 - TOOLTIP_GAP) : below;
  return { position: "fixed", top, left, width };
}

export interface OnboardingTourProps {
  /** Force the tour open (e.g. from the "Take the Tour" help-menu link). */
  open?: boolean;
  onClose?: () => void;
}

export default function OnboardingTour({ open, onClose }: OnboardingTourProps) {
  const t = useTranslations("onboarding");
  const [visible, setVisible] = useState(false);
  const [index, setIndex] = useState(0);
  const [skipped, setSkipped] = useState<TourStepId[]>([]);
  const [rect, setRect] = useState<Rect | null>(null);

  // Auto-start on first visit when onboarding_complete is absent.
  useEffect(() => {
    if (open) {
      setIndex(0);
      setSkipped([]);
      setVisible(true);
      return;
    }
    if (!readComplete()) setVisible(true);
  }, [open]);

  const step = TOUR_STEPS[index];

  const refreshRect = useCallback(() => {
    if (!visible || !step) return;
    setRect(measure(step.target));
  }, [visible, step]);

  useEffect(() => {
    refreshRect();
    if (!visible) return;
    window.addEventListener("resize", refreshRect);
    window.addEventListener("scroll", refreshRect, true);
    return () => {
      window.removeEventListener("resize", refreshRect);
      window.removeEventListener("scroll", refreshRect, true);
    };
  }, [visible, refreshRect]);

  const finish = useCallback(() => {
    persistComplete();
    setVisible(false);
    onClose?.();
  }, [onClose]);

  const skip = useCallback(() => {
    if (step) setSkipped((prev) => (prev.includes(step.id) ? prev : [...prev, step.id]));
    finish();
  }, [step, finish]);

  const next = useCallback(() => {
    if (index >= TOUR_STEPS.length - 1) {
      finish();
      return;
    }
    setIndex((i) => i + 1);
  }, [index, finish]);

  const back = useCallback(() => setIndex((i) => Math.max(0, i - 1)), []);

  useEffect(() => {
    if (!visible) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") skip();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [visible, skip]);

  const style = useMemo(() => tooltipStyle(rect), [rect]);

  if (!visible || !step) return null;

  return (
    <div className="fixed inset-0 z-[100]" role="dialog" aria-modal="true" aria-label={t("ariaLabel")}>
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/70" onClick={skip} aria-hidden="true" />

      {/* Highlight ring around the target element */}
      {rect && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute rounded-lg ring-2 ring-solar-yellow transition-all"
          style={{ top: rect.top - 4, left: rect.left - 4, width: rect.width + 8, height: rect.height + 8 }}
        />
      )}

      {/* Tooltip */}
      <div
        role="document"
        data-testid={`onboarding-tooltip-${step.id}`}
        className="rounded-xl border border-white/15 bg-solar-dark p-4 text-sm text-white shadow-2xl"
        style={style}
      >
        <p className="text-xs font-semibold uppercase tracking-wider text-solar-yellow">
          {t("stepOf", { current: index + 1, total: TOUR_STEPS.length })}
        </p>
        <h2 className="mt-1 text-base font-bold">{t(`steps.${step.id}.title`)}</h2>
        <p className="mt-1 text-xs leading-5 text-gray-300">{t(`steps.${step.id}.body`)}</p>

        {/* Progress indicator — skipped steps appear grey */}
        <div className="mt-3 flex items-center gap-1.5" aria-hidden="true">
          {TOUR_STEPS.map((s, i) => (
            <span
              key={s.id}
              data-testid={`onboarding-progress-${s.id}`}
              data-state={skipped.includes(s.id) ? "skipped" : i === index ? "current" : i < index ? "done" : "upcoming"}
              className={`h-1.5 flex-1 rounded-full ${
                skipped.includes(s.id)
                  ? "bg-gray-600"
                  : i === index
                    ? "bg-solar-yellow"
                    : i < index
                      ? "bg-solar-yellow/60"
                      : "bg-white/20"
              }`}
            />
          ))}
        </div>

        <div className="mt-4 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={skip}
            className="text-xs text-gray-400 underline underline-offset-2 hover:text-white transition"
          >
            {t("skip")}
          </button>
          <div className="flex items-center gap-2">
            {index > 0 && (
              <button
                type="button"
                onClick={back}
                className="rounded-lg border border-white/15 px-3 py-1.5 text-xs text-gray-300 hover:border-solar-yellow hover:text-solar-yellow transition"
              >
                {t("back")}
              </button>
            )}
            <button
              type="button"
              onClick={next}
              className="rounded-lg bg-solar-yellow px-3 py-1.5 text-xs font-semibold text-solar-dark hover:opacity-90 transition"
            >
              {index >= TOUR_STEPS.length - 1 ? t("done") : t("next")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
