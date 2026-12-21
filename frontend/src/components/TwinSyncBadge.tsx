"use client";

import { useEffect, useState } from "react";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:3001";

type TwinDiff = {
  status: "green" | "amber" | "red";
  diverged: boolean;
  divergedFields: string[];
  divergencePct: number;
  thresholdPct: number;
};

const STYLES: Record<TwinDiff["status"], { label: string; className: string }> = {
  green: { label: "In sync", className: "bg-green-500/15 text-green-300 border-green-500/40" },
  amber: { label: "Diverged", className: "bg-amber-500/15 text-amber-300 border-amber-500/40" },
  red: { label: "Out of sync", className: "bg-red-500/15 text-red-300 border-red-500/40" },
};

/** Twin Sync badge (#1309): green in sync, amber diverged within threshold, red beyond it. */
export default function TwinSyncBadge({ meterId }: { meterId: string }) {
  const [diff, setDiff] = useState<TwinDiff | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const res = await fetch(`${API_BASE}/api/meters/${encodeURIComponent(meterId)}/twin/diff`);
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as TwinDiff;
        if (active) {
          setDiff(data);
          setError(false);
        }
      } catch {
        if (active) setError(true);
      }
    };
    void load();
    const timer = setInterval(load, 60_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [meterId]);

  if (error) return <span className="text-xs text-gray-500">Twin Sync unavailable</span>;
  if (!diff) return <span className="text-xs text-gray-500">Twin Sync…</span>;

  const style = STYLES[diff.status];
  // Unknown/malformed status from the API: don't crash the meter page.
  if (!style) return <span className="text-xs text-gray-500">Twin Sync unavailable</span>;
  const title = diff.diverged
    ? `${(diff.divergedFields ?? []).join(", ")} (${diff.divergencePct}% diverged, threshold ${diff.thresholdPct}%)`
    : "Digital twin matches the live meter";
  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs font-semibold ${style.className}`}
    >
      Twin Sync: {style.label}
    </span>
  );
}
