/** Stable scenario identities and synthetic patient demographics for the demo/E2E seed sets. */
export const DEMO_PATIENT_SCENARIOS = [
  "flagship",
  "hope_open",
  "transfer_in",
  "discharged",
  "revoked",
  "deceased",
  "medicaid",
] as const;

export type DemoPatientScenario = (typeof DEMO_PATIENT_SCENARIOS)[number];
export type DemoPatientProfileName = "ci" | "secondary";

export interface DemoPatientSeed {
  firstName: string;
  lastName: string;
  dob: string;
  administrativeSex: "female" | "male";
  primaryAddress: {
    line1: string;
    city: string;
    state: "NC" | "OR";
    postalCode: string;
  };
  phone?: string;
}

const PROFILES: Record<DemoPatientProfileName, Record<DemoPatientScenario, DemoPatientSeed>> = {
  ci: {
    flagship: {
      lastName: "Whitfield",
      firstName: "Eleanor",
      dob: "1939-03-12",
      administrativeSex: "female",
      primaryAddress: {
        line1: "42 Camellia Ln",
        city: "Asheville",
        state: "NC",
        postalCode: "28801",
      },
      phone: "+18285551042",
    },
    hope_open: {
      lastName: "Okonkwo",
      firstName: "Samuel",
      dob: "1945-11-02",
      administrativeSex: "male",
      primaryAddress: {
        line1: "1187 Birch St",
        city: "Asheville",
        state: "NC",
        postalCode: "28805",
      },
      phone: "+18285552187",
    },
    transfer_in: {
      lastName: "Delgado",
      firstName: "Rosa",
      dob: "1951-06-28",
      administrativeSex: "female",
      primaryAddress: {
        line1: "9 Mountain View Ct",
        city: "Hendersonville",
        state: "NC",
        postalCode: "28792",
      },
    },
    discharged: {
      lastName: "Nakamura",
      firstName: "Henry",
      dob: "1936-01-19",
      administrativeSex: "male",
      primaryAddress: {
        line1: "330 Sweeten Creek Rd",
        city: "Asheville",
        state: "NC",
        postalCode: "28803",
      },
      phone: "+18285553301",
    },
    revoked: {
      lastName: "Brandt",
      firstName: "Margaret",
      dob: "1948-09-05",
      administrativeSex: "female",
      primaryAddress: {
        line1: "76 Riverside Dr",
        city: "Asheville",
        state: "NC",
        postalCode: "28804",
      },
    },
    deceased: {
      lastName: "Fairbanks",
      firstName: "Walter",
      dob: "1942-12-30",
      administrativeSex: "male",
      primaryAddress: {
        line1: "215 Oak Knoll Dr",
        city: "Black Mountain",
        state: "NC",
        postalCode: "28711",
      },
    },
    medicaid: {
      lastName: "Yarbrough",
      firstName: "Dolores",
      dob: "1968-04-17",
      administrativeSex: "female",
      primaryAddress: {
        line1: "58 Alder Way",
        city: "Pendleton",
        state: "OR",
        postalCode: "97801",
      },
      phone: "+15415550123",
    },
  },
  secondary: {
    flagship: {
      firstName: "Avery",
      lastName: "Testpatient",
      dob: "1940-02-29",
      administrativeSex: "female",
      primaryAddress: { line1: "123 Test St", city: "Testville", state: "NC", postalCode: "00000" },
      phone: "+12025550101",
    },
    hope_open: {
      firstName: "Blair",
      lastName: "Example",
      dob: "1938-07-04",
      administrativeSex: "male",
      primaryAddress: {
        line1: "456 Sample Ave",
        city: "Testville",
        state: "NC",
        postalCode: "00000",
      },
      phone: "+12025550102",
    },
    transfer_in: {
      firstName: "Casey",
      lastName: "Scenario",
      dob: "1951-11-11",
      administrativeSex: "female",
      primaryAddress: {
        line1: "789 Example Rd",
        city: "Sampletown",
        state: "NC",
        postalCode: "00000",
      },
      phone: "+12025550103",
    },
    discharged: {
      firstName: "Drew",
      lastName: "Sample",
      dob: "1936-03-22",
      administrativeSex: "male",
      primaryAddress: {
        line1: "321 Demo Blvd",
        city: "Sampletown",
        state: "NC",
        postalCode: "00000",
      },
      phone: "+12025550104",
    },
    revoked: {
      firstName: "Ellis",
      lastName: "Fiction",
      dob: "1946-09-30",
      administrativeSex: "female",
      primaryAddress: {
        line1: "654 Fixture Way",
        city: "Testville",
        state: "NC",
        postalCode: "00000",
      },
      phone: "+12025550105",
    },
    deceased: {
      firstName: "Finley",
      lastName: "Demo",
      dob: "1942-01-15",
      administrativeSex: "male",
      primaryAddress: {
        line1: "987 Synthetic St",
        city: "Sampletown",
        state: "NC",
        postalCode: "00000",
      },
      phone: "+12025550106",
    },
    medicaid: {
      firstName: "Gray",
      lastName: "Sandbox",
      dob: "1968-04-17",
      administrativeSex: "female",
      primaryAddress: {
        line1: "555 Test Route",
        city: "Testville",
        state: "OR",
        postalCode: "00000",
      },
      phone: "+15415550107",
    },
  },
};

export function demoPatientProfileName(
  requested: string | undefined = process.env.CHARTWARDEN_DEMO_PATIENT_PROFILE,
): DemoPatientProfileName {
  const profile = requested ?? "ci";
  if (profile !== "ci" && profile !== "secondary") {
    throw new Error("CHARTWARDEN_DEMO_PATIENT_PROFILE must be 'ci' or 'secondary'");
  }
  return profile;
}

export function demoPatientForScenario(
  scenario: DemoPatientScenario,
  profile: DemoPatientProfileName = demoPatientProfileName(),
): DemoPatientSeed {
  return PROFILES[profile][scenario];
}

export function demoPatientsForProfile(
  profile: DemoPatientProfileName = demoPatientProfileName(),
): DemoPatientSeed[] {
  return DEMO_PATIENT_SCENARIOS.map((scenario) => demoPatientForScenario(scenario, profile));
}

export function demoPatientFullName(
  scenario: DemoPatientScenario,
  profile: DemoPatientProfileName = demoPatientProfileName(),
): string {
  const patient = demoPatientForScenario(scenario, profile);
  return `${patient.firstName} ${patient.lastName}`;
}
