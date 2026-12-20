import en from "@/locales/en.json";
import fr from "@/locales/fr.json";
import pt from "@/locales/pt.json";

export const LOCALES = {
  en: { label: "English", messages: en },
  fr: { label: "Français", messages: fr },
  pt: { label: "Português", messages: pt },
} as const;

export type Locale = keyof typeof LOCALES;
type Messages = Record<string, string>;

export function getInitialLocale(): Locale {
  const stored = typeof window !== "undefined" ? localStorage.getItem("locale") : null;
  const env = process.env.NEXT_PUBLIC_LOCALE;
  const pick = stored ?? env ?? "en";
  return pick in LOCALES ? (pick as Locale) : "en";
}

export function t(locale: Locale, key: string): string {
  return (LOCALES[locale].messages as Messages)[key] ?? (en as Messages)[key] ?? key;
}
