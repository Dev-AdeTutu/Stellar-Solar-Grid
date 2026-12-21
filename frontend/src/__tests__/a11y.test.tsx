/**
 * #1391 — axe-core accessibility checks on page-level components.
 *
 * Fails on any "critical" or "serious" violation. jsdom has no layout engine,
 * so axe's color-contrast rule cannot run here; contrast is covered by the
 * Playwright scan (e2e/a11y.spec.ts) against the real dev server.
 */
import { render, screen, fireEvent } from "@testing-library/react";
import { axe } from "jest-axe";
import type { AxeResults } from "axe-core";
import HomePage from "@/app/page";
import UserDashboardPage from "@/app/dashboard/user/page";
import OfflinePaymentModal from "@/components/OfflinePaymentModal";
import MeterDetail from "@/components/MeterDetail";
import { SkipToContent, findSkipTarget } from "@/components/SkipToContent";
import { useOffline } from "@/hooks/useOffline";

jest.mock("@/hooks/useOffline");
jest.mock("@/components/Navbar", () => () => null);
// Stable references: the dashboard's effects depend on these, so a fresh
// function per render would re-run them forever.
jest.mock("@/components/ToastProvider", () => {
  const toast = { showToast: jest.fn() };
  return { useToast: () => toast };
});
jest.mock("@/store/walletStore", () => {
  const wallet = { address: null, connect: jest.fn() };
  return { useWalletStore: () => wallet };
});

// axe on full pages is slow, especially when the whole suite runs in parallel.
jest.setTimeout(30_000);

(useOffline as jest.MockedFunction<typeof useOffline>).mockReturnValue(false);

async function seriousViolations(container: Element) {
  const results = (await axe(container, {
    rules: { "color-contrast": { enabled: false } },
  })) as unknown as AxeResults;
  return results.violations
    .filter((v) => v.impact === "critical" || v.impact === "serious")
    .map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(" ")).join(", ")})`);
}

describe("axe: zero critical/serious violations", () => {
  it("HomePage", async () => {
    const { container } = render(<HomePage />);
    expect(await seriousViolations(container)).toEqual([]);
  });

  it("UserDashboard", async () => {
    const { container } = render(<UserDashboardPage />);
    expect(await seriousViolations(container)).toEqual([]);
  });

  it("PaymentModal (OfflinePaymentModal)", async () => {
    const { container } = render(<OfflinePaymentModal meterId="M1" onClose={jest.fn()} />);
    expect(await seriousViolations(container)).toEqual([]);
  });

  it("MeterDetail", async () => {
    const { container } = render(<MeterDetail meterId="M1" />);
    expect(await seriousViolations(container)).toEqual([]);
  });
});

describe("SkipToContent", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("is a link to #main-content", () => {
    render(<SkipToContent />);
    expect(screen.getByRole("link", { name: "Skip to main content" })).toHaveAttribute("href", "#main-content");
  });

  it("moves focus to #main-content when activated", () => {
    render(
      <>
        <SkipToContent />
        <main id="main-content">content</main>
      </>,
    );
    fireEvent.click(screen.getByRole("link", { name: "Skip to main content" }));
    expect(document.activeElement).toBe(document.getElementById("main-content"));
  });

  it("activates on Space as well as Enter/click", () => {
    render(
      <>
        <SkipToContent />
        <main id="main-content">content</main>
      </>,
    );
    fireEvent.keyDown(screen.getByRole("link", { name: "Skip to main content" }), { key: " " });
    expect(document.activeElement).toBe(document.getElementById("main-content"));
  });

  it("falls back to the first <main>, then #app-content", () => {
    document.body.innerHTML = '<div id="app-content"></div>';
    expect(findSkipTarget()?.id).toBe("app-content");
    document.body.innerHTML = '<div id="app-content"><main class="x"></main></div>';
    expect(findSkipTarget()?.tagName).toBe("MAIN");
  });
});
