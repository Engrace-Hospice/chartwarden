// @chartwarden/x12-835-client — pure-TypeScript X12 5010 835 parser (ADR-0037: X12 parsing is TypeScript,
// in-monorepo; no sidecar). raw 835 text -> ParsedRemittanceAdvice, or a degraded envelope. FAIL CLOSED:
// envelope/control-number/segment-count mismatches, non-835 sets, malformed amounts and unbalanced
// remittances all return a non-retryable degraded result; partial data is never returned as good.
// Money is parsed from the decimal text into integer cents (no float math) and emitted as cents/100.
//
// Current-behavior limits (deliberate; tracked as follow-ups, not silent):
//  - one ISA/IEA per input; one or more HP GS/GE groups each containing one or more ST/SE sets are supported.
//    ST02 is unique within a group and may repeat in another group; multiple ISA envelopes are rejected;
//  - the SVC01 qualifier is validated AND kept (`serviceIdQualifier`: HC/NU/...), so a HCPCS and an
//    revenue/other id with the same text are never confused downstream;
//  - BPR16 (payment effective date), DTM*405 (adjudication cutoff) and GS04 (functional-group creation date)
//    remain distinct. `productionDate` is a deprecated compatibility alias only;
//  - BPR02=0 with BPR04 other than NON remains accepted pending the companion guide;
//  - AMT*I is validated as an amount but is not reconciled against PLB L6 without MAC guide evidence;
//  - test files (ISA15 != P) are rejected unless `allowTestFiles` is set; only GS01=HP / GS08=005010X221* pass;
//  - a segment outside KNOWN_835_SEGMENTS is surfaced in `unknownSegments` (never dropped); M25 refuses a set that
//    carries one. A CAS with a seventh triplet, a CARC or PLB reason that is not a code, and a bad LX01 are refused.
import { type CentsAdjustment, checkClaimBalance, checkPaymentBalance } from "./balance-835";
import {
  type Parsed835Interchange,
  type ParsedAdjustment,
  type ParsedCasGroupCode,
  type ParsedClaim835,
  type ParsedPaymentMethod,
  type ParsedProviderAdjustment,
  type ParsedRemark,
  type ParsedRemittanceAdvice,
  type ParsedRemittanceParty,
  type ParsedServiceLine,
  type PayerProgram,
  type X12WorkerResult,
  degraded835,
} from "./types";
import { X12ParseError, type X12Segment, elem, segId, tokenizeX12 } from "./x12-tokenizer";

const CAS_GROUPS: ReadonlySet<string> = new Set(["CO", "CR", "OA", "PI", "PR"]);
const PAYMENT_METHODS: Readonly<Record<string, ParsedPaymentMethod>> = {
  CHK: "check",
  ACH: "eft",
  FWT: "eft",
  BOP: "eft",
  NON: "non_payment_remit",
};
const MAX_CAS_TRIPLETS = 6;
const MAX_MODIFIERS = 4;
/** numeric(12,2) ceiling (9,999,999,999.99): a larger sum would fail at insert, so refuse it at parse. */
const MAX_CENTS = 999_999_999_999;
const CLAIM_STATUSES: ReadonlySet<number> = new Set([1, 2, 3, 4, 19, 20, 21, 22, 23, 25]);
const SVC_QUALIFIERS: ReadonlySet<string> = new Set([
  "AD",
  "ER",
  "HC",
  "HP",
  "IV",
  "N4",
  "N6",
  "NU",
  "UI",
  "WK",
]);
const KNOWN_835_SEGMENTS: ReadonlySet<string> = new Set([
  "ST",
  "BPR",
  "TRN",
  "DTM",
  "N1",
  "N3",
  "N4",
  "REF",
  "PER",
  "CLP",
  "CAS",
  "NM1",
  "MIA",
  "MOA",
  "SVC",
  "AMT",
  "QTY",
  "LQ",
  "PLB",
  // LX is the header number (loop 2000): no amount, validated for shape, so it is never reported as unknown.
  "LX",
  "SE",
]);
/** CAS02 etc. is an X12 ID of 1-5 characters; PLB03-1 an ID of exactly 2. Anything else is not a code, so refuse it. */
const CARC_SHAPE = /^[A-Za-z0-9]{1,5}$/;
const PLB_REASON_SHAPE = /^[A-Z0-9]{2}$/;
const LX_SHAPE = /^\d{1,6}$/;

export interface ParseX12835Options {
  /** Accept interchanges flagged as test (ISA15 = T). Default false: test data must never post as real money. */
  readonly allowTestFiles?: boolean;
}

function fail(message: string): never {
  throw new X12ParseError("X12_835_PARSE_FAILED", message);
}

function countMatches(value: string, expected: number): boolean {
  return /^\d{1,9}$/.test(value) && Number(value) === expected;
}

/** Decimal text -> integer cents. At most 2 significant decimals; anything else fails closed. */
function toCents(v: string, field: string): number {
  const m = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(v.trim());
  if (!m || (!m[2] && !m[3])) return fail(`${field} is not a decimal amount`);
  const frac = (m[3] ?? "").replace(/0+$/, "");
  if (frac.length > 2) return fail(`${field} has more than 2 decimal places`);
  const n = Number((m[2] || "0") + frac.padEnd(2, "0"));
  if (n > MAX_CENTS) return fail(`${field} is out of range`);
  return m[1] === "-" && n !== 0 ? -n : n;
}

function toIsoDate(v: string, field: string): string {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (!m) return fail(`${field} is not a CCYYMMDD date`);
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    return fail(`${field} is not a real calendar date`);
  }
  return `${m[1]}-${m[2]}-${m[3]}`;
}

function toNumber(v: string, field: string): number {
  if (!/^-?\d+(\.\d+)?$/.test(v.trim())) return fail(`${field} is not numeric`);
  return Number(v);
}

interface AdjDraft extends CentsAdjustment {
  readonly adj: ParsedAdjustment;
}

function parseCas(seg: X12Segment): AdjDraft[] {
  const group = elem(seg, 1);
  if (!CAS_GROUPS.has(group)) return fail("CAS01 is not a valid adjustment group code");
  // A CAS holds six reason triplets at most; a seventh would be dropped silently (and its amount with it).
  for (let i = 2 + MAX_CAS_TRIPLETS * 3; i < seg.el.length; i++)
    if (elem(seg, i)) fail("CAS carries more than 6 reason triplets");
  const out: AdjDraft[] = [];
  for (let t = 0; t < MAX_CAS_TRIPLETS; t++) {
    const base = 2 + t * 3;
    const reason = elem(seg, base);
    if (!reason) {
      // A blank triplet is skipped, not a terminator; a stray amount/quantity without a reason is malformed.
      if (elem(seg, base + 1) || elem(seg, base + 2)) fail("CAS amount without a reason code");
      continue;
    }
    if (!CARC_SHAPE.test(reason)) fail("CAS reason code is not a 1-5 character alphanumeric code");
    const cents = toCents(elem(seg, base + 1), "CAS amount");
    const qty = elem(seg, base + 2);
    out.push({
      groupCode: group,
      cents,
      adj: {
        groupCode: group as ParsedCasGroupCode,
        reasonCode: reason,
        amount: cents / 100,
        ...(qty ? { quantity: toNumber(qty, "CAS quantity") } : {}),
      },
    });
  }
  if (out.length === 0) return fail("CAS carries no reason code");
  return out;
}

function remarksOf(seg: X12Segment): ParsedRemark[] {
  const id = segId(seg);
  if (id === "LQ") {
    return elem(seg, 1) === "HE" && elem(seg, 2) ? [{ kind: "LQ", code: elem(seg, 2) }] : [];
  }
  const idx = id === "MOA" ? [3, 4, 5, 6, 7] : [5, 20, 21, 22, 23];
  return idx
    .map((i) => elem(seg, i))
    .filter((c) => c !== "")
    .map((code) => ({ kind: id as "MIA" | "MOA", code }));
}

interface LineDraft {
  serviceIdQualifier: string;
  procedureCode?: string;
  modifiers: string[];
  submittedProcedureCode?: string;
  revenueCode?: string;
  charge: number;
  paid: number;
  paidUnits?: number;
  submittedUnits?: number;
  adjs: AdjDraft[];
  remarks: ParsedRemark[];
  references: { qualifier: string; value: string }[];
}
interface ClaimDraft {
  patientControlNumber?: string;
  payerIcn?: string;
  statusCode: number;
  charge: number;
  paid: number;
  patientResponsibility: number;
  patientMemberId?: string;
  serviceFrom?: string;
  serviceTo?: string;
  adjs: AdjDraft[];
  remarks: ParsedRemark[];
  lines: LineDraft[];
  references: { qualifier: string; value: string }[];
}

function newClaim(seg: X12Segment): ClaimDraft {
  const status = elem(seg, 2);
  if (!/^\d+$/.test(status) || !CLAIM_STATUSES.has(Number(status))) {
    fail("CLP02 is not a supported claim status code");
  }
  const pcn = elem(seg, 1);
  const icn = elem(seg, 7);
  return {
    ...(pcn ? { patientControlNumber: pcn } : {}),
    ...(icn ? { payerIcn: icn } : {}),
    statusCode: Number(status),
    charge: toCents(elem(seg, 3), "CLP03"),
    paid: toCents(elem(seg, 4), "CLP04"),
    patientResponsibility: elem(seg, 5) ? toCents(elem(seg, 5), "CLP05") : 0,
    adjs: [],
    remarks: [],
    lines: [],
    references: [],
  };
}

/** Modifier slots are positional (SVC01-3..6 = modifier 1..4): keep gaps, drop only trailing empties. */
function trimTrailingEmpty(parts: readonly string[]): string[] {
  let end = parts.length;
  while (end > 0 && parts[end - 1] === "") end--;
  return parts.slice(0, end);
}

function newLine(seg: X12Segment, compSep: string): LineDraft {
  const [qual, code, ...mods] = elem(seg, 1).split(compSep);
  if (!qual || !code) fail("SVC01 is not a qualifier:code composite");
  if (mods.length > MAX_MODIFIERS) fail("SVC01 carries more than 4 modifiers");
  const [, submitted] = elem(seg, 6).split(compSep);
  if (!SVC_QUALIFIERS.has(qual))
    fail("SVC01 qualifier is not a supported product/service id qualifier");
  const rev = elem(seg, 4);
  const units = elem(seg, 5);
  const sub = elem(seg, 7);
  return {
    serviceIdQualifier: qual,
    ...(qual === "NU" ? { revenueCode: code } : { procedureCode: code }),
    ...(rev ? { revenueCode: rev } : {}),
    modifiers: trimTrailingEmpty(mods),
    ...(submitted ? { submittedProcedureCode: submitted } : {}),
    charge: toCents(elem(seg, 2), "SVC02"),
    paid: toCents(elem(seg, 3), "SVC03"),
    ...(units ? { paidUnits: toNumber(units, "SVC05") } : {}),
    ...(sub ? { submittedUnits: toNumber(sub, "SVC07") } : {}),
    adjs: [],
    remarks: [],
    references: [],
  };
}

function applyClaimSegment(claim: ClaimDraft, seg: X12Segment): void {
  const id = segId(seg);
  const line = claim.lines[claim.lines.length - 1];
  if (id === "CAS") (line ?? claim).adjs.push(...parseCas(seg));
  else if (id === "LQ") (line ?? claim).remarks.push(...remarksOf(seg));
  else if (id === "REF" && line && elem(seg, 1) && elem(seg, 2))
    line.references.push({ qualifier: elem(seg, 1), value: elem(seg, 2) });
  else if (id === "REF" && elem(seg, 1) && elem(seg, 2))
    claim.references.push({ qualifier: elem(seg, 1), value: elem(seg, 2) });
  else if (id === "MIA" || id === "MOA") claim.remarks.push(...remarksOf(seg));
  else if (id === "AMT") toCents(elem(seg, 2), "AMT02");
  else if (id === "NM1" && (elem(seg, 1) === "QC" || elem(seg, 1) === "IL") && elem(seg, 9)) {
    if (elem(seg, 1) === "QC" || !claim.patientMemberId) claim.patientMemberId = elem(seg, 9);
  } else if (id === "DTM" && !line) {
    const q = elem(seg, 1);
    if (q === "232") claim.serviceFrom = toIsoDate(elem(seg, 2), "DTM232");
    else if (q === "233") claim.serviceTo = toIsoDate(elem(seg, 2), "DTM233");
  }
}

const toLine = (l: LineDraft): ParsedServiceLine => ({
  serviceIdQualifier: l.serviceIdQualifier,
  ...(l.procedureCode ? { procedureCode: l.procedureCode } : {}),
  ...(l.revenueCode ? { revenueCode: l.revenueCode } : {}),
  ...(l.modifiers.length ? { modifiers: l.modifiers } : {}),
  ...(l.submittedProcedureCode ? { submittedProcedureCode: l.submittedProcedureCode } : {}),
  chargeAmount: l.charge / 100,
  paidAmount: l.paid / 100,
  ...(l.paidUnits !== undefined ? { paidUnits: l.paidUnits } : {}),
  ...(l.submittedUnits !== undefined ? { submittedUnits: l.submittedUnits } : {}),
  adjustments: l.adjs.map((a) => a.adj),
  remarks: l.remarks,
  ...(l.references.length ? { references: l.references } : {}),
});

const toClaim = (c: ClaimDraft): ParsedClaim835 => ({
  ...(c.patientControlNumber ? { patientControlNumber: c.patientControlNumber } : {}),
  ...(c.payerIcn ? { payerIcn: c.payerIcn } : {}),
  statusCode: c.statusCode,
  totalCharge: c.charge / 100,
  totalPayment: c.paid / 100,
  patientResponsibility: c.patientResponsibility / 100,
  ...(c.patientMemberId ? { patientMemberId: c.patientMemberId } : {}),
  ...(c.serviceFrom ? { serviceFrom: c.serviceFrom } : {}),
  ...(c.serviceTo ? { serviceTo: c.serviceTo } : {}),
  adjustments: c.adjs.map((a) => a.adj),
  remarks: c.remarks,
  serviceLines: c.lines.map(toLine),
  ...(c.references.length ? { references: c.references } : {}),
});

interface TransactionSet {
  readonly st02: string;
  readonly body: readonly X12Segment[];
  readonly group: {
    readonly gs01: string;
    readonly gs02: string;
    readonly gs03: string;
    readonly gs04: string;
    readonly gs05: string;
    readonly gs06: string;
    readonly gs08: string;
    readonly position: number;
  };
  readonly position: number;
}

/** Validate ISA..IEA / GS..GE and every ST..SE; returns each transaction set's segments between ST and SE. */
function unwrapEnvelope(
  segs: readonly X12Segment[],
  opts: ParseX12835Options,
): { isa13: string; sets: readonly TransactionSet[] } {
  const ids = segs.map(segId);
  if (ids[0] !== "ISA" || ids[ids.length - 1] !== "IEA")
    fail("interchange is not wrapped in ISA..IEA");
  if (
    ids.filter((id) => id === "ISA").length !== 1 ||
    ids.filter((id) => id === "IEA").length !== 1
  )
    fail("exactly one ISA/IEA interchange is supported");
  const isa = segs[0] as X12Segment;
  const iea = segs[segs.length - 1] as X12Segment;
  const isa13 = elem(isa, 13);
  if (!isa13) fail("missing ISA13 interchange control number");
  if (!elem(isa, 6) || !elem(isa, 8)) fail("ISA sender or receiver identifier is missing");
  if (elem(isa, 12) !== "00501") fail("ISA12 is not a supported 00501 interchange version");
  if (!opts.allowTestFiles && elem(isa, 15) !== "P")
    fail("interchange is not flagged production (ISA15 != P)");
  if (elem(iea, 2) !== isa13) fail("IEA02 does not match ISA13");
  if (!/^\d{1,9}$/.test(isa13)) fail("ISA13 interchange control number is invalid");
  if (!countMatches(elem(iea, 1), ids.filter((id) => id === "GS").length))
    fail("IEA01 functional-group count does not match");
  const sets: TransactionSet[] = [];
  let currentGroup: TransactionSet["group"] | undefined;
  let groupSets: TransactionSet[] = [];
  let groupStControls = new Set<string>();
  let transactionStart = -1;
  let groupPosition = 0;
  const groupControlNumbers = new Set<string>();
  const finishGroup = (end: number) => {
    if (!currentGroup) fail("GE has no matching GS");
    if (transactionStart !== -1) fail("functional group ended with an unclosed ST/SE");
    const ge = segs[end] as X12Segment;
    if (elem(ge, 2) !== currentGroup.gs06)
      fail(`functional group ${currentGroup.position}: GE02 does not match GS06`);
    if (!countMatches(elem(ge, 1), groupSets.length))
      fail(`functional group ${currentGroup.position}: GE01 transaction-set count does not match`);
    if (!groupSets.length)
      fail(`functional group ${currentGroup.position} contains no transaction sets`);
    sets.push(...groupSets);
    groupSets = [];
    groupStControls = new Set<string>();
    currentGroup = undefined;
  };
  for (let i = 1; i < segs.length - 1; i++) {
    const id = ids[i];
    if (id === "ISA" || id === "IEA") fail("multiple or nested interchange envelope");
    if (id === "GS") {
      if (currentGroup || transactionStart !== -1) fail("functional groups are improperly nested");
      groupPosition++;
      const gs = segs[i] as X12Segment;
      if (elem(gs, 1) !== "HP")
        throw new X12ParseError(
          "X12_835_UNSUPPORTED_ROUTING",
          `functional group ${groupPosition} is not owned by M25`,
        );
      const version = elem(gs, 8);
      if (!version.startsWith("005010X221"))
        fail(`functional group ${groupPosition}: GS08 is not a 005010X221 (5010 835) version`);
      if (!elem(gs, 2) || !elem(gs, 3) || !elem(gs, 5))
        fail(`functional group ${groupPosition}: GS sender, receiver, or creation time is missing`);
      const gs06 = elem(gs, 6);
      if (!/^\d{1,9}$/.test(gs06))
        fail(`functional group ${groupPosition}: GS06 control number is invalid`);
      if (groupControlNumbers.has(gs06))
        fail(`functional group ${groupPosition}: GS06 is reused within one interchange`);
      groupControlNumbers.add(gs06);
      groupStControls = new Set<string>();
      currentGroup = {
        gs01: elem(gs, 1),
        gs02: elem(gs, 2),
        gs03: elem(gs, 3),
        gs04: toIsoDate(elem(gs, 4), "GS04"),
        gs05: elem(gs, 5),
        gs06,
        gs08: version,
        position: groupPosition,
      };
      continue;
    }
    if (id === "GE") {
      finishGroup(i);
      continue;
    }
    if (!currentGroup) fail("segment is outside a functional group");
    if (id === "ST") {
      if (transactionStart !== -1) fail("nested ST transaction set");
      transactionStart = i;
    } else if (id === "SE") {
      if (transactionStart === -1) fail("orphan SE transaction set");
      const st = segs[transactionStart] as X12Segment;
      const se = segs[i] as X12Segment;
      const st02 = elem(st, 2);
      const transactionPosition = groupSets.length + 1;
      const context = `functional group ${currentGroup.position}, transaction ${transactionPosition}`;
      // ST02 is an X12 AN (alphanumeric, 1-9) element, unlike the numeric ISA13 and GS06.
      if (!/^[A-Za-z0-9]{1,9}$/.test(st02)) fail(`${context}: ST02 control number is invalid`);
      if (elem(st, 1) !== "835") fail(`${context}: transaction set is not an 835`);
      if (elem(se, 2) !== st02) fail(`${context}: SE02 does not match ST02`);
      if (!countMatches(elem(se, 1), i - transactionStart + 1))
        fail(`${context}: SE01 segment count does not match`);
      if (groupStControls.has(st02))
        fail(`${context}: ST02 is duplicated within its functional group`);
      groupStControls.add(st02);
      groupSets.push({
        st02,
        body: segs.slice(transactionStart + 1, i),
        group: currentGroup,
        position: groupSets.length + 1,
      });
      transactionStart = -1;
    } else if (transactionStart === -1) fail("envelope segments are out of order");
  }
  if (currentGroup) fail(`functional group ${currentGroup.position} is missing GE`);
  if (!sets.length) fail("interchange contains no supported 835 transaction sets");
  return { isa13, sets };
}

function parsePlb(
  seg: X12Segment,
  compSep: string,
  segmentPosition: number,
): {
  readonly reason: string;
  readonly reference?: string;
  readonly cents: number;
  readonly providerIdentifier: string;
  readonly fiscalPeriod: string;
  readonly segmentPosition: number;
  readonly occurrence: number;
}[] {
  const providerIdentifier = elem(seg, 1);
  const fiscalPeriod = elem(seg, 2);
  if (!providerIdentifier) fail("PLB provider identifier is missing");
  if (!fiscalPeriod) fail("PLB fiscal period is missing");
  const normalizedFiscalPeriod = toIsoDate(fiscalPeriod, "PLB02");
  const out: {
    reason: string;
    reference?: string;
    cents: number;
    providerIdentifier: string;
    fiscalPeriod: string;
    segmentPosition: number;
    occurrence: number;
  }[] = [];
  let occurrence = 0;
  for (let i = 3; i < seg.el.length; i += 2) {
    const reasonElement = elem(seg, i);
    const amount = elem(seg, i + 1);
    if (!reasonElement && !amount) continue;
    if (!reasonElement || !amount) fail("PLB reason/amount pair is incomplete");
    const [reason, reference] = reasonElement.split(compSep, 2);
    if (!reason) fail("PLB reason is missing");
    if (!PLB_REASON_SHAPE.test(reason)) fail("PLB reason code is not a 2-character code");
    occurrence += 1;
    const cents = toCents(amount, "PLB amount");
    if (cents === 0) fail("PLB amount cannot be zero");
    out.push({
      reason,
      ...(reference ? { reference } : {}),
      cents,
      providerIdentifier,
      fiscalPeriod: normalizedFiscalPeriod,
      segmentPosition,
      occurrence,
    });
  }
  return out;
}

function partyOf(seg: X12Segment): ParsedRemittanceParty {
  const qual = elem(seg, 3);
  const id = elem(seg, 4);
  return {
    name: elem(seg, 2),
    ...(qual ? { idQualifier: qual } : {}),
    ...(id ? { id } : {}),
  };
}

/** Party-loop REF segments (payee TIN / payer-assigned id, payer additional id); other REFs are left alone. */
function applyPartyRef(party: ParsedRemittanceParty, kind: "PR" | "PE", seg: X12Segment): void {
  const q = elem(seg, 1);
  const v = elem(seg, 2);
  if (!v) return;
  party.references ??= [];
  // TJ participates in payee verification and PQ is identity evidence even though it is not treated as
  // a verified PTAN. Repeated identical values are harmless; conflicting values fail closed.
  const prior = party.references.filter((ref) => ref.qualifier === q);
  if (kind === "PE" && (q === "TJ" || q === "PQ") && prior.some((ref) => ref.value !== v))
    fail(`conflicting payee REF ${q} identities`);
  party.references.push({ qualifier: q, value: v });
  if (kind === "PE" && q === "TJ") party.taxId ??= v;
  else if (kind === "PE" && q === "PQ") party.payerAssignedId ??= v;
  else if (kind === "PR" && q === "2U") party.additionalPayerId = v;
}

interface Body {
  readonly bpr: X12Segment;
  readonly trn: X12Segment;
  readonly paymentEffectiveDate: string | null;
  readonly adjudicationCutoffDate: string | null;
  readonly parties: Readonly<Record<"PR" | "PE", ParsedRemittanceParty | undefined>>;
  readonly claims: readonly ClaimDraft[];
  readonly plb: readonly {
    readonly reason: string;
    readonly reference?: string;
    readonly cents: number;
    readonly providerIdentifier: string;
    readonly fiscalPeriod: string;
    readonly segmentPosition: number;
    readonly occurrence: number;
  }[];
}

/** Walk the transaction-set body into BPR/TRN/header facts, claim drafts and PLB amounts. */
function walkBody(body: readonly X12Segment[], compSep: string): Body {
  let bpr: X12Segment | undefined;
  let trn: X12Segment | undefined;
  let dtm405: string | undefined;
  const parties: Record<"PR" | "PE", ParsedRemittanceParty | undefined> = {
    PR: undefined,
    PE: undefined,
  };
  let party: ParsedRemittanceParty | undefined;
  let partyKind: "PR" | "PE" | undefined;
  const claims: ClaimDraft[] = [];
  const plb: {
    reason: string;
    reference?: string;
    cents: number;
    providerIdentifier: string;
    fiscalPeriod: string;
    segmentPosition: number;
    occurrence: number;
  }[] = [];
  for (const [segmentIndex, seg] of body.entries()) {
    const id = segId(seg);
    const current = claims[claims.length - 1];
    if (id === "BPR") {
      if (bpr) fail("more than one BPR");
      bpr = seg;
    } else if (id === "TRN" && !current) {
      if (trn) fail("more than one TRN");
      trn = seg;
    } else if (id === "CLP") {
      if (!bpr || !trn) fail("CLP before BPR/TRN");
      claims.push(newClaim(seg));
    } else if (id === "PLB") plb.push(...parsePlb(seg, compSep, segmentIndex + 1));
    else if (id === "LX") {
      if (!LX_SHAPE.test(elem(seg, 1))) fail("LX01 header number is not a number of 1-6 digits");
    } else if (id === "SVC")
      (current ?? fail("SVC outside a CLP")).lines.push(newLine(seg, compSep));
    else if (id === "N1" && !current) {
      const kind = elem(seg, 1);
      partyKind = kind === "PR" || kind === "PE" ? kind : undefined;
      if (partyKind && parties[partyKind]) fail(`more than one N1 ${partyKind} loop`);
      party = partyKind ? partyOf(seg) : undefined;
      if (partyKind) parties[partyKind] = party;
    } else if (id === "REF" && !current && party && partyKind) applyPartyRef(party, partyKind, seg);
    else if (current) applyClaimSegment(current, seg);
    else if (id === "CAS") fail("CAS outside a CLP");
    else if (id === "DTM" && elem(seg, 1) === "405") {
      if (dtm405) fail("more than one DTM*405");
      dtm405 = toIsoDate(elem(seg, 2), "DTM405");
    }
  }
  if (!bpr) return fail("missing BPR");
  if (!trn) return fail("missing TRN");
  if (!parties.PR || !parties.PE) fail("missing N1 payer (PR) or payee (PE) loop");
  return {
    bpr,
    trn,
    paymentEffectiveDate: elem(bpr, 16) ? toIsoDate(elem(bpr, 16), "BPR16") : null,
    adjudicationCutoffDate: dtm405 ?? null,
    parties,
    claims,
    plb,
  };
}

function checkBalances(b: Body, total: number): void {
  b.claims.forEach((c, i) => {
    checkClaimBalance(
      {
        statusCode: c.statusCode,
        charge: c.charge,
        paid: c.paid,
        patientResponsibility: c.patientResponsibility,
        adjustments: c.adjs,
        lines: c.lines.map((l) => ({
          charge: l.charge,
          paid: l.paid,
          adjustments: l.adjs,
        })),
      },
      i + 1,
    );
  });
  checkPaymentBalance(
    total,
    b.claims.map((c) => c.paid),
    b.plb.map((item) => item.cents),
  );
}

function buildSet(
  doc: { readonly componentSeparator: string },
  isa13: string,
  isaSender: string,
  isaReceiver: string,
  chosen: TransactionSet,
  payerProgram: PayerProgram,
): ParsedRemittanceAdvice {
  const { st02, body } = chosen;
  const b = walkBody(body, doc.componentSeparator);
  const method = PAYMENT_METHODS[elem(b.bpr, 4)];
  if (!method) fail("BPR04 is not a supported payment method");
  if (elem(b.bpr, 3) !== "C") fail("BPR03 is not C (credit); debit remittances are unsupported");
  const total = toCents(elem(b.bpr, 2), "BPR02");
  const trace = elem(b.trn, 2);
  if (!trace) fail("missing TRN02 trace number");
  if (elem(b.bpr, 2).trim().startsWith("-") || total < 0) fail("BPR02 is negative");
  checkBalances(b, total);
  return {
    payerProgram,
    interchangeControlNumber: isa13,
    interchangeSenderCode: isaSender,
    interchangeReceiverCode: isaReceiver,
    transactionSetControlNumber: st02,
    functionalGroupControlNumber: chosen.group.gs06,
    functionalGroupIdentifierCode: chosen.group.gs01,
    functionalGroupSenderCode: chosen.group.gs02,
    functionalGroupReceiverCode: chosen.group.gs03,
    functionalGroupCreationTime: chosen.group.gs05,
    functionalGroupVersion: chosen.group.gs08,
    functionalGroupPosition: chosen.group.position,
    transactionSetPosition: chosen.position,
    checkOrEftTraceNumber: trace,
    ...(elem(b.trn, 3) ? { originatingCompanyId: elem(b.trn, 3) } : {}),
    payer: b.parties.PR as ParsedRemittanceParty,
    payee: b.parties.PE as ParsedRemittanceParty,
    paymentMethod: method,
    totalPaymentAmount: total / 100,
    ...(b.plb.length > 0
      ? {
          providerAdjustmentTotal: b.plb.reduce((a, c) => a + c.cents, 0) / 100,
          providerAdjustments: b.plb.map(
            (x): ParsedProviderAdjustment => ({
              reason: x.reason,
              ...(x.reference ? { reference: x.reference } : {}),
              amount: x.cents / 100,
              providerIdentifier: x.providerIdentifier,
              fiscalPeriod: x.fiscalPeriod,
              segmentPosition: x.segmentPosition,
              occurrence: x.occurrence,
            }),
          ),
        }
      : {}),
    ...(chosen.body.some((segment) => !KNOWN_835_SEGMENTS.has(segId(segment)))
      ? {
          unknownSegments: chosen.body
            .filter((segment) => !KNOWN_835_SEGMENTS.has(segId(segment)))
            .map((segment) => ({ segmentId: segId(segment), elements: segment.el.slice(1) })),
        }
      : {}),
    paymentEffectiveDate: b.paymentEffectiveDate,
    adjudicationCutoffDate: b.adjudicationCutoffDate,
    functionalGroupCreationDate: chosen.group.gs04,
    productionDate: b.paymentEffectiveDate ? `${b.paymentEffectiveDate}T00:00:00Z` : null,
    claims: b.claims.map(toClaim),
  };
}

function build(
  raw: string,
  payerProgram: PayerProgram,
  opts: ParseX12835Options,
  transactionSetControlNumber?: string,
  functionalGroupControlNumber?: string,
): ParsedRemittanceAdvice {
  const doc = tokenizeX12(raw);
  const { isa13, sets } = unwrapEnvelope(doc.segments, opts);
  if (functionalGroupControlNumber !== undefined && transactionSetControlNumber === undefined)
    fail("GS06 selection requires an ST02 transaction-set control number");
  if (transactionSetControlNumber === undefined && sets.length !== 1)
    fail("the file holds several transaction sets; select one by ST02");
  const candidates = sets.filter(
    (set) =>
      (transactionSetControlNumber === undefined || set.st02 === transactionSetControlNumber) &&
      (functionalGroupControlNumber === undefined ||
        set.group.gs06 === functionalGroupControlNumber),
  );
  if (candidates.length > 1)
    fail(
      "transaction-set selection is ambiguous across functional groups; select by ST02 and GS06",
    );
  const chosen = candidates[0];
  if (!chosen) return fail("no transaction set with that ST02/GS06 scope in the file");
  const isa = doc.segments[0] as X12Segment;
  return buildSet(doc, isa13, elem(isa, 6), elem(isa, 8), chosen, payerProgram);
}

/** Parse raw 835 text. Never throws: any failure is a non-retryable degraded envelope (PHI-free reason). */
export function parseX12835(
  raw: string,
  payerProgram: PayerProgram,
  opts: ParseX12835Options = {},
  transactionSetControlNumber?: string,
  functionalGroupControlNumber?: string,
): X12WorkerResult<ParsedRemittanceAdvice> {
  try {
    return {
      ok: true,
      value: build(
        raw,
        payerProgram,
        opts,
        transactionSetControlNumber,
        functionalGroupControlNumber,
      ),
    };
  } catch (err) {
    if (err instanceof X12ParseError) return degraded835(err.code, err.message, "parse835", false);
    return degraded835("X12_835_PARSE_FAILED", "unexpected parser failure", "parse835", false);
  }
}

/**
 * Parse EVERY ST/SE set of the file in one tokenize + one envelope pass (O(size), not O(sets x size)), in file
 * order. All-or-nothing: one bad set fails the whole file, matching how receive treats a multi-set file.
 */
export function parseX12835AllSets(
  raw: string,
  payerProgram: PayerProgram,
  opts: ParseX12835Options = {},
): X12WorkerResult<ParsedRemittanceAdvice[]> {
  try {
    const doc = tokenizeX12(raw);
    const { isa13, sets } = unwrapEnvelope(doc.segments, opts);
    return {
      ok: true,
      value: sets.map((set) => {
        const isa = doc.segments[0] as X12Segment;
        return buildSet(doc, isa13, elem(isa, 6), elem(isa, 8), set, payerProgram);
      }),
    };
  } catch (err) {
    if (err instanceof X12ParseError) return degraded835(err.code, err.message, "parse835", false);
    return degraded835("X12_835_PARSE_FAILED", "unexpected parser failure", "parse835", false);
  }
}

/** Parse one interchange and retain the complete ISA → GS → ST hierarchy in one tokenization pass. */
export function parseX12835Grouped(
  raw: string,
  payerProgram: PayerProgram,
  opts: ParseX12835Options = {},
): X12WorkerResult<Parsed835Interchange> {
  try {
    const doc = tokenizeX12(raw);
    const { isa13, sets } = unwrapEnvelope(doc.segments, opts);
    const isa = doc.segments[0] as X12Segment;
    const parsed = sets.map((set) =>
      buildSet(doc, isa13, elem(isa, 6), elem(isa, 8), set, payerProgram),
    );
    const groups = new Map<
      number,
      { metadata: TransactionSet["group"]; transactionSets: (typeof parsed)[number][] }
    >();
    for (let i = 0; i < sets.length; i++) {
      const group = sets[i]!.group;
      const aggregate = groups.get(group.position) ?? { metadata: group, transactionSets: [] };
      aggregate.transactionSets.push(parsed[i]!);
      groups.set(group.position, aggregate);
    }
    return {
      ok: true,
      value: {
        interchangeControlNumber: isa13,
        senderCode: elem(isa, 6),
        receiverCode: elem(isa, 8),
        functionalGroups: [...groups.values()].map(({ metadata: group, transactionSets }) => {
          return {
            functionalIdentifierCode: group.gs01,
            applicationSenderCode: group.gs02,
            applicationReceiverCode: group.gs03,
            creationDate: group.gs04,
            creationTime: group.gs05,
            controlNumber: group.gs06,
            version: group.gs08,
            position: group.position,
            transactionSets,
          };
        }),
      },
    };
  } catch (err) {
    if (err instanceof X12ParseError) return degraded835(err.code, err.message, "parse835", false);
    return degraded835("X12_835_PARSE_FAILED", "unexpected parser failure", "parse835", false);
  }
}
