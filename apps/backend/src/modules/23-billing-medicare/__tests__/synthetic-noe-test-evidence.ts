// Compatibility seam for existing isolated qualification fixtures. Production staging composition imports the
// service implementation directly and must still provide persisted, verified provenance before using it.
export * from "../services/synthetic-noe-evidence";
