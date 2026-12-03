// @chartwarden/auth · permissions (M3 — Authorization). Owned per module-manifest.ts
// codePath `packages/auth/src/permissions`. The code-owned permission catalog (the
// source of truth mirrored to the DB `permission` table) ships in ./catalog (M3-T01).
export {
  PERMISSIONS,
  type PermissionDef,
  type PermissionKey,
  type PermissionMirrorRow,
  permissionMirrorRows,
} from "./catalog";
// M3-T10 — the M1/M2 permission-key back-fill (§3.3 / M03-F07; M2 §4.7 handshake): the keys
// other modules contribute into M3's catalog, kept out of the locked `PERMISSIONS` const.
// CW-AC-03 (#1220) — Module 3's own break-glass policy key, in a dedicated const because M3's `PERMISSIONS` is locked
// to the eight §3.3 keys.
// M4-T10 — Module 4's permission keys registered into M3's catalog (§4.5 handshake), in a
// dedicated const so each module's contribution stays attributable (§3.3 ownership model).
// M38-T06 — Module 38's permission keys registered into M3's catalog (§4.4 handshake), in a
// dedicated const so each module's contribution stays attributable (§3.3 ownership model).
// M36-T07 — Module 36's permission keys registered into M3's catalog (§4.5 handshake), in a
// dedicated const so each module's contribution stays attributable (§3.3 ownership model).
// M40-T07 — Module 40's permission keys registered into M3's catalog (§4.4 handshake), in a
// dedicated const so each module's contribution stays attributable (§3.3 ownership model).
// M5-T09 — Module 5's permission keys registered into M3's catalog (§4.7 handshake).
// M39-T07 — Module 39's permission keys registered into M3's catalog (§4.7 handshake).
// M6-T06 — Module 6's permission keys registered into M3's catalog (§4.5 handshake), in a
// dedicated const so each module's contribution stays attributable (§3.3 ownership model).
// M7-T05 — Module 7's permission keys registered into M3's catalog (§4.5 handshake), in a
// dedicated const so each module's contribution stays attributable (§3.3 ownership model).
// M8-T09 — Module 8's permission keys registered into M3's catalog (§4.5 handshake), in a
// dedicated const so each module's contribution stays attributable (§3.3 ownership model).
// M9-T05 — Module 9's permission keys registered into M3's catalog (§4.6 handshake), in a
// dedicated const so each module's contribution stays attributable (§3.3 ownership model).
// M10-T06 — Module 10's permission keys registered into M3's catalog (§4.6 handshake), in a
// dedicated const so each module's contribution stays attributable (§3.3 ownership model).
// M11-T06 — Module 11's permission keys registered into M3's catalog (§4.6 handshake), in a
// dedicated const so each module's contribution stays attributable (§3.3 ownership model).
// M12-T08 — Module 12's permission keys registered into M3's catalog (§4.6 handshake), in a
// dedicated const so each module's contribution stays attributable (§3.3 ownership model).
// M13-T08 — Module 13's permission keys registered into M3's catalog (§4.6 handshake), in a
// dedicated const so each module's contribution stays attributable (§3.3 ownership model).
// M14-T05 — Module 14's permission keys registered into M3's catalog (§4.6 handshake), in a
// dedicated const so each module's contribution stays attributable (§3.3 ownership model).
// M17-T07 — Module 17's permission keys registered into M3's catalog (§4.6 handshake), in a
// dedicated const so each module's contribution stays attributable (§3.3 ownership model).
// M18-T06 — Module 18's permission keys registered into M3's catalog (§4.6 handshake), in a
// dedicated const so each module's contribution stays attributable (§3.3 ownership model).
// M22-T07 — Module 22's permission keys registered into M3's catalog (§4.6 handshake), in a
// dedicated const so each module's contribution stays attributable (§3.3 ownership model).
// M33 — Module 33's reporting permission keys registered into M3's catalog (§4.6 handshake), in a
// dedicated const so each module's contribution stays attributable (§3.3 ownership model).
// M34 — Module 34's forty-one permission keys registered into M3's catalog (§4.5 handshake), in a
// dedicated const so each module's contribution stays attributable (§3.3 ownership model).
// M23 — Module 23's twenty-eight Billing — Medicare permission keys registered into M3's catalog (§4.6
// handshake), in a dedicated const so each module's contribution stays attributable (§3.3 ownership model).
// M25 — Module 25's twenty-two Remittance & Denials permission keys registered into M3's catalog (§4.6
// handshake), in a dedicated const so each module's contribution stays attributable (§3.3 ownership model).
// M41 — Module 41's five Billing — Commercial permission keys registered into M3's catalog (spec section 6).
// M26 — Module 26's fourteen Cap Management permission keys registered into M3's catalog (§4.6 handshake).
// M27 — Module 27's fifteen Cost Report permission keys registered into M3's catalog (§4.6 handshake).
// M24 — Module 24's twenty-six Billing — Medicaid permission keys registered into M3's catalog (§4.7 handshake).
// M15 — Module 15's twenty Discipline Care Plans permission keys registered into M3's catalog (§4.4 handshake).
// M16 — Module 16's Bereavement permission keys registered into M3's catalog (§4.7 handshake).
// M21 — Module 21's twenty-eight Supplies / DME / Comfort-Kit permission keys (§4.3 handshake).
// M19 — Module 19's seventeen On-Call Triage permission keys (§4.6 handshake).
// M20 — Module 20's twenty-five Field Safety permission keys (§4.6 handshake).
// M32 — Module 32's twenty-two AI Platform permission keys (§4.6 handshake).
// M28 — Module 28's twelve FHIR Gateway admin permission keys (§4.6 handshake).
// M31 — Module 31's forty-seven Patient/Family Portal & Telehealth permission keys (§4.6 handshake).
export {
  CONTRIBUTED_PERMISSIONS,
  type ContributedPermissionKey,
  type M10ContributedPermissionKey,
  M10_CONTRIBUTED_PERMISSIONS,
  type M11ContributedPermissionKey,
  M11_CONTRIBUTED_PERMISSIONS,
  type M12ContributedPermissionKey,
  M12_CONTRIBUTED_PERMISSIONS,
  type M13ContributedPermissionKey,
  M13_CONTRIBUTED_PERMISSIONS,
  type M14ContributedPermissionKey,
  M14_CONTRIBUTED_PERMISSIONS,
  type M15ContributedPermissionKey,
  M15_CONTRIBUTED_PERMISSIONS,
  type M16ContributedPermissionKey,
  M16_CONTRIBUTED_PERMISSIONS,
  type M17ContributedPermissionKey,
  M17_CONTRIBUTED_PERMISSIONS,
  type M18ContributedPermissionKey,
  M18_CONTRIBUTED_PERMISSIONS,
  type M19ContributedPermissionKey,
  M19_CONTRIBUTED_PERMISSIONS,
  type M20ContributedPermissionKey,
  M20_CONTRIBUTED_PERMISSIONS,
  type M21ContributedPermissionKey,
  M21_CONTRIBUTED_PERMISSIONS,
  type M22ContributedPermissionKey,
  M22_CONTRIBUTED_PERMISSIONS,
  type M23ContributedPermissionKey,
  M23_CONTRIBUTED_PERMISSIONS,
  type M24ContributedPermissionKey,
  M24_CONTRIBUTED_PERMISSIONS,
  type M25ContributedPermissionKey,
  M25_CONTRIBUTED_PERMISSIONS,
  type M26ContributedPermissionKey,
  M26_CONTRIBUTED_PERMISSIONS,
  type M27ContributedPermissionKey,
  M27_CONTRIBUTED_PERMISSIONS,
  type M28ContributedPermissionKey,
  M28_CONTRIBUTED_PERMISSIONS,
  // M29 — Module 29's twenty-one External Interfaces permission keys (§4.7 handshake).
  type M29ContributedPermissionKey,
  M29_CONTRIBUTED_PERMISSIONS,
  type M30ContributedPermissionKey,
  M30_CONTRIBUTED_PERMISSIONS,
  type M31ContributedPermissionKey,
  M31_CONTRIBUTED_PERMISSIONS,
  type M32ContributedPermissionKey,
  M32_CONTRIBUTED_PERMISSIONS,
  type M33ContributedPermissionKey,
  M33_CONTRIBUTED_PERMISSIONS,
  type M34ContributedPermissionKey,
  M34_CONTRIBUTED_PERMISSIONS,
  // M35 — Module 35's twenty-five Subscription Billing permission keys (§4.7 handshake).
  type M35ContributedPermissionKey,
  M35_CONTRIBUTED_PERMISSIONS,
  type M36ContributedPermissionKey,
  M36_CONTRIBUTED_PERMISSIONS,
  // M37 — Module 37's IPU Management permission keys (§4.6 handshake).
  type M37ContributedPermissionKey,
  M37_CONTRIBUTED_PERMISSIONS,
  type M38ContributedPermissionKey,
  M38_CONTRIBUTED_PERMISSIONS,
  type M39ContributedPermissionKey,
  M39_CONTRIBUTED_PERMISSIONS,
  type M3ContributedPermissionKey,
  M3_CONTRIBUTED_PERMISSIONS,
  type M40ContributedPermissionKey,
  M40_CONTRIBUTED_PERMISSIONS,
  type M41ContributedPermissionKey,
  M41_CONTRIBUTED_PERMISSIONS,
  type M4ContributedPermissionKey,
  M4_CONTRIBUTED_PERMISSIONS,
  type M5ContributedPermissionKey,
  M5_CONTRIBUTED_PERMISSIONS,
  type M6ContributedPermissionKey,
  M6_CONTRIBUTED_PERMISSIONS,
  type M7ContributedPermissionKey,
  M7_CONTRIBUTED_PERMISSIONS,
  type M8ContributedPermissionKey,
  M8_CONTRIBUTED_PERMISSIONS,
  type M9ContributedPermissionKey,
  M9_CONTRIBUTED_PERMISSIONS,
  allPermissionMirrorRows,
  contributedPermissionMirrorRows,
  m10ContributedPermissionMirrorRows,
  m11ContributedPermissionMirrorRows,
  m12ContributedPermissionMirrorRows,
  m13ContributedPermissionMirrorRows,
  m14ContributedPermissionMirrorRows,
  m15ContributedPermissionMirrorRows,
  m16ContributedPermissionMirrorRows,
  m17ContributedPermissionMirrorRows,
  m18ContributedPermissionMirrorRows,
  m19ContributedPermissionMirrorRows,
  m20ContributedPermissionMirrorRows,
  m21ContributedPermissionMirrorRows,
  m22ContributedPermissionMirrorRows,
  m23ContributedPermissionMirrorRows,
  m24ContributedPermissionMirrorRows,
  m25ContributedPermissionMirrorRows,
  m26ContributedPermissionMirrorRows,
  m27ContributedPermissionMirrorRows,
  m28ContributedPermissionMirrorRows,
  m29ContributedPermissionMirrorRows,
  m30ContributedPermissionMirrorRows,
  m31ContributedPermissionMirrorRows,
  m32ContributedPermissionMirrorRows,
  m33ContributedPermissionMirrorRows,
  m34ContributedPermissionMirrorRows,
  m35ContributedPermissionMirrorRows,
  m36ContributedPermissionMirrorRows,
  m37ContributedPermissionMirrorRows,
  m38ContributedPermissionMirrorRows,
  m39ContributedPermissionMirrorRows,
  m3ContributedPermissionMirrorRows,
  m40ContributedPermissionMirrorRows,
  m41ContributedPermissionMirrorRows,
  m4ContributedPermissionMirrorRows,
  m5ContributedPermissionMirrorRows,
  m6ContributedPermissionMirrorRows,
  m7ContributedPermissionMirrorRows,
  m8ContributedPermissionMirrorRows,
  m9ContributedPermissionMirrorRows,
} from "./contributed";
