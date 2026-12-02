// CW-BR-10 follow-up (#1226) - the names M4 (the certificate owner) and M16 (the mailing-file purge) share for the ARCHITECTURE §24.2 destruction
// request of the rendered bereavement mailing batch files. Names only: the certificate itself is M4's `destruction_certificate` row.

/**
 * `destruction_certificate.data_class` of a mailing-file purge request. M4's own `execute_destruction` sweep and integrity job act on `audit_event.*` classes
 * only, and M34's tenant-shred preflight refuses a certificate whose method is not `crypto_erasure` (this class is `secure_delete`), so the purge worker is
 * the only consumer that acts on one (the M36 `message.*` precedent).
 */
export const BEREAVEMENT_MAILING_FILE_DESTRUCTION_CLASS = "bereavement_mailing_file";

/**
 * A request is acted on only this long after the purge opened it. Later, an approval (which stays `approved` forever) is refused, so a file that was
 * held when the request was approved and released years later is never destroyed under a stale approval. Same figure as M36's executor.
 */
export const BEREAVEMENT_MAILING_FILE_REQUEST_VALIDITY_DAYS = 35;
