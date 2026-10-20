import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  OrganizationVerificationError,
  nonprofitVerificationIsApprovalReady,
  normalizeSection46Confirmation,
  verifyOrganizationAgainstOfficialRegistry,
} from "../backend/services/organization-verification.mjs";

test("official organization verification maps registered association and proper-management approval", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const resourceId = new URL(url).searchParams.get("resource_id");
    const records = resourceId === "be5b7935-3922-45d4-9638-08871b17ec95"
      ? [{ "שם עמותה בעברית": "עמותה לדוגמה", "סטטוס עמותה": "רשומה", "תאריך רישום עמותה": "01/01/2020", "תאריך עדכון סטטוס": "01/01/2026" }]
      : [{ "האם יש אישור": "נחתם אישור", "שנת האישור": 2025, "תאריך עדכון אחרון של רשומה": "01/01/2025" }];
    return new Response(JSON.stringify({ success: true, result: { records } }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const result = await verifyOrganizationAgainstOfficialRegistry("580-000-001");
    assert.equal(result.registrationNumber, "580000001");
    assert.equal(result.registry.status, "verified");
    assert.equal(result.properManagement.status, "verified");
    assert.equal(result.section46.status, "not_checked");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("section 46 cannot be marked as ready without an official-confirmation expiry", () => {
  assert.throws(() => normalizeSection46Confirmation({ status: "confirmed", taxFileNumber: "123" }, "admin@example.org"), OrganizationVerificationError);
  const section46 = normalizeSection46Confirmation({ status: "confirmed", taxFileNumber: "123", expiresAt: "2099-12-31" }, "admin@example.org");
  assert.equal(nonprofitVerificationIsApprovalReady({ registry: { status: "verified" }, properManagement: { status: "verified" }, section46 }), true);
  assert.equal(nonprofitVerificationIsApprovalReady({ registry: { status: "verified" }, properManagement: { status: "verified" }, section46: { ...section46, expiresAt: "2000-01-01" } }), false);
});

test("campaign registry keeps the organization verification fields when it refreshes", async () => {
  const source = await readFile(new URL("../backend/services/campaign-store.mjs", import.meta.url), "utf8");
  assert.match(source, /config\.organization = \{\s*\.\.\.\(config\.organization \|\| \{\}\)/);
});
