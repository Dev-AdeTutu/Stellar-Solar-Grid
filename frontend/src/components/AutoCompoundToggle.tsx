"use client";

/**
 * #1389 — auto-compound toggle for a staking position, with a projected APY
 * comparison (compound vs simple interest).
 */
import { useCallback, useEffect, useState } from "react";
import { env } from "@/lib/env";
import { getSmartHomeSession } from "@/lib/smartHomeClient";
import { useWalletStore } from "@/store/walletStore";
import { useToast } from "@/components/ToastProvider";

type Position = { id: number; address: string; auto_compound: boolean };
type Projection = { simple: number; compound: number } | null;

export default function AutoCompoundToggle({ address }: { address: string }) {
  const signTransaction = useWalletStore((state) => state.signTransaction);
  const { showToast } = useToast();
  const [position, setPosition] = useState<Position | null>(null);
  const [projection, setProjection] = useState<Projection>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(`${env.NEXT_PUBLIC_BACKEND_URL}/api/staking/${address}/positions`);
    if (!res.ok) return;
    const body = (await res.json()) as { positions: Position[]; apyProjection: Projection };
    setPosition(body.positions[0] ?? null);
    setProjection(body.apyProjection);
  }, [address]);

  useEffect(() => {
    load().catch(() => undefined);
  }, [load]);

  const toggle = async () => {
    if (!position) return;
    const next = !position.auto_compound;
    setSaving(true);
    try {
      const token = await getSmartHomeSession(address, signTransaction);
      const res = await fetch(
        `${env.NEXT_PUBLIC_BACKEND_URL}/api/staking/${address}/positions/${position.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ auto_compound: next }),
        },
      );
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`);
      setPosition(await res.json());
      showToast({ title: next ? "Auto-compound enabled" : "Auto-compound disabled" });
    } catch (e) {
      showToast({ title: "Could not update auto-compound", description: (e as Error).message, variant: "error" });
    } finally {
      setSaving(false);
    }
  };

  if (!position) return null;
  const gain = projection ? projection.compound - projection.simple : null;

  return (
    <section aria-label="Auto-compound" className="rounded-lg border border-white/10 p-4 mb-6 flex flex-col gap-3">
      <div className="flex items-center justify-between gap-4">
        <div>
          <div className="font-medium">Auto-compound rewards</div>
          <p className="text-xs opacity-70">
            Rewards are reinvested into your stake each epoch instead of becoming claimable.
          </p>
        </div>
        <button
          role="switch"
          aria-checked={position.auto_compound}
          disabled={saving}
          onClick={toggle}
          className={`relative h-6 w-11 rounded-full transition disabled:opacity-40 ${
            position.auto_compound ? "bg-yellow-500" : "bg-white/20"
          }`}
        >
          <span
            className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${
              position.auto_compound ? "left-[22px]" : "left-0.5"
            }`}
          />
        </button>
      </div>
      {projection && (
        <div className="grid grid-cols-2 gap-4 text-sm">
          <div>
            <div className="text-xs uppercase opacity-60">Simple (claim manually)</div>
            <div className="tabular-nums">{projection.simple.toFixed(2)}% APR</div>
          </div>
          <div>
            <div className="text-xs uppercase opacity-60">Auto-compound</div>
            <div className="tabular-nums">
              {projection.compound.toFixed(2)}% APY
              {gain !== null && gain > 0 && <span className="text-green-400"> (+{gain.toFixed(2)}%)</span>}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
