import { Router, type NextFunction, type Request, type Response } from "express";
import * as crypto from "crypto";
import * as StellarSdk from "@stellar/stellar-sdk";
import { stellarService } from "../lib/stellar.js";
import {
  registerWebhook,
  unregisterWebhook,
  getWebhookUrls,
  getWebhooksByProvider,
  getAllWebhooks,
  getWebhookDeliveries,
} from "../lib/webhookRegistry.js";
import { asyncHandler } from "../lib/asyncHandler.js";
import { validateRequest } from "../lib/validation.js";
import { requireAdminKey } from "../middleware/adminAuth.js";
import { logger } from "../lib/logger.js";
import { activeMeters, paymentVolume } from "../lib/metrics.js";
import { z } from "zod";
import { SmsPaymentWebhookSchema } from "../lib/validation.js";
import { touchMeterActivity } from "../lib/meterHealth.js";

export const webhookRouter = Router();

/**
 * Verify the HMAC-SHA256 signature sent by the telecom partner.
 * Header: X-Webhook-Signature: sha256=<hex>
 */
export function verifySignature(rawBody: Buffer, signature: string): boolean {
  const secret = process.env.TELECOM_WEBHOOK_SECRET;
  // An empty body is never a legitimate signed delivery (#1128).
  if (!secret || !rawBody || rawBody.length === 0) return false;
  if (typeof signature !== "string" || signature.length === 0) return false;
  const expected = Buffer.from(
    "sha256=" + crypto.createHmac("sha256", secret).update(rawBody).digest("hex"),
  );
  const provided = Buffer.from(signature);
  // timingSafeEqual throws on length mismatch; treat that as a failed check.
  if (provided.length !== expected.length) return false;
  return crypto.timingSafeEqual(expected, provided);
}

/**
 * Middleware: reject empty bodies with 400 and verify the HMAC signature over
 * the exact raw request bytes before any parsing/validation of the payload.
 * An empty body is never allowed to reach (or bypass) signature verification.
 */
export function requireWebhookSignature(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
  if (!rawBody || rawBody.length === 0) {
    return res
      .status(400)
      .json({ error: "Request body must not be empty", code: "EMPTY_BODY" });
  }
  const signature = req.headers["x-webhook-signature"];
  if (typeof signature !== "string" || signature.length === 0) {
    return res
      .status(401)
      .json({ error: "Missing webhook signature", code: "UNAUTHORIZED" });
  }
  if (!verifySignature(rawBody, signature)) {
    return res
      .status(401)
      .json({ error: "Invalid webhook signature", code: "UNAUTHORIZED" });
  }
  return next();
}

/**
 * Extract provider_id from request. Requires X-Provider-ID header.
 */
function getProviderId(req: any): string | null {
  return (req.headers["x-provider-id"] as string) || null;
}

/**
 * POST /api/webhooks/sms-payment
 *
 * Payload from telecom partner:
 *   { "meter_id": "METER1", "amount_xlm": 5.0 }
 *
 * Triggers make_payment on-chain using the admin keypair as payer.
 */
webhookRouter.post(
  "/sms-payment",
  requireWebhookSignature,
  validateRequest({ body: SmsPaymentWebhookSchema }),
  asyncHandler(async (req, res) => {
    const { meter_id, amount_xlm, plan } = req.body;

    const stroops = BigInt(Math.round(amount_xlm * 10_000_000));
    const hash = await stellarService.invoke("make_payment", [
      StellarSdk.nativeToScVal(meter_id, { type: "symbol" }),
      StellarSdk.nativeToScVal(process.env.ADMIN_PUBLIC_KEY!, {
        type: "address",
      }),
      StellarSdk.nativeToScVal(stroops, { type: "i128" }),
      StellarSdk.nativeToScVal({ [plan]: null }),
    ]);
    touchMeterActivity(meter_id); // #1290
    paymentVolume.inc(amount_xlm);
    return res.status(200).json({ hash });
  }),
);

/**
 * POST /api/webhooks/low-balance
 *
 * Register webhook URL for low-balance notifications.
 * Providers can configure their webhook endpoint to receive alerts
 * when a customer's meter balance drops below the threshold.
 * Requires X-Admin-Key header.
 *
 * Requires X-Provider-ID header to scope webhooks per provider.
 *
 * Payload:
 *   { "webhook_url": "https://example.com/webhook", "secret": "optional-signing-secret" }
 *
 * Every registered webhook is signed. Outbound low-balance webhook calls
 * carry an `X-Signature-256: sha256=<hex>` header computed as
 * HMAC-SHA256(secret, raw body). If `secret` is omitted, one is generated
 * server-side. Either way the secret is returned exactly once, in this
 * endpoint's response — it is never exposed by GET /api/webhooks or any
 * other endpoint, so store it securely to verify inbound deliveries.
 *   { "webhook_url": "https://example.com/webhook", "secret": "optional-signing-secret" }
 *
 * Closes #516. Closes #688.
 */
webhookRouter.post(
  "/low-balance",
  requireAdminKey,
  validateRequest({
    body: z.object({
      webhook_url: z.string().url("Invalid webhook URL format"),
      secret: z.string().min(16, "Secret must be at least 16 characters").optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const providerId = getProviderId(req);
    if (!providerId) {
      return res.status(400).json({
        error: "X-Provider-ID header is required",
        code: "MISSING_PROVIDER_ID",
      });
    }

    const { webhook_url, secret } = req.body as {
      webhook_url: string;
      secret?: string;
    };

    const record = registerWebhook(providerId, webhook_url, secret);
    const secretHash = crypto.createHash("sha256").update(record.secret).digest("hex");

    logger.info("Low-balance webhook registered", {
      provider_id: providerId,
      webhook_url,
      secretHash,
    });

    return res.status(200).json({
      message: "Webhook registered successfully",
      webhook_url,
      provider_id: providerId,
      id: record.id,
      created_at: record.created_at,
      secret: record.secret,
      secret_notice:
        "Store this secret now — it will not be shown again. Use it to verify the X-Signature-256 header on inbound deliveries.",
    });
  }),
);

/**
 * DELETE /api/webhooks/low-balance
 *
 * Unregister a webhook URL for low-balance notifications.
 * Requires X-Provider-ID header.
 *
 * Payload:
 *   { "webhook_url": "https://example.com/webhook" }
 *
 * Closes #516.
 */
webhookRouter.delete(
  "/low-balance",
  validateRequest({
    body: z.object({
      webhook_url: z.string().url("Invalid webhook URL format"),
    }),
  }),
  asyncHandler(async (req, res) => {
    const providerId = getProviderId(req);
    if (!providerId) {
      return res.status(400).json({
        error: "X-Provider-ID header is required",
        code: "MISSING_PROVIDER_ID",
      });
    }

    const { webhook_url } = req.body;

    const deleted = unregisterWebhook(providerId, webhook_url);
    if (!deleted) {
      return res.status(404).json({
        error: "Webhook not found for this provider",
        code: "NOT_FOUND",
      });
    }

    logger.info("Low-balance webhook unregistered", {
      provider_id: providerId,
      webhook_url,
    });

    return res.status(200).json({
      message: "Webhook unregistered successfully",
      webhook_url,
      provider_id: providerId,
    });
  }),
);

/**
 * GET /api/webhooks — admin-only; returns all registered webhooks with audit fields.
 */
webhookRouter.get(
  "/",
  requireAdminKey,
  asyncHandler(async (_req, res) => {
    const records = getAllWebhooks();
    return res.status(200).json({ webhooks: records, count: records.length });
  }),
);

/**
 * GET /api/webhooks/:id/deliveries — last 50 delivery attempts for a webhook.
 */
webhookRouter.get(
  "/:id/deliveries",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ error: "Invalid webhook id", code: "VALIDATION_ERROR" });
    }
    const deliveries = getWebhookDeliveries(id);
    return res.status(200).json({ deliveries, count: deliveries.length });
  }),
);
