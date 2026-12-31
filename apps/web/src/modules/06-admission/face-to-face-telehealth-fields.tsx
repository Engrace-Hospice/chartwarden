// apps/web/src/modules/06-admission — the telehealth half of the face-to-face completion form (R-F2F-05,
// 42 CFR 418.22(a)(4)(ii)): the eligibility answers, the encounter facts and their dated evidence. No answer
// has a default, and the server enforces every rule.
import { SelectField, TextField } from "@chartwarden/ui";
import type { JSX } from "react";
import { todayInput } from "./election-addendum-format";
import type { TelehealthEligibility } from "./election-certification-api";

type YesNo = "" | "yes" | "no";

export interface TelehealthAnswers {
  readonly moratorium: YesNo;
  readonly oversight: YesNo;
  readonly oversightVerifiedOn: string;
  readonly enrolled: YesNo;
  readonly enrollmentBasis: "" | NonNullable<TelehealthEligibility["performerEnrollmentBasis"]>;
  readonly enrollmentVerifiedOn: string;
  readonly performerNpi: string;
  readonly audioVideo: YesNo;
  readonly patientPresent: YesNo;
  readonly platformSource: "" | NonNullable<TelehealthEligibility["platformSource"]>;
  readonly setting: "" | NonNullable<TelehealthEligibility["patientLocation"]>["setting"];
  readonly state: string;
}

export const EMPTY_TELEHEALTH_ANSWERS: TelehealthAnswers = {
  moratorium: "",
  oversight: "",
  oversightVerifiedOn: "",
  enrolled: "",
  enrollmentBasis: "",
  enrollmentVerifiedOn: "",
  performerNpi: "",
  audioVideo: "",
  patientPresent: "",
  platformSource: "",
  setting: "",
  state: "",
};

/** The request object, or null while an answer is missing. */
export function toTelehealthEligibility(a: TelehealthAnswers): TelehealthEligibility | null {
  const { enrollmentBasis, platformSource, setting } = a;
  if (
    !a.moratorium ||
    !a.oversight ||
    !a.enrolled ||
    !a.audioVideo ||
    !a.patientPresent ||
    !platformSource ||
    !setting ||
    !a.oversightVerifiedOn ||
    !/^[A-Z]{2}$/.test(a.state) ||
    !/^\d{10}$/.test(a.performerNpi)
  )
    return null;
  // A performer who is neither has no basis to give; the server refuses the telehealth encounter.
  if (a.enrolled === "yes" && (!enrollmentBasis || !a.enrollmentVerifiedOn)) return null;
  return {
    patientInMoratoriumArea: a.moratorium === "yes",
    hospiceUnderEnhancedOversight: a.oversight === "yes",
    performerMedicareEnrolledOrOptedOut: a.enrolled === "yes",
    audioVideoTwoWayRealTime: a.audioVideo === "yes",
    patientPresent: a.patientPresent === "yes",
    platformSource,
    patientLocation: { setting, state: a.state },
    performerNpi: a.performerNpi,
    oversightVerifiedOn: a.oversightVerifiedOn,
    ...(a.enrolled === "yes" && enrollmentBasis
      ? {
          performerEnrollmentBasis: enrollmentBasis,
          performerEnrollmentVerifiedOn: a.enrollmentVerifiedOn,
        }
      : {}),
  };
}

const SELECT = { value: "", label: "Select" };
const YES_NO = [SELECT, { value: "yes", label: "Yes" }, { value: "no", label: "No" }];
const PLATFORMS = [
  SELECT,
  { value: "external", label: "External video platform" },
  { value: "chartwarden_room", label: "ChartWarden video room" },
];
const SETTINGS = [
  SELECT,
  { value: "patient_home", label: "Patient home" },
  { value: "alf", label: "Assisted living facility" },
  { value: "snf", label: "Skilled nursing facility" },
  { value: "ipu", label: "Inpatient unit" },
  { value: "hospital", label: "Hospital" },
];
const BASES = [
  SELECT,
  { value: "medicare_enrolled", label: "Enrolled in Medicare" },
  { value: "opted_out", label: "Opt-out practitioner" },
];

export function TelehealthEvidenceFields({
  answers,
  onChange,
}: {
  answers: TelehealthAnswers;
  onChange: (next: TelehealthAnswers) => void;
}): JSX.Element {
  const field = (key: keyof TelehealthAnswers) => ({
    required: true,
    value: answers[key],
    onChange: (e: { target: { value: string } }) => onChange({ ...answers, [key]: e.target.value }),
  });
  return (
    <>
      <fieldset className="wx-f2f-attest-set">
        <legend>Telehealth encounter</legend>
        <SelectField
          label="Was the encounter two-way, real-time audio and video?"
          options={YES_NO}
          {...field("audioVideo")}
        />
        <SelectField
          label="Was the patient present?"
          options={YES_NO}
          {...field("patientPresent")}
        />
        <SelectField label="Video platform used" options={PLATFORMS} {...field("platformSource")} />
        <SelectField label="Where was the patient?" options={SETTINGS} {...field("setting")} />
        <TextField
          label="State the patient was in"
          hint="Two-letter code."
          required
          maxLength={2}
          value={answers.state}
          error={
            answers.state.length === 2 && !/^[A-Z]{2}$/.test(answers.state)
              ? "Use the two-letter code."
              : undefined
          }
          onChange={(e) => onChange({ ...answers, state: e.target.value.toUpperCase() })}
        />
      </fieldset>
      <fieldset className="wx-f2f-attest-set">
        <legend>Telehealth eligibility — 42 CFR 418.22(a)(4)(ii)(A)–(C)</legend>
        <SelectField
          label="Is the patient in a hospice enrollment-moratorium area?"
          hint="Answer No for the CMS nationwide moratorium alone; Yes if CMS has named a moratorium for the patient’s specific area; if unsure, ask Compliance."
          options={YES_NO}
          {...field("moratorium")}
        />
        <SelectField
          label="Is the hospice under CMS enhanced oversight?"
          options={YES_NO}
          {...field("oversight")}
        />
        <TextField
          label="Oversight status verified on"
          type="date"
          max={todayInput()}
          {...field("oversightVerifiedOn")}
        />
        <SelectField
          label="Is the performer Medicare-enrolled or an opt-out practitioner?"
          options={YES_NO}
          {...field("enrolled")}
        />
        {answers.enrolled === "yes" ? (
          <>
            <SelectField label="Enrollment basis" options={BASES} {...field("enrollmentBasis")} />
            <TextField
              label="Enrollment or opt-out verified on"
              type="date"
              max={todayInput()}
              {...field("enrollmentVerifiedOn")}
            />
          </>
        ) : null}
        <TextField
          label="Performer NPI"
          hint="10 digits. Only the clinician who performed the encounter can record it."
          inputMode="numeric"
          maxLength={10}
          error={/\D/.test(answers.performerNpi) ? "Digits only." : undefined}
          {...field("performerNpi")}
        />
        <p className="wx-action-hint">
          Your answers are recorded with the encounter. A “yes” for the moratorium area or enhanced
          oversight, or a “no” for Medicare enrollment or opt-out, means the encounter must be in
          person.
        </p>
      </fieldset>
    </>
  );
}
