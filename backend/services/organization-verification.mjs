const DATA_GOV_API = "https://data.gov.il/api/3/action";
const REGISTERED_ASSOCIATIONS_RESOURCE = "be5b7935-3922-45d4-9638-08871b17ec95";
const PROPER_MANAGEMENT_RESOURCE = "cb12ac14-7429-4268-bc03-460f48157858";
export const SECTION_46_SIMULATOR_URL = "https://www.gov.il/he/service/confirmation-of-donations";

const registrySourceUrl = "https://data.gov.il/he/datasets/ministry_of_justice/moj-amutot/be5b7935-3922-45d4-9638-08871b17ec95";
const managementSourceUrl = "https://data.gov.il/he/datasets/ministry_of_justice/moj-amutot/cb12ac14-7429-4268-bc03-460f48157858";

export class OrganizationVerificationError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = "OrganizationVerificationError";
    this.status = status;
  }
}

export function normalizeRegistrationNumber(value) {
  return String(value || "").replace(/\D/g, "").slice(0, 9);
}

function text(value) {
  return String(value || "").trim();
}

function parseRecordList(payload) {
  return Array.isArray(payload?.result?.records) ? payload.result.records : [];
}

async function queryOfficialDataset(resourceId, field, registrationNumber) {
  const params = new URLSearchParams({
    resource_id: resourceId,
    filters: JSON.stringify({ [field]: registrationNumber }),
    limit: "50",
  });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch(`${DATA_GOV_API}/datastore_search?${params.toString()}`, {
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`Government dataset returned ${response.status}.`);
    const payload = await response.json();
    if (payload?.success !== true) throw new Error("Government dataset did not confirm a successful query.");
    return parseRecordList(payload);
  } finally {
    clearTimeout(timeout);
  }
}

function managementRecord(records) {
  return [...records].sort((left, right) => Number(right["שנת האישור"] || 0) - Number(left["שנת האישור"] || 0))[0] || null;
}

function isSignedApproval(value) {
  return text(value).includes("נחתם אישור");
}

/** Queries Ministry of Justice public datasets only. Section 46 remains deliberately separate. */
export async function verifyOrganizationAgainstOfficialRegistry(registrationNumber) {
  const normalized = normalizeRegistrationNumber(registrationNumber);
  if (!/^\d{9}$/.test(normalized)) {
    throw new OrganizationVerificationError("יש להזין מספר עמותה בן 9 ספרות כדי לבצע בדיקה רשמית.");
  }
  const checkedAt = new Date().toISOString();
  try {
    const [registryRows, managementRows] = await Promise.all([
      queryOfficialDataset(REGISTERED_ASSOCIATIONS_RESOURCE, "מספר עמותה", normalized),
      queryOfficialDataset(PROPER_MANAGEMENT_RESOURCE, "מספר עמותה", normalized),
    ]);
    const registry = registryRows[0] || null;
    const management = managementRecord(managementRows);
    const registered = text(registry?.["סטטוס עמותה"]) === "רשומה";
    const properManagementApproved = isSignedApproval(management?.["האם יש אישור"]);
    return {
      registrationNumber: normalized,
      checkedAt,
      registry: registry
        ? {
            status: registered ? "verified" : "not_valid",
            legalName: text(registry["שם עמותה בעברית"]),
            registryStatus: text(registry["סטטוס עמותה"]),
            registeredAt: text(registry["תאריך רישום עמותה"]),
            statusUpdatedAt: text(registry["תאריך עדכון סטטוס"]),
            sourceUrl: registrySourceUrl,
          }
        : { status: "not_found", sourceUrl: registrySourceUrl },
      properManagement: management
        ? {
            status: properManagementApproved ? "verified" : "not_valid",
            approvalStatus: text(management["האם יש אישור"]),
            approvalYear: Number(management["שנת האישור"] || 0) || null,
            recordUpdatedAt: text(management["תאריך עדכון אחרון של רשומה"]),
            sourceUrl: managementSourceUrl,
          }
        : { status: "not_found", sourceUrl: managementSourceUrl },
      section46: { status: "not_checked", sourceUrl: SECTION_46_SIMULATOR_URL },
    };
  } catch (error) {
    if (error instanceof OrganizationVerificationError) throw error;
    throw new OrganizationVerificationError("לא הצלחנו להגיע למאגר הרשמי כרגע. אפשר לנסות שוב מאוחר יותר.", 503);
  }
}

export function normalizeSection46Confirmation(raw = {}, actorEmail = "") {
  const status = text(raw.status).toLowerCase();
  if (!['confirmed', 'not_confirmed'].includes(status)) {
    throw new OrganizationVerificationError("יש לבחור אם נמצא אישור סעיף 46 תקף.");
  }
  const taxFileNumber = text(raw.taxFileNumber).replace(/\s/g, "").slice(0, 20);
  const reference = text(raw.reference).slice(0, 200);
  const expiresAt = text(raw.expiresAt);
  if (status === "confirmed" && !taxFileNumber) {
    throw new OrganizationVerificationError("נדרש מספר תיק מס הכנסה מהסימולטור הרשמי של סעיף 46.");
  }
  if (status === "confirmed" && !/^\d{4}-\d{2}-\d{2}$/.test(expiresAt)) {
    throw new OrganizationVerificationError("נדרש תאריך תוקף של אישור סעיף 46.");
  }
  if (expiresAt && Number.isNaN(Date.parse(`${expiresAt}T23:59:59Z`))) {
    throw new OrganizationVerificationError("תאריך תוקף סעיף 46 אינו תקין.");
  }
  return {
    status,
    taxFileNumber,
    reference,
    expiresAt,
    confirmedAt: new Date().toISOString(),
    confirmedBy: actorEmail,
    sourceUrl: SECTION_46_SIMULATOR_URL,
  };
}

export function nonprofitVerificationIsApprovalReady(verification) {
  const current = verification && typeof verification === "object" ? verification : {};
  const expiry = text(current.section46?.expiresAt);
  const notExpired = expiry && Date.parse(`${expiry}T23:59:59Z`) >= Date.now();
  return current.registry?.status === "verified"
    && current.properManagement?.status === "verified"
    && current.section46?.status === "confirmed"
    && Boolean(notExpired);
}
