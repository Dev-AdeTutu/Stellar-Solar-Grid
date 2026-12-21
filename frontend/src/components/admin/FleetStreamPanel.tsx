"use client";

import { useEffect, useRef, useState } from "react";
import { env } from "@/lib/env";

/**
 * #1385 — live admin fleet feed backed by `GET /api/admin/fleet/stream`.
 *
 * Native `EventSource` cannot send the admin `Authorization` header, so the
 * stream is consumed with `fetch` + a ReadableStream SSE parser that behaves
 * like EventSource, including automatic reconnect with exponential back-off
 * (1s → 2s → 4s … capped at 30s, reset after a successful connection).
 */

export type FleetEvent = {
  event_type:
    | "meter_registered"
    | "payment_confirmed"
    | "meter_deactivated"
    | "tamper_alert"
    | "heartbeat_failure";
  meter_id: string;
  timestamp: string;
  summary: string;
};

const MAX_EVENTS = 50;
const BASE_DELAY_MS = 1_000;
const MAX_DELAY_MS = 30_000;

export function reconnectDelay(attempt: number): number {
  return Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** attempt);
}

/** Parse complete SSE frames out of `buffer`; returns parsed events and the unconsumed tail. */
export function parseSseFrames(buffer: string): { events: FleetEvent[]; rest: string } {
  const events: FleetEvent[] = [];
  const frames = buffer.split(/\r?\n\r?\n/);
  const rest = frames.pop() ?? "";
  for (const frame of frames) {
    const data = frame
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data) continue;
    try {
      events.push(JSON.parse(data) as FleetEvent);
    } catch {
      /* ignore malformed frame */
    }
  }
  return { events, rest };
}

const STYLES: Record<FleetEvent["event_type"], string> = {
  meter_registered: "text-green-400",
  payment_confirmed: "text-solar-yellow",
  meter_deactivated: "text-gray-300",
  tamper_alert: "text-red-400",
  heartbeat_failure: "text-orange-400",
};

type Status = "connecting" | "live" | "reconnecting";

export default function FleetStreamPanel() {
  const [events, setEvents] = useState<FleetEvent[]>([]);
  const [status, setStatus] = useState<Status>("connecting");
  const [retryIn, setRetryIn] = useState<number | null>(null);
  const attemptRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;

    const scheduleReconnect = () => {
      if (cancelled) return;
      const delay = reconnectDelay(attemptRef.current);
      attemptRef.current += 1;
      setStatus("reconnecting");
      setRetryIn(Math.round(delay / 1000));
      timer = setTimeout(connect, delay);
    };

    async function connect() {
      if (cancelled) return;
      controller = new AbortController();
      setStatus(attemptRef.current === 0 ? "connecting" : "reconnecting");
      try {
        const token = sessionStorage.getItem("admin_token");
        const res = await fetch(`${env.NEXT_PUBLIC_BACKEND_URL}/api/admin/fleet/stream`, {
          headers: {
            Accept: "text/event-stream",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          signal: controller.signal,
          cache: "no-store",
        });
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);

        attemptRef.current = 0;
        setStatus("live");
        setRetryIn(null);

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const parsed = parseSseFrames(buffer);
          buffer = parsed.rest;
          if (parsed.events.length) {
            setEvents((prev) => [...parsed.events.reverse(), ...prev].slice(0, MAX_EVENTS));
          }
        }
        scheduleReconnect();
      } catch {
        if (!cancelled) scheduleReconnect();
      }
    }

    connect();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      controller?.abort();
    };
  }, []);

  return (
    <div className="rounded-xl border border-white/10 bg-white/5 p-5 space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">Live Fleet Activity</h2>
        <span
          className={`text-xs ${status === "live" ? "text-green-400" : "text-orange-400"}`}
          aria-live="polite"
        >
          {status === "live" ? "● Live" : status === "connecting" ? "Connecting…" : `Reconnecting${retryIn ? ` in ${retryIn}s` : "…"}`}
        </span>
      </div>
      {events.length === 0 ? (
        <p className="text-sm opacity-60">Waiting for fleet events…</p>
      ) : (
        <ul className="space-y-1 max-h-72 overflow-y-auto text-sm">
          {events.map((e, i) => (
            <li key={`${e.timestamp}-${e.meter_id}-${i}`} className="flex gap-3">
              <span className="opacity-50 tabular-nums">{new Date(e.timestamp).toLocaleTimeString()}</span>
              <span className={`font-mono text-xs uppercase ${STYLES[e.event_type] ?? ""}`}>
                {e.event_type.replace(/_/g, " ")}
              </span>
              <span className="truncate">{e.summary}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
