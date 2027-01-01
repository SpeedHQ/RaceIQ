# Backend: live practice references

[Shared contract](practice-reference-contract.md)

1. Share the profile identity predicate, filter candidate flags in SQL, and
   use the same eligible-lap rule in the API and historical personal-best loader.
2. Extend the live tracker with fastest-local and next-step markers; maintain
   existing epoch checks across session changes. Only decode eligible candidate
   recordings needed by each marker mode. Re-evaluate next step when a new
   personal best is stored; do not let late requests replace a newer result.
3. Define a scoped, viewer-specific lookup for pinned markers. Verify with
   imports, independent viewers/scopes, missing telemetry, and session resets.
