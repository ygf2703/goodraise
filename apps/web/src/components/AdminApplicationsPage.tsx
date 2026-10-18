import { useEffect, useMemo, useRef, useState } from "react";

import { requestJson } from "../api";
import { requestSession, type ManagerSession } from "../auth-gate";
import { Button, ButtonLink } from "./Button";
import { useRouteLifecycle } from "../route-lifecycle";
import { beginPageBusy, navigateSite } from "../../../../work/assets/page-feedback.js";

interface CampaignApplication {
  id: string;
  referenceCode: string;
  status: string;
  applicantName: string;
  applicantEmail: string;
  applicantPhone: string;
  organizationName: string;
  organizationType: string;
  organizationRegistrationNumber: string;
  organizationVerification: {
    checkedAt?: string;
    registry?: { status?: string; legalName?: string; registryStatus?: string; sourceUrl?: string };
    properManagement?: { status?: string; approvalStatus?: string; approvalYear?: number | null; sourceUrl?: string };
    section46?: { status?: string; taxFileNumber?: string; reference?: string; expiresAt?: string; sourceUrl?: string };
  };
  campaignName: string;
  category: string;
  purpose: string;
  story: string;
  targetAmount: number;
  currencyCode: string;
  publicLinks: string[];
  externalProviderStatus: string;
  externalProviderUrl: string;
  adminNotifiedAt: string;
  notificationError: string;
  reviewNote: string;
  approvedOrganizationId: string;
  approvedCampaignId: string;
  reviewedAt: string;
  createdAt: string;
}

interface OrganizationOption {
  id: string;
  slug: string;
  name: string;
}

const statusLabels: Record<string, string> = {
  submitted: "ממתינה לבדיקה",
  under_review: "בבדיקה",
  approved: "אושרה",
  rejected: "נדחתה",
  changes_requested: "נדרשו שינויים",
  withdrawn: "נמשכה",
};

const organizationTypeLabels: Record<string, string> = {
  private: "יוזמה פרטית",
  community: "יוזמה קהילתית",
  nonprofit: "עמותה או מלכ״ר",
  business: "עסק או חברה",
  other: "אחר",
};

const providerLabels: Record<string, string> = {
  existing: "קיים עמוד אצל ספק חיצוני",
  needs_setup: "נדרש להקים חיבור לספק",
  not_sure: "עדיין לא ידוע",
};

const verificationLabels: Record<string, string> = {
  verified: "אומת במקור הרשמי",
  not_valid: "לא תקין לפי המקור הרשמי",
  not_found: "לא נמצאה רשומה",
  confirmed: "אושר ידנית מול רשות המסים",
  not_confirmed: "לא נמצא אישור",
  not_checked: "טרם נבדק",
};

function formatDate(value: string) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("he-IL", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

export function AdminApplicationsPage() {
  const route = useRouteLifecycle();
  const decisionPending = useRef(false);
  const decisionAbort = useRef<AbortController | null>(null);
  const endDecision = useRef<(() => void) | null>(null);
  const [session, setSession] = useState<ManagerSession | null>(null);
  const [applications, setApplications] = useState<CampaignApplication[]>([]);
  const [organizations, setOrganizations] = useState<OrganizationOption[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [message, setMessage] = useState("טוענים בקשות…");
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [organizationSelections, setOrganizationSelections] = useState<Record<string, string>>({});
  const [section46Inputs, setSection46Inputs] = useState<Record<string, { status: string; taxFileNumber: string; reference: string; expiresAt: string }>>({});
  const [busyId, setBusyId] = useState("");
  const [busyAction, setBusyAction] = useState("");
  const [decisionMessage, setDecisionMessage] = useState<{ id: string; text: string; error: boolean } | null>(null);
  const [filter, setFilter] = useState("pending");

  useEffect(() => {
    if (route.paused) return;
    const abort = new AbortController();
    void requestSession(abort.signal).then(async ({ response, payload }) => {
      if (!response.ok || !payload.authenticated) {
        const returnTo = `${window.location.pathname}${window.location.search}`;
        navigateSite(`/login?returnTo=${encodeURIComponent(returnTo)}`, { replace: true });
        return;
      }
      setSession(payload);
      if (!payload.permissions?.siteAdmin) {
        setStatus("error");
        setMessage("רק מנהלי האתר יכולים לצפות בבקשות לפתיחת קמפיין.");
        return;
      }
      const result = await requestJson<{ applications?: CampaignApplication[]; organizations?: OrganizationOption[]; message?: string }>("/api/admin/applications", {}, abort.signal);
      if (!result.response.ok) throw new Error(result.payload.message || "טעינת הבקשות נכשלה.");
      setApplications(result.payload.applications || []);
      setOrganizations(result.payload.organizations || []);
      setStatus("ready");
      setMessage("");
    }).catch((error) => {
      if (!abort.signal.aborted) {
        setStatus("error");
        setMessage(error instanceof Error ? error.message : "טעינת הבקשות נכשלה.");
      }
    });
    return () => { abort.abort(); decisionAbort.current?.abort(); endDecision.current?.(); };
  }, [route.paused]);

  useEffect(() => { if (!route.paused && status !== "loading") route.ready(); }, [status, route.paused, route.ready]);

  const visible = useMemo(() => applications.filter((application) => filter === "all"
    || (filter === "pending" ? ["submitted", "under_review"].includes(application.status) : application.status === filter)), [applications, filter]);

  const decide = async (application: CampaignApplication, action: "approve" | "reject") => {
    if (decisionPending.current) return;
    const reviewNote = notes[application.id]?.trim() || "";
    if (action === "reject" && reviewNote.length < 3) {
      setMessage("כדי לדחות בקשה יש להוסיף הסבר קצר בשדה ההערה.");
      return;
    }
    const confirmation = action === "approve"
      ? `לאשר את ${application.referenceCode}? הפעולה תיצור ארגון, טיוטת קמפיין וגישת מנהל/ת ארגון.`
      : `לדחות את ${application.referenceCode}?`;
    if (!window.confirm(confirmation)) return;
    decisionPending.current = true;
    const abort = new AbortController();
    decisionAbort.current = abort;
    endDecision.current = beginPageBusy(action === "approve" ? "מאשרים ופותחים טיוטה…" : "שומרים את הדחייה…");
    setBusyId(application.id);
    setBusyAction(action);
    setDecisionMessage(null);
    setMessage(action === "approve" ? "יוצרים את הקמפיין והגישה…" : "שומרים את ההחלטה…");
    try {
      const { response, payload } = await requestJson<{ application?: CampaignApplication; message?: string; emailDelivered?: boolean }>(
        `/api/admin/applications/${encodeURIComponent(application.id)}/decision`,
        { method: "POST", body: { action, reviewNote, organizationId: organizationSelections[application.id] || "" } }, abort.signal,
      );
      if (!response.ok || !payload.application) throw new Error(payload.message || "שמירת ההחלטה נכשלה.");
      setApplications((current) => current.map((item) => item.id === application.id ? payload.application! : item));
      const result = `${application.referenceCode}: ${payload.message || "ההחלטה נשמרה."}${payload.emailDelivered === false ? " מייל העדכון למגיש/ה לא נשלח ויש ליצור קשר ידנית." : ""}`;
      setMessage(result);
      setDecisionMessage({ id: application.id, text: result, error: false });
    } catch (error) {
      if (!abort.signal.aborted) {
        const result = error instanceof Error ? error.message : "שמירת ההחלטה נכשלה.";
        setMessage(result);
        setDecisionMessage({ id: application.id, text: result, error: true });
      }
    } finally {
      endDecision.current?.();
      endDecision.current = null;
      decisionPending.current = false;
      setBusyId("");
      setBusyAction("");
    }
  };

  const updateApplication = (next: CampaignApplication) => {
    setApplications((current) => current.map((item) => item.id === next.id ? next : item));
  };

  const refreshVerification = async (application: CampaignApplication) => {
    setBusyId(application.id);
    setMessage("בודקים מול מאגרי משרד המשפטים…");
    try {
      const { response, payload } = await requestJson<{ application?: CampaignApplication; message?: string }>(
        `/api/admin/applications/${encodeURIComponent(application.id)}/organization-verification/refresh`, { method: "POST" },
      );
      if (!response.ok || !payload.application) throw new Error(payload.message || "בדיקת העמותה נכשלה.");
      updateApplication(payload.application);
      setMessage(payload.message || "בדיקת העמותה הושלמה.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "בדיקת העמותה נכשלה.");
    } finally {
      setBusyId("");
    }
  };

  const saveSection46 = async (application: CampaignApplication) => {
    const input = section46Inputs[application.id] || { status: "confirmed", taxFileNumber: "", reference: "", expiresAt: "" };
    setBusyId(application.id);
    setMessage("שומרים את תוצאת בדיקת סעיף 46…");
    try {
      const { response, payload } = await requestJson<{ application?: CampaignApplication; message?: string }>(
        `/api/admin/applications/${encodeURIComponent(application.id)}/organization-verification/section-46`, { method: "POST", body: input },
      );
      if (!response.ok || !payload.application) throw new Error(payload.message || "שמירת סעיף 46 נכשלה.");
      updateApplication(payload.application);
      setMessage(payload.message || "תוצאת סעיף 46 נשמרה.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "שמירת סעיף 46 נכשלה.");
    } finally {
      setBusyId("");
    }
  };

  return <div id="goodraise-application-root" className="admin-applications-root" dir="rtl">

    <main id="main" className="admin-applications-main" tabIndex={-1}>
      <header className="admin-applications-heading">
        <div>
          <span>Site administration</span>
          <h1>בקשות לפתיחת קמפיין</h1>
          <p>כאן מאשרים בקשה מאומתת לפני שנוצרים ארגון, קמפיין או חשבון ניהול.</p>
        </div>
        <ButtonLink href="/admin/users" variant="secondary">משתמשים והרשאות</ButtonLink>
      </header>

      <div className="admin-application-filters" role="group" aria-label="סינון בקשות">
        {[{ id: "pending", label: "ממתינות" }, { id: "approved", label: "אושרו" }, { id: "rejected", label: "נדחו" }, { id: "all", label: "הכול" }].map((item) =>
          <button key={item.id} type="button" className={filter === item.id ? "is-active" : ""} onClick={() => setFilter(item.id)}>{item.label}</button>)}
      </div>
      <div className={`admin-applications-message${status === "error" ? " is-error" : ""}`} role="status">{message}</div>

      {status === "ready" && !visible.length && <div className="admin-applications-empty">אין בקשות בתצוגה הזו.</div>}
      <div className="admin-applications-list">
        {visible.map((application) => {
          const reviewable = ["submitted", "under_review"].includes(application.status);
          return <article className="admin-application-card" key={application.id}>
            <header>
              <div>
                <span className={`admin-application-status is-${application.status}`}>{statusLabels[application.status] || application.status}</span>
                <h2>{application.campaignName}</h2>
                <p><span dir="ltr">{application.referenceCode}</span> · הוגשה {formatDate(application.createdAt)}</p>
              </div>
              <strong>{application.targetAmount.toLocaleString("he-IL")} ₪</strong>
            </header>
            <dl className="admin-application-details">
              <div><dt>מגיש/ה</dt><dd>{application.applicantName}<br /><a href={`mailto:${application.applicantEmail}`}>{application.applicantEmail}</a><br /><a href={`tel:${application.applicantPhone}`}>{application.applicantPhone}</a></dd></div>
              <div><dt>התארגנות</dt><dd>{application.organizationName}<br />{organizationTypeLabels[application.organizationType] || application.organizationType}{application.organizationRegistrationNumber && <><br /><span dir="ltr">{application.organizationRegistrationNumber}</span></>}</dd></div>
              <div><dt>קטגוריה</dt><dd>{application.category}</dd></div>
              <div><dt>חיבור לתרומות</dt><dd>{providerLabels[application.externalProviderStatus] || application.externalProviderStatus}{application.externalProviderUrl && <><br /><a href={application.externalProviderUrl} target="_blank" rel="noreferrer">פתיחת עמוד התרומות</a></>}</dd></div>
            </dl>
            <section className="admin-application-copy">
              <h3>מטרת הקמפיין</h3>
              <p>{application.purpose}</p>
              {application.story && <><h3>הסיפור</h3><p>{application.story}</p></>}
              {!!application.publicLinks.length && <div className="admin-application-links">{application.publicLinks.map((link) => <a href={link} target="_blank" rel="noreferrer" key={link}>קישור מצורף</a>)}</div>}
            </section>
            {application.organizationType === "nonprofit" && <section className="admin-application-verification" aria-label="אימות עמותה">
              <div>
                <h3>אימות עמותה</h3>
                <p>הבדיקה הרשמית מאמתת רישום וניהול תקין מול מאגרי משרד המשפטים. סעיף 46 נשמר רק לאחר בדיקה בסימולטור רשות המסים.</p>
              </div>
              <div className="admin-application-verification-status">
                <p><strong>רישום:</strong> {verificationLabels[application.organizationVerification?.registry?.status || "not_checked"] || "טרם נבדק"}{application.organizationVerification?.registry?.legalName && ` · ${application.organizationVerification.registry.legalName}`}</p>
                <p><strong>ניהול תקין:</strong> {verificationLabels[application.organizationVerification?.properManagement?.status || "not_checked"] || "טרם נבדק"}{application.organizationVerification?.properManagement?.approvalYear ? ` · ${application.organizationVerification.properManagement.approvalYear}` : ""}</p>
                <p><strong>סעיף 46:</strong> {verificationLabels[application.organizationVerification?.section46?.status || "not_checked"] || "טרם נבדק"}{application.organizationVerification?.section46?.expiresAt ? ` · בתוקף עד ${application.organizationVerification.section46.expiresAt}` : ""}</p>
              </div>
              <button type="button" className="button-ghost" disabled={busyId === application.id} onClick={() => void refreshVerification(application)}>בדיקה מול מאגרי משרד המשפטים</button>
              <div className="admin-application-verification-fields">
                <label>תוצאת סימולטור סעיף 46
                  <select value={section46Inputs[application.id]?.status || (application.organizationVerification?.section46?.status === "not_confirmed" ? "not_confirmed" : "confirmed")} onChange={(event) => setSection46Inputs((current) => ({ ...current, [application.id]: { ...(current[application.id] || { taxFileNumber: application.organizationVerification?.section46?.taxFileNumber || "", reference: application.organizationVerification?.section46?.reference || "", expiresAt: application.organizationVerification?.section46?.expiresAt || "" }), status: event.target.value } }))}>
                    <option value="confirmed">נמצא אישור תקף</option>
                    <option value="not_confirmed">לא נמצא אישור</option>
                  </select>
                </label>
                <label>מספר תיק מס הכנסה
                  <input dir="ltr" inputMode="numeric" value={section46Inputs[application.id]?.taxFileNumber ?? application.organizationVerification?.section46?.taxFileNumber ?? ""} onChange={(event) => setSection46Inputs((current) => ({ ...current, [application.id]: { ...(current[application.id] || { status: "confirmed", reference: application.organizationVerification?.section46?.reference || "", expiresAt: application.organizationVerification?.section46?.expiresAt || "" }), taxFileNumber: event.target.value } }))} />
                </label>
                <label>תוקף אישור
                  <input type="date" dir="ltr" value={section46Inputs[application.id]?.expiresAt ?? application.organizationVerification?.section46?.expiresAt ?? ""} onChange={(event) => setSection46Inputs((current) => ({ ...current, [application.id]: { ...(current[application.id] || { status: "confirmed", taxFileNumber: application.organizationVerification?.section46?.taxFileNumber || "", reference: application.organizationVerification?.section46?.reference || "" }), expiresAt: event.target.value } }))} />
                </label>
                <label>מספר אסמכתה <small>אופציונלי</small>
                  <input dir="ltr" maxLength={200} value={section46Inputs[application.id]?.reference ?? application.organizationVerification?.section46?.reference ?? ""} onChange={(event) => setSection46Inputs((current) => ({ ...current, [application.id]: { ...(current[application.id] || { status: "confirmed", taxFileNumber: application.organizationVerification?.section46?.taxFileNumber || "", expiresAt: application.organizationVerification?.section46?.expiresAt || "" }), reference: event.target.value } }))} />
                </label>
                <button type="button" className="button-ghost" disabled={busyId === application.id} onClick={() => void saveSection46(application)}>שמירת סעיף 46</button>
                <a href={application.organizationVerification?.section46?.sourceUrl || "https://www.gov.il/he/service/confirmation-of-donations"} target="_blank" rel="noreferrer">פתיחת הסימולטור הרשמי</a>
              </div>
            </section>}
            {application.notificationError && !application.adminNotifiedAt && <p className="admin-application-warning">הודעת המייל למנהלי האתר נכשלה: {application.notificationError}</p>}
            {decisionMessage?.id === application.id && <p role="status" className={decisionMessage.error ? "admin-application-warning" : "admin-application-decision"}>{decisionMessage.text}</p>}
            {reviewable ? <fieldset disabled={Boolean(busyId)} className="admin-application-review">
              <div className="admin-application-review-fields">
                <label>שיוך ארגוני באישור
                  <select value={organizationSelections[application.id] || ""} onChange={(event) => setOrganizationSelections((current) => ({ ...current, [application.id]: event.target.value }))}>
                    <option value="">יצירת ארגון חדש: {application.organizationName}</option>
                    {organizations.map((organization) => <option value={organization.id} key={organization.id}>שיוך לארגון קיים: {organization.name}</option>)}
                  </select>
                </label>
                <label>הערת החלטה <small>חובה בדחייה, אופציונלית באישור</small>
                  <textarea rows={3} maxLength={2000} value={notes[application.id] || ""} onChange={(event) => setNotes((current) => ({ ...current, [application.id]: event.target.value }))} />
                </label>
              </div>
              <div>
                <Button busy={busyId === application.id && busyAction === "approve"} onClick={() => void decide(application, "approve")}>{busyId === application.id && busyAction === "approve" ? "מאשרים…" : "אישור ופתיחת טיוטה"}</Button>
                <Button variant="danger" busy={busyId === application.id && busyAction === "reject"} onClick={() => void decide(application, "reject")}>{busyId === application.id && busyAction === "reject" ? "שומרים…" : "דחיית הבקשה"}</Button>
              </div>
            </fieldset> : <footer className="admin-application-decision">
              <strong>{statusLabels[application.status] || application.status}</strong>
              {application.reviewNote && <span>{application.reviewNote}</span>}
              {application.approvedOrganizationId && application.approvedCampaignId && <a href={`/admin?organizationId=${encodeURIComponent(application.approvedOrganizationId)}&campaignId=${encodeURIComponent(application.approvedCampaignId)}`}>פתיחת טיוטת הקמפיין</a>}
            </footer>}
          </article>;
        })}
      </div>
      {session?.email && <p className="admin-applications-session">מחובר/ת: {session.email}</p>}
    </main>

  </div>;
}
