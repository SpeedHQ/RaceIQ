---
status: accepted
---
# Keep SQLite out of seed recording conversion

Previously the seed preparer replayed each recording into a fresh database and read back session and lap rows to build or validate split files. The importer then assigned different IDs in the destination database. The physical splitter needs capture data and lap windows, not persistent row identity.

Separate conversion from import. Conversion owns detection, recording-local identities, split files and validation. Import owns destination rows, persistent identities and publication. Keep the existing game detectors and split format. Copying a migrated database or suppressing migration logs would retain the unwanted dependency.

[Implementation plan and acceptance criteria](../plans/database-free-seed-splits.md)
