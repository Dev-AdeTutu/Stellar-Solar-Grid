"use client";

import { useEffect, useState } from "react";
import { env } from "@/lib/env";

const API = env.NEXT_PUBLIC_BACKEND_URL;

type MeterEvent = {
  id: number;
  meter_id: string;
  event_type: string;
  payload: Record<string, unknown>;
  created_at: string;
};

type EventPage = { events: MeterEvent[]; nextCursor: string | null; hasMore: boolean };

function labelFor(type: string): string {
  return type.split("_").map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
}

export default function MeterEventTimeline({ meterId }: { meterId: string }) {
  const [active, setActive] = useState(false);
  const [events, setEvents] = useState<MeterEvent[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    setEvents([]);
    setCursor(null);
    setHasMore(false);
    setLoaded(false);
    setError(null);
  }, [meterId]);

  async function loadPage(before?: string | null) {
    if (loading) return;
    setLoading(true);
    setError(null);
    try {
      const query = new URLSearchParams({ limit: "50" });
      if (before) query.set("before", before);
      const response = await fetch(`${API}/api/meters/${encodeURIComponent(meterId)}/events?${query.toString()}`);
      if (!response.ok) throw new Error(`Could not load meter events (${response.status})`);
      const page = await response.json() as EventPage;
      setEvents((current) => before ? [...current, ...page.events] : page.events);
      setCursor(page.nextCursor);
      setHasMore(page.hasMore);
      setLoaded(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load meter events");
    } finally {
      setLoading(false);
    }
  }

  function activate() {
    setActive(true);
    if (!loaded && !loading) void loadPage();
  }

  return (
    <section className="pt-4 border-t border-white/10" aria-label="Meter event timeline">
      <div role="tablist" aria-label="Meter detail sections">
        <button
          type="button"
          role="tab"
          aria-selected={active}
          aria-controls={`meter-events-${meterId}`}
          onClick={activate}
          className={`rounded-md px-3 py-2 text-sm font-semibold ${active ? "bg-solar-yellow text-solar-dark" : "border border-white/10 text-gray-300"}`}
        >
          Event Timeline
        </button>
      </div>
      {active && <div id={`meter-events-${meterId}`} role="tabpanel" className="mt-3">
        <h3 className="text-sm font-semibold text-white">Event Timeline</h3>
        {error && <p role="alert" className="mt-2 text-sm text-red-400">{error}</p>}
        {!loading && !error && loaded && events.length === 0 && <p className="mt-2 text-sm text-gray-400">No events have been recorded for this meter.</p>}
        {events.length > 0 && <ol className="mt-3 border-l border-solar-yellow/40 pl-4 space-y-4">
          {events.map((event) => <li key={event.id} className="relative">
            <span aria-hidden="true" className="absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full bg-solar-yellow" />
            <p className="text-sm font-semibold text-white">{labelFor(event.event_type)}</p>
            <time className="text-xs text-gray-500" dateTime={event.created_at}>{new Date(event.created_at).toLocaleString()}</time>
            {Object.keys(event.payload ?? {}).length > 0 && <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-words rounded bg-white/5 p-2 text-xs text-gray-300">{JSON.stringify(event.payload, null, 2)}</pre>}
          </li>)}
        </ol>}
        {loading && <p className="mt-2 text-sm text-gray-400" aria-live="polite">Loading events…</p>}
        {hasMore && <button type="button" disabled={loading || !cursor} onClick={() => void loadPage(cursor)} className="mt-4 rounded border border-white/10 px-3 py-2 text-xs text-gray-200 disabled:opacity-50">Load older events</button>}
      </div>}
    </section>
  );
}
