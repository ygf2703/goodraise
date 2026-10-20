import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("dashboard template does not contain mojibake separators", async () => {
  const template = await readFile(new URL("../apps/web/src/compat/dashboard-controller.js", import.meta.url), "utf8");
  assert.doesNotMatch(template, /Â|Ã/);
});

test("dashboard labels data freshness from the source snapshot rather than the latest donation", async () => {
  const template = await readFile(new URL("../apps/web/src/compat/dashboard-controller.js", import.meta.url), "utf8");
  assert.match(template, /const datasetFreshnessAt = getDatasetFreshnessIso\(\);/);
  assert.match(template, /payload\.generatedAt \|\| payload\.meta\?\.fetchedAt/);
  assert.match(template, /עדכון נתונים אחרון/);
});

test("public prize navigation resolves the live campaign instead of keeping embedded demo data", async () => {
  const template = await readFile(new URL("../apps/web/src/compat/dashboard-controller.js", import.meta.url), "utf8");
  const authStore = await readFile(new URL("../backend/services/auth-store.mjs", import.meta.url), "utf8");
  assert.match(template, /getCampaignViewEndpoint\(window\.location\.href\)/);
  assert.match(template, /await navigateToPage\(targetPage, \{ updateHistory: true \}\)/);
  assert.match(authStore, /campaignConfig: buildPublicCampaignConfig\(context\.config\)/);
  assert.match(template, /state\.auth\.publicDatasetStatus === "unavailable"/);
});

test("prize rankings exclude campaign ambassadors who do not participate in the competition", async () => {
  const template = await readFile(new URL("../apps/web/src/compat/dashboard-controller.js", import.meta.url), "utf8");
  assert.match(template, /state.prizeModel.excludedAmbassadors/);
  assert.doesNotMatch(template, /מועדון הכדורגל מכבי תל אביב|לזכרו של כליל קמחי/);
  assert.match(template, /function buildPrizeCompetitionLeaderboard\(rows\)/);
  assert.match(template, /const leaderboard = buildPrizeCompetitionLeaderboard\(referenceRows\);/);
  assert.match(template, /!isPrizeCompetitionEligibleAmbassador\(ambassador\)/);
});

test("manager dashboard provides filtered ambassador fundraising reports and CSV export", async () => {
  const template = await readFile(new URL("../apps/web/src/compat/dashboard-controller.js", import.meta.url), "utf8");
  assert.match(template, /function buildAmbassadorFundraisingReport\(\)/);
  assert.match(template, /filterRows\(state\.rows, \{ includeAmbassador: false \}\)\.forEach/);
  assert.match(template, /buildAmbassadorPersonalUrl\(record\),\s*\n\s*record\.raisedAmount/);
  assert.match(template, /data-project-action="export-ambassador-report"/);
  assert.match(template, /data-project-action="export-zero-fundraising-ambassadors"/);
  assert.match(template, /ambassadors-zero-fundraising\.csv/);
  assert.match(template, /<th scope="col">מייל<\/th><th scope="col">טלפון<\/th>/);
});

test("prize dashboard calculates a sprint winner from a precise selected time window", async () => {
  const template = await readFile(new URL("../apps/web/src/compat/dashboard-controller.js", import.meta.url), "utf8");
  const layout = await readFile(new URL("../apps/web/src/components/InsightsPanel.tsx", import.meta.url), "utf8");
  assert.match(layout, /id="time-from-filter"/);
  assert.match(layout, /id="time-to-filter"/);
  assert.match(template, /function computeSprintStandings\(referenceRows\)/);
  assert.match(template, /תמונת מצב ספרינט/);
  assert.match(template, /חלון ספרינט:/);
});

test("prize rankings use every successful campaign donation and isolate only the sprint window", async () => {
  const template = await readFile(new URL("../apps/web/src/compat/dashboard-controller.js", import.meta.url), "utf8");
  assert.match(template, /function getPrizeScopeRows\(\)/);
  assert.match(template, /row\.status !== "success"/);
  assert.match(template, /configuredDates\.has\(row\.date\)/);
  assert.match(template, /function getSprintScopeRows\(\)/);
  assert.match(template, /computeSprintStandings\(getSprintScopeRows\(\)\)/);
  assert.match(template, /if \(publicPage\) \{\s*const loaded = await loadPublicDataset\(/);
});

test("campaign prize settings persist and display a sprint prize separately from uploaded prize tables", async () => {
  const template = await readFile(new URL("../apps/web/src/compat/dashboard-controller.js", import.meta.url), "utf8");
  assert.match(template, /id="sprint-prize-input"/);
  assert.match(template, /sprintPrize: String\(model\.sprintPrize \|\| ""\)\.trim\(\)/);
  assert.match(template, /פרס הספרינט/);
  assert.match(template, /העלאת קובץ פרסים אינה מוחקת אותו/);
});

test("campaign marketing keeps matching terms separate from manual matching entries and generates shareable copy", async () => {
  const template = await readFile(new URL("../apps/web/src/compat/dashboard-controller.js", import.meta.url), "utf8");
  assert.match(template, /matchingEnabled: false/);
  assert.match(template, /matchingDurationMinutes: 60/);
  assert.match(template, /marketing: cloneSerializable\(builder\.marketing\)/);
  assert.match(template, /data-builder-action="start-matching-countdown"/);
  assert.match(template, /data-matching-countdown/);
  assert.match(template, /function getCampaignMarketingCopy\(/);
  assert.match(template, /WhatsApp —/);
  assert.match(template, /ציטוט להודעה לעיתונות/);
  assert.match(template, /פרטי קמפיין/);
  assert.match(template, /הודעה לעיתונות — תבנית מלאה/);
  assert.match(template, /data-builder-action="copy-marketing-copy"/);
  assert.match(template, /project-match-banner/);
});

test("campaign organization verification gives the manager a clear official-registry result", async () => {
  const template = await readFile(new URL("../apps/web/src/compat/dashboard-controller.js", import.meta.url), "utf8");
  assert.match(template, /data-builder-action="verify-organization"/);
  assert.match(template, /בודק מול משרד המשפטים/);
  assert.match(template, /לא נמצאה עמותה רשומה עם מספר זה/);
  assert.match(template, /לעמותה אין אישור ניהול תקין/);
  assert.match(template, /סעיף 46 אינו זמין לאימות אוטומטי/);
  assert.match(template, /\.\.\.\(item\.config\.organization \|\| \{\}\)/);
});

test("direct donation campaigns keep the designed public page without ambassadors or rewards", async () => {
  const template = await readFile(new URL("../apps/web/src/compat/dashboard-controller.js", import.meta.url), "utf8");
  assert.match(template, /"donation_page"/);
  assert.match(template, /עמוד תרומה ישיר/);
  assert.match(template, /סכום קבוע או סכום ידני/);
  assert.match(template, /rewardsMode \|\| directDonationMode \? "" : `<label class="form-label">/);
  assert.match(template, /settings\.showRecurring && !rewardsMode && !directDonationMode/);
});
