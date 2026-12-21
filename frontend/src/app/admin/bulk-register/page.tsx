"use client";

import { useState } from "react";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:3001";

type PreviewRow = { row: number; meter_id: string; owner_address: string; location_lat?: number; location_lng?: number };
type InvalidRow = { row: number; meter_id: string | null; errors: string[] };
type ResultRow = { row: number; meter_id: string; ok: boolean; error?: string };

/** Admin bulk meter registration: pick CSV → preview → confirm → status (#1306). */
export default function BulkRegisterPage() {
  const [adminKey, setAdminKey] = useState("");
  const [csv, setCsv] = useState("");
  const [fileName, setFileName] = useState("");
  const [valid, setValid] = useState<PreviewRow[]>([]);
  const [invalid, setInvalid] = useState<InvalidRow[]>([]);
  const [results, setResults] = useState<ResultRow[]>([]);
  const [previewed, setPreviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  async function post(dryRun: boolean) {
    const res = await fetch(`${API_BASE}/api/admin/meters/bulk-register${dryRun ? "?dry_run=true" : ""}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Admin-Key": adminKey.trim() },
      body: JSON.stringify({ csv }),
    });
    const data = await res.json();
    if (!res.ok && !data.results) throw new Error(data.error ?? "Request failed");
    return data;
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    setFileName(file.name);
    setCsv(await file.text());
    setPreviewed(false);
    setResults([]);
    setProgress(null);
    setError("");
  }

  async function preview() {
    setBusy(true);
    setError("");
    try {
      const data = await post(true);
      setValid(data.valid ?? []);
      setInvalid(data.invalid ?? []);
      setPreviewed(true);
      setResults([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Preview failed");
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    setBusy(true);
    setError("");
    setResults([]);
    setProgress({ done: 0, total: valid.length });
    try {
      const data = await post(false);
      setResults(data.results ?? []);
      setProgress({ done: valid.length, total: valid.length });
      setPreviewed(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Registration failed");
      setProgress(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-3xl space-y-5 p-6">
      <h1 className="text-2xl font-bold text-white">Bulk meter registration</h1>
      <p className="text-sm text-gray-400">
        Upload a CSV with the columns <code>meter_id, owner_address, location_lat, location_lng</code>.
      </p>
      <input
        type="password"
        value={adminKey}
        onChange={(event) => setAdminKey(event.target.value)}
        placeholder="Admin key"
        className="w-full rounded border border-white/10 bg-solar-dark p-2 text-white"
      />
      <input type="file" accept=".csv,text/csv" onChange={(event) => void onFile(event.target.files?.[0])} className="text-sm text-gray-300" />
      <button
        type="button"
        onClick={() => void preview()}
        disabled={!csv || !adminKey.trim() || busy}
        className="rounded-lg bg-solar-yellow px-4 py-2 font-semibold text-solar-dark disabled:opacity-50"
      >
        {busy && !previewed ? "Working…" : `Preview${fileName ? ` ${fileName}` : ""}`}
      </button>
      {error && <p role="alert" className="rounded-lg bg-red-500/10 p-3 text-sm text-red-300">{error}</p>}

      {previewed && (
        <section className="space-y-3">
          <h2 className="font-semibold text-white">{valid.length} valid · {invalid.length} with errors</h2>
          {invalid.length > 0 && (
            <ul className="space-y-1 text-xs text-red-300">
              {invalid.map((r) => (
                <li key={r.row}>Row {r.row}{r.meter_id ? ` (${r.meter_id})` : ""}: {r.errors.join("; ")}</li>
              ))}
            </ul>
          )}
          {valid.length > 0 && (
            <table className="w-full text-left text-xs text-gray-300">
              <thead><tr><th>Row</th><th>Meter</th><th>Owner</th><th>Lat</th><th>Lng</th></tr></thead>
              <tbody>
                {valid.map((r) => (
                  <tr key={r.row} className="border-t border-white/10">
                    <td>{r.row}</td><td>{r.meter_id}</td>
                    <td className="font-mono">{r.owner_address.slice(0, 6)}…{r.owner_address.slice(-4)}</td>
                    <td>{r.location_lat ?? "—"}</td><td>{r.location_lng ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <button
            type="button"
            onClick={() => void confirm()}
            disabled={valid.length === 0 || busy}
            className="rounded-lg bg-solar-yellow px-4 py-2 font-semibold text-solar-dark disabled:opacity-50"
          >
            {busy ? "Registering…" : `Confirm and register ${valid.length} meters`}
          </button>
        </section>
      )}

      {progress && (
        <section className="space-y-2">
          <div className="flex items-center justify-between text-xs text-gray-300">
            <span>Registering meters…</span>
            <span>{progress.done} / {progress.total}</span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded bg-white/10">
            <div
              className="h-full bg-solar-yellow transition-all"
              style={{ width: `${progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%` }}
            />
          </div>
        </section>
      )}

      {results.length > 0 && (
        <section>
          <h2 className="font-semibold text-white">Registration status</h2>
          <ul className="mt-2 space-y-1 text-xs">
            {results.map((r) => (
              <li key={`${r.row}-${r.meter_id}`} className={r.ok ? "text-green-300" : "text-red-300"}>
                Row {r.row} {r.meter_id}: {r.ok ? "registered" : r.error ?? "failed"}
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
