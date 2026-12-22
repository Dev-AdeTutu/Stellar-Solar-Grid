"use client";

import TwinSyncBadge from "@/components/TwinSyncBadge";
import MeterEventTimeline from "@/components/MeterEventTimeline";

/** Meter detail header. Sections for individual features are rendered below it. */
export default function MeterDetail({ meterId }: { meterId: string }) {
  return (
    <section className="mx-auto max-w-3xl space-y-6 p-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold text-white">Meter {meterId}</h1>
        <TwinSyncBadge meterId={meterId} />
      </div>
      <MeterEventTimeline meterId={meterId} />
    </section>
  );
}
