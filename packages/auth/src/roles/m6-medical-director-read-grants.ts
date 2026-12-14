/** Read-only M6 Election & Certification access for the Medical Director role. */
export const M6_MEDICAL_DIRECTOR_READ_GRANTS = [
  "election.read",
  "election_addendum.read",
  "cti.read",
  "f2f.read",
] as const;
