---
status: accepted
---
# Corner history lives in a rebuildable Parquet store

Comparing one turn across months of laps needs every frame of those laps. Decoding the recordings for each page view takes far too long, and storing the frames in SQLite would make the main database many times larger.

RaceIQ exports each session to one Parquet file and queries the files with an in-memory DuckDB in its own worker. DuckDB is already shipped for Le Mans Ultimate. It never owns data here: there is no DuckDB database file, SQLite and the recordings stay the only sources of truth, and the whole store can be deleted.

File names carry a fingerprint of their inputs, so there is no manifest that can disagree with the disk. Lap validity and ownership are read from SQLite at query time instead of being exported.

The export runs only when the driver asks for it, because it reads every recording and uses disk space. The store has no size limit. Without the native library, corner analysis is unavailable and the rest of the app works.

Architecture: [Driver corner analytics](../architecture/driver-corner-analytics.md)
