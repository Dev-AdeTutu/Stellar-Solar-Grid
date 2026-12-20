import { useState, useEffect } from "react";
import { Link } from "react-router-dom";
import { useWalletStore } from "@/store/walletStore";
import { LOCALES, Locale, getInitialLocale, t } from "@/lib/i18n";

const NAV_LINKS = [
  { href: "/dashboard/user", key: "nav.myMeter" },
  { href: "/pay", key: "nav.pay" },
  { href: "/dashboard/provider", key: "nav.provider" },
  { href: "/history", key: "nav.history" },
];

export default function Navbar() {
  const { address, connect, disconnect, connectError, clearConnectError } = useWalletStore();
  const [menuOpen, setMenuOpen] = useState(false);
  const [theme, setTheme] = useState("dark");
  const [locale, setLocale] = useState<Locale>("en");

  useEffect(() => {
    setLocale(getInitialLocale());
  }, []);

  const changeLocale = (next: Locale) => {
    setLocale(next);
    localStorage.setItem("locale", next);
    document.documentElement.lang = next;
  };

  useEffect(() => {
    const savedTheme = localStorage.getItem("theme") ?? "dark";
    setTheme(savedTheme);
    document.documentElement.setAttribute("data-theme", savedTheme);
  }, []);

  const toggleTheme = () => {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    localStorage.setItem("theme", next);
    document.documentElement.setAttribute("data-theme", next);
  };

  const short = address ? `${address.slice(0, 4)}…${address.slice(-4)}` : null;

  function closeMenu() {
    setMenuOpen(false);
  }

  return (
    <nav className="bg-solar-accent border-b border-white/10 relative z-50">
      {/* Top bar */}
      <div className="flex items-center justify-between px-4 py-3 sm:px-6">
        <Link to="/" className="text-xl font-bold text-solar-yellow" onClick={closeMenu}>
          ☀️ SolarGrid
        </Link>

        {/* Desktop links */}
        <div className="hidden sm:flex items-center gap-4">
          {NAV_LINKS.map((l) => (
            <Link
              key={l.href}
              to={l.href}
              className="text-sm text-gray-300 hover:text-white transition"
            >
              {t(locale, l.key)}
            </Link>
          ))}
          <button onClick={toggleTheme} className="text-xl" title="Toggle Theme">
            {theme === "dark" ? "🌙" : "☀️"}
          </button>
          <select
            value={locale}
            onChange={(e) => changeLocale(e.target.value as Locale)}
            aria-label={t(locale, "nav.language")}
            className="rounded bg-transparent text-sm text-gray-300 border border-white/10 px-1 py-0.5"
          >
            {(Object.keys(LOCALES) as Locale[]).map((code) => (
              <option key={code} value={code} className="text-black">
                {LOCALES[code].label}
              </option>
            ))}
          </select>
          <WalletButton address={short} connect={connect} disconnect={disconnect} />
          {address && (
            <button
              onClick={disconnect}
              className="text-xs text-gray-400 hover:text-white transition ml-2"
              title="Disconnect wallet"
            >
              Disconnect
            </button>
          )}
        </div>

        {/* Mobile: wallet button + hamburger */}
        <div className="flex items-center gap-2 sm:hidden">
          <button onClick={toggleTheme} className="text-xl" title="Toggle Theme">
            {theme === "dark" ? "🌙" : "☀️"}
          </button>
          <WalletButton address={short} connect={connect} disconnect={disconnect} compact />
          {address && (
            <button
              onClick={disconnect}
              className="text-xs text-gray-400 hover:text-white transition"
              title="Disconnect wallet"
            >
              ✕
            </button>
          )}
          <button
            onClick={() => setMenuOpen((o) => !o)}
            aria-label={menuOpen ? "Close menu" : "Open menu"}
            aria-expanded={menuOpen}
            className="rounded-lg border border-white/10 p-2 text-gray-300 hover:border-solar-yellow hover:text-solar-yellow transition"
          >
            {menuOpen ? (
              /* X icon */
              <svg width="20" height="20" viewBox="0 0 20 20" fill="currentColor">
                <path d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" />
              </svg>
            ) : (
              /* Hamburger icon */
              <svg width="20" height="20" viewBox="0 0 20 20" fill="currentColor">
                <path d="M3 5h14a1 1 0 010 2H3a1 1 0 010-2zm0 4h14a1 1 0 010 2H3a1 1 0 010-2zm0 4h14a1 1 0 010 2H3a1 1 0 010-2z" />
              </svg>
            )}
          </button>
        </div>
      </div>

      {/* Wallet connect error banner */}
      {connectError && (
        <div className="flex items-center justify-between gap-3 border-t border-red-500/30 bg-red-900/20 px-4 py-2.5 text-sm text-red-400">
          <span>
            {connectError}{" "}
            {connectError.includes("not installed") && (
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
              to={l.href}
              onClick={closeMenu}
              className="block rounded-lg px-3 py-3 text-sm text-gray-300 hover:bg-white/5 hover:text-white transition"
            >
              {t(locale, l.key)}
            </Link>
          ))}
        </div>
      )}
    </nav>
  );
}

function WalletButton({
  address,
  connect,
  disconnect,
  compact = false,
}: {
  address: string | null;
  connect: () => void;
  disconnect: () => void;
  compact?: boolean;
}) {
  const { address: fullAddress } = useWalletStore();
  const [copied, setCopied] = useState(false);

  const copyAddress = async () => {
    if (!fullAddress) return;
    await navigator.clipboard.writeText(fullAddress);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  if (address) {
    return (
      <button
        onClick={copyAddress}
        className="rounded-lg border border-solar-yellow px-3 py-1.5 text-xs font-medium text-solar-yellow hover:bg-solar-yellow hover:text-solar-dark transition"
        title="Copy full address"
        aria-label="Copy wallet address"
      >
        {copied ? 'Copied!' : address}
      </button>
    );
  }
  return (
    <button
      onClick={connect}
      className={`rounded-lg bg-solar-yellow font-semibold text-solar-dark hover:opacity-90 transition ${
        compact ? "px-3 py-1.5 text-xs" : "px-4 py-1.5 text-sm"
      }`}
    >
      {compact ? "Connect" : "Connect Wallet"}
    </button>
  );
}
