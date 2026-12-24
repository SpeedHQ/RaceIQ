// Compatibility facade for extension, iRacing, and setup mappings.
import {
  normalizedSemantic, addSource, extensionFields, extensionFieldSets, addExtensionVariable,
} from "./extension-field-mapping";
import {
  unavailableGames,
} from "./extension-metadata";
import {
  iRacingFreshness, generalizeIRacingDescription, canonicalIRacingUnit, inferredIRacingUnit, IRACING_SDK_ALIASES, addIRacingYamlField, addIRacingRawYamlSource,
} from "./iracing-mapping";
import { addSetupFileVariable, addDefinedVariable, derivedLink, normalizedLink } from "./setup-link-mapping";

export {
  normalizedSemantic, addSource, extensionFields, extensionFieldSets,
  unavailableGames,
  addExtensionVariable, iRacingFreshness, generalizeIRacingDescription, canonicalIRacingUnit, inferredIRacingUnit,
  IRACING_SDK_ALIASES, addIRacingYamlField, addIRacingRawYamlSource, addSetupFileVariable, addDefinedVariable, derivedLink, normalizedLink,
};
