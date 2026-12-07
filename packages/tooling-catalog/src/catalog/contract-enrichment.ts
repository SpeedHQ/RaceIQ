// Derived projections, contract metadata, and source provenance enrichment.

export {
  addSectorDerivedVariables,
  addCrossSourceProjections,
} from "./derived-projections";
export {
  contentHash,
  telemetryCatalogSourceHash,
} from "./contract-inference";
export {
  enrichCatalogContracts,
} from "./contract-provenance";
