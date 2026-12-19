"use client";

import { useEffect, useRef, useState } from "react";

type MeterQrPayload = {
  version: number;
  type: "stellar-solar-grid-meter";
  meter_id: string;
  owner: string;
  metadata?: Record<string, unknown>;
};

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:3001";
const ADMIN_KEY_STORAGE = "meter_bulk_admin_key";

type BulkResult = { meter_id: string; ok: boolean; error?: string };

function parsePayload(raw: string): MeterQrPayload {
  const value = JSON.parse(raw) as MeterQrPayload;
  if (value.type !== "stellar-solar-grid-meter" || !value.meter_id || !value.owner) {
    throw new Error("This QR code is not a SolarGrid meter code");
  }
  if (!/^G[A-Z2-7]{55}$/.test(value.owner)) throw new Error("The QR code contains an invalid owner address");
  return value;
}

export default function MeterQrScanner({
  onRegistered,
}: {
  onRegistered?: (meterId: string) => void;
} = {}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const bulkRef = useRef(false);
  const [payload, setPayload] = useState<MeterQrPayload | null>(null);
  const [manual, setManual] = useState("");
  const [manualMeterId, setManualMeterId] = useState("");
  const [error, setError] = useState("");
  const [scanning, setScanning] = useState(false);
  const [permissionDenied, setPermissionDenied] = useState(false);
  // Bulk-scan mode (#1311): keep scanning and queue every distinct meter.
  const [bulkMode, setBulkMode] = useState(false);
  const [pending, setPending] = useState<MeterQrPayload[]>([]);
  const [adminKey, setAdminKey] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkResults, setBulkResults] = useState<BulkResult[]>([]);

  /** Add a scanned meter to the pending list, ignoring duplicates. Returns whether it was added. */
  function queueMeter(meter: MeterQrPayload): boolean {
    let added = false;
    setPending((current) => {
      if (current.some((m) => m.meter_id === meter.meter_id)) {
        setError(`Meter ${meter.meter_id} is already in the list`);
        return current;
      }
      added = true;
      setError("");
      return [...current, meter];
    });
    return added;
  }

  async function registerAll() {
    if (pending.length === 0) return;
    if (!adminKey.trim()) {
      setError("Enter the admin key to register meters");
      return;
    }
    setBulkBusy(true);
    setError("");
    try {
      try { sessionStorage.setItem(ADMIN_KEY_STORAGE, adminKey.trim()); } catch { /* ignore */ }
      const res = await fetch(`${API_BASE}/api/admin/meters/bulk-register`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Admin-Key": adminKey.trim() },
        body: JSON.stringify({
          meters: pending.map((m) => ({ meter_id: m.meter_id, owner_address: m.owner })),
        }),
      });
      const data = await res.json();
      if (!res.ok && !data.results) throw new Error(data.error ?? "Bulk registration failed");
      const results = (data.results ?? []) as BulkResult[];
      setBulkResults(results);
      const failedIds = new Set(results.filter((r) => !r.ok).map((r) => r.meter_id));
      setPending((current) => current.filter((m) => failedIds.has(m.meter_id)));
      results.filter((r) => r.ok).forEach((r) => onRegistered?.(r.meter_id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Bulk registration failed");
    } finally {
      setBulkBusy(false);
    }
  }

  useEffect(() => {
    if (!scanning || !videoRef.current || !("BarcodeDetector" in window)) return;
    let active = true;
    let stream: MediaStream | undefined;
    const run = async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        setPermissionDenied(false);
        if (!videoRef.current) return;
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
        const Detector = (window as unknown as { BarcodeDetector: new (opts?: { formats: string[] }) => { detect: (video: HTMLVideoElement) => Promise<Array<{ rawValue: string }>> } }).BarcodeDetector;
        const detector = new Detector({ formats: ["qr_code"] });
        while (active) {
          const found = await detector.detect(videoRef.current);
          if (found[0]?.rawValue) {
            if (bulkRef.current) {
              try {
                queueMeter(parsePayload(found[0].rawValue));
              } catch (err) {
                setError(err instanceof Error ? err.message : "Invalid QR payload");
              }
              // Pause briefly so one held-up code is not re-read repeatedly.
              await new Promise((resolve) => setTimeout(resolve, 1500));
              continue;
            }
            setPayload(parsePayload(found[0].rawValue));
            setError("");
            setScanning(false);
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      } catch (err) {
        const denied =
          typeof err === "object" &&
          err !== null &&
          "name" in err &&
          ((err as { name?: string }).name === "NotAllowedError" ||
            (err as { name?: string }).name === "PermissionDeniedError");
        setPermissionDenied(denied);
        setScanning(false);
        setError(
          denied
            ? "Camera access denied. Enter meter ID manually."
            : err instanceof Error
              ? err.message
              : "Unable to access the camera",
        );
      }
    };
    void run();
    return () => {
      active = false;
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [scanning]);

  useEffect(() => {
    bulkRef.current = bulkMode;
  }, [bulkMode]);

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(ADMIN_KEY_STORAGE);
      if (saved) setAdminKey(saved);
    } catch { /* sessionStorage unavailable */ }
  }, []);

  function applyManual() {
    try {
      const parsed = parsePayload(manual);
      if (bulkMode) {
        queueMeter(parsed);
        setManual("");
        return;
      }
      setPayload(parsed);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid QR payload");
    }
  }

  function applyManualMeterId() {
    const meterId = manualMeterId.trim();
    if (!meterId) {
      setError("Enter a meter ID to continue");
      return;
    }
    setError("");
    onRegistered?.(meterId);
  }

  return (
    <section className="mx-auto max-w-xl space-y-5 rounded-2xl border border-white/10 bg-solar-accent p-6">
      <div>
        <h1 className="text-2xl font-bold text-white">Install a meter</h1>
        <p className="mt-1 text-sm text-gray-400">Scan the technician QR code to validate and fill the registration form.</p>
      </div>
      <label className="flex items-center gap-2 text-sm text-gray-300">
        <input type="checkbox" checked={bulkMode} onChange={(event) => setBulkMode(event.target.checked)} />
        Bulk scan mode (scan several meters, then register them together)
      </label>
      <video ref={videoRef} className="aspect-video w-full rounded-xl bg-black object-cover" muted playsInline aria-label="QR scanner camera" />
      <button type="button" onClick={() => { setError(""); setPermissionDenied(false); setScanning(true); }} className="w-full rounded-lg bg-solar-yellow px-4 py-3 font-semibold text-solar-dark">
        {scanning ? "Scanning…" : "Start camera scanner"}
      </button>
      <div className="border-t border-white/10 pt-4">
        <label className="text-sm text-gray-300">Fallback: paste QR JSON</label>
        <textarea value={manual} onChange={(event) => setManual(event.target.value)} rows={4} className="mt-2 w-full rounded-lg border border-white/10 bg-solar-dark p-3 text-xs text-white" placeholder='{"type":"stellar-solar-grid-meter",...}' />
        <button type="button" onClick={applyManual} className="mt-2 rounded-lg border border-white/20 px-4 py-2 text-sm text-white">Validate code</button>
      </div>
      {error && <p role="alert" className="rounded-lg bg-red-500/10 p-3 text-sm text-red-300">{error}</p>}
      {permissionDenied && (
        <div className="space-y-2 rounded-xl border border-red-500/30 bg-red-500/5 p-4">
          <label className="block text-sm text-gray-300">
            Meter ID
            <input
              value={manualMeterId}
              onChange={(event) => setManualMeterId(event.target.value)}
              className="mt-1 w-full rounded border border-white/10 bg-solar-dark p-2 text-white"
              placeholder="Enter meter ID"
            />
          </label>
          <button
            type="button"
            onClick={applyManualMeterId}
            className="rounded-lg border border-white/20 px-4 py-2 text-sm text-white"
          >
            Use meter ID
          </button>
        </div>
      )}
      {bulkMode && (
        <div className="space-y-3 rounded-xl border border-white/10 p-4" aria-label="Pending meters">
          <h2 className="font-semibold text-white">Pending meters ({pending.length})</h2>
          {pending.length > 0 && (
            <table className="w-full text-left text-xs text-gray-300">
              <thead>
                <tr><th className="py-1">Meter ID</th><th>Owner</th><th /></tr>
              </thead>
              <tbody>
                {pending.map((m) => (
                  <tr key={m.meter_id} className="border-t border-white/10">
                    <td className="py-1">{m.meter_id}</td>
                    <td className="font-mono">{m.owner.slice(0, 6)}…{m.owner.slice(-4)}</td>
                    <td>
                      <button type="button" onClick={() => setPending((c) => c.filter((x) => x.meter_id !== m.meter_id))} className="text-red-300">
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <input
            type="password"
            value={adminKey}
            onChange={(event) => setAdminKey(event.target.value)}
            placeholder="Admin key"
            className="w-full rounded border border-white/10 bg-solar-dark p-2 text-white"
          />
          <button
            type="button"
            onClick={() => void registerAll()}
            disabled={pending.length === 0 || bulkBusy}
            className="w-full rounded-lg bg-solar-yellow px-4 py-3 font-semibold text-solar-dark disabled:opacity-50"
          >
            {bulkBusy ? "Registering…" : `Register All (${pending.length})`}
          </button>
          {bulkResults.length > 0 && (
            <ul className="space-y-1 text-xs">
              {bulkResults.map((r) => (
                <li key={r.meter_id} className={r.ok ? "text-green-300" : "text-red-300"}>
                  {r.meter_id}: {r.ok ? "registered" : r.error ?? "failed"}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {payload && (
        <form className="space-y-3 rounded-xl border border-green-500/30 bg-green-500/5 p-4" onSubmit={(event) => event.preventDefault()}>
          <h2 className="font-semibold text-green-300">Registration details validated</h2>
          <label className="block text-sm text-gray-300">Meter ID<input readOnly value={payload.meter_id} className="mt-1 w-full rounded border border-white/10 bg-solar-dark p-2 text-white" /></label>
          <label className="block text-sm text-gray-300">Owner<input readOnly value={payload.owner} className="mt-1 w-full rounded border border-white/10 bg-solar-dark p-2 font-mono text-xs text-white" /></label>
          <p className="text-xs text-gray-400">The validated values are ready for the authenticated registration transaction.</p>
        </form>
      )}
    </section>
  );
}
