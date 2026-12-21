"use client";

import TwinSyncBadge from "@/components/TwinSyncBadge";
import MeterFirmwareStatus from "@/components/MeterFirmwareStatus";

/** Meter detail header. Sections for individual features are rendered below it. */
export default function MeterDetail({ meterId }: { meterId: string }) {
  return (
    <section className="mx-auto max-w-3xl space-y-4 p-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold text-white">Meter {meterId}</h1>
        <TwinSyncBadge meterId={meterId} />
      </div>
      <MeterFirmwareStatus meterId={meterId} />
    </section>
  );
}
