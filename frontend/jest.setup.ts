process.env.NEXT_PUBLIC_CONTRACT_ID = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
process.env.NEXT_PUBLIC_BACKEND_URL = "http://localhost:3001";
process.env.NEXT_PUBLIC_API_URL = "http://localhost:3001";
process.env.NEXT_PUBLIC_RPC_URL = "https://soroban-testnet.stellar.org";
process.env.NEXT_PUBLIC_NETWORK_PASSPHRASE = "Test SDF Network ; September 2015";

import "@testing-library/jest-dom";

jest.mock("next-intl", () => {
  const catalogs = {
    en: require("./src/locales/en.json"),
    sw: require("./src/locales/sw.json"),
  };
  const lookup = (catalog: Record<string, unknown>, path: string): unknown =>
    path.split(".").reduce<unknown>(
      (value, part) => (value && typeof value === "object" ? (value as Record<string, unknown>)[part] : undefined),
      catalog,
    );

  return {
    NextIntlClientProvider: ({ children }: { children: unknown }) => children,
    useTranslations: (namespace = "") => (key: string) => {
      const locale = typeof window !== "undefined" && window.localStorage.getItem("sg_locale") === "sw" ? "sw" : "en";
      const path = namespace ? `${namespace}.${key}` : key;
      return lookup(catalogs[locale], path) ?? lookup(catalogs.en, path) ?? key;
    },
  };
});

if (!global.fetch) {
  global.fetch = jest.fn().mockImplementation(() =>
    Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve({}),
      text: () => Promise.resolve(""),
    })
  ) as any;
}

jest.mock("@creit.tech/stellar-wallets-kit", () => ({
  StellarWalletsKit: jest.fn().mockImplementation(() => ({
    openModal: jest.fn(),
    setWallet: jest.fn(),
    getAddress: jest.fn(),
    signTransaction: jest.fn(),
  })),
  WalletNetwork: {
    TESTNET: "TESTNET",
    PUBLIC: "PUBLIC",
  },
  allowAllModules: () => [],
  FREIGHTER_ID: "freighter",
  ALBEDO_ID: "albedo",
  XBULL_ID: "xbull",
  RABET_ID: "rabet",
}));
