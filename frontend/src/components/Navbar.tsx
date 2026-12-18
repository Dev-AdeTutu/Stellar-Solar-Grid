"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useWalletStore } from "@/store/walletStore";

const NAV_LINKS = [
  { href: "/dashboard/user", label: "My Meter" },
  { href: "/pay", label: "Pay" },
  { href: "/dashboard/provider", label: "Provider" },
  { href: "/history", label: "History" },
  { href: "/marketplace", label: "Algos" },
  { href: "/admin/batch", label: "Batch" },
];
import { WalletConnectButton } from "@/components/WalletConnectButton";
import { NetworkMismatchBanner } from "@/components/NetworkMismatchBanner";
import { useLocale, type Locale, LOCALE_OPTIONS } from "@/components/I18nProvider";
import { branding } from "@/lib/branding";

export default function Navbar() {
  const { connectError, clearConnectError } = useWalletStore();
  const [menuOpen, setMenuOpen] = useState(false);
  const [theme, setTheme] = useState("dark");
  const t = useTranslations("nav");
  const { locale, setLocale } = useLocale();

  const NAV_LINKS = [
    { href: "/dashboard/user", label: t("myMeter") },
    { href: "/multisig", label: t("multisig") },
    { href: "/pay", label: t("pay") },
    { href: "/dashboard/provider", label: t("provider") },
    { href: "/history", label: t("history") },
    { href: "/analytics", label: t("analytics") },
    { href: "/resilience", label: t("resilience") },
    { href: "/privacy", label: t("privacy") },
    { href: "/support", label: "Support" },
    { href: "/bills", label: t("bills") },
    { href: "/communities", label: t("communities") },
    { href: "/competitions", label: t("competitions") },
    { href: "/achievements", label: "Achievements" },
    { href: "/simulator", label: "Practice trading" },
    { href: "/smart-home", label: t("smartHome") },
    { href: "/backtest", label: "Backtest" },
    { href: "/widget", label: "Widget" },
    { href: "/market-analytics", label: "Market Analytics" },
    { href: "/asset-info", label: "Asset Info" },
    { href: "/sms-preferences", label: "SMS Alerts" },
    { href: "/leases", label: "Meter leasing" },
    { href: "/compliance", label: "Compliance" },
    { href: "/recs", label: "RECs" },
  ];

  useEffect(() => {
    const savedTheme = localStorage.getItem("theme") ?? "dark";
    setTheme(savedTheme);
    document.documentElement.setAttribute("data-theme", savedTheme);
    document.documentElement.classList.toggle("dark", savedTheme === "dark");
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setMenuOpen(false);
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [menuOpen]);

  function toggleTheme() {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    localStorage.setItem("theme", next);
    document.documentElement.setAttribute("data-theme", next);
    document.documentElement.classList.toggle("dark", next === "dark");
  }

  function closeMenu() {
    setMenuOpen(false);
  }

  return (
    <nav aria-label="Main navigation" className="bg-solar-accent border-b border-white/10 relative z-50">
      {/* Top bar */}
      <div className="flex items-center justify-between px-4 py-3 sm:px-6">
        <Link
          href="/"
          className="flex items-center gap-2 text-xl font-bold text-solar-yellow"
          onClick={closeMenu}
        >
          {branding.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- provider-configured, arbitrary remote URL
            <img src={branding.logoUrl} alt={`${branding.name} logo`} className="h-7 w-auto" />
          ) : (
            "☀️"
          )}
          {branding.name}
        </Link>

        {/* Desktop links */}
        <div className="hidden sm:flex items-center gap-4">
          {NAV_LINKS.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              className="text-sm text-gray-300 hover:text-white transition"
            >
              {l.label}
            </Link>
          ))}
          {/* Language selector */}
          <label className="sr-only" htmlFor="desktop-language-select">
            {t("languageLabel")}
          </label>
          <select
            id="desktop-language-select"
            value={locale}
            onChange={(event) => setLocale(event.target.value as Locale)}
            aria-label={t("languageLabel")}
            className="rounded-lg border border-white/20 bg-transparent px-2 py-1 text-xs font-semibold text-gray-300 transition hover:border-white/40 hover:text-white"
          >
            {LOCALE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value} className="bg-solar-accent text-white">
                {option.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={toggleTheme}
            className="text-xl rounded-lg p-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-solar-yellow"
            title={t("toggleTheme")}
            aria-label={t("toggleTheme")}
            aria-pressed={theme === "dark"}
          >
            {theme === "dark" ? "🌙" : "☀️"}
          </button>
          <WalletConnectButton />
        </div>

        {/* Mobile: language toggle + wallet button + hamburger */}
        <div className="flex items-center gap-2 sm:hidden">
          <label className="sr-only" htmlFor="mobile-language-select">
            {t("languageLabel")}
          </label>
          <select
            id="mobile-language-select"
            value={locale}
            onChange={(event) => setLocale(event.target.value as Locale)}
            aria-label={t("languageLabel")}
            className="max-w-24 rounded-lg border border-white/20 bg-transparent px-2 py-1 text-xs font-semibold text-gray-300 transition hover:border-white/40 hover:text-white"
          >
            {LOCALE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value} className="bg-solar-accent text-white">
                {option.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={toggleTheme}
            className="text-xl rounded-lg p-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-solar-yellow"
            title={t("toggleTheme")}
            aria-label={t("toggleTheme")}
            aria-pressed={theme === "dark"}
          >
            {theme === "dark" ? "🌙" : "☀️"}
          </button>
          <WalletConnectButton compact />
          <button
            onClick={() => setMenuOpen((o) => !o)}
            aria-label={menuOpen ? t("closeMenu") : t("openMenu")}
            aria-expanded={menuOpen}
            className="rounded-lg border border-white/10 p-2 text-gray-300 hover:border-solar-yellow hover:text-solar-yellow transition"
          >
            {menuOpen ? (
              <svg width="20" height="20" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" />
              </svg>
            ) : (
              <svg width="20" height="20" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path d="M3 5h14a1 1 0 010 2H3a1 1 0 010-2zm0 4h14a1 1 0 010 2H3a1 1 0 010-2zm0 4h14a1 1 0 010 2H3a1 1 0 010-2z" />
              </svg>
            )}
          </button>
        </div>
      </div>

      {/* Wallet connect error banner */}
      {connectError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 border-t border-red-500/30 bg-red-900/20 px-4 py-2.5 text-sm text-red-400"
        >
          <span>
            {connectError}{" "}
            {connectError.toLowerCase().includes("not installed") && (
              <a
                href="https://freighter.app"
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-2 text-red-300 hover:text-white transition"
              >
                Install Freighter ↗
              </a>
            )}
          </span>
          <button
            onClick={clearConnectError}
            aria-label="Dismiss error"
            className="shrink-0 text-red-400 hover:text-white transition"
          >
            ✕
          </button>
        </div>
      )}

      {/* Mobile dropdown menu */}
      {menuOpen && (
        <div className="sm:hidden border-t border-white/10 bg-solar-accent px-4 pb-4 flex flex-col gap-1">
          {NAV_LINKS.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              onClick={closeMenu}
              className="block rounded-lg px-3 py-3 text-sm text-gray-300 hover:bg-white/5 hover:text-white transition"
            >
              {l.label}
            </Link>
          ))}
        </div>
      )}

      {/* Network mismatch banner — shown below nav when wallet is on the wrong network */}
      <NetworkMismatchBanner />
    </nav>
  );
}
