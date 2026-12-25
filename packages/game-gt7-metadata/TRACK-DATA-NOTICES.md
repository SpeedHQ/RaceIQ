# GT7 track data notices

`src/tracks.json` and `src/track-signatures.json` derive from
[gt7-datalogger-track-data](https://github.com/jbhoorasingh/gt7-datalogger-track-data).
Track metadata and surveyed data are dedicated under CC0 1.0. Track signatures
also include geometry derived from `zetetos/gt-telemetry` circuit captures,
licensed under MIT, Copyright (c) 2024 vwhitteron.

The data source and captured signature revision are recorded in each JSON file.

`src/cars.json` contains GT7 car IDs and display names derived from
[gt7-datalogger](https://github.com/dedeco-carrera/gt7-datalogger/blob/main/backend/app/data/cars.json),
which is MIT licensed. Copyright (c) 2026 Jermaine Bhoorasingh. Its source data
was generated 2026-08-30.

## Spec IV – Part 2 additions (2026-12-10)

The five Autumn Ring layout signatures and ten catalog entries (forward and
reverse) are from [gt7-datalogger-track-data at `af3f523`](https://github.com/jbhoorasingh/gt7-datalogger-track-data/tree/af3f5236969e5f7f95521a5a5b0237b379c0ebea),
under the same CC0/MIT data notices. Their IDs and geometry are upstream data,
not inferred from local recordings. The [official update announcement](https://www.gran-turismo.com/us/news/00_1944258.html)
corroborates the layout names and published lengths; surveyed/captured signature
lengths are intentionally separate from published catalog lengths.

The GT7 car ID 3657 is mapped to Prelude Gr.3 by the [gt7info car list at
`2d299ad`](https://github.com/ddm999/gt7info/blob/2d299adbd484caebf723fa2237522b5f91c9c45f/_data/db/cars.csv)
(MIT-0). We use the official [Update 1.73 display name HRC Prelude Gr.3](https://www.gran-turismo.com/us/gt7/news/00_4188406.html).
The new records' source revisions and IDs are retained separately in each JSON;
existing records remain pinned to their original source revisions.
