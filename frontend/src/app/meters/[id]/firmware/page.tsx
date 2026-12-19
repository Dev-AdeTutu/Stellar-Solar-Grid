import MeterFirmwareStatus from "@/components/MeterFirmwareStatus";

export default function MeterFirmwarePage({ params }: { params: { id: string } }) {
  return (
    <main className="mx-auto max-w-3xl space-y-4 p-6">
      <h1 className="text-2xl font-bold text-white">Meter {params.id} firmware</h1>
      <MeterFirmwareStatus meterId={params.id} />
    </main>
  );
}
