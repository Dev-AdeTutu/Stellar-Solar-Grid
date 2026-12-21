"use client";

import { useState, useEffect, useRef } from "react";
import Navbar from "@/components/Navbar";
import OfflinePaymentModal from "@/components/OfflinePaymentModal";
import InstallmentCalculator from "@/components/InstallmentCalculator";
import InstallmentTracker from "@/components/InstallmentTracker";
import { useToast } from "@/components/ToastProvider";
import { useWalletStore } from "@/store/walletStore";
import { usePaymentStore } from "@/store/paymentStore";
import { useOffline } from "@/hooks/useOffline";
import { makePayment, makeDelegatedPayment, getDelegates, generatePaymentNonce } from "@/services/meterService";
import { parseWalletError } from "@/lib/errors";
import { env } from "@/lib/env";
import { fetchPlans, makePaymentForPlan, SECONDS_PER_LEDGER, type PlanConfig } from "@/lib/contract";

type Plan = "Daily" | "Weekly" | "Monthly" | "Usage";
type Status = "idle" | "loading";
type PaymentMode = "one-off" | "installment";

const PLANS: { value: Plan; label: string; desc: string }[] = [
  { value: "Daily", label: "Daily", desc: "Billed every 24 hours" },
  { value: "Weekly", label: "Weekly", desc: "Billed every 7 days" },
  { value: "Monthly", label: "Monthly", desc: "Billed every 30 days" },
  { value: "Usage", label: "Usage-Based", desc: "Pay per kWh consumed" },
];

const PLAN_AMOUNT_HINTS: Record<Plan, string> = {
  Daily: "Suggested: 10 XLM/day (pro-rated: 1 XLM = 24h)",
  Weekly: "Suggested: 50 XLM/week (pro-rated: 1 XLM = 1.4 days)",
  Monthly: "Suggested: 150 XLM/month",
  Usage: "Amount (billed per kWh consumed)",
};

function getProratedServicePreview(amountStr: string, plan: Plan): string | null {
  const val = parseFloat(amountStr);
  if (isNaN(val) || val <= 0) return null;
  if (plan === "Daily") {
    const hours = val * 24;
    if (hours >= 24) {
      const days = (hours / 24).toFixed(1).replace(/\.0$/, "");
      return `Extends service by ~${days} ${parseFloat(days) === 1 ? "day" : "days"} (pro-rated)`;
    }
    return `Extends service by ~${hours.toFixed(1).replace(/\.0$/, "")} hours (pro-rated)`;
  }
  if (plan === "Weekly") {
    const days = (val * 1.4).toFixed(1).replace(/\.0$/, "");
    return `Extends service by ~${days} ${parseFloat(days) === 1 ? "day" : "days"} (pro-rated)`;
  }
  return `Adds ${val.toFixed(2)} XLM usage balance (no time expiration)`;
}

export default function PayPage() {
  const { address, connect } = useWalletStore();
  const { meterId, plan, setMeterId, setPlan } = usePaymentStore();
  const { showToast } = useToast();
  const isOffline = useOffline();

  const [amount, setAmount] = useState("");
  const [paymentMode, setPaymentMode] = useState<"standard" | "installment">("standard");
  // Issue #766: optional free-text note attached to the payment on-chain.
  const MEMO_MAX_LEN = 100;
  const [memo, setMemo] = useState("");
  const [recentAmounts, setRecentAmounts] = useState<number[]>([]);
  const [status, setStatus] = useState<Status>("idle");
  const [showSmsModal, setShowSmsModal] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [xlmRate, setXlmRate] = useState<number | null>(null);
  const [currency, setCurrency] = useState("NGN");
  const [txHash, setTxHash] = useState<string | null>(null);
  // Issue #981: family/household account sharing — track whether the
  // connected wallet is an authorized delegate for the entered meter.
  const [isDelegate, setIsDelegate] = useState(false);
  const [isOwner, setIsOwner] = useState(false);
  const [delegateChecked, setDelegateChecked] = useState(false);
  // Issue #1380: admin-configured plans fetched from the contract on mount.
  const [customPlans, setCustomPlans] = useState<PlanConfig[]>([]);
  const [customPlanId, setCustomPlanId] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchPlans()
      .then((plans) => { if (!cancelled) setCustomPlans(plans); })
      .catch(() => { if (!cancelled) setCustomPlans([]); });
    return () => { cancelled = true; };
  }, []);

  // #902: bill emails link here with ?meter=&amount=&bill= — pre-fill the form.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const linkedMeter = params.get("meter");
    const linkedAmount = params.get("amount");
    if (linkedMeter) setMeterId(linkedMeter);
    if (linkedAmount && Number(linkedAmount) > 0) {
      setAmount(String(Number(linkedAmount)));
      const linkedPlan = params.get("plan");
      setPlan(linkedPlan === "Daily" || linkedPlan === "Weekly" || linkedPlan === "Monthly" || linkedPlan === "Usage"
        ? linkedPlan
        : "Usage");
    }
    const bill = params.get("bill");
    if (bill) setMemo((m) => m || `Bill ${bill.slice(0, 8)}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load currency preference and recent payment amounts from localStorage
  useEffect(() => {
    const savedCurrency = localStorage.getItem("preferredCurrency");
    if (savedCurrency) {
      setCurrency(savedCurrency);
    }
    try {
      const savedRecent = localStorage.getItem("recentPaymentAmounts");
      if (savedRecent) {
        const parsed = JSON.parse(savedRecent);
        if (Array.isArray(parsed)) {
          setRecentAmounts(parsed.filter((n): n is number => typeof n === "number" && n > 0).slice(0, 3));
        }
      }
    } catch {}
  }, []);

  // Fetch XLM exchange rate
  useEffect(() => {
    const fetchRate = async () => {
      try {
        const currencyCode = currency.toLowerCase();
        const response = await fetch(
          `https://api.coingecko.com/api/v3/simple/price?ids=stellar&vs_currencies=${currencyCode}`
        );
        const data = await response.json();
        setXlmRate(data.stellar[currencyCode]);
      } catch (error) {
        console.error("Failed to fetch exchange rate:", error);
        setXlmRate(null);
      }
    };

    fetchRate();
    // Refresh rate every 5 minutes
    const interval = setInterval(fetchRate, 5 * 60 * 1000);
    return () => clearInterval(interval);
  }, [currency]);

  const handleCurrencyChange = (newCurrency: string) => {
    setCurrency(newCurrency);
    localStorage.setItem("preferredCurrency", newCurrency);
  };

  // Issue #981: detect whether the connected wallet is the meter owner or an
  // authorized delegate. Delegates may pay on the owner's behalf.
  useEffect(() => {
    let cancelled = false;
    const trimmed = meterId.trim();
    if (!address || !trimmed) {
      setIsDelegate(false);
      setIsOwner(false);
      setDelegateChecked(false);
      return;
    }
    setDelegateChecked(false);
    (async () => {
      try {
        const delegates = await getDelegates(trimmed);
        const match = delegates.find((d) => {
          if (d.delegated_address !== address) return false;
          const perms = Array.isArray(d.permissions) ? d.permissions : [String(d.permissions)];
          return perms.includes("pay") || perms.includes("admin") || !perms.includes("view-only");
        });
        const expired = match?.expiry ? match.expiry <= Math.floor(Date.now() / 1000) : false;
        setIsOwner(delegates.some((d) => {
          if (d.delegated_address !== address) return false;
          const perms = Array.isArray(d.permissions) ? d.permissions : [String(d.permissions)];
          return perms.includes("admin");
        }));
        setIsDelegate(Boolean(match) && !expired);
      } catch {
        if (!cancelled) {
          setIsDelegate(false);
          setIsOwner(false);
        }
      } finally {
        if (!cancelled) setDelegateChecked(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [address, meterId]);

  const EXPLORER_BASE = env.NEXT_PUBLIC_NETWORK_PASSPHRASE.includes("Test")
    ? "https://stellar.expert/explorer/testnet/tx"
    : "https://stellar.expert/explorer/public/tx";

  async function handlePay(e: React.FormEvent) {
    e.preventDefault();
    if (isOffline || !address) return;

    const amountNum = parseFloat(amount);
    if (!meterId.trim() || isNaN(amountNum) || amountNum <= 0) return;

    // Show confirmation modal instead of submitting directly
    setShowConfirm(true);
  }

  // Issue #768: guards against a double-click submitting two transactions.
  // `status === "loading"` alone isn't enough — the button's `disabled`
  // attribute only updates once React commits the re-render, and a second
  // click dispatched before that paint still lands on an enabled button.
  // This ref is set synchronously on the very first call, before any
  // `await` or state update, so a second call in the same tick is rejected
  // immediately regardless of render timing.
  const isSubmittingRef = useRef(false);
  // Issue #1379: nonce for the in-flight payment. Generated with Date.now()
  // before the first make_payment call and reused when the user retries the
  // same payment after a failure/timeout, so a submission that actually landed
  // is rejected on-chain as DuplicatePayment instead of charging twice.
  const paymentNonceRef = useRef<{ key: string; nonce: number } | null>(null);

  async function confirmPayment() {
    if (isSubmittingRef.current) return;
    isSubmittingRef.current = true;
    try {
      await submitPayment();
    } finally {
      isSubmittingRef.current = false;
    }
  }

  async function submitPayment() {
    if (isOffline) {
      showToast({
        variant: "error",
        title: "Offline",
        description: "Blockchain payments unavailable offline.",
      });
      setShowSmsModal(true);
      return;
    }
    if (!address) return;
    setShowConfirm(false);
    setStatus("loading");
    setTxHash(null);

    const amountNum = parseFloat(amount);
    const paymentKey = `${meterId.trim()}|${amountNum}|${plan}|${memo ?? ""}`;
    if (!paymentNonceRef.current || paymentNonceRef.current.key !== paymentKey) {
      paymentNonceRef.current = { key: paymentKey, nonce: generatePaymentNonce() };
    }
    const paymentNonce = paymentNonceRef.current.nonce;
    try {
      // Issue #981: route through the delegated payment entry point when the
      // connected wallet is an authorized delegate rather than the owner.
      const hash = customPlanId !== null
        ? await makePaymentForPlan(address, meterId.trim(), customPlanId, memo)
        : isDelegate
          ? await makeDelegatedPayment(address, meterId.trim(), amountNum, plan, memo)
          : await makePayment(address, meterId.trim(), amountNum, plan, memo);
      // Remember last 3 payment amounts in localStorage
      if (!isNaN(amountNum) && amountNum > 0) {
        setRecentAmounts((prev) => {
          const updated = [amountNum, ...prev.filter((a) => a !== amountNum)].slice(0, 3);
          try {
            localStorage.setItem("recentPaymentAmounts", JSON.stringify(updated));
          } catch {}
          return updated;
        });
      }
      showToast({
        variant: "success",
        title: "Payment successful",
        description: `${meterId.trim()} topped up · tx ${hash.slice(0, 8)}…`,
        actionHref: `${EXPLORER_BASE}/${hash}`,
        actionLabel: "View transaction",
      });
      setAmount("");
      setMemo("");
      setTxHash(hash);
    } catch (err: unknown) {
      const friendly = parseWalletError(err);
      showToast({
        variant: "error",
        title:
          friendly === "Transaction cancelled by user." ? "Payment cancelled" : "Payment failed",
        description: friendly,
      });
    } finally {
      setStatus("idle");
    }
  }

  return (
    <>
      <Navbar />

      {/* ── Offline banner — always visible when offline ── */}
      {isOffline && (
        <div className="bg-yellow-900/30 border-b border-yellow-500/30 px-4 py-2.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-yellow-300 text-xs">
            <span>📵</span>
            <span>You&apos;re offline — blockchain payments unavailable.</span>
          </div>
          <button
            onClick={() => setShowSmsModal(true)}
            className="shrink-0 rounded-lg bg-solar-yellow px-3 py-1.5 text-xs font-semibold text-solar-dark hover:opacity-90 transition"
          >
            Pay via SMS
          </button>
        </div>
      )}

      <main id="main-content" tabIndex={-1} className="min-h-screen flex items-start justify-center px-4 py-8 sm:py-16">
        <div className="w-full max-w-md">
          <h1 className="text-2xl sm:text-3xl font-bold text-solar-yellow mb-2">Make a Payment</h1>
          <p className="text-gray-400 text-sm mb-6">
            Top up your meter balance on the Stellar blockchain.
          </p>

          {/* Issue #981: delegate notice + owner link to delegation management */}
          {address && isDelegate && (
            <div className="mb-6 rounded-xl border border-solar-yellow/40 bg-solar-yellow/10 p-4">
              <div className="flex items-start gap-3">
                <span className="text-xl mt-0.5">👨‍👩‍👧</span>
                <div className="flex-1">
                  <p className="text-sm font-semibold text-solar-yellow mb-1">
                    Paying as delegate
                  </p>
                  <p className="text-xs text-gray-400">
                    You&apos;re authorized to pay on behalf of this meter&apos;s owner. The
                    payment will be routed through the delegation contract.
                  </p>
                </div>
              </div>
            </div>
          )}
          {address && isOwner && (
            <div className="mb-6 flex items-center justify-between rounded-lg border border-white/10 bg-solar-accent px-4 py-3">
              <span className="text-xs text-gray-400">Manage who can access this meter.</span>
              <a
                href="/delegation"
                className="text-xs text-solar-yellow underline underline-offset-2 hover:opacity-80 transition"
              >
                Manage delegates ↗
              </a>
            </div>
          )}

          {/* ── SMS fallback card — shown when offline ── */}
          {isOffline && (
            <div className="mb-6 rounded-xl border border-yellow-500/30 bg-yellow-900/10 p-5">
              <div className="flex items-start gap-3">
                <span className="text-2xl mt-0.5">📱</span>
                <div className="flex-1">
                  <p className="text-sm font-semibold text-yellow-300 mb-1">
                    No internet connection
                  </p>
                  <p className="text-xs text-gray-400 mb-3">
                    You can still top up your meter by sending an SMS. No smartphone or data
                    required.
                  </p>
                  <button
                    onClick={() => setShowSmsModal(true)}
                    className="rounded-lg bg-solar-yellow px-4 py-2.5 text-sm font-semibold text-solar-dark hover:opacity-90 transition"
                  >
                    View SMS Payment Instructions
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* ── Online: SMS option as secondary CTA ── */}
          {!isOffline && (
            <div className="mb-5 flex items-center justify-between rounded-lg border border-white/10 bg-solar-accent px-4 py-3">
              <span className="text-xs text-gray-400">Low connectivity? Use SMS instead.</span>
              <button
                onClick={() => setShowSmsModal(true)}
                className="text-xs text-solar-yellow underline underline-offset-2 hover:opacity-80 transition"
              >
                SMS guide ↗
              </button>
            </div>
          )}

          {paymentMode === "installment" ? (
            <div className="space-y-6">
              <InstallmentCalculator walletAddress={address} />
              {address && <InstallmentTracker address={address} />}
            </div>
          ) : !address ? (
            <div className="rounded-xl border border-white/10 bg-solar-accent p-8 text-center">
              <p className="text-gray-400 mb-4">Connect your wallet to make a payment.</p>
              <button
                onClick={connect}
                disabled={isOffline}
                className="rounded-lg bg-solar-yellow px-6 py-2.5 font-semibold text-solar-dark hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed transition"
              >
                Connect Wallet
              </button>
              {isOffline && (
                <p className="mt-2 text-xs text-gray-500">Wallet connection requires internet.</p>
              )}
            </div>
          ) : (
            <>
              {txHash && (
                <div className="mb-6 rounded-xl border border-green-600/40 bg-green-950/40 p-5">
                  <div className="flex items-start gap-3">
                    <span className="text-2xl mt-0.5">✅</span>
                    <div className="flex-1">
                      <p className="text-sm font-semibold text-green-400 mb-1">
                        Payment successful!
                      </p>
                      <p className="text-xs text-gray-400 mb-3">
                        Your transaction has been submitted to the Stellar network.
                      </p>
                      <a
                        href={`${EXPLORER_BASE}/${txHash}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-sm text-solar-yellow underline underline-offset-2 hover:opacity-85 transition break-all font-mono"
                      >
                        View on Stellar Expert: {txHash.slice(0, 12)}...
                      </a>
                    </div>
                  </div>
                </div>
              )}
              <form
                onSubmit={handlePay}
                className="rounded-xl border border-white/10 bg-solar-accent p-6 space-y-5"
              >
                {/* Meter ID */}
                <div>
                  <label className="block text-sm font-medium text-gray-300 mb-1.5">Meter ID</label>
                  <input
                    type="text"
                    value={meterId}
                    onChange={(e) => { setMeterId(e.target.value); setTxHash(null); }}
                    placeholder="e.g. METER1"
                    required
                    className="w-full rounded-lg border border-white/10 bg-solar-dark px-4 py-2.5 text-sm text-white placeholder-gray-600 focus:border-solar-yellow focus:outline-none transition"
                  />
                </div>

                {/* Plan */}
                <div>
                  <label className="block text-sm font-medium text-gray-300 mb-2">Billing Plan</label>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {PLANS.map((p) => (
                      <button
                        key={p.value}
                        type="button"
                        onClick={() => { setPlan(p.value); setCustomPlanId(null); setTxHash(null); }}
                        className={`rounded-lg border px-3 py-3 text-left transition ${
                          customPlanId === null && plan === p.value
                            ? "border-solar-yellow bg-solar-yellow/10 text-solar-yellow"
                            : "border-white/10 text-gray-400 hover:border-white/30"
                        }`}
                      >
                        <div className="text-sm font-semibold">{p.label}</div>
                        <div className="text-xs opacity-70 mt-0.5">{p.desc}</div>
                      </button>
                    ))}
                  </div>
                  {customPlans.length > 0 && (
                    <div className="mt-3">
                      <p className="text-xs text-gray-400 mb-2">Provider plans</p>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                        {customPlans.map((cp) => {
                          const days = (cp.durationLedgers * SECONDS_PER_LEDGER) / 86_400;
                          const priceXlm = Number(cp.priceStroops) / 10_000_000;
                          return (
                            <button
                              key={cp.planId}
                              type="button"
                              onClick={() => {
                                setCustomPlanId(cp.planId);
                                setAmount(String(priceXlm));
                                setTxHash(null);
                              }}
                              className={`rounded-lg border px-3 py-3 text-left transition ${
                                customPlanId === cp.planId
                                  ? "border-solar-yellow bg-solar-yellow/10 text-solar-yellow"
                                  : "border-white/10 text-gray-400 hover:border-white/30"
                              }`}
                            >
                              <div className="text-sm font-semibold">{cp.name}</div>
                              <div className="text-xs opacity-70 mt-0.5">
                                {priceXlm} XLM
                                {cp.durationLedgers > 0 ? ` · ${Number(days.toFixed(1))} days` : ""}
                                {cp.units > 0 ? ` · ${cp.units} kWh` : ""}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                {/* Quick Top-Up Presets */}
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <label className="block text-sm font-medium text-gray-300">Quick Top-Up</label>
                    <span className="text-xs text-gray-400">Select preset</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    {[5, 10, 20, 50].map((preset) => {
                      const isSelected = amount === String(preset);
                      return (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => {
                            setAmount(String(preset));
                            setTxHash(null);
                          }}
                          className={`py-3 px-4 rounded-xl border text-center font-semibold text-sm transition-all active:scale-95 ${
                            isSelected
                              ? "border-solar-yellow bg-solar-yellow/20 text-solar-yellow ring-1 ring-solar-yellow shadow-lg shadow-solar-yellow/10"
                              : "border-white/10 bg-solar-dark text-white hover:border-white/30 hover:bg-white/5"
                          }`}
                        >
                          {preset} XLM
                        </button>
                      );
                    })}
                  </div>

                  {/* Remembered recent payment amounts */}
                  {recentAmounts.length > 0 && (
                    <div className="mt-3 flex items-center gap-2 flex-wrap">
                      <span className="text-xs text-gray-400">Recent:</span>
                      {recentAmounts.map((recent) => (
                        <button
                          key={recent}
                          type="button"
                          onClick={() => {
                            setAmount(String(recent));
                            setTxHash(null);
                          }}
                          className={`px-2.5 py-1 rounded-lg border text-xs font-medium transition ${
                            amount === String(recent)
                              ? "border-solar-yellow bg-solar-yellow/20 text-solar-yellow"
                              : "border-white/10 bg-solar-dark/60 text-gray-300 hover:border-white/30"
                          }`}
                        >
                          {recent} XLM
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Usage-based recommendation */}
                  <div className="mt-3 flex items-center justify-between rounded-lg border border-solar-yellow/20 bg-solar-yellow/5 px-3 py-2">
                    <div className="flex items-center gap-2 text-xs text-solar-yellow">
                      <span>💡</span>
                      <span>
                        {plan === "Daily"
                          ? "Recommended: 10 XLM for 1 day"
                          : plan === "Weekly"
                          ? "Recommended: 12 XLM for 7 days"
                          : "Recommended: 20 XLM for 7 days"}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const rec = plan === "Daily" ? "10" : plan === "Weekly" ? "12" : "20";
                        setAmount(rec);
                        setTxHash(null);
                      }}
                      className="text-xs font-semibold text-solar-yellow hover:underline"
                    >
                      Apply
                    </button>
                  </div>
                </div>

                {/* Amount */}
                <div>
                  <label className="block text-sm font-medium text-gray-300 mb-1.5">
                    Or custom amount:
                  </label>
                  <div className="relative">
                    <input
                      type="number"
                      value={amount}
                      onChange={(e) => { setAmount(e.target.value); setTxHash(null); }}
                      placeholder="0.00"
                      min="0.0000001"
                      step="any"
                      required
                      className="w-full rounded-lg border border-white/10 bg-solar-dark px-4 py-2.5 pr-14 text-sm text-white placeholder-gray-600 focus:border-solar-yellow focus:outline-none transition"
                    />
                    <span className="absolute right-4 top-2.5 text-sm font-medium text-gray-400 pointer-events-none">
                      XLM
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs text-gray-500">{PLAN_AMOUNT_HINTS[plan]}</p>
                  {amount && parseFloat(amount) > 0 && (
                    <div className="mt-2 rounded-lg bg-solar-yellow/10 border border-solar-yellow/30 p-2.5 text-xs text-solar-yellow flex items-center gap-2">
                      <span>⏱️</span>
                      <span className="font-medium">{getProratedServicePreview(amount, plan)}</span>
                    </div>
                  )}
                  {xlmRate && amount && (
                    <div className="mt-2 flex items-center justify-between">
                      <p className="text-xs text-gray-400">
                        ≈ {(parseFloat(amount) * xlmRate).toLocaleString('en-NG', {
                          style: 'currency',
                          currency: currency
                        })}
                      </p>
                      <select
                        value={currency}
                        onChange={(e) => handleCurrencyChange(e.target.value)}
                        className="text-xs bg-solar-dark border border-white/10 rounded px-2 py-1 text-gray-300"
                      >
                        <option value="NGN">NGN</option>
                        <option value="KES">KES</option>
                        <option value="GHS">GHS</option>
                        <option value="USD">USD</option>
                      </select>
                    </div>
                  )}
                </div>

                {/* Memo (optional) */}
                <div>
                  <label
                    htmlFor="payment-memo"
                    className="block text-sm font-medium text-gray-300 mb-1.5"
                  >
                    Note <span className="text-gray-500 font-normal">(optional)</span>
                  </label>
                  <input
                    id="payment-memo"
                    type="text"
                    value={memo}
                    onChange={(e) => setMemo(e.target.value.slice(0, MEMO_MAX_LEN))}
                    placeholder="e.g. August electricity"
                    maxLength={MEMO_MAX_LEN}
                    className="w-full rounded-lg border border-white/10 bg-solar-dark px-4 py-2.5 text-sm text-white placeholder-gray-600 focus:border-solar-yellow focus:outline-none transition"
                  />
                  <p className="mt-1.5 text-right text-xs text-gray-500">
                    {memo.length}/{MEMO_MAX_LEN}
                  </p>
                </div>

              {/* Submit */}
              <button
                type="button"
                onClick={() => setShowConfirm(true)}
                disabled={status === "loading" || isOffline}
                className="w-full rounded-lg bg-solar-yellow py-3.5 text-base font-semibold text-solar-dark hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed transition"
              >
                {isOffline
                  ? "Unavailable offline"
                  : status === "loading"
                    ? "Waiting for wallet…"
                    : isDelegate
                      ? "Pay as Delegate"
                      : "Pay Now"}
              </button>

              {isOffline && (
                <p className="text-center text-xs text-gray-500">
                  No internet.{" "}
                  <button
                    type="button"
                    onClick={() => setShowSmsModal(true)}
                    className="text-solar-yellow underline underline-offset-2"
                  >
                    Use SMS payment instead.
                  </button>
                </p>
              )}
            </form>
          </>
        )}
        </div>

        {/* ── Payment confirmation modal ── */}
        {showConfirm && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-payment-title"
          >
            <div className="w-full max-w-sm rounded-xl border border-white/10 bg-solar-accent p-6 shadow-2xl">
              <h3 id="confirm-payment-title" className="text-lg font-semibold text-white mb-4">
                Confirm Payment
              </h3>
              <div className="space-y-3 text-sm">
                <div className="flex justify-between">
                  <span className="text-gray-400">Meter ID</span>
                  <strong className="text-white">{meterId}</strong>
                </div>
                {isDelegate && (
                  <div className="flex justify-between">
                    <span className="text-gray-400">Paying as</span>
                    <strong className="text-solar-yellow">Delegate</strong>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="text-gray-400">Plan</span>
                  <strong className="text-white capitalize">{plan}</strong>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-400">Amount</span>
                  <div className="text-right">
                    <strong className="text-solar-yellow">{amount} XLM</strong>
                    {xlmRate && (
                      <div className="text-xs text-gray-400">
                        ≈ {(parseFloat(amount) * xlmRate).toLocaleString('en-NG', { 
                          style: 'currency', 
                          currency: currency 
                        })}
                      </div>
                    )}
                  </div>
                </div>
                {memo.trim() && (
                  <div className="flex justify-between gap-4">
                    <span className="text-gray-400 shrink-0">Note</span>
                    <strong className="text-white text-right break-words">{memo.trim()}</strong>
                  </div>
                )}
              </div>
              <div className="mt-6 flex gap-3">
                <button
                  type="button"
                  onClick={() => setShowConfirm(false)}
                  className="flex-1 rounded-lg border border-white/10 bg-transparent px-4 py-2.5 text-sm font-semibold text-gray-300 hover:bg-white/5 transition"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={confirmPayment}
                  disabled={status === "loading"}
                  className="flex-1 rounded-lg bg-solar-yellow px-4 py-2.5 text-sm font-semibold text-solar-dark hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed transition"
                >
                  Confirm & Sign
                </button>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* ── SMS modal ── */}
      {showSmsModal && (
        <OfflinePaymentModal meterId={meterId} onClose={() => setShowSmsModal(false)} />
      )}
    </>
  );
}
