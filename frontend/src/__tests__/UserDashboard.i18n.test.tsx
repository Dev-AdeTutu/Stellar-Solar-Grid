import { render, screen, waitFor } from "@testing-library/react";
import UserDashboardPage from "@/app/dashboard/user/page";
import { I18nProvider } from "@/components/I18nProvider";

jest.mock("@/components/Navbar", () => () => null);
jest.mock("@/components/ToastProvider", () => ({
  useToast: () => ({ showToast: jest.fn() }),
}));
jest.mock("@/store/walletStore", () => ({
  useWalletStore: () => ({ address: null, connect: jest.fn() }),
}));

describe("UserDashboard Swahili rendering", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem("sg_locale", "sw");
  });

  it("shows the Swahili dashboard heading and wallet prompt", async () => {
    render(
      <I18nProvider>
        <UserDashboardPage />
      </I18nProvider>,
    );

    await waitFor(() => expect(screen.getByRole("heading", { name: "Mita Zangu" })).toBeInTheDocument());
    expect(screen.getByText("Unganisha pochi yako ili kuona mita zako.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Unganisha pochi" })).toBeInTheDocument();
  });
});
