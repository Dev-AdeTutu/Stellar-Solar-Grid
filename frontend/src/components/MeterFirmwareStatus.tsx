"use client";

import { useCallback, useEffect, useState } from "react";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:3001";
const ADMIN_KEY_STORAGE = "meter_firmware_admin_key";

type FirmwareStatus = {
  status: "idle" | "pending" | "in_progress" | "success" | "failed" | "rolled_back";
  target_version: string | null;
  percent: number;
  stage: string | null;
  error: string | null;
};

/** OTA firmware progress bar with a failed-update banner and retry (#1304). */
export default function MeterFirmwareStatus({ meterId }: { meterId: string }) {
  const [state, setState] = useState<FirmwareStatus | null>(null);
  const [adminKey, setAdminKey] = useState("");
  const [retrying, setRetrying] = useState(false);
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/meters/${encodeURIComponent(meterId)}/firmware/status`);
      if (res.ok) setState((await res.json()) as FirmwareStatus);
    } catch {
      /* keep the last known state */
    }
  }, [meterId]);

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(ADMIN_KEY_STORAGE);
      if (saved) setAdminKey(saved);
    } catch { /* ignore */ }
    void load();
    const timer = setInterval(load, 5_000);
    return () => clearInterval(timer);
  }, [load]);

  async function retry() {
    setRetrying(true);
    setMessage("");
    try {
      try { sessionStorage.setItem(ADMIN_KEY_STORAGE, adminKey.trim()); } catch { /* ignore */ }
      const res = await fetch(`${API_BASE}/api/meters/${encodeURIComponent(meterId)}/firmware/retry`, {
        method: "POST",
        headers: { "X-Admin-Key": adminKey.trim() },
      });
      if (!res.ok) throw new Error(((await res.json()) as { error?: string }).error ?? "Retry failed");
      await load();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Retry failed");
    } finally {
      setRetrying(false);
    }
  }

  if (!state || state.status === "idle") {
    return <p className="text-sm text-gray-400">No firmware update in progress.</p>;
  }
  const failed = state.status === "failed" || state.status === "rolled_back";

  return (
    <section className="space-y-3 rounded-xl border border-white/10 p-4" aria-label="Firmware update">
      <h2 className="font-semibold text-white">
        Firmware update{state.target_version ? ` → v${state.target_version}` : ""}
      </h2>
      {failed && (
        <div role="alert" className="space-y-2 rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-200">
          <p>Firmware update failed{state.error ? `: ${state.error}` : "."}</p>
          <div className="flex gap-2">
            <input
              type="password"
              value={adminKey}
              onChange={(event) => setAdminKey(event.target.value)}
              placeholder="Admin key"
              className="flex-1 rounded border border-white/10 bg-solar-dark p-2 text-white"
            />
            <button
              type="button"
              onClick={() => void retry()}
              disabled={retrying || !adminKey.trim()}
              className="rounded-lg bg-solar-yellow px-4 py-2 font-semibold text-solar-dark disabled:opacity-50"
            >
              {retrying ? "Retrying…" : "Retry"}
            </button>
          </div>
          {message && <p>{message}</p>}
        </div>
      )}
      {!failed && (
        <>
          <div
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={state.percent}
            className="h-3 w-full overflow-hidden rounded-full bg-white/10"
          >
            <div className="h-full bg-solar-yellow transition-all" style={{ width: `${state.percent}%` }} />
          </div>
          <p className="text-xs text-gray-400">
            {state.percent}% · {state.status === "success" ? "complete" : (state.stage ?? state.status)}
          </p>
        </>
      )}
    </section>
  );
}
