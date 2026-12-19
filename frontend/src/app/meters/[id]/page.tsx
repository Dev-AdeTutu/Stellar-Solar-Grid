import MeterDetail from "@/components/MeterDetail";

export default function MeterDetailPage({ params }: { params: { id: string } }) {
  return <MeterDetail meterId={params.id} />;
}
