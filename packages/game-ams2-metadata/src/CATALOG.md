# AMS2 catalog

The catalog supplies choices before live capture: 264 distinct car names from
262 server vehicle records plus four official 1.7 additions, 223 layouts with
223 mapped geometry outlines, and 57 reviewed common circuit mappings.
Existing captured IDs and world coordinates are preserved.

## Source and coverage

The factual inventory comes from https://github.com/enum-gg/ams2-server-docs
at revision `486d83d0bb5c4183d18000d619f25952063006cb`.
`catalog-source.json` records the pinned input URLs, SHA-256 hashes and counts.
It is not a claim to cover the latest installed game, every DLC, or mods.
No Gonky Racing maps or implementation were copied.

Ligier JS P217 and Oreca 07 each occur in two server classes. Their class and
server-ID lists are retained under the existing name-based recording identity.
No car images, dimensions, power figures or corner fractions are invented.
Historical layouts do not inherit modern circuit facts by default. A common
mapping enables resources that exist; it does not guarantee an expert guide
or curated AMS2 named segments.

## Identity and import behavior

`identity.ts` preserves the existing UTF-8 FNV-derived telemetry-name hash:
Volkswagen Polo is `325487790`, Porsche 911 GT3 R is `854916192`, and
`BrandsHatch - BrandsHatch_Indy` is `165370945`. These identities are verified
by the four committed raw AMS2 fixtures.

Server inventory contains variation names, not every full telemetry location
and variation pair. Unobserved track rows use server IDs. Observed full names
resolve by exact variation, while the recorded RaceIQ ID remains the visible
row. Imports now persist discovered names, so lookup survives restart without
rewriting session IDs or adding a database migration. Unknown names remain
unmapped. Observed telemetry wins if a server ID collides with a recording ID.

Native telemetry length takes precedence over reference geometry length.
Recorded outlines remain preferred; matched native AMS2 centerlines provide
the fallback. Other games' geometry is not substituted. Cordoba International
uses its explicitly reviewed standard archive alias, never the GP archive.

## Offline regeneration

`catalog-overrides.json` holds reviewed display names, common circuit slugs,
known full telemetry names and exceptional geometry aliases.
The converter accepts a directory containing `vehicles.json`, `tracks.json`,
`vehicle_classes.json`, and `sources.json`. The latter records a pinned revision
and the input filenames and SHA-256 hashes, shaped like `catalog-source.json`.
Obtain and review an updated inventory before regenerating.

From the repository root:

```powershell
bun packages/tooling-catalog/src/catalog/import-ams2-inventory.ts <snapshot-directory>
```

The converter checks input hashes, duplicate IDs, ambiguous geometry and that
each common circuit slug has track facts or a corner guide. It writes
`cars.json`, `tracks.json`, `tracks.csv`, and `catalog-source.json`. CSV is the
reviewable mirror; JSON is bundled for browser-safe runtime lookup. Runtime does not fetch or update catalogs.

## Validation and manual build

Focused checks cover conversion, identity repair, import persistence across a
fresh process, all 236 bundled geometry assets and the real AMS2 fixtures.
Browser checks use a disposable seed profile and separate ports. They do not
alter racing data or establish compiled packaging or live acquisition behavior.

Close RaceIQ before rebuilding, then run from the repository root:

```powershell
bun run build
```

Expect successful tasks and `dist/raceiq.exe`. Use the existing AMS2 shortcut
to preserve the AMS2 profile selection. Check Cars and Tracks, then open a
known AMS2 replay: its identity and matched native edges should resolve.
Some layouts may still lack curated corner segments.

## AMS2 1.7 additions

The four McLarens and Istanbul Park are listed from Reiza release notes in
catalog-supplement-1-7.json. Istanbul uses the observed telemetry name
`Istanbul - Istanbul_GP` for its RaceIQ ID. Its server ID is unavailable.
Native telemetry confirms McLaren MP4/23 and F-V8_Gen2. The MP4/5, MP4/16 and
MP4/20 native names and class identifiers remain provisional. All four car
server IDs are unavailable. Istanbul geometry comes from the installed AIW.
When a newer server snapshot includes these entries, reconcile names and IDs
before removing the corresponding supplemental entries.

## Stage 2 geometry reconciliation

The following matches use the existing archive/AIW-derived geometry inventory.
Archive names exist in the installed physics archive list. Lengths below are
derived from the existing geometry, not independent telemetry measurements.
Unqualified alternatives and conflicting historical layouts remain unmapped.

| Catalog layout | Native geometry | Geometry length (m) | Evidence |
|---|---|---:|---|
| Buenos_Aires_Circuito_12 | Buenos_Aires_12 | 5407.8 | Circuit number and T suffix |
| Buenos_Aires_Circuito_15 | Buenos_Aires_15 | 6196.9 | Circuit number and T suffix |
| Buenos_Aires_Circuito_6 | Buenos_Aires_6 | 4381.4 | Circuit number and T suffix |
| Buenos_Aires_Circuito_6T | Buenos_Aires_6T | 4295.3 | Circuit number and T suffix |
| Buenos_Aires_Circuito_7 | Buenos_Aires_7 | 2693.4 | Circuit number and T suffix |
| Buenos_Aires_Circuito_8 | Buenos_Aires_8 | 3503.4 | Circuit number and T suffix |
| Buenos_Aires_Circuito_9 | Buenos_Aires_9 | 3485.2 | Circuit number and T suffix |
| Circuit_de_Catalunya_GP | Barcelona_GP | 4674.4 | Barcelona circuit and GP / national / no-chicane / RX configuration |
| Circuit_de_Catalunya_GP_NC | Barcelona_GP_NC | 4657.5 | Barcelona circuit and GP / national / no-chicane / RX configuration |
| Circuit_de_Catalunya_NATL_NC | Barcelona_NATL_NC | 2976.1 | Barcelona circuit and GP / national / no-chicane / RX configuration |
| Circuit_de_Catalunya_RX | Barcelona_RX | 1122.8 | Barcelona circuit and GP / national / no-chicane / RX configuration |
| Daytona_Nascar_Road_Course | Daytona_Nascar_Road | 5755.4 | NASCAR road configuration |
| GranjaVianaKart101 | Granja_Viana_KGV101 | 994.2 | Kart configuration number |
| GranjaVianaKart102 | Granja_Viana_KGV102 | 967.1 | Kart configuration number |
| GranjaVianaKart121 | Granja_Viana_KGV121 | 789.0 | Kart configuration number |
| Imola_GP_1972 | Imola_72 | 4952.0 | Historical year (two-digit archive year) |
| Imola_GP_1988 | Imola_88 | 4965.7 | Historical year (two-digit archive year) |
| Imola_GP_2001 | Imola_01 | 4912.3 | Historical year (two-digit archive year) |
| Jerez_GP1988 | Jerez_1988 | 4232.5 | Historical year |
| Jerez_GP2019 | Jerez_2019 | 4429.0 | Historical year |
| Le_Mans_Circuit_Bugatti | Le_Mans_Bugatti | 4165.6 | Bugatti circuit designation |
| Silverstone_1975_No_Chicane | Silverstone_1975nc | 4752.2 | Year and no-chicane / international / national configuration |
| Silverstone_2001_International | Silverstone_2001_Intl | 3622.1 | Year and no-chicane / international / national configuration |
| Silverstone_2001_National | Silverstone_2001_Nat | 2636.4 | Year and no-chicane / international / national configuration |
| Snetterton_100 | Snetterton2019_100 | 1558.8 | 100 / 200 / 300 configuration; sole extracted Snetterton family |
| Snetterton_200 | Snetterton2019_200 | 3198.7 | 100 / 200 / 300 configuration; sole extracted Snetterton family |
| Snetterton_300 | Snetterton2019_300 | 4788.2 | 100 / 200 / 300 configuration; sole extracted Snetterton family |

Additional Stage 2 matches

| Catalog layout | Native geometry | Geometry length (m) | Evidence |
|---|---|---:|---|
| CurveloLong | Curvelo | 4391.3 | Long vs short pair; native length ordering |
| CurveloShort | Curvelob | 3282.6 | Short vs long pair; native length ordering |
| Ibarra_Reverse | Ibarra_R | 3591.1 | Reverse suffix; separate STT asset |
| Interlagos_GP | Interlagos | 4294.9 | Current GP vs dated, historic, SCB and kart variants; shared GP guide length approximately 4309 m |
| Londrina_short | Londrina | 3056.2 | Short vs existing long and kart layouts; shorter native length |
| OultonPark_International | OultonPark | 4316.1 | Remaining full layout after Classic, Fosters and Island are matched |
| Taruma_Chicane | TarumaC | 3075.0 | C suffix distinguishes chicane from standard archive |
| Taruma_Internacional | Taruma | 3047.0 | Standard archive after chicane is matched |
| VeloCittaClubDay | VelocittaCD | 1721.3 | CD suffix; TD already matched separately |
| Watkins_Glen_GP | Watkins_Glen | 5440.3 | Full GP vs separately catalogued GP inner loop and short layouts; shared guide identifies full course |


## Stage 3 stock-cache reconciliation

The local AMS2 Content Manager stock cache (`stock_keys/1.6.9.96.json`)
provides location/variation keys and their physics archive paths. The 22 direct
matches below were checked against those paths and the existing bundled SVG
inventory. The cache predates the installed 1.7 game. It supplies identity
evidence, not observed telemetry names or replacement track lengths.

| Catalog layout | Existing geometry | Stock cache variation / physics archive |
|---|---|---|
| `Brasilia_Full` | `Brasilia` | `Brasilia/Brasilia_Full` / `brasilia_physics.bff` |
| `Cascais_1988` | `Estoril_1988` | `Cascais/Cascais_1988` / `estoril_1988_physics.bff` |
| `Cascais_Alternate` | `Estoril_2019_T` | `Cascais/Cascais_Alternate` / `estoril_2019_t_physics.bff` |
| `Cascavel2` | `Cascavel` | `Cascavel4/Cascavel2` / `cascavel_physics.bff` |
| `CopaSaoPauloStage2` | `Granja_Viana_CSP2` | `Granja_Viana/CopaSaoPauloStage2` / `granja_viana_csp2_physics.bff` |
| `CuritibaInternacional` | `Curitiba` | `Curitiba/CuritibaInternacional` / `curitiba_physics.bff` |
| `Daytona_Road_Course` | `Daytona_Circuit` | `Daytona/Daytona_Road_Course` / `daytona_circuit_physics.bff` |
| `Daytona_Speedway_Tri_Oval` | `Daytona` | `Daytona/Daytona_Speedway_Tri_Oval` / `daytona_physics.bff` |
| `GoianiaMixed` | `Goiania` | `Goiania/GoianiaMixed` / `goiania_physics.bff` |
| `Ibarra2` | `Ibarra` | `Ibarra4/Ibarra2` / `ibarra_physics.bff` |
| `Imola_GP_2018` | `Imola` | `ImolaAMS2/Imola_GP_2018` / `imola_physics.bff` |
| `Ortona1` | `Ortona` | `Ortona/Ortona1` / `ortona_physics.bff` |
| `Road_America_RC` | `Road_America` | `Road_America/Road_America_RC` / `road_america_physics.bff` |
| `Salvador_Street_Circuit` | `Salvador` | `Salvador/Salvador_Street_Circuit` / `salvador_physics.bff` |
| `SantaCruzDoSul` | `SantaCruz` | `SantaCruz/SantaCruzDoSul` / `santacruz_physics.bff` |
| `Silverstone_GP` | `Silverstone_2019` | `Silverstone/Silverstone_GP` / `silverstone_2019_physics.bff` |
| `Spa_Francorchamps_1970_1000km` | `Spa-Francorchamps_1970_NC` | `SpaFrancorchamps/Spa_Francorchamps_1970_1000km` / `spa-francorchamps_1970_nc_physics.bff` |
| `Spielberg_Modern` | `Spielberg_GP` | `Spielberg/Spielberg_Modern` / `spielberg_gp_physics.bff` |
| `VeloCitta1` | `Velocitta` | `VeloCitta/VeloCitta1` / `velocitta_physics.bff` |
| `Velopark_2010` | `Velopark` | `Velopark/Velopark_2010` / `velopark_physics.bff` |
| `Velopark_2017` | `Velopark2` | `Velopark/Velopark_2017` / `velopark2_physics.bff` |
| `Velopark_2017_STT` | `Velopark2_STT` | `Velopark/Velopark_2017_STT` / `velopark2_stt_physics.bff` |
| `Cascais` | `Estoril_2019` | `Cascais/Cascais_GP` / `estoril_2019_physics.bff` |
| `CampoGrande1` | `CampoGrande` | `CampoGrande/CampoGrande` / `campogrande_physics.bff` |

The last two rows are historical aliases. Cascais_GP is the current GP
variation alongside the separate 1988 and Alternate variants. CampoGrande
is the sole stock-cache variation for the legacy CampoGrande1 row. Its
historical equivalence is inferred from the single layout and naming.
Existing recorded IDs remain unchanged. The runtime 1% length check remains
active and can reject a mismatched recording. No cache is needed at runtime.
