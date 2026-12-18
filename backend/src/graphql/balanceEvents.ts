import { EventEmitter } from "node:events";

export type MeterBalanceUpdated = {
  meterId: string;
  balance: string;
  updatedAt: string;
};

const events = new EventEmitter();
events.setMaxListeners(0);

export function publishMeterBalanceUpdated(update: MeterBalanceUpdated): void {
  events.emit(`meter:${update.meterId}`, update);
}

export function subscribeMeterBalance(meterId: string, listener: (update: MeterBalanceUpdated) => void): () => void {
  const event = `meter:${meterId}`;
  events.on(event, listener);
  return () => events.off(event, listener);
}
