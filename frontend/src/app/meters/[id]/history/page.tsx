"use client";

/**
 * Payment history for a meter with Stellar explorer links (#1411).
 */
import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import Navbar from "@/components/Navbar";
import { env } from "@/lib/env";

const API = env.NEXT_PUBLIC_BACKEND_URL;
const STROOPS_PER_XLM = 10_000_000;
const PAGE_SIZE = 20;

const EXPLORER_BASE = env.NEXT_PUBLIC_NETWORK_PASSPHRASE.includes("Test")
  ? "https://stellar.expert/explorer/testnet/tx"
  : "https://stellar.expert/explorer/public/tx";

type Payment = {
  payment_id: string;
  amount_stroops: string;
  plan: string;
  tx_hash: string;
  paid_at: string;
};

const PLAN_BADGE: Record<string, string> = {
  Daily: "bg-blue-900/40 text-blue-300",
  Weekly: "bg-purple-900/40 text-purple-300",
  UsageBased: "bg-green-900/40 text-green-300",
};

function formatXlm(stroops: string): string {
  const xlm = Number(stroops) / STROOPS_PER_XLM;
  return `${xlm.toLocaleString(undefined, { maximumFractionDigits: 7 })} XLM`;
}

export default function PaymentHistoryPage() {
  const { id } = useParams<{ id: string }>();
  const [payments, setPayments] = useState<Payment[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const loadPage = useCallback(
    async (after: string | null) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ limit: String(PAGE_SIZE), ...(after ? { cursor: after } : {}) });
        const res = await fetch(`${API}/api/meters/${encodeURIComponent(id)}/payments?${params}`);
        if (!res.ok) throw new Error(`Request failed (${res.status})`);
        const data: { payments: Payment[]; next_cursor: string | null } = await res.json();
        setPayments((prev) => (after ? [...prev, ...data.payments] : data.payments));
        setCursor(data.next_cursor);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setLoading(false);
        setLoaded(true);
      }
    },
    [id],
  );

  useEffect(() => {
    if (id) loadPage(null);
  }, [id, loadPage]);

  return (
    <>
      <Navbar />
      <main className="max-w-4xl mx-auto px-4 py-8">
        <div className="flex items-center justify-between mb-6">
          <h1 className="text-2xl font-bold">Payment History</h1>
          <Link href="/dashboard/user" className="text-sm opacity-70 hover:opacity-100">
            ← Back to dashboard
          </Link>
        </div>
        <p className="text-sm opacity-60 mb-4 font-mono">Meter {id}</p>

        {error && <p className="text-red-400 text-sm mb-4">{error}</p>}

        {loaded && payments.length === 0 && !error ? (
          <p className="opacity-60">No payments recorded for this meter yet.</p>
        ) : (
          <div className="rounded-xl border border-white/10 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-white/5 text-xs uppercase opacity-60">
                <tr>
                  <th className="px-4 py-2 text-left">Date</th>
                  <th className="px-4 py-2 text-right">Amount</th>
                  <th className="px-4 py-2 text-left">Plan</th>
                  <th className="px-4 py-2 text-left">Receipt</th>
                </tr>
              </thead>
              <tbody>
                {payments.map((p) => (
                  <tr key={p.payment_id} className="border-t border-white/5">
                    <td className="px-4 py-2">{new Date(p.paid_at).toLocaleString()}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{formatXlm(p.amount_stroops)}</td>
                    <td className="px-4 py-2">
                      <span className={`text-xs px-2 py-0.5 rounded-full ${PLAN_BADGE[p.plan] ?? "bg-white/10"}`}>
                        {p.plan}
                      </span>
                    </td>
                    <td className="px-4 py-2">
                      {p.tx_hash ? (
                        <a
                          href={`${EXPLORER_BASE}/${encodeURIComponent(p.tx_hash)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-yellow-400 hover:underline"
                        >
                          View on Explorer ↗
                        </a>
                      ) : (
                        <span className="opacity-40">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {cursor && (
          <button
            onClick={() => loadPage(cursor)}
            disabled={loading}
            className="mt-4 rounded-lg border border-white/10 px-4 py-2 text-sm hover:bg-white/5 disabled:opacity-40"
          >
            {loading ? "Loading…" : "Load more"}
          </button>
        )}
      </main>
    </>
  );
}
