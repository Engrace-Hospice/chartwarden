# Billing Test customer walkthrough

This guide describes the fictional, offline Claim.MD Test journey in an authorized ChartWarden
Billing UAT environment. The qualified runtime is currently an operator-managed local engineering
environment, not a hosted customer sandbox. This does not describe a genuine vendor submission.

## Assemble and validate a claim

1. Sign in to the ChartWarden test environment with your own account and passkey, then select the
   fictional hospice organization.
2. Open **Billing** and select **Claims**.
3. Select **Assemble claim**, choose the provider and eligible patient/admission, and enter the
   service period shown for the test scenario.
4. Review the payer preflight and assemble the claim.
5. In the claim editor, check the patient and admission, provider, payer, dates, service lines,
   units, charges, and expected reimbursement.
6. Open the validation worklist and run **Re-run validation**. Review each warning and blocker. A
   claim can be submitted only after the ordinary validation process places it in **READY**.

## Review and submit the offline Test simulation

1. From the ready claim, open the submission preparation and review the server-selected
   **Claim.MD · Test** account and institutional route.
2. Review the rendered claim and the confirmation summary. The page identifies this as an
   **Offline simulation**.
3. Complete the normal passkey step-up if requested, select the explicit confirmation, and submit.
4. Open the submission history and review the processing state and any technical acknowledgment.
   Refreshing the claim or signing in again shows the same saved history.

The local interceptor returns synthetic contract responses. A technical acknowledgment in this
environment is simulated evidence; it is not genuine Claim.MD acceptance, Medicare acceptance,
adjudication, or payment. An uncertain result requires reconciliation and does not authorize a
second upload. Do not treat **READY** as proof that a payer has accepted or paid the claim.

Customer steps use ChartWarden pages only. Runtime setup, fictional fixture provisioning, and
cleanup are separate operator tasks documented in the [Billing UAT runtime runbook](../runbooks/billing-uat1d-runtime.md).
