// @chartwarden/bereavement/risk — the D3/D17 deterministic rubric and its D3 Layer-2 gate.
//
//   · ./rubric    M16-T01 — the 8 factor weights, the tier cutoffs, the `unknown`-aware scorer with its
//                 completeness / confidence bands, the D8 grief-screen promotion, and the `rule_score`
//                 persistence scale;
//   · ./evidence  M16-T04 — the reproducible DERIVATION of that 8-factor vector from M15 MSW findings,
//                 the M9 PPS trajectory and the M16 roster, with `false` vs `unknown` kept honest;
//   · ./layer2    M16-T04 — the `ai.full` eligibility ladder in front of the M32 narrative, and the merge
//                 that structurally forbids the narrative from moving the deterministic tier.

export * from "./evidence";
export * from "./layer2";
export * from "./manual-factors";
export * from "./rubric";
