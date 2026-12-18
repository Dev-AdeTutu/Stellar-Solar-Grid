"use client";

import { useEffect } from "react";
import { useGraphQLSubscription } from "@/hooks/useGraphQLSubscription";

type MeterBalanceUpdate = {
  meterId: string;
  balance: string;
  updatedAt: string;
};

export function MeterBalanceSubscription({
  meterId,
  onUpdate,
}: {
  meterId: string;
  onUpdate: (update: MeterBalanceUpdate) => void;
}) {
  const query = `subscription MeterBalanceUpdated($meterId: String!) {
    meterBalanceUpdated(meterId: $meterId) { meterId balance updatedAt }
  }`;
  const { data } = useGraphQLSubscription<MeterBalanceUpdate>(
    query,
    { meterId },
    () => null,
    0,
  );

  useEffect(() => {
    if (data) onUpdate(data);
  }, [data, onUpdate]);

  return null;
}
