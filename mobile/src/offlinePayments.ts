import AsyncStorage from '@react-native-async-storage/async-storage';
import { api } from './api';

export type QueuedPaymentStatus = 'pending' | 'confirmed' | 'failed';

export interface QueuedPayment {
  id: string;
  meter_id: string;
  amount: number;
  plan: string;
  queued_at: number;
  status: QueuedPaymentStatus;
}

export type PaymentIntentInput = {
  meter_id: string;
  amount: number;
  plan: string;
};

const STORAGE_KEY = '@offline_payments_queue';
const DUPLICATE_WINDOW_MS = 60 * 1000;

type Listener = (queue: QueuedPayment[]) => void;

const listeners = new Set<Listener>();
let cachedQueue: QueuedPayment[] | null = null;
let processing = false;

function generateId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function notify(queue: QueuedPayment[]): void {
  cachedQueue = queue;
  listeners.forEach((listener) => {
    try {
      listener(queue);
    } catch {
      // Ignore listener errors so one bad subscriber doesn't break others.
    }
  });
}

export async function loadQueue(): Promise<QueuedPayment[]> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) {
      cachedQueue = [];
      return [];
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      cachedQueue = [];
      return [];
    }
    const queue: QueuedPayment[] = parsed.filter(
      (item): item is QueuedPayment =>
        item &&
        typeof item === 'object' &&
        typeof item.id === 'string' &&
        typeof item.meter_id === 'string' &&
        typeof item.amount === 'number' &&
        typeof item.plan === 'string' &&
        typeof item.queued_at === 'number' &&
        (item.status === 'pending' ||
          item.status === 'confirmed' ||
          item.status === 'failed')
    );
    cachedQueue = queue;
    return queue;
  } catch {
    cachedQueue = [];
    return [];
  }
}

export async function saveQueue(queue: QueuedPayment[]): Promise<void> {
  cachedQueue = queue;
  try {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(queue));
  } catch {
    // Persistence failure should not crash the app; in-memory cache remains.
  }
  notify(queue);
}

export function getCachedQueue(): QueuedPayment[] {
  return cachedQueue ? [...cachedQueue] : [];
}

function isDuplicate(
  queue: QueuedPayment[],
  input: PaymentIntentInput,
  now: number
): boolean {
  return queue.some(
    (item) =>
      item.meter_id === input.meter_id &&
      item.amount === input.amount &&
      (item.status === 'pending' || item.status === 'confirmed') &&
      now - item.queued_at <= DUPLICATE_WINDOW_MS
  );
}

export interface EnqueueResult {
  queued: boolean;
  payment?: QueuedPayment;
  reason?: 'duplicate';
}

export async function enqueuePayment(
  input: PaymentIntentInput
): Promise<EnqueueResult> {
  const queue = await loadQueue();
  const now = Date.now();

  if (isDuplicate(queue, input, now)) {
    return { queued: false, reason: 'duplicate' };
  }

  const payment: QueuedPayment = {
    id: generateId(),
    meter_id: input.meter_id,
    amount: input.amount,
    plan: input.plan,
    queued_at: now,
    status: 'pending',
  };

  const next = [...queue, payment];
  await saveQueue(next);
  return { queued: true, payment };
}

async function submitPayment(payment: QueuedPayment): Promise<void> {
  await api.post('/payments', {
    meter_id: payment.meter_id,
    amount: payment.amount,
    plan: payment.plan,
    queued_at: payment.queued_at,
  });
}

export async function processQueue(): Promise<QueuedPayment[]> {
  if (processing) {
    return loadQueue();
  }
  processing = true;

  try {
    let queue = await loadQueue();

    // Process sequentially so ordering is preserved and failures are isolated.
    for (let i = 0; i < queue.length; i += 1) {
      const current = queue[i];
      if (current.status !== 'pending') {
        continue;
      }

      let status: QueuedPaymentStatus;
      try {
        await submitPayment(current);
        status = 'confirmed';
      } catch {
        status = 'failed';
      }

      queue = queue.map((item) =>
        item.id === current.id ? { ...item, status } : item
      );
      await saveQueue(queue);
    }

    return queue;
  } finally {
    processing = false;
  }
}

export async function clearCompletedPayments(): Promise<QueuedPayment[]> {
  const queue = await loadQueue();
  const next = queue.filter((item) => item.status === 'pending');
  await saveQueue(next);
  return next;
}

export function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  if (cachedQueue) {
    try {
      listener([...cachedQueue]);
    } catch {
      // Ignore initial callback errors.
    }
  }
  return () => {
    listeners.delete(listener);
  };
}

export function getPendingCount(queue?: QueuedPayment[]): number {
  const source = queue ?? cachedQueue ?? [];
  return source.filter((item) => item.status === 'pending').length;
}

export function hasPendingPayments(queue?: QueuedPayment[]): boolean {
  return getPendingCount(queue) > 0;
}

export async function refreshQueue(): Promise<QueuedPayment[]> {
  const queue = await loadQueue();
  notify(queue);
  return queue;
}