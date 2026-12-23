import "dotenv/config";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { parse, specifiedRules, validate } from "graphql";
import { WebSocketServer } from "ws";
import { useServer } from "graphql-ws/use/ws";
import { createRequire } from "module";
import express, { NextFunction, Request, Response } from "express";
import cors from "cors";
import mqtt from "mqtt";
import { statSync } from "node:fs";
import timeout from "connect-timeout";
import helmet from "helmet";
import compression from "compression";
import swaggerUi from "swagger-ui-express";
import YAML from "yamljs";
import rateLimit from "express-rate-limit";
import * as OpenApiValidator from "express-openapi-validator";

import { stellarService, server, NETWORK_PASSPHRASE } from "./lib/stellar.js";
import { createMeterRouter } from "./routes/meters.js";
import { paymentsRouter } from "./routes/payments.js";
import { invoiceRouter, receiptsRouter } from "./routes/receipts.js";
import { certificatesRouter } from "./routes/certificates.js";
import { createMeterQrRouter } from "./routes/meterQr.js";
import { webhookRouter } from "./routes/webhooks.js";
import { complianceRouter, complianceMonitor } from "./routes/compliance.js";
import { benchmarkingRouter } from "./routes/benchmarking.js";
import { educationRouter } from "./routes/education.js";
import { auditRouter } from "./routes/audit.js";
import { socialRouter } from "./routes/social.js";
import { startLeaderboardScheduler } from "./lib/social.js";
import { achievementsRouter, leaderboardsRouter } from "./routes/gamification.js";
import { smsPreferencesRouter, smsNotificationsRouter } from "./routes/smsNotifications.js";
import { meterDepreciationRouter } from "./routes/meterDepreciation.js";
import { startDepreciationMonitor } from "./lib/meterDepreciation.js";
import { congestionRouter } from "./routes/congestion.js";
import { meterConfigRouter } from "./routes/meterConfig.js";
import { locationalPricingRouter } from "./routes/locationalPricing.js";
import { startLocationalPricing } from "./lib/locationalPricing.js";
import { anonymousAuthRouter } from "./routes/anonymousAuth.js";
import { marketTradeAnalyticsRouter } from "./routes/marketTradeAnalytics.js";
import { statsRouter } from "./routes/stats.js";
import { collaboratorRouter } from "./routes/collaborators.js";
import { allowlistRouter } from "./routes/allowlist.js";
import { adminLoginRouter } from "./routes/adminLogin.js";
import { adminKeysRouter } from "./routes/adminKeys.js";
import { creditTierWebhookRouter } from "./routes/creditTierWebhooks.js";
import { metricsRouter } from "./routes/metrics.js";
import { providerRouter } from "./routes/provider.js";
import { smsConfigRouter } from "./routes/smsConfig.js";
import { clientErrorsRouter } from "./routes/clientErrors.js";
import { loadBalancingRouter } from "./routes/loadBalancing.js";
import { twoFactorRouter } from "./routes/twoFactor.js";
import { tradingRouter, attachTradingWebSocket } from "./routes/trading.js";
import { orderBookRouter, attachOrderBookWebSocket } from "./routes/orderBook.js";
import { pushSubscriptionsRouter } from "./routes/pushSubscriptions.js";
import { solarRouter } from "./routes/solar.js";
import { weatherRouter } from "./routes/weather.js";
import { demandResponseBaselineHistoryRouter } from "./routes/demandResponseBaselineHistory.js";
import { usageEventsRouter } from "./routes/usageEvents.js";
import { analyticsRouter } from "./routes/analytics.js";
import { createMarketAnalyticsRouter } from "./routes/marketAnalytics.js";
import { insightsRouter } from "./routes/insights.js";
import { graphqlRouter, attachGraphQLWebSocket } from "./routes/graphql.js";
import { usageRouter } from "./routes/usage.js";
import { meterMapRouter } from "./routes/meterMap.js";
import { delegatesRouter } from "./routes/delegates.js";
import { apiKeysRouter } from "./routes/apiKeys.js";
import { apiVersioning } from "./middleware/apiVersioning.js";
import { meterHealthRouter } from "./routes/meterHealth.js";
import { twinDiffRouter } from "./routes/twinDiff.js";
import { startTwinDivergenceMonitor } from "./lib/twinDiff.js";
import { adminMeterOpsRouter } from "./routes/adminMeterOps.js";
import { createAdminContractPauseRouter, getContractPaused } from "./routes/adminContractPause.js";
import { emergencyContactsRouter } from "./routes/emergencyContacts.js";
import { supportTicketsRouter } from "./routes/supportTickets.js";
import { creditScoreRouter } from "./routes/creditScore.js";
import { predictionRouter } from "./routes/prediction.js";
import { billingRouter } from "./routes/billing.js";
import forecastRouter from "./routes/forecast.js";
import { competitionsRouter } from "./routes/competitions.js";
import { challengesRouter, startChallengeScheduler } from "./routes/challenges.js";
import { createDisasterRecoveryRouter } from "./routes/disasterRecovery.js";
import { communitiesRouter } from "./routes/communities.js";
import { createGovernanceRouter } from "./routes/governance.js";
import { smartHomeRouter } from "./routes/smartHome.js";
import { voiceAssistantRouter } from "./routes/voiceAssistant.js";
import { startVoiceTokenPruner, stopVoiceTokenPruner } from "./lib/voiceAssistant.js";
import { outagesRouter } from "./routes/outages.js";
import { widgetsRouter } from "./routes/widgets.js";
import arbitrageBotRouter from "./routes/arbitrageBot.js";
import { startBillingScheduler, startInstallmentScheduler } from "./lib/billing.js";
import { startCompetitionScheduler } from "./lib/competitions.js";
import { startEnergyForecastRetraining } from "./lib/energyForecast.js";
import { initPriceHeatmap, startPriceSimulation } from "./lib/priceHeatmap.js";
import { consumptionAnalyticsRouter } from "./routes/consumptionAnalytics.js";
import { recsRouter } from "./routes/recs.js";
import { leasesRouter } from "./routes/leases.js";
import { chatbotRouter } from "./routes/chatbot.js";
import { complianceReportsRouter } from "./routes/complianceReports.js";
import { portfolioRouter } from "./routes/portfolio.js";
import { vppRouter } from "./routes/vpp.js";
import { startVppCapacityRefresh } from "./lib/vpp.js";
import { gridServicesRouter } from "./routes/gridServices.js";
import { setRelaySender, startSmartHomeScheduler } from "./lib/smartHome.js";
import { startHealthMonitor } from "./lib/meterHealth.js";
import { startResilienceMonitor } from "./lib/gridResilience.js";
import { gridResilienceRouter } from "./routes/gridResilience.js";
import { microgridRouter } from "./routes/microgrid.js";
import { privacyRouter } from "./routes/privacy.js";
import { sendRelayCommand, startIoTBridge, stopIoTBridge } from "./iot/bridge.js";
import { isMqttConnected, isMqttBrokerHealthy } from "./iot/mqttClient.js";
import { startLimitWatcher } from "./iot/limitWatcher.js";
import { startScheduleExecutor } from "./iot/scheduleExecutor.js";
import { startSelfHealing, stopSelfHealing } from "./iot/selfHealing.js";
import { logger } from "./lib/logger.js";
import { runWithRequestId } from "./lib/requestContext.js";
import { requestLogger } from "./lib/requestLogger.js";
import { register, updateSqlitePoolMetrics } from "./lib/metrics.js";
import { readLimiter, writeLimiter, paymentsLimiter } from "./middleware/rateLimit.js";
import { payerRateLimiter } from "./middleware/payerRateLimit.js";
import { globalRateLimiter } from "./middleware/globalRateLimit.js";
import { sanitiseBody } from "./middleware/sanitise.js";
import { validateContentType } from "./middleware/validateContentType.js";
import requestLoggerMiddleware from "./middleware/requestLogger.js";
import { tracingMiddleware } from "./middleware/tracing.js";
import { shutdownTracing } from "./lib/tracing.js";
import { getCircuitState } from "./lib/circuitBreaker.js";
import {
  countDeadLetterEvents,
  getUsageEventPoolStatus,
  initUsageEventStore,
  startUsageEventRetryWorker,
  startUsageCompactionWorker,
} from "./lib/usageEvents.js";
import { initMeterNotesStore, getMeterNotesPoolStatus } from "./lib/meterNotes.js";
import { getUsageHistoryPoolStatus } from "./lib/usageHistory.js";
import { closeAllDatabases } from "./lib/databaseLifecycle.js";
import { getReqId } from "./lib/requestContext.js";
import { exportRouter } from "./routes/export.js";
import { pricingRouter } from "./routes/pricing.js";
import { carbonCreditsRouter } from "./routes/carbonCredits.js";
import { p2pTradingRouter } from "./routes/p2pTrading.js";
import { startOfferExpiryJob, handleOrderExpired } from "./lib/offerExpiryJob.js";
import { tradeEvents } from "./lib/p2pTrading.js";
import { adminDashboardRouter } from "./routes/adminDashboard.js";
import { adminAlertsRouter } from "./routes/adminAlerts.js";
import { adminMqttDlqRouter } from "./routes/adminMqttDlq.js";
import { paymentHistoryRouter } from "./routes/paymentHistory.js";
import { adminHealthReportsRouter } from "./routes/adminHealthReports.js";
import { startWeeklyHealthDigestScheduler } from "./lib/healthDigest.js";
import { startAnomalyRetraining } from "./lib/anomalyDetection.js";
import { createMeterAnomaliesRouter } from "./routes/meterAnomalies.js";
import { startPricingScheduler } from "./lib/dynamicPricing.js";
// Issue #696: Import idempotency cleanup for graceful shutdown
import { _stopEvictionTimer } from "./middleware/idempotency.js";
import { buildHealthResponse } from "./lib/health.js";
import { buildCorsConfig, isCorsOriginAllowedByConfig } from "./config/cors.js";
import { startTheftMonitor } from "./lib/theftDetection.js";
import { workOrdersRouter } from "./routes/workOrders.js";
import { surveysRouter } from "./routes/surveys.js";
import { lifespanRouter } from "./routes/lifespan.js";
import { meterLifespanReportRouter } from "./routes/meterLifespanReport.js";
import { capacityPlanningRouter } from "./routes/capacityPlanning.js";
import { storageOptimizationRouter } from "./routes/storageOptimization.js";
import { impactRouter } from "./routes/impact.js";
import { rateLimitTiersRouter } from "./routes/rateLimitTiers.js";
import { tieredRateLimiter } from "./middleware/tieredRateLimit.js";
import { shadowsRouter } from "./routes/shadows.js";
import { meterFirmwareRouter } from "./routes/meterFirmware.js";
import { adminBulkRegisterRouter } from "./routes/adminBulkRegister.js";
import { forecastDashboardRouter } from "./routes/forecastDashboard.js";
// #1046: federated learning coordinator
import { federatedRouter } from "./routes/federated.js";
import { startFederatedCoordinator, stopFederatedCoordinator } from "./lib/federatedLearning.js";
// Climate risk assessment
import { climateRiskRouter } from "./routes/climateRisk.js";
import { lakeRouter, adminLakeRouter } from "./routes/lake.js";
import { adminAuditRouter } from "./routes/adminAudit.js";
import { adminWebhookQueueRouter } from "./routes/adminWebhookQueue.js";
import { adminFleetStreamRouter } from "./routes/adminFleetStream.js";
import { ensureWebhookQueueWorker } from "./lib/webhookQueue.js";
import { stakingRouter } from "./routes/staking.js";
import { startAutoCompoundKeeper } from "./lib/stakingAutoCompound.js";
import { getStakerInfo } from "./lib/staking.js";
import { quantumMigrationRouter } from "./routes/quantumMigration.js";

// â”€â”€ Rate-limit config â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Closes #539: all env-var parsing lives in config/rateLimits.ts; this file
// imports the parsed values so there is a single source of truth shared with
// middleware/rateLimit.ts.
import {
  RATE_LIMIT_WINDOW_MS,
  RATE_LIMIT_MAX,
  PAYMENTS_RATE_LIMIT_MAX,
  RATE_LIMIT_MESSAGE,
} from "./config/rateLimits.js";

// â”€â”€ Bootstrap â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const _require = createRequire(import.meta.url);
const { version } = _require("../../package.json") as { version: string };

const REQUIRED_ENV = [
  "CONTRACT_ID",
  "ADMIN_SECRET_KEY",
  "ADMIN_API_KEY",
  "MQTT_BROKER",
];
const missing = REQUIRED_ENV.filter((k) => !process.env[k]);
if (!process.env.STELLAR_RPC_URL && !process.env.STELLAR_RPC_URLS) {
  missing.push("STELLAR_RPC_URL (or STELLAR_RPC_URLS)");
}
if (missing.length > 0) {
  logger.fatal(
    { missing },
    "Missing required environment variables. Copy backend/.env.example to backend/.env.",
  );
  process.exit(1);
}

const PORT = process.env.PORT ?? 3001;
const BODY_LIMIT = process.env.REQUEST_BODY_LIMIT ?? "100kb";
const STARTED_AT = Date.now();

const corsConfig = buildCorsConfig({
  origins: process.env.FRONTEND_ORIGINS ?? process.env.CORS_ORIGINS ?? process.env.FRONTEND_ORIGIN,
  pattern: process.env.FRONTEND_ORIGIN_PATTERN,
  isProduction: process.env.NODE_ENV === "production",
  warn: (message) => logger.warn(message),
});

const app = express();
app.use(cors({
  origin: (origin, callback) => {
    if (isCorsOriginAllowedByConfig(origin, corsConfig)) {
      callback(null, true);
    } else {
      callback(new Error(`Origin ${origin} is not allowed by CORS`));
    }
  },
  exposedHeaders: [
  "RateLimit-Limit", "RateLimit-Remaining", "RateLimit-Reset",
  "X-RateLimit-Limit", "X-RateLimit-Remaining", "X-RateLimit-Reset",
  "X-RateLimit-Policy", "Retry-After",
  // #1384: API versioning headers
  "API-Version", "Deprecation", "Sunset", "Link",
  ],
}));
// #1384: /api/v1/* and /api/v2/* are rewritten to the /api/* routers below;
// v1 (and the unversioned alias) get Deprecation/Sunset headers, v2 gets the
// ISO-8601 / snake_case / {data, meta} response shape.
app.use(apiVersioning);
app.use(globalRateLimiter);
app.use(
  express.json({
    // Keep the exact bytes for webhook HMAC verification.
    verify: (req, _res, buf) => {
      (req as unknown as { rawBody?: Buffer }).rawBody = buf;
    },
  }),
);

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

interface MeterFirmware {
  meterId: string;
  firmwareVersion: string;
  reportedAt: string;
}

app.use(complianceMonitor);
app.use("/api/compliance", complianceRouter);
app.use("/api/benchmarking", benchmarkingRouter);
app.use("/api/education", educationRouter);
app.use("/api/meters", paymentHistoryRouter);
app.use("/api/meters", invoiceRouter);
app.use("/api/receipts", receiptsRouter);
app.use("/api/meters", createMeterRouter(stellarService));
app.use("/api/payments", paymentsRouter);
app.use("/api/webhooks", webhookRouter);
app.use("/api/lake", lakeRouter);
app.use("/api/algos", algosRouter);
app.use("/api/batch", batchRouter);
app.use("/api/audit", auditRouter);
app.use("/api/social", socialRouter);
startLeaderboardScheduler();
// #996: energy consumption gamification (achievements, leaderboards)
app.use("/api/achievements", achievementsRouter);
app.use("/api/leaderboards", leaderboardsRouter);
const firmwareByMeter = new Map<string, MeterFirmware>();

const LATEST_FIRMWARE_VERSION = process.env.LATEST_FIRMWARE_VERSION || '1.0.0';

function isOutdated(version: string): boolean {
  return version !== LATEST_FIRMWARE_VERSION;
}

app.use("/api/admin", writeLimiter, adminLoginRouter);
app.use("/api/admin", adminLakeRouter);
app.use("/api/admin", adminAuditRouter);
// #1327: quantum-migration status for existing meters
app.use("/api/admin", quantumMigrationRouter(stellarService));
app.use("/api/admin", writeLimiter, adminKeysRouter);
// #1387: credit-tier change webhook registrations (admin only)
app.use("/api/admin/credit-webhooks", writeLimiter, creditTierWebhookRouter);
app.use("/api/meters/map", meterMapRouter);
app.use("/api/keys", writeLimiter, apiKeysRouter);
app.use("/api/meters", meterHealthRouter);
// #1309: digital twin diff (GET /api/meters/:id/twin/diff) and 15-minute divergence check
app.use("/api/meters", twinDiffRouter);
startTwinDivergenceMonitor();
// #1308 / #1310: admin tamper history, MQTT rate-limit stats
app.use("/api/admin/meters", adminMeterOpsRouter);
app.use("/api/admin", writeLimiter, createAdminContractPauseRouter(stellarService));
app.use("/api/users/emergency-contacts", emergencyContactsRouter);
app.use("/api/users", writeLimiter, creditScoreRouter);
app.use("/api/meters", predictionRouter);
// #982: weather-aware forecast endpoint (GET /api/meters/:meterId/forecast)
app.use("/api/meters", createWeatherForecastRouter());
// #1398: flagged consumption hours (GET /api/meters/:id/anomalies)
app.use("/api/meters", createMeterAnomaliesRouter());
// #983: appliance breakdown endpoint (GET /api/meters/:meterId/appliances)
app.use("/api/meters", createApplianceRouter());
startHealthMonitor();
// #998: meter lifespan & depreciation tracking
app.use("/api/meters", meterDepreciationRouter);
// #1312: downloadable branded meter lifespan report
app.use("/api/meters", meterLifespanReportRouter);
startDepreciationMonitor();
// #1055: meter configuration backup & restore
app.use("/api/meter-config", writeLimiter, meterConfigRouter);
// #1057: real-time locational marginal pricing (zone loads come from /api/congestion)
app.use("/api/congestion", congestionRouter);
app.use("/api/pricing", locationalPricingRouter);
startLocationalPricing();
// #1058: anonymous meter authentication (blind-signature credentials)
app.use("/api/anon-auth", writeLimiter, anonymousAuthRouter);
// Body parsing above makes payer/owner available before this limiter runs.
// Missing payer identities remain governed by the global IP limiter.
app.use("/api", createMeterOperationsRouter(stellarService));
app.use("/api/meters", payerRateLimiter, createMeterRouter(stellarService));
app.use("/api/payments", payerRateLimiter, writeLimiter, paymentsRouter);
app.use("/api/export", exportRouter);
app.use("/api/certificates", certificatesRouter);
app.use("/api/delegates", writeLimiter, delegatesRouter);
app.use("/api/webhooks", writeLimiter, webhookRouter);
app.use("/api/allowlist", writeLimiter, allowlistRouter);
app.use("/api/collaborators", collaboratorRouter);
app.use("/api/sms-config", smsConfigRouter);
// #997: SMS notifications for non-smartphone users
app.use("/api/users", smsPreferencesRouter);
app.use("/api/sms-notifications", writeLimiter, smsNotificationsRouter);
app.use("/api/client-errors", writeLimiter, clientErrorsRouter);
app.use("/api/push", writeLimiter, pushSubscriptionsRouter);
app.use("/api/metrics", metricsRouter);
app.use("/api/email-notifications", emailNotificationsRouter);
app.use("/api/solar", solarRouter);
app.use("/api/weather", weatherRouter);
app.use("/api/usage-events", usageEventsRouter);
app.use("/api/demand-response", demandResponseBaselineHistoryRouter);
app.use("/api/usage", usageRouter);
app.use("/api/analytics/market", createMarketAnalyticsRouter(initUsageEventStore));
app.use("/api/analytics", analyticsRouter);
app.use("/api/meters", insightsRouter);
app.use("/api/graphql", graphqlRouter);
app.use("/graphql", graphqlRouter);
app.use("/api/provider", providerRouter);
// #901–#904: widgets, billing, competitions, smart home
app.use("/api/widgets", widgetsRouter);
app.use("/api/backtest", backtestRouter);
app.use("/api/billing", writeLimiter, billingRouter);
app.use("/api/competitions", competitionsRouter);
// #1059: gamified energy challenges
app.use("/api/challenges", challengesRouter);
startChallengeScheduler();
// #1060: disaster recovery automation
const disasterRecoveryRouter = createDisasterRecoveryRouter();
app.use("/api/dr", disasterRecoveryRouter);
app.use("/api/disaster-recovery", disasterRecoveryRouter);
app.use("/api/communities", communitiesRouter);
// #1329: DAO treasury multi-sig signers + pending approvals
app.use("/api/governance", readLimiter, createGovernanceRouter());
// #968: Customer support ticketing
app.use("/api/tickets", writeLimiter, supportTicketsRouter);
app.use("/api/smart-home", smartHomeRouter);
// #989: voice assistant (Alexa / Google Assistant) skill endpoints
app.use("/api/voice", readLimiter, voiceAssistantRouter);
app.use("/api/voice/payments", writeLimiter, voiceAssistantRouter);
startVoiceTokenPruner();
app.use("/api/forecast", forecastRouter);
// #1079: meter lifespan extension recommendations
app.use("/api/lifespan", tieredRateLimiter, lifespanRouter);
// #1050: predictive grid capacity planning
app.use("/api/capacity-planning", capacityPlanningRouter);
// #1053: energy storage optimization AI
app.use("/api/storage-optimization", storageOptimizationRouter);
// #1054: social impact measurement
app.use("/api/impact", impactRouter);
// #1080: tiered API rate limiting (tier definitions, usage, subscriptions)
app.use("/api/rate-limits", rateLimitTiersRouter);
// #1081: meter device shadows (desired vs reported state)
app.use("/api/shadows", tieredRateLimiter, shadowsRouter);
// #1304: OTA firmware progress (GET /api/meters/:id/firmware/status)
app.use("/api/meters", meterFirmwareRouter);
// #1306: CSV / QR bulk meter registration
app.use("/api/admin/meters", writeLimiter, adminBulkRegisterRouter);
// #1082: 7-day energy forecasting dashboard
app.use("/api/forecast-dashboard", tieredRateLimiter, forecastDashboardRouter);
// #1046: federated learning (local training + privacy-preserving aggregation)
app.use("/api/federated", writeLimiter, federatedRouter);
startFederatedCoordinator();
// Climate risk assessment for solar infrastructure
app.use("/api/climate-risk", readLimiter, climateRiskRouter);
setRelaySender(sendRelayCommand);
// Initialize heatmap system (#922)
initPriceHeatmap();
startPriceSimulation();
startBillingScheduler();
startInstallmentScheduler();
startCompetitionScheduler();
startEnergyForecastRetraining();
// #982: retrain the weather-aware forecasting model alongside the consumption model
startWeatherForecastRetraining();
// #983: retrain the appliance disaggregation model
startApplianceDisaggregationRetraining();
startSmartHomeScheduler();
// #877: dynamic pricing
app.use("/api/pricing", pricingRouter);
startPricingScheduler();
// #878: carbon credit tracking
app.use("/api/carbon-credits", carbonCreditsRouter);
// #879: P2P energy trading
app.use("/api/p2p", p2pTradingRouter);
// #935: order book
app.use("/api/orderbook", orderBookRouter);
// #999: P2P energy trading market analytics
app.use("/api/market/analytics", marketTradeAnalyticsRouter);
// #880: admin dashboard
app.use("/api/admin", writeLimiter, adminHealthReportsRouter);
app.use("/api/admin/dashboard", adminDashboardRouter);
app.use("/api/admin/alerts", adminAlertsRouter);
// #1383: durable webhook queue inspection + manual retry
app.use("/api/admin/webhooks/queue", writeLimiter, adminWebhookQueueRouter);
ensureWebhookQueueWorker();
// #1385: live fleet event stream (SSE)
app.use("/api/admin/fleet", adminFleetStreamRouter);
// #1389: staking positions + auto-compound keeper (runs once per epoch)
app.use("/api/staking", stakingRouter);
startAutoCompoundKeeper(stellarService, getStakerInfo);
// #941: grid resilience scoring
app.use("/api/grid", gridResilienceRouter);
app.use("/api/grid-services", gridServicesRouter);
// #932: microgrid management
app.use("/api/microgrids", microgridRouter);
startResilienceMonitor();
// #939: energy data privacy controls
app.use("/api/privacy", writeLimiter, privacyRouter);
// #991: contractor/technician portal
app.use("/api/work-orders", writeLimiter, workOrdersRouter);
// #994: customer satisfaction surveys
app.use("/api/surveys", writeLimiter, surveysRouter);

// #1064: Regulatory sandbox mode. The sandbox middleware tags every request
// with its sandbox context so downstream compliance flows can isolate
// sandbox traffic from production. Sandbox routes are only mounted when the
// sandbox environment is explicitly enabled.
app.use(sandboxMiddleware);
if (isSandboxEnabled()) {
  app.use("/api/sandbox", writeLimiter, sandboxRouter);
  logger.info("Regulatory sandbox mode enabled");
}

// #979: scheduled maintenance windows
app.use("/api/maintenance", writeLimiter, maintenanceRouter);
startMaintenanceScheduler();

// #976: grid outage detection and notifications
app.use("/api/outages", writeLimiter, outagesRouter);

// #985: automatic meter firmware updates (OTA)
app.use("/api/firmware", writeLimiter, firmwareRouter);

// â”€â”€ Health â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

const mqttUrl = process.env.MQTT_URL || 'mqtt://localhost:1883';
const mqttClient = mqtt.connect(mqttUrl);

mqttClient.on('connect', () => {
  mqttClient.subscribe('meters/+/telemetry');
});

mqttClient.on('message', (topic: string, payload: Buffer) => {
  try {
    const data = JSON.parse(payload.toString());
    const parts = topic.split('/');
    const meterId = data.meterId || parts[1];
    if (!meterId) {
      return;
    }
    if (typeof data.firmware_version === 'string' && data.firmware_version.length > 0) {
      const record = recordFirmware(meterId, data.firmware_version);
      if (isOutdated(record.firmwareVersion)) {
        console.warn(
          `Meter ${meterId} is running outdated firmware ${record.firmwareVersion} (latest ${LATEST_FIRMWARE_VERSION})`
        );
      }
    }
  } catch (err) {
    console.error('Failed to parse MQTT payload', err);
  }
});

app.get('/api/meters/firmware-report', (_req: Request, res: Response) => {
  const report = Array.from(firmwareByMeter.values()).map((record) => ({
    ...record,
    outdated: isOutdated(record.firmwareVersion),
  }));
  res.json({
    latestFirmwareVersion: LATEST_FIRMWARE_VERSION,
    meters: report,
  });
});

app.get('/api/meters/:meterId/firmware', (req: Request, res: Response) => {
  const record = firmwareByMeter.get(req.params.meterId);
  if (!record) {
    return res.status(404).json({ error: 'No firmware version recorded for meter' });
  }
  res.json({
    ...record,
    outdated: isOutdated(record.firmwareVersion),
    latestFirmwareVersion: LATEST_FIRMWARE_VERSION,
  });
});

app.get('/api/health', async (_req: Request, res: Response) => {
  // #1381 — surface the on-chain emergency pause flag (null if RPC unreachable).
  const contractPaused = await getContractPaused(stellarService);
  // #1302: surface MQTT broker health from the PING/PONG probe.
  const mqttHealthy = isMqttBrokerHealthy();
  res.json({ status: 'ok', contractPaused, mqtt: { connected: isMqttConnected(), healthy: mqttHealthy } });
});

const httpServer = createServer(app);
startDataLakeWorker(initUsageEventStore());
startVppCapacityRefresh();
attachTradingWebSocket(httpServer);
attachOrderBookWebSocket(httpServer);
attachWidgetLiveUpdates(httpServer);

const graphQLWsServer = new WebSocketServer({ server: httpServer, path: "/api/graphql" });
useServer(
  {
    schema,
    onSubscribe: (_ctx, message) => {
      const { query, variables, operationName } = message.payload;
      if (!query) throw new Error("GraphQL query is required");
      const document = parse(query);
      const errors = validate(schema, document, specifiedRules);
      if (errors.length) return errors;
      return {
        schema,
        document,
        rootValue,
        contextValue: createContext(),
        variableValues: variables,
        operationName,
      };
    },
  },
  graphQLWsServer,
);

httpServer.listen(PORT, () => {
  logger.info({ port: PORT, network: process.env.STELLAR_NETWORK ?? "testnet" }, "SolarGrid backend started");
  startUsageEventRetryWorker();
  startAnomalyRetraining();
  startWeeklyHealthDigestScheduler();
  logger.info("SolarGrid backend listening", { port: PORT });
  startLimitWatcher(stellarService);
  startScheduleExecutor(stellarService);
  try {
    startIoTBridge();
  } catch (err) {
    logger.error("Failed to start IoT bridge", { err });
  }
  try {
    startSelfHealing();
  } catch (err) {
    logger.error("Failed to start self-healing system", { err });
  }
  try {
    startDiagnosticResultListener();
  } catch (err) {
    logger.error("Failed to start diagnostic result listener", { err });
  }
});
attachTradingWebSocket(httpServer);
attachOrderBookWebSocket(httpServer);
attachWidgetLiveUpdates(httpServer);
attachGraphQLWebSocket(httpServer);

httpServer.listen(PORT, () => {
  console.log(`Backend listening on port ${PORT}`);
  startTheftMonitor();
  startEventIndexer();
tradeEvents.on("order:expired", handleOrderExpired);
startOfferExpiryJob();
  startRecommendationWorker();
});

export { app, pool, recordFirmware, isOutdated, firmwareByMeter, stopVoiceTokenPruner, stopFederatedCoordinator, stopSelfHealing };

// #923: Arbitrage Trading Bot
app.use("/api/arbitrage", arbitrageBotRouter);

// #928: AI energy consumption pattern analysis
app.use("/api/analytics/patterns", consumptionAnalyticsRouter);

// #927: Renewable Energy Credit marketplace
app.use("/api/recs", recsRouter);
app.use("/api/leases", leasesRouter);
app.use("/api/chatbot", chatbotRouter);
app.use("/api/reports", complianceReportsRouter);

// #926: Energy portfolio management
app.use("/api/portfolio", portfolioRouter);

// #925: Virtual power plant aggregation
app.use("/api/vpp", vppRouter);

// #1006: Meter Network Topology Visualization
import { networkTopologyRouter } from "./routes/networkTopology.js";
app.use("/api/network", networkTopologyRouter);

// #1005: White-Label Provider Customization
import { providersBrandingRouter } from "./routes/providersBranding.js";
app.use("/api/providers", providersBrandingRouter);

// #1004: Blockchain Transaction History Explorer
import { transactionsRouter } from "./routes/transactions.js";
app.use("/api/transactions", transactionsRouter);

// #1065: Energy Certificate Authority
import { energyCertificatesRouter } from "./routes/energyCertificates.js";
app.use("/api/energy-certificates", writeLimiter, energyCertificatesRouter);

// #1066: Meter Behavioral Economics Nudges
import { nudgesRouter } from "./routes/nudges.js";
app.use("/api/nudges", nudgesRouter);

// #1068: Energy Commons Management
import { commonsRouter } from "./routes/commons.js";
app.use("/api/commons", writeLimiter, commonsRouter);
