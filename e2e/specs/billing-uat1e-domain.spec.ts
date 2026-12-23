import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { type Browser, type BrowserContext, type Page, expect, test } from "@playwright/test";
import {
  BILLING_UAT_ACCOUNT,
  BILLING_UAT_DON_ACCOUNT,
  BILLING_UAT_INTAKE_ACCOUNT,
  BILLING_UAT_PHYSICIAN_ACCOUNT,
  BILLING_UAT_RN_ACCOUNT,
} from "../fixtures/credentials";
import { signInAsWithFirstPasskey, stepUpWithPasskey } from "../fixtures/helpers";

interface UatDomainIdentity {
  readonly organizationId: string;
  readonly providerEntityId: string;
  readonly locationId: string;
  readonly patientId: string;
  readonly patientMrn: string;
  readonly admissionId: string;
  readonly electionPeriodId: string;
  readonly intakeUserId: string;
  readonly physicianUserId: string;
  readonly nurseUserId: string;
  readonly donUserId: string;
  readonly canonicalPhysicianId: string;
  readonly referenceDate: string;
}

interface ApiResult {
  readonly status: number;
  readonly body: unknown;
}

const DOMAIN_FILE = process.env.CHARTWARDEN_BIL_UAT_DOMAIN_FILE;
const DOMAIN = DOMAIN_FILE
  ? (JSON.parse(readFileSync(DOMAIN_FILE, "utf8")) as UatDomainIdentity)
  : null;

async function apiGet(page: Page, path: string): Promise<ApiResult> {
  return page.evaluate(async (url) => {
    const response = await fetch(url, { credentials: "same-origin" });
    const raw = await response.text();
    let body: unknown = raw;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      // Preserve a non-JSON response only for the safe status assertion.
    }
    return { status: response.status, body };
  }, path);
}

async function apiPost(
  page: Page,
  path: string,
  body: Record<string, unknown>,
  idempotencyKey?: string,
): Promise<ApiResult> {
  return page.evaluate(
    async ({ url, requestBody, requestIdempotencyKey }) => {
      const cookies = document.cookie.split(";").map((item) => item.trim());
      const csrfCookie = cookies.find(
        (item) =>
          item.startsWith("chartwarden_csrf=") || item.startsWith("__Host-chartwarden_csrf="),
      );
      const csrf = csrfCookie ? decodeURIComponent(csrfCookie.split("=").slice(1).join("=")) : "";
      const response = await fetch(url, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrf,
          ...(requestIdempotencyKey ? { "idempotency-key": requestIdempotencyKey } : {}),
        },
        body: JSON.stringify(requestBody),
      });
      const raw = await response.text();
      let responseBody: unknown = raw;
      try {
        responseBody = raw ? JSON.parse(raw) : null;
      } catch {
        // The caller asserts the status and does not expose payloads.
      }
      return { status: response.status, body: responseBody };
    },
    { url: path, requestBody: body, requestIdempotencyKey: idempotencyKey },
  );
}

async function apiPatch(
  page: Page,
  path: string,
  body: Record<string, unknown>,
): Promise<ApiResult> {
  return page.evaluate(
    async ({ url, requestBody }) => {
      const cookies = document.cookie.split(";").map((item) => item.trim());
      const csrfCookie = cookies.find(
        (item) =>
          item.startsWith("chartwarden_csrf=") || item.startsWith("__Host-chartwarden_csrf="),
      );
      const csrf = csrfCookie ? decodeURIComponent(csrfCookie.split("=").slice(1).join("=")) : "";
      const response = await fetch(url, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "content-type": "application/json", "x-csrf-token": csrf },
        body: JSON.stringify(requestBody),
      });
      const raw = await response.text();
      let responseBody: unknown = raw;
      try {
        responseBody = raw ? JSON.parse(raw) : null;
      } catch {
        // The caller asserts the status and does not expose payloads.
      }
      return { status: response.status, body: responseBody };
    },
    { url: path, requestBody: body },
  );
}

function bodyRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

async function actorPage(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: process.env.E2E_BASE_URL });
  return { context, page: await context.newPage() };
}

async function admissionVersion(page: Page, domain: UatDomainIdentity): Promise<number> {
  const result = await apiGet(page, `/api/v1/admissions/${domain.admissionId}`);
  expect(result.status, "authorized admission read uses the real M6 route").toBe(200);
  const detail = bodyRecord(result.body);
  expect(detail.id).toBe(domain.admissionId);
  return Number(detail.version);
}

function waitForUnauthenticatedRateWindow(): Promise<void> {
  // ChartWarden's normal anonymous HTTP tier is 30 requests/minute. Each first-passkey ceremony
  // uses enough unauthenticated M2 endpoints that several distinct accounts share that real limit
  // on loopback. Let the window expire between actors rather than loosening the runtime policy.
  return new Promise((resolve) => setTimeout(resolve, 65_000));
}

test.describe("Billing UAT fictional clinical fixture", () => {
  test("separate authenticated M6 actors complete election, certification, activation and RHC", async ({
    browser,
  }) => {
    // Five distinct first-factor enrollments, each followed by a fresh passkey login, are
    // deliberately performed sequentially under M2's shared unauthenticated IP rate limit.
    // Five independent account sign-ins intentionally respect M2's real shared IP rate window;
    // M7 then requires two fresh passkey step-ups for its distinct clinical signer quorum.
    test.setTimeout(480_000);
    test.skip(
      process.env.CHARTWARDEN_BIL_UAT_FIXTURE !== "1" || !DOMAIN,
      "requires the task-owned disposable Billing UAT clinical fixture",
    );
    if (!DOMAIN) throw new Error("private UAT domain identity is unavailable");
    const domain = DOMAIN;
    const fixtureTimestamp = `${domain.referenceDate}T12:00:00.000Z`;
    const acknowledgedAt = fixtureTimestamp;
    const billing = await actorPage(browser);
    const intake = await actorPage(browser);
    const physician = await actorPage(browser);
    const nurse = await actorPage(browser);
    const don = await actorPage(browser);
    try {
      await signInAsWithFirstPasskey(billing.page, BILLING_UAT_ACCOUNT());
      await waitForUnauthenticatedRateWindow();
      await signInAsWithFirstPasskey(intake.page, BILLING_UAT_INTAKE_ACCOUNT());
      await waitForUnauthenticatedRateWindow();
      await signInAsWithFirstPasskey(physician.page, BILLING_UAT_PHYSICIAN_ACCOUNT());
      await waitForUnauthenticatedRateWindow();
      await signInAsWithFirstPasskey(nurse.page, BILLING_UAT_RN_ACCOUNT());
      await waitForUnauthenticatedRateWindow();
      await signInAsWithFirstPasskey(don.page, BILLING_UAT_DON_ACCOUNT());

      const nor = await apiPost(intake.page, `/api/v1/admissions/${domain.admissionId}/nor`, {
        deliveryMethod: "electronic_witnessed",
        acknowledgedAt,
        acknowledgedByName: "Avery Example",
        acknowledgedByRole: "patient",
      });
      expect(nor.status, "intake actor records the fictional patient's NOR acknowledgment").toBe(
        201,
      );

      const electionDraft = await apiPost(
        intake.page,
        `/api/v1/admissions/${domain.admissionId}/election-statements`,
        {
          electionPeriodId: domain.electionPeriodId,
          effectiveDate: domain.referenceDate,
          primaryDiagnosisIcd10: "G30.9",
          electedProviderEntityId: domain.providerEntityId,
          electedAttendingPhysicianId: domain.canonicalPhysicianId,
          waiverAcknowledged: true,
        },
      );
      expect(electionDraft.status, "M6 creates an election statement in draft state").toBe(201);
      const election = bodyRecord(electionDraft.body);
      expect(typeof election.id).toBe("string");
      const electionSign = await apiPost(
        intake.page,
        `/api/v1/election-statements/${String(election.id)}/sign`,
        {
          ifVersion: Number(election.version),
          signingPatientName: "Avery Example",
          signingRole: "patient",
        },
      );
      expect(
        electionSign.status,
        "the isolated fixture records a synthetic patient-election signature through M6",
      ).toBe(200);

      const recommendation = await apiPost(
        physician.page,
        `/api/v1/admissions/${domain.admissionId}/admission-recommendation`,
        {
          recommendedByUserId: domain.physicianUserId,
          recommendedAt: fixtureTimestamp,
          capacity: "medical_director",
          attendingConsulted: false,
          ifVersion: await admissionVersion(physician.page, domain),
        },
      );
      expect(
        recommendation.status,
        "authenticated medical director records the recommendation",
      ).toBe(200);

      const ctiDraft = await apiPost(
        physician.page,
        `/api/v1/election-periods/${domain.electionPeriodId}/cti`,
        {
          hospiceMedicalDirectorId: domain.canonicalPhysicianId,
          terminalDiagnosisIcd10: "G30.9",
          prognosisStatement:
            "Fictional software qualification scenario only; not a clinical opinion or evidence about any real person.",
          narrative:
            "Synthetic hospice scenario for testing the versioned M6 certification workflow. No clinical judgment or attestation concerning a real person is represented.",
          clinicalFindings: { ppsScore: 40, weightLossPercent6mo: 12, dyspneaAtRest: true },
          isRecert: false,
        },
      );
      expect(ctiDraft.status, "M6 creates the initial fictional CTI through its route").toBe(201);
      const cti = bodyRecord(ctiDraft.body);
      expect(typeof cti.id).toBe("string");

      const billingActorSignature = await apiPost(
        billing.page,
        `/api/v1/cti/${String(cti.id)}/sign-hospice-md`,
        { ifVersion: Number(cti.version) },
      );
      expect(
        billingActorSignature.status,
        "billing-only actor cannot sign the hospice physician CTI",
      ).toBe(403);

      const physicianSignature = await apiPost(
        physician.page,
        `/api/v1/cti/${String(cti.id)}/sign-hospice-md`,
        { ifVersion: Number(cti.version) },
      );
      expect(physicianSignature.status, "the authenticated hospice physician signs the CTI").toBe(
        200,
      );

      const activation = await apiPost(
        intake.page,
        `/api/v1/admissions/${domain.admissionId}/activate`,
        {
          ifVersion: await admissionVersion(intake.page, domain),
          locationId: domain.locationId,
        },
      );
      expect(activation.status, "M6 activation evaluates its ordinary prerequisites").toBe(200);
      expect(bodyRecord(activation.body).state).toBe("active");

      // FY2027 M6 addendum: activation opens the initial draft because this synthetic election is
      // after 2026-10-01. Prepare and furnish its actual content through M6, then have the fictional
      // beneficiary's receipt recorded by the authenticated intake actor through the M6
      // acknowledgement route. This is synthetic fixture evidence; it is not a genuine patient
      // signature or evidence for an external submission.
      expect(domain.patientMrn, "the M5 owner-service fixture read-back supplies its MRN").toEqual(
        expect.any(String),
      );
      expect(domain.patientMrn.length).toBeGreaterThan(0);

      let addendumOverviewResult = await apiGet(
        intake.page,
        `/api/v1/admissions/${domain.admissionId}/election-addendum`,
      );
      expect(addendumOverviewResult.status, "M6 reads the admission's addendum history").toBe(200);
      let addendumOverview = bodyRecord(addendumOverviewResult.body);
      if (!addendumOverview.current) {
        addendumOverviewResult = await apiPost(
          intake.page,
          `/api/v1/admissions/${domain.admissionId}/election-addendum`,
          {},
        );
        expect(addendumOverviewResult.status, "M6 opens the initial addendum draft").toBe(201);
        addendumOverview = bodyRecord(addendumOverviewResult.body);
      }
      expect(addendumOverview.required).toBe(true);
      let addendum = bodyRecord(addendumOverview.current);
      expect(addendum.admissionId).toBe(domain.admissionId);
      if (addendum.status === "draft") {
        const currentItems = Array.isArray(addendum.items) ? addendum.items : [];
        const existingTerminal = Array.isArray(addendum.terminalDiagnosis)
          ? addendum.terminalDiagnosis
          : [];
        const updated = await apiPatch(
          intake.page,
          `/api/v1/admissions/${domain.admissionId}/election-addendum/${String(addendum.id)}`,
          {
            ifVersion: Number(addendum.version),
            hospiceName: addendum.hospiceName ?? "Juniper Valley Hospice UAT",
            patientName: addendum.patientName ?? "Avery Example",
            medicalRecordNumber: addendum.medicalRecordNumber ?? domain.patientMrn,
            terminalDiagnosis:
              existingTerminal.length > 0
                ? existingTerminal
                : [
                    {
                      icd10Code: "G30.9",
                      description:
                        "Fictional terminal diagnosis for this isolated Billing UAT scenario.",
                    },
                  ],
            ...(currentItems.length === 0 && addendum.noNonCoveredItems !== true
              ? { noNonCoveredItems: true }
              : {}),
          },
        );
        expect(
          updated.status,
          "authorized M6 intake completes the addendum's required patient and diagnosis fields",
        ).toBe(200);
        addendum = bodyRecord(updated.body);
        expect(addendum.status).toBe("draft");
        const furnished = await apiPost(
          intake.page,
          `/api/v1/admissions/${domain.admissionId}/election-addendum/${String(addendum.id)}/furnish`,
          { ifVersion: Number(addendum.version), method: "paper" },
        );
        expect(furnished.status, "M6 furnishes the completed written addendum").toBe(200);
        addendum = bodyRecord(furnished.body);
        expect(addendum.status).toBe("furnished");
      }
      if (addendum.status === "furnished") {
        const rejectedBillingAcknowledgement = await apiPost(
          billing.page,
          `/api/v1/admissions/${domain.admissionId}/election-addendum/${String(addendum.id)}/signature`,
          { ifVersion: Number(addendum.version), signerKind: "beneficiary" },
        );
        expect(
          rejectedBillingAcknowledgement.status,
          "billing-only actor cannot record the beneficiary addendum acknowledgement",
        ).toBe(403);
        const signed = await apiPost(
          intake.page,
          `/api/v1/admissions/${domain.admissionId}/election-addendum/${String(addendum.id)}/signature`,
          {
            ifVersion: Number(addendum.version),
            signerKind: "beneficiary",
            signedAt: fixtureTimestamp,
          },
        );
        expect(
          signed.status,
          "authorized M6 intake records the fictional beneficiary acknowledgement",
        ).toBe(200);
        addendum = bodyRecord(signed.body);
      }
      expect(addendum.status, "the M6 election addendum is durably signed").toBe("signed");

      const assignment = await apiPost(
        don.page,
        `/api/v1/patients/${domain.patientId}/assignments`,
        {
          clinicianUserId: domain.nurseUserId,
          role: "primary_rn",
          assignedAt: domain.referenceDate,
          reason: "Fictional RN case manager assignment for the isolated Billing UAT admission.",
        },
      );
      expect(
        assignment.status,
        "authenticated director of nursing assigns the RN through the M5 owner route",
      ).toBe(201);
      expect(bodyRecord(assignment.body).clinicianUserId).toBe(domain.nurseUserId);
      expect(bodyRecord(assignment.body).role).toBe("primary_rn");

      const levelOfCare = await apiPost(
        nurse.page,
        `/api/v1/admissions/${domain.admissionId}/level-of-care`,
        {
          newLevel: "routine_home_care",
          effectiveStart: domain.referenceDate,
          reason: "Initial fictional Routine Home Care period for isolated Billing UAT.",
        },
      );
      expect(levelOfCare.status, "provider-scoped RN records Routine Home Care through M6").toBe(
        201,
      );

      let carePlan: Record<string, unknown> = {};
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const carePlanRead = await apiGet(
          nurse.page,
          `/api/v1/patients/${domain.patientId}/care-plan`,
        );
        expect(carePlanRead.status, "RN case manager reads the owner-module M7 plan").toBe(200);
        carePlan = bodyRecord(carePlanRead.body);
        if (typeof carePlan.id === "string") break;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      expect(carePlan.id, "M6 activation is consumed by the registered M7 event handler").toEqual(
        expect.any(String),
      );
      expect(carePlan.patientId).toBe(domain.patientId);
      expect(carePlan.admissionId).toBe(domain.admissionId);
      const existingProblems = Array.isArray(carePlan.problems) ? carePlan.problems : [];
      if (
        !existingProblems.some((value) => {
          const problem = bodyRecord(value);
          return problem.kind === "terminal" && problem.icd10Code === "G30.9";
        })
      ) {
        const added = await apiPost(
          nurse.page,
          `/api/v1/care-plans/${String(carePlan.id)}/problems`,
          {
            icd10Code: "G30.9",
            description:
              "Fictional terminal diagnosis used only by the disposable Billing UAT scenario.",
            kind: "terminal",
            source: "clinical",
            onsetAt: `${domain.referenceDate}T12:00:00.000Z`,
          },
          randomUUID(),
        );
        expect(
          added.status,
          "authorized RN case manager creates the terminal problem through the M7 route",
        ).toBe(201);
      }
      const carePlanReadBack = await apiGet(
        nurse.page,
        `/api/v1/patients/${domain.patientId}/care-plan`,
      );
      expect(carePlanReadBack.status).toBe(200);
      const carePlanAfterProblem = bodyRecord(carePlanReadBack.body);
      expect(Array.isArray(carePlanAfterProblem.problems)).toBe(true);
      expect(
        (carePlanAfterProblem.problems as unknown[]).some((value) => {
          const problem = bodyRecord(value);
          return (
            problem.kind === "terminal" &&
            problem.icd10Code === "G30.9" &&
            problem.status === "active" &&
            problem.source === "clinical"
          );
        }),
      ).toBe(true);

      // M6 activation creates the M7 draft. Complete its ordinary initial-plan quorum using the
      // distinct authenticated RN and physician sessions. M7's sign route requires a fresh M2
      // passkey step-up and verifies the requested signer role against each session's real roles.
      const planId = String(carePlanAfterProblem.id);
      const terminalProblem = (carePlanAfterProblem.problems as unknown[])
        .map(bodyRecord)
        .find((problem) => problem.kind === "terminal" && problem.icd10Code === "G30.9");
      expect(
        terminalProblem?.id,
        "the active M7 terminal problem anchors the initial plan",
      ).toEqual(expect.any(String));
      const planText = "Fictional comfort goal for the isolated hospice UAT scenario.";
      const existingGoals = Array.isArray(carePlanAfterProblem.goals)
        ? (carePlanAfterProblem.goals as unknown[]).map(bodyRecord)
        : [];
      let goal = existingGoals.find(
        (value) => value.problemId === terminalProblem?.id && value.originalText === planText,
      );
      if (!goal) {
        const addedGoal = await apiPost(
          nurse.page,
          `/api/v1/care-plans/${planId}/goals`,
          {
            problemId: String(terminalProblem?.id),
            originalText: planText,
            source: "clinical",
            measurableOutcome: "The fictional plan version records an authored measurable outcome.",
          },
          randomUUID(),
        );
        expect(addedGoal.status, "the assigned RN authors a measurable goal through M7").toBe(201);
        goal = bodyRecord(addedGoal.body);
      }
      const carePlanWithGoalRead = await apiGet(
        nurse.page,
        `/api/v1/patients/${domain.patientId}/care-plan`,
      );
      expect(carePlanWithGoalRead.status, "M7 durably reads back the authored goal").toBe(200);
      const carePlanWithGoal = bodyRecord(carePlanWithGoalRead.body);
      const persistedGoals = Array.isArray(carePlanWithGoal.goals)
        ? (carePlanWithGoal.goals as unknown[]).map(bodyRecord)
        : [];
      goal = persistedGoals.find((value) => value.id === goal?.id);
      expect(goal, "the created goal is present in the persisted care plan").toBeDefined();
      if (!goal) throw new Error("persisted M7 goal could not be read back");
      expect(goal.originalText).toBe(planText);
      expect(goal.source).toBe("clinical");
      expect(goal.status).toBe("not_started");
      expect(
        goal.measurableOutcome,
        "the M7 read projection contains the actual measurable outcome",
      ).toEqual(expect.any(String));
      expect(goal.id).toEqual(expect.any(String));

      const interventionText = "Fictional RN symptom monitoring and comfort teaching.";
      const existingInterventions = Array.isArray(carePlanAfterProblem.interventions)
        ? (carePlanAfterProblem.interventions as unknown[]).map(bodyRecord)
        : [];
      if (!existingInterventions.some((value) => value.scopeText === interventionText)) {
        const addedIntervention = await apiPost(
          nurse.page,
          `/api/v1/care-plans/${planId}/interventions`,
          {
            problemId: String(terminalProblem?.id),
            goalRefs: [String(goal.id)],
            scopeText: interventionText,
            frequencyText: "Twice weekly and as needed",
            frequencyValue: "2/week",
            discipline: "rn",
            responsibleRole: "rn_case_manager",
          },
          randomUUID(),
        );
        expect(
          addedIntervention.status,
          "the assigned RN authors the RN intervention through M7",
        ).toBe(201);
      }

      const versionCollection = await apiGet(nurse.page, `/api/v1/care-plans/${planId}/versions`);
      expect(
        versionCollection.status,
        "M7 exposes the current version through its read route",
      ).toBe(200);
      const versionItems = Array.isArray(bodyRecord(versionCollection.body).items)
        ? (bodyRecord(versionCollection.body).items as unknown[]).map(bodyRecord)
        : [];
      let initialVersion = versionItems.find((value) => value.kind === "initial");
      expect(initialVersion?.id).toEqual(expect.any(String));
      const versionId = String(initialVersion?.id);
      if (initialVersion?.status === "draft") {
        const finalized = await apiPost(
          nurse.page,
          `/api/v1/care-plans/${planId}/versions/${versionId}/finalize`,
          { ifVersion: Number(initialVersion.version) },
          randomUUID(),
        );
        expect(finalized.status, "M7 finalizes only after its ordinary readiness checks").toBe(200);
      }

      const currentVersion = async (): Promise<Record<string, unknown>> => {
        const result = await apiGet(
          nurse.page,
          `/api/v1/care-plans/${planId}/versions/${versionId}`,
        );
        expect(result.status, "authorized M7 version read succeeds").toBe(200);
        return bodyRecord(result.body);
      };
      let version = await currentVersion();
      if (version.status === "in_review") {
        const signatures = Array.isArray(version.signatures)
          ? (version.signatures as unknown[]).map(bodyRecord)
          : [];
        if (!signatures.some((signature) => signature.signerRole === "rn_case_manager")) {
          await stepUpWithPasskey(nurse.page, `/patients/${domain.patientId}/care-plan`);
          const signed = await apiPost(
            nurse.page,
            `/api/v1/care-plans/${planId}/versions/${versionId}/signatures`,
            { ifVersion: Number(version.version), signerRole: "rn_case_manager" },
            randomUUID(),
          );
          expect(signed.status, "the authenticated assigned RN signs their own M7 slot").toBe(201);
        }
        version = await currentVersion();
        const afterRnSignatures = Array.isArray(version.signatures)
          ? (version.signatures as unknown[]).map(bodyRecord)
          : [];
        if (!afterRnSignatures.some((signature) => signature.signerRole === "hospice_physician")) {
          await stepUpWithPasskey(physician.page, `/patients/${domain.patientId}/care-plan`);
          const signed = await apiPost(
            physician.page,
            `/api/v1/care-plans/${planId}/versions/${versionId}/signatures`,
            { ifVersion: Number(version.version), signerRole: "hospice_physician" },
            randomUUID(),
          );
          expect(
            signed.status,
            "the authenticated fictional hospice physician signs their own M7 slot",
          ).toBe(201);
        }
      }

      initialVersion = await currentVersion();
      expect(initialVersion.status, "both distinct M7 signers complete the initial quorum").toBe(
        "signed",
      );
      const activePlan = await apiGet(nurse.page, `/api/v1/patients/${domain.patientId}/care-plan`);
      expect(activePlan.status, "RN reads the M7 active plan after quorum").toBe(200);
      expect(bodyRecord(activePlan.body).status).toBe("active");
      expect(bodyRecord(activePlan.body).activeVersionId).toBe(versionId);
    } finally {
      await Promise.all([
        billing.context.close(),
        intake.context.close(),
        physician.context.close(),
        nurse.context.close(),
        don.context.close(),
      ]);
    }
  });
});
