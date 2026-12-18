import { auditLog } from "./audit.js";
import { sendEmail } from "./mailer.js";

const MAX_ACTIVE_KEYS = 2;

export function getActiveAdminKeys(): string[] {
  return (process.env.ADMIN_API_KEY ?? "")
    .split(",")
    .map((key) => key.trim())
    .filter(Boolean)
    .slice(0, MAX_ACTIVE_KEYS);
}

export async function rotateOldestAdminKey(): Promise<{ removedKeyHint: string; activeKeys: number }> {
  const keys = getActiveAdminKeys();
  if (keys.length < 2) {
    throw new Error("A second active admin key is required before rotation");
  }

  const removed = keys[0];
  const remaining = keys.slice(1);
  process.env.ADMIN_API_KEY = remaining.join(",");

  auditLog({
    timestamp: new Date().toISOString(),
    method: "POST",
    path: "/api/admin/keys/rotate",
    params: { removedKeyHint: `...${removed.slice(-4)}`, activeKeys: remaining.length },
    ip: "internal",
    keyHint: `...${remaining[0].slice(-4)}`,
  });

  const recipient = process.env.ADMIN_NOTIFICATION_EMAIL;
  if (recipient) {
    await sendEmail({
      to: recipient,
      subject: "SolarGrid admin API key rotated",
      text: `The oldest admin API key was removed at ${new Date().toISOString()}. ${remaining.length} active key remains.`,
      html: `<p>The oldest admin API key was removed at ${new Date().toISOString()}.</p><p>${remaining.length} active key remains.</p>`,
    });
  }

  return { removedKeyHint: `...${removed.slice(-4)}`, activeKeys: remaining.length };
}
