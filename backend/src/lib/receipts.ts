import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import Database from "better-sqlite3";
import { createTextPdf } from "./pdf.js";
import { registerDatabase } from "./databaseLifecycle.js";

export interface ReceiptRecord {
  paymentId: string;
  amount: number;
  meterId: string;
  plan: string;
  date: string;
  transactionHash: string;
  invoiceNumber: string;
  brandName: string;
  brandLogoUrl: string;
  filePath: string;
}

const storageRoot = process.env.RECEIPTS_STORAGE_PATH ?? join(process.cwd(), "data", "receipts");
const databasePath = process.env.INVOICE_DB_PATH ?? resolve(process.cwd(), "data", "invoices.sqlite");
let database: Database.Database | undefined;

function db(): Database.Database {
  if (!database) {
    mkdirSync(dirname(databasePath), { recursive: true });
    database = new Database(databasePath);
    database.pragma("journal_mode = WAL");
    database.exec(`
      CREATE TABLE IF NOT EXISTS invoices (
        payment_id TEXT PRIMARY KEY,
        amount INTEGER NOT NULL,
        meter_id TEXT NOT NULL,
        plan TEXT NOT NULL,
        date TEXT NOT NULL,
        transaction_hash TEXT NOT NULL,
        invoice_number TEXT NOT NULL UNIQUE,
        brand_name TEXT NOT NULL,
        brand_logo_url TEXT NOT NULL,
        file_path TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_invoices_meter_date ON invoices (meter_id, date DESC);
    `);
  }
  return database;
}

registerDatabase("invoices", () => {
  database?.close();
  database = undefined;
});

/** Create a small, dependency-free PDF invoice with a standards-compliant xref table. */
export function createReceiptPdf(
  record: Pick<ReceiptRecord, "amount" | "meterId" | "date" | "transactionHash" | "invoiceNumber"> &
    Partial<Pick<ReceiptRecord, "plan" | "brandName" | "brandLogoUrl">>,
): Buffer {
  return createTextPdf([
    { text: record.brandName ?? process.env.BRAND_NAME ?? "SolarGrid", size: 20, bold: true },
    ...(record.brandLogoUrl || process.env.BRAND_LOGO_URL ? [`Logo: ${record.brandLogoUrl ?? process.env.BRAND_LOGO_URL}`] : []),
    "Payment Invoice",
    `Invoice number: ${record.invoiceNumber}`,
    `Payment amount: ${record.amount} stroops`,
    `Meter ID: ${record.meterId}`,
    `Plan: ${record.plan ?? "Unknown"}`,
    `Date: ${record.date}`,
    `Transaction hash: ${record.transactionHash}`,
  ]);
}

export function saveReceipt(
  input: Omit<ReceiptRecord, "invoiceNumber" | "filePath" | "brandName" | "brandLogoUrl" | "plan"> &
    { plan?: string } &
    Partial<Pick<ReceiptRecord, "brandName" | "brandLogoUrl">>,
): ReceiptRecord {
  const existing = getReceipt(input.paymentId);
  if (existing) return existing;

  const invoiceNumber = `INV-${Date.parse(input.date) || Date.now()}-${input.transactionHash.slice(0, 8).toUpperCase()}`;
  const record: ReceiptRecord = {
    ...input,
    plan: input.plan || "Unknown",
    invoiceNumber,
    brandName: input.brandName ?? process.env.BRAND_NAME ?? "SolarGrid",
    brandLogoUrl: input.brandLogoUrl ?? process.env.BRAND_LOGO_URL ?? "",
    filePath: join(storageRoot, `${input.paymentId}.pdf`),
  };
  mkdirSync(dirname(record.filePath), { recursive: true });
  writeFileSync(record.filePath, createReceiptPdf(record));
  db()
    .prepare(`INSERT INTO invoices
      (payment_id, amount, meter_id, plan, date, transaction_hash, invoice_number, brand_name, brand_logo_url, file_path)
      VALUES (@paymentId, @amount, @meterId, @plan, @date, @transactionHash, @invoiceNumber, @brandName, @brandLogoUrl, @filePath)`)
    .run(record);
  return record;
}

const receiptColumns = `payment_id as paymentId, amount, meter_id as meterId, plan, date,
  transaction_hash as transactionHash, invoice_number as invoiceNumber,
  brand_name as brandName, brand_logo_url as brandLogoUrl, file_path as filePath`;

export function getReceipt(paymentId: string): ReceiptRecord | undefined {
  return db().prepare(`SELECT ${receiptColumns} FROM invoices WHERE payment_id = ?`).get(paymentId) as
    | ReceiptRecord
    | undefined;
}

export function getLatestReceiptForMeter(meterId: string): ReceiptRecord | undefined {
  return db().prepare(`SELECT ${receiptColumns} FROM invoices WHERE meter_id = ? ORDER BY date DESC LIMIT 1`).get(meterId) as
    | ReceiptRecord
    | undefined;
}

export function readReceiptPdf(paymentId: string): Buffer | undefined {
  const receipt = getReceipt(paymentId);
  if (!receipt || !existsSync(receipt.filePath)) return undefined;
  return readFileSync(receipt.filePath);
}

export function resetReceiptsForTests() {
  db().exec("DELETE FROM invoices");
}
