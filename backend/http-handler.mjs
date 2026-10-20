import {
  changeManagerPassword,
  getAdminDataset,
  getManagedAccounts,
  getAuthStatus,
  getPublicContext,
  getCampaignView,
  getPublicDataset,
  getRuntimeHealth,
  jsonResponse,
  loginManager,
  logoutManager,
  resolveScopedAccess,
  saveManagedAccount,
  setupManagerPassword,
} from "./services/auth-store.mjs";
import {
  createOrganizationCampaign,
  getAdminCampaignConfig,
  getOrganizationCampaignList,
  saveAdminCampaignConfig,
  verifyCampaignOrganization,
} from "./services/campaign-store.mjs";
import {
  decideCampaignApplication,
  getCampaignApplications,
  refreshApplicationOrganizationVerification,
  saveApplicationSection46Verification,
  submitCampaignApplication,
  verifyCampaignApplication,
} from "./services/campaign-application-store.mjs";
import {
  appendAuditEvent,
  ensureMultiTenantMigration,
  getCampaignIdentity,
  listCampaignSummaries,
} from "./services/campaign-repositories.mjs";
import {
  getPublicCompletedCampaignIndexResponse,
  getPublicCompletedCampaignResponse,
  warmPublicCampaignArchiveCache,
} from "./services/public-campaign-archive.mjs";
import {
  getAdminSourceConfig,
  saveAdminSourceConfig,
} from "./services/source-store.mjs";
import { refreshAdminSource } from "./services/source-sync.mjs";
import { handleContactRequest } from "./services/contact.mjs";
import { answerCampaignInsightQuestion } from "./services/insight-assistant.mjs";
import {
  IngestHttpError,
  importAmbassadorRegistrations,
  ingestCampaignRecord,
  ingestManualContribution,
  validateIngestApiKey,
} from "./services/postgres-ingest.mjs";

const JSON_METHODS = new Set(["POST", "PUT", "PATCH"]);
const completedCampaignCacheWarmup = warmPublicCampaignArchiveCache().catch((error) => {
  console.error("completed_campaign_cache_warmup_failed", {
    message: error instanceof Error ? error.message : "Unknown archive cache error",
  });
});

// Audit history is useful, but an unavailable audit store must never block a
// successful database operation such as importing an ambassador directory.
async function appendAuditEventSafely(event) {
  try {
    await appendAuditEvent(event);
  } catch (error) {
    console.error("audit_event_write_failed", {
      action: event.action,
      outcome: event.outcome,
      organizationId: event.organizationId,
      campaignId: event.campaignId,
      message: error instanceof Error ? error.message : "Unknown audit error",
    });
  }
}

function matchScopedCampaignRoute(pathname, suffix = "") {
  const escapedSuffix = suffix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const expression = new RegExp(`^/api/organizations/([^/]+)/campaigns/([^/]+)${escapedSuffix}$`);
  const match = pathname.match(expression);
  if (!match) {
    return null;
  }
  return {
    organizationId: decodeURIComponent(match[1]),
    campaignId: decodeURIComponent(match[2]),
  };
}

function matchOrganizationRoute(pathname, suffix = "") {
  const escapedSuffix = suffix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const expression = new RegExp(`^/api/organizations/([^/]+)${escapedSuffix}$`);
  const match = pathname.match(expression);
  if (!match) {
    return null;
  }
  return {
    organizationId: decodeURIComponent(match[1]),
  };
}

function matchPublicCompletedCampaignRoute(pathname) {
  const match = pathname.match(/^\/api\/public\/campaigns\/([^/]+)\/([^/]+)$/);
  if (!match) return null;
  return {
    organizationId: decodeURIComponent(match[1]),
    campaignId: decodeURIComponent(match[2]),
  };
}

function matchAdminApplicationDecisionRoute(pathname) {
  const match = pathname.match(/^\/api\/admin\/applications\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/decision$/i);
  return match ? { applicationId: match[1] } : null;
}

function matchAdminApplicationVerificationRoute(pathname) {
  const match = pathname.match(/^\/api\/admin\/applications\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/organization-verification\/(refresh|section-46)$/i);
  return match ? { applicationId: match[1], action: match[2] } : null;
}

async function readRequestPayload(request) {
  if (!JSON_METHODS.has(request.method)) {
    return {};
  }

  try {
    const parsed = await request.json();
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

async function importCampaignAmbassadors(request, payload, scope) {
  const access = await resolveScopedAccess(request, {
    action: "ambassador_import",
    organizationId: scope.organizationId,
    campaignId: scope.campaignId,
    unauthorizedMessage: "נדרשת התחברות מנהל כדי לייבא שגרירים.",
  });
  if (access.error) {
    return access.error;
  }
  if (access.campaign.status === "completed") {
    return jsonResponse(409, { message: "קמפיין שהסתיים נעול לייבוא שגרירים." });
  }
  try {
    const result = await importAmbassadorRegistrations({
      organizationIdentifier: access.organization.id,
      campaignIdentifier: access.campaign.id,
      records: payload.records,
      importedBy: access.auth.email,
      sourceLabel: payload.sourceLabel || "ambassador-registration-csv",
    });
    await appendAuditEventSafely({
      user: access.auth.email,
      role: access.auth.role,
      organizationId: access.organization.id,
      campaignId: access.campaign.id,
      action: "ambassador_import",
      outcome: "success",
      detail: {
        importedCount: result.importedCount,
        duplicateRows: result.duplicateRows,
        skippedRows: result.skippedRows.length,
      },
    });
    return jsonResponse(200, result);
  } catch (error) {
    const status = error instanceof IngestHttpError ? error.status : 500;
    const message = error instanceof IngestHttpError ? error.message : "ייבוא השגרירים נכשל.";
    await appendAuditEventSafely({
      user: access.auth.email,
      role: access.auth.role,
      organizationId: access.organization.id,
      campaignId: access.campaign.id,
      action: "ambassador_import",
      outcome: "error",
      detail: { reason: message },
    });
    return jsonResponse(status, { message });
  }
}

async function addCampaignManualContribution(request, payload, scope) {
  const access = await resolveScopedAccess(request, {
    action: "campaign_update",
    organizationId: scope.organizationId,
    campaignId: scope.campaignId,
    unauthorizedMessage: "נדרשת התחברות מנהל כדי להוסיף הכפלה ידנית.",
  });
  if (access.error) {
    return access.error;
  }
  if (access.campaign.status === "completed") {
    return jsonResponse(409, { message: "קמפיין שהסתיים נעול להוספת תרומות." });
  }

  try {
    const result = await ingestManualContribution({
      organizationIdentifier: access.organization.id,
      campaignIdentifier: access.campaign.id,
      enteredBy: payload.enteredBy,
      amount: payload.amount,
      attributedAt: payload.attributedAt,
      requestId: payload.requestId,
    });
    await appendAuditEventSafely({
      user: access.auth.email,
      role: access.auth.role,
      organizationId: access.organization.id,
      campaignId: access.campaign.id,
      action: "manual_contribution_create",
      outcome: "success",
      detail: {
        transactionId: result.transaction.id,
        amount: result.transaction.totalAmount,
        source: "manual-match",
      },
    });
    return jsonResponse(result.created === false ? 200 : 201, {
      ...result,
      message: result.created === false ? "ההכפלה כבר קיימת ברשומות." : "ההכפלה נוספה לסכום הקמפיין.",
    });
  } catch (error) {
    console.error("manual_contribution_write_failed", {
      organizationId: access.organization.id,
      campaignId: access.campaign.id,
      message: error instanceof Error ? error.message : "Unknown ingestion error",
    });
    const status = error instanceof IngestHttpError ? error.status : 500;
    const message = error instanceof IngestHttpError ? error.message : "שמירת ההכפלה נכשלה.";
    await appendAuditEventSafely({
      user: access.auth.email,
      role: access.auth.role,
      organizationId: access.organization.id,
      campaignId: access.campaign.id,
      action: "manual_contribution_create",
      outcome: "error",
      detail: { reason: message },
    });
    return jsonResponse(status, { message });
  }
}

export default async (request) => {
  const url = new URL(request.url);
  const { pathname } = url;
  // Public support must remain usable even if the campaign DB needs attention.
  if (pathname === "/api/contact") return handleContactRequest(request);
  await completedCampaignCacheWarmup;
  await ensureMultiTenantMigration();

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "cache-control": "no-store",
      },
    });
  }

  if (pathname === "/api/health" && request.method === "GET") {
    const payload = await getRuntimeHealth();
    return jsonResponse(payload.ok ? 200 : 503, payload);
  }

  if (pathname === "/api/public-context" && request.method === "GET") {
    return getPublicContext(request);
  }

  if (pathname === "/api/public/campaigns" && request.method === "GET") {
    return getPublicCompletedCampaignIndexResponse(request);
  }

  if (pathname === "/api/applications" && request.method === "POST") {
    return submitCampaignApplication(request, await readRequestPayload(request));
  }

  if (pathname === "/api/applications/verify" && request.method === "POST") {
    return verifyCampaignApplication(request, await readRequestPayload(request));
  }

  const publicCompletedCampaign = matchPublicCompletedCampaignRoute(pathname);
  if (publicCompletedCampaign && request.method === "GET") {
    return getPublicCompletedCampaignResponse(
      request,
      publicCompletedCampaign.organizationId,
      publicCompletedCampaign.campaignId,
    );
  }

  if (pathname === "/api/campaign-view" && request.method === "GET") {
    return getCampaignView(request);
  }

  if (pathname === "/api/auth/status" && request.method === "GET") {
    const status = await getAuthStatus(request, { includeCampaigns: url.searchParams.get("includeCampaigns") !== "false" });
    return jsonResponse(200, {
      mode: "backend",
      ...status,
    });
  }

  if (pathname === "/api/auth/login" && request.method === "POST") {
    const payload = await readRequestPayload(request);
    return loginManager({
      email: payload.email,
      password: payload.password,
      request,
    });
  }

  if (pathname === "/api/auth/setup" && request.method === "POST") {
    const payload = await readRequestPayload(request);
    return setupManagerPassword({
      email: payload.email,
      password: payload.password,
      confirmPassword: payload.confirmPassword,
      request,
    });
  }

  if (pathname === "/api/auth/logout" && request.method === "POST") {
    return logoutManager(request);
  }

  if (pathname === "/api/auth/change-password" && request.method === "POST") {
    const payload = await readRequestPayload(request);
    return changeManagerPassword({
      request,
      currentPassword: payload.currentPassword,
      newPassword: payload.newPassword,
      confirmPassword: payload.confirmPassword,
    });
  }

  if (pathname === "/api/admin/dataset" && request.method === "GET") {
    return getAdminDataset(request);
  }

  if (pathname === "/api/admin/accounts" && request.method === "GET") {
    return getManagedAccounts(request);
  }

  if (pathname === "/api/admin/accounts" && request.method === "POST") {
    const payload = await readRequestPayload(request);
    return saveManagedAccount(request, payload.user || payload);
  }

  if (pathname === "/api/admin/applications" && request.method === "GET") {
    return getCampaignApplications(request);
  }

  const adminApplicationDecision = matchAdminApplicationDecisionRoute(pathname);
  if (adminApplicationDecision && request.method === "POST") {
    return decideCampaignApplication(
      request,
      adminApplicationDecision.applicationId,
      await readRequestPayload(request),
    );
  }

  const adminApplicationVerification = matchAdminApplicationVerificationRoute(pathname);
  if (adminApplicationVerification && request.method === "POST") {
    const payload = await readRequestPayload(request);
    return adminApplicationVerification.action === "refresh"
      ? refreshApplicationOrganizationVerification(request, adminApplicationVerification.applicationId)
      : saveApplicationSection46Verification(request, adminApplicationVerification.applicationId, payload);
  }

  if (pathname === "/api/admin/source-config" && request.method === "GET") {
    return getAdminSourceConfig(request);
  }

  if (pathname === "/api/admin/campaign-config" && request.method === "GET") {
    return getAdminCampaignConfig(request);
  }

  if (pathname === "/api/admin/source-config" && request.method === "POST") {
    const payload = await readRequestPayload(request);
    return saveAdminSourceConfig(request, payload.config || {});
  }

  if (pathname === "/api/admin/campaign-config" && request.method === "POST") {
    const payload = await readRequestPayload(request);
    return saveAdminCampaignConfig(request, payload.config || {});
  }

  if (pathname === "/api/admin/source-refresh" && request.method === "POST") {
    return refreshAdminSource(request);
  }

  const scopedManualContribution = matchScopedCampaignRoute(pathname, "/manual-contributions");
  if (scopedManualContribution && request.method === "POST") {
    const payload = await readRequestPayload(request);
    return addCampaignManualContribution(request, payload, scopedManualContribution);
  }

  const scopedInsightQuestion = matchScopedCampaignRoute(pathname, "/insights/questions");
  if (scopedInsightQuestion && request.method === "POST") {
    const payload = await readRequestPayload(request);
    return answerCampaignInsightQuestion(request, payload, scopedInsightQuestion);
  }

  const scopedIngest = matchScopedCampaignRoute(pathname, "/ingest");
  if (scopedIngest && request.method === "POST") {
    const apiKeyValidation = validateIngestApiKey(request);
    if (!apiKeyValidation.ok) {
      await appendAuditEvent({
        action: "external_ingest",
        outcome: "denied",
        detail: {
          reason: apiKeyValidation.message,
          organizationId: scopedIngest.organizationId,
          campaignId: scopedIngest.campaignId,
        },
      });
      return jsonResponse(apiKeyValidation.status, { message: apiKeyValidation.message });
    }
    try {
      const identity = await getCampaignIdentity(scopedIngest.organizationId, scopedIngest.campaignId);
      if (!identity.campaign) {
        return jsonResponse(404, { message: "Organization or campaign was not found." });
      }
      if (identity.campaign.status === "completed") {
        return jsonResponse(409, { message: "Completed campaigns are locked for new transactions." });
      }
      const payload = await readRequestPayload(request);
      const result = await ingestCampaignRecord({
        organizationIdentifier: scopedIngest.organizationId,
        campaignIdentifier: scopedIngest.campaignId,
        payload,
      });
      await appendAuditEvent({
        action: "external_ingest",
        outcome: "success",
        organizationId: result.organization.id,
        campaignId: result.campaign.id,
        detail: {
          importBatchId: result.importBatch.id,
          transactionId: result.transaction.id,
          sourceTransactionKey: result.transaction.sourceTransactionKey,
          sourceLabel: result.importBatch.sourceLabel,
        },
      });
      return jsonResponse(result.created === false ? 200 : 201, result);
    } catch (error) {
      const status = error instanceof IngestHttpError ? error.status : 500;
      const message = error instanceof IngestHttpError ? error.message : "Failed to ingest the external record.";
      await appendAuditEvent({
        action: "external_ingest",
        outcome: "error",
        detail: {
          reason: message,
          organizationId: scopedIngest.organizationId,
          campaignId: scopedIngest.campaignId,
        },
      });
      return jsonResponse(status, { message });
    }
  }

  const scopedPublicDataset = matchScopedCampaignRoute(pathname, "/public-dataset");
  if (scopedPublicDataset && request.method === "GET") {
    return getPublicDataset(request, scopedPublicDataset);
  }

  const scopedDataset = matchScopedCampaignRoute(pathname, "/dataset");
  if (scopedDataset && request.method === "GET") {
    return getAdminDataset(request, scopedDataset);
  }

  const scopedSource = matchScopedCampaignRoute(pathname, "/source");
  if (scopedSource && request.method === "GET") {
    return getAdminSourceConfig(request, scopedSource);
  }
  if (scopedSource && ["POST", "PUT"].includes(request.method)) {
    const payload = await readRequestPayload(request);
    return saveAdminSourceConfig(request, payload.config || {}, scopedSource);
  }

  const scopedRefresh = matchScopedCampaignRoute(pathname, "/source/refresh");
  if (scopedRefresh && request.method === "POST") {
    return refreshAdminSource(request, scopedRefresh);
  }

  const scopedAmbassadorImport = matchScopedCampaignRoute(pathname, "/ambassadors/import");
  if (scopedAmbassadorImport && request.method === "POST") {
    const payload = await readRequestPayload(request);
    return importCampaignAmbassadors(request, payload, scopedAmbassadorImport);
  }

  const scopedCampaign = matchScopedCampaignRoute(pathname, "");
  if (scopedCampaign && request.method === "GET") {
    return getAdminCampaignConfig(request, scopedCampaign);
  }
  if (scopedCampaign && ["POST", "PUT"].includes(request.method)) {
    const payload = await readRequestPayload(request);
    return saveAdminCampaignConfig(request, payload.config || {}, scopedCampaign);
  }

  const scopedOrganizationVerification = matchScopedCampaignRoute(pathname, "/organization-verification");
  if (scopedOrganizationVerification && request.method === "POST") {
    const payload = await readRequestPayload(request);
    return verifyCampaignOrganization(request, payload, scopedOrganizationVerification);
  }

  const orgCampaigns = matchOrganizationRoute(pathname, "/campaigns");
  if (orgCampaigns && request.method === "GET") {
    return getOrganizationCampaignList(request, orgCampaigns.organizationId);
  }

  if (orgCampaigns && request.method === "POST") {
    const payload = await readRequestPayload(request);
    return createOrganizationCampaign(request, orgCampaigns.organizationId, payload.config || payload);
  }

  return jsonResponse(404, { message: "הנתיב המבוקש לא נמצא." });
};
