/**
 * #1395 — biometric re-authentication before large payments.
 *
 * Payments above BIOMETRIC_PAYMENT_THRESHOLD_UNITS (default 10,000) require a
 * fresh Face ID / Touch ID / Android biometric check before any payment
 * submission or wallet handoff happens. A failed or cancelled prompt aborts
 * the payment. The feature can be toggled in settings (persisted in
 * AsyncStorage); devices without biometric hardware or enrolment are skipped
 * gracefully. Gate outcomes are logged locally only and never sent anywhere.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import * as LocalAuthentication from "expo-local-authentication";

const ENABLED_KEY = "solar-grid:biometric-payment-gate-enabled";
const LOG_KEY = "solar-grid:biometric-payment-gate-log";
const MAX_LOG_ENTRIES = 50;
const DEFAULT_THRESHOLD_UNITS = 10_000;

const extra = (Constants.expoConfig?.extra ?? {}) as { biometricPaymentThresholdUnits?: string | number };

function parseThreshold(raw: unknown): number {
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_THRESHOLD_UNITS;
}

/** Amount (in payment units) above which biometric re-auth is required. */
export const BIOMETRIC_PAYMENT_THRESHOLD_UNITS = parseThreshold(
  process.env.EXPO_PUBLIC_BIOMETRIC_PAYMENT_THRESHOLD_UNITS ?? extra.biometricPaymentThresholdUnits,
);

export type BiometricSupport = { available: boolean; reason?: string };

export type GateOutcome =
  | "not_required" // below threshold
  | "disabled" // user turned the feature off
  | "unsupported" // no hardware / not enrolled
  | "passed"
  | "failed"
  | "cancelled";

export type GateResult = { allowed: boolean; outcome: GateOutcome; message?: string };

export async function isBiometricGateEnabled(): Promise<boolean> {
  try {
    const raw = await AsyncStorage.getItem(ENABLED_KEY);
    return raw === null ? true : raw === "true";
  } catch {
    return true;
  }
}

export async function setBiometricGateEnabled(enabled: boolean): Promise<void> {
  await AsyncStorage.setItem(ENABLED_KEY, enabled ? "true" : "false");
}

export async function getBiometricSupport(): Promise<BiometricSupport> {
  try {
    if (!(await LocalAuthentication.hasHardwareAsync())) {
      return { available: false, reason: "This device has no biometric hardware." };
    }
    if (!(await LocalAuthentication.isEnrolledAsync())) {
      return { available: false, reason: "No Face ID, Touch ID or fingerprint is enrolled on this device." };
    }
    return { available: true };
  } catch {
    return { available: false, reason: "Biometric authentication is unavailable on this device." };
  }
}

/** Append a gate outcome to the on-device log. Never transmitted. */
async function logLocally(entry: { amount: number; meterId: string; outcome: GateOutcome }): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(LOG_KEY);
    const log = raw ? (JSON.parse(raw) as unknown[]) : [];
    const next = [...(Array.isArray(log) ? log : []), { ...entry, at: new Date().toISOString() }].slice(-MAX_LOG_ENTRIES);
    await AsyncStorage.setItem(LOG_KEY, JSON.stringify(next));
  } catch {
    // Local logging is best-effort.
  }
}

export async function readLocalGateLog(): Promise<unknown[]> {
  try {
    const raw = await AsyncStorage.getItem(LOG_KEY);
    return raw ? (JSON.parse(raw) as unknown[]) : [];
  } catch {
    return [];
  }
}

/**
 * Decide whether a payment may proceed. Must be awaited before any payment
 * submission/contract call; if `allowed` is false the caller must abort.
 */
export async function requireBiometricForPayment(amount: number, meterId: string): Promise<GateResult> {
  let result: GateResult;
  if (!(amount > BIOMETRIC_PAYMENT_THRESHOLD_UNITS)) {
    result = { allowed: true, outcome: "not_required" };
  } else if (!(await isBiometricGateEnabled())) {
    result = { allowed: true, outcome: "disabled" };
  } else {
    const support = await getBiometricSupport();
    if (!support.available) {
      result = { allowed: true, outcome: "unsupported", message: support.reason };
    } else {
      try {
        const auth = await LocalAuthentication.authenticateAsync({
          promptMessage: `Confirm payment of ${amount.toLocaleString()} units to meter ${meterId}`,
          cancelLabel: "Cancel payment",
          disableDeviceFallback: false,
        });
        if (auth.success) {
          result = { allowed: true, outcome: "passed" };
        } else {
          const cancelled = auth.error === "user_cancel" || auth.error === "system_cancel" || auth.error === "app_cancel";
          result = {
            allowed: false,
            outcome: cancelled ? "cancelled" : "failed",
            message: cancelled
              ? "Payment cancelled. Biometric confirmation is required for payments above the security threshold."
              : "Biometric check failed. The payment was not sent.",
          };
        }
      } catch {
        result = { allowed: false, outcome: "failed", message: "Biometric check failed. The payment was not sent." };
      }
    }
  }
  await logLocally({ amount, meterId, outcome: result.outcome });
  return result;
}
