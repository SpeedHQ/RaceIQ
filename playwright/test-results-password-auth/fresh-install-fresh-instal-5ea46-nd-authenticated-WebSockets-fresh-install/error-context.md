# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: fresh-install/fresh-install.spec.ts >> fresh install >> dashboard passwords support login, logout, change, disable and authenticated WebSockets
- Location: playwright/tests/fresh-install/fresh-install.spec.ts:273:7

# Error details

```
TimeoutError: locator.click: Timeout 10000ms exceeded.
Call log:
  - waiting for getByRole('navigation', { name: 'Navigation' }).getByRole('button', { name: 'Settings' })

```

# Page snapshot

```yaml
- generic [ref=f1e1]:
  - generic [ref=f1e3]:
    - complementary [ref=f1e4]:
      - navigation [ref=f1e5]:
        - generic [ref=f1e6]:
          - generic [ref=f1e7]: RaceIQ
          - button [ref=f1e8] [cursor=pointer]
        - link [ref=f1e10] [cursor=pointer]:
          - /url: /
          - generic [ref=f1e14]: Home
        - generic [ref=f1e15]:
          - link [ref=f1e16] [cursor=pointer]:
            - /url: /fm23
            - generic [ref=f1e18]: Forza Motorsport 2023
          - link [ref=f1e19] [cursor=pointer]:
            - /url: /f125
            - generic [ref=f1e21]: F1 2025
          - link [ref=f1e22] [cursor=pointer]:
            - /url: /acc
            - generic [ref=f1e24]: Assetto Corsa Competizione
          - link [ref=f1e25] [cursor=pointer]:
            - /url: /ac-evo
            - generic [ref=f1e27]: Assetto Corsa Evo
          - link [ref=f1e28] [cursor=pointer]:
            - /url: /lmu
            - generic [ref=f1e30]: Le Mans Ultimate
        - generic [ref=f1e31]:
          - link [ref=f1e32] [cursor=pointer]:
            - /url: /dev
            - generic [ref=f1e37]: Dev
          - button [ref=f1e38] [cursor=pointer]:
            - generic [ref=f1e39]: Settings
          - link [ref=f1e40] [cursor=pointer]:
            - /url: /portable
            - generic [ref=f1e46]: Portable
          - status [ref=f1e47]:
            - generic [ref=f1e48]: Server
    - main [ref=f1e52]:
      - generic [ref=f1e55]:
        - group [ref=f1e57]:
          - button [ref=f1e58] [cursor=pointer]: Today
          - button [pressed] [ref=f1e59] [cursor=pointer]: This Week
          - button [ref=f1e60] [cursor=pointer]: This Month
          - button [ref=f1e61] [cursor=pointer]: This Year
        - generic [ref=f1e62]:
          - link [ref=f1e63] [cursor=pointer]:
            - /url: /fm23
            - generic [ref=f1e64]:
              - generic [ref=f1e65]: Forza Motorsport
              - generic [ref=f1e67]:
                - term [ref=f1e68]: Laps
                - definition [ref=f1e69]:
                  - generic [ref=f1e70]: —
                - term [ref=f1e71]: Driven
                - definition [ref=f1e72]:
                  - generic [ref=f1e73]: —
          - link [ref=f1e74] [cursor=pointer]:
            - /url: /f125
            - generic [ref=f1e75]:
              - generic [ref=f1e76]: F1 2025
              - generic [ref=f1e78]:
                - term [ref=f1e79]: Laps
                - definition [ref=f1e80]:
                  - generic [ref=f1e81]: —
                - term [ref=f1e82]: Driven
                - definition [ref=f1e83]:
                  - generic [ref=f1e84]: —
          - link [ref=f1e85] [cursor=pointer]:
            - /url: /acc
            - generic [ref=f1e86]:
              - generic [ref=f1e87]: Assetto Corsa Competizione
              - generic [ref=f1e89]:
                - term [ref=f1e90]: Laps
                - definition [ref=f1e91]:
                  - generic [ref=f1e92]: —
                - term [ref=f1e93]: Driven
                - definition [ref=f1e94]:
                  - generic [ref=f1e95]: —
          - link [ref=f1e96] [cursor=pointer]:
            - /url: /ac-evo
            - generic [ref=f1e97]:
              - generic [ref=f1e98]: Assetto Corsa Evo
              - generic [ref=f1e100]:
                - term [ref=f1e101]: Laps
                - definition [ref=f1e102]:
                  - generic [ref=f1e103]: —
                - term [ref=f1e104]: Driven
                - definition [ref=f1e105]:
                  - generic [ref=f1e106]: —
          - link [ref=f1e107] [cursor=pointer]:
            - /url: /iracing
            - generic [ref=f1e108]:
              - generic [ref=f1e109]: iRacing
              - generic [ref=f1e111]:
                - term [ref=f1e112]: Laps
                - definition [ref=f1e113]:
                  - generic [ref=f1e114]: —
                - term [ref=f1e115]: Driven
                - definition [ref=f1e116]:
                  - generic [ref=f1e117]: —
          - link [ref=f1e118] [cursor=pointer]:
            - /url: /lmu
            - generic [ref=f1e119]:
              - generic [ref=f1e120]: Le Mans Ultimate
              - generic [ref=f1e122]:
                - term [ref=f1e123]: Laps
                - definition [ref=f1e124]:
                  - generic [ref=f1e125]: —
                - term [ref=f1e126]: Driven
                - definition [ref=f1e127]:
                  - generic [ref=f1e128]: —
        - generic [ref=f1e129]:
          - main [ref=f1e130]:
            - generic [ref=f1e131]:
              - generic [ref=f1e132]:
                - complementary [ref=f1e133]:
                  - generic [ref=f1e134]:
                    - heading [level=2] [ref=f1e136]: Latest Session
                    - generic [ref=f1e137]:
                      - generic [ref=f1e139]:
                        - generic [ref=f1e140]: —
                        - generic [ref=f1e144]:
                          - generic [ref=f1e145]: —
                          - generic [ref=f1e147]: —
                        - generic [ref=f1e149]:
                          - generic [ref=f1e150]: —
                          - text: ·
                          - generic [ref=f1e151]: —
                      - generic [ref=f1e152]:
                        - generic [ref=f1e153]:
                          - generic [ref=f1e154]:
                            - generic [ref=f1e155]: Best lap
                            - generic [ref=f1e156]: —
                          - generic [ref=f1e158]:
                            - generic [ref=f1e159]:
                              - generic [ref=f1e160]: S1
                              - generic [ref=f1e161]: —
                            - generic [ref=f1e163]:
                              - generic [ref=f1e164]: S2
                              - generic [ref=f1e165]: —
                            - generic [ref=f1e167]:
                              - generic [ref=f1e168]: S3
                              - generic [ref=f1e169]: —
                        - generic [ref=f1e172]:
                          - generic [ref=f1e176]:
                            - generic [ref=f1e177]: Laps
                            - generic [ref=f1e178]: —
                          - generic [ref=f1e184]:
                            - generic [ref=f1e185]: Distance
                            - generic [ref=f1e186]: —
                          - generic [ref=f1e192]:
                            - generic [ref=f1e193]: Time on track
                            - generic [ref=f1e194]: —
                          - generic [ref=f1e196]:
                            - generic [ref=f1e197]: Finish
                            - generic [ref=f1e198]: —
                      - status [ref=f1e200]: No sessions recorded yet. Start driving to see data here.
                    - generic: No data
                - generic [ref=f1e201]:
                  - region [ref=f1e202]:
                    - generic [ref=f1e203]:
                      - generic [ref=f1e204]:
                        - heading [level=2] [ref=f1e205]: Favourite track
                        - button [ref=f1e206]
                      - generic [ref=f1e209]: —
                    - generic [ref=f1e211]:
                      - generic [ref=f1e212]:
                        - generic [ref=f1e213]: —
                        - generic [ref=f1e215]:
                          - generic [ref=f1e216]:
                            - term [ref=f1e217]: Time Driven
                            - definition [ref=f1e218]:
                              - generic [ref=f1e219]: —
                          - generic [ref=f1e220]:
                            - term [ref=f1e221]:
                              - text: Estimated distance
                              - button [ref=f1e222]
                            - definition [ref=f1e225]:
                              - generic [ref=f1e226]: —
                          - generic [ref=f1e227]:
                            - term [ref=f1e228]: Sessions
                            - definition [ref=f1e229]:
                              - generic [ref=f1e230]: —
                          - generic [ref=f1e231]:
                            - term [ref=f1e232]: Laps
                            - definition [ref=f1e233]:
                              - generic [ref=f1e234]: —
                          - generic [ref=f1e235]:
                            - term [ref=f1e236]: Podiums
                            - definition [ref=f1e237]:
                              - generic [ref=f1e238]: —
                      - status [ref=f1e239]: No completed-lap driving time recorded in this period.
                    - generic: No data
                  - region [ref=f1e240]:
                    - generic [ref=f1e241]:
                      - generic [ref=f1e242]:
                        - heading [level=2] [ref=f1e243]: Favourite car
                        - button [ref=f1e244]
                      - generic [ref=f1e247]: —
                    - generic [ref=f1e249]:
                      - generic [ref=f1e250]:
                        - generic [ref=f1e251]: —
                        - generic [ref=f1e253]:
                          - generic [ref=f1e254]:
                            - term [ref=f1e255]: Time Driven
                            - definition [ref=f1e256]:
                              - generic [ref=f1e257]: —
                          - generic [ref=f1e258]:
                            - term [ref=f1e259]:
                              - text: Estimated distance
                              - button [ref=f1e260]
                            - definition [ref=f1e263]:
                              - generic [ref=f1e264]: —
                          - generic [ref=f1e265]:
                            - term [ref=f1e266]: Sessions
                            - definition [ref=f1e267]:
                              - generic [ref=f1e268]: —
                          - generic [ref=f1e269]:
                            - term [ref=f1e270]: Laps
                            - definition [ref=f1e271]:
                              - generic [ref=f1e272]: —
                          - generic [ref=f1e273]:
                            - term [ref=f1e274]: Podiums
                            - definition [ref=f1e275]:
                              - generic [ref=f1e276]: —
                          - generic [ref=f1e277]:
                            - term [ref=f1e278]: Class
                            - definition [ref=f1e279]:
                              - generic [ref=f1e280]: —
                      - status [ref=f1e281]: No completed-lap driving time recorded in this period.
                    - generic: No data
              - generic [ref=f1e282]:
                - region [ref=f1e283]:
                  - generic [ref=f1e284]:
                    - generic [ref=f1e285]:
                      - heading [level=2] [ref=f1e286]: Clean laps
                      - button [ref=f1e287]
                    - generic [ref=f1e290]:
                      - paragraph [ref=f1e291]:
                        - generic [ref=f1e292]: —
                      - paragraph [ref=f1e293]:
                        - generic [ref=f1e294]: — / —
                      - generic [ref=f1e296]:
                        - term [ref=f1e297]: Laps
                        - definition [ref=f1e298]:
                          - generic [ref=f1e299]: —
                  - generic [ref=f1e301]:
                    - group [ref=f1e302]:
                      - generic [ref=f1e303]: Oct 19
                      - generic [ref=f1e304]: Oct 26
                    - generic: No data
                - region [ref=f1e306]:
                  - generic [ref=f1e307]:
                    - generic [ref=f1e308]:
                      - heading [level=2] [ref=f1e309]: Consistency
                      - button [ref=f1e310]
                    - generic [ref=f1e313]:
                      - paragraph [ref=f1e314]:
                        - generic [ref=f1e315]: —
                      - paragraph [ref=f1e316]:
                        - generic [ref=f1e317]: —
                  - generic [ref=f1e319]:
                    - img [ref=f1e320]:
                      - generic [ref=f1e321]:
                        - generic [ref=f1e322]: ">5"
                        - generic [ref=f1e323]: s
                      - generic [ref=f1e324]:
                        - generic [ref=f1e325]: "2"
                        - generic [ref=f1e326]: s
                      - generic [ref=f1e327]:
                        - generic [ref=f1e328]: "1"
                        - generic [ref=f1e329]: s
                      - generic [ref=f1e330]:
                        - generic [ref=f1e331]: "0.5"
                        - generic [ref=f1e332]: s
                      - generic [ref=f1e333]:
                        - generic [ref=f1e334]: "0.2"
                        - generic [ref=f1e335]: s
                      - generic [ref=f1e336]:
                        - generic [ref=f1e337]: "0.1"
                        - generic [ref=f1e338]: s
                      - generic [ref=f1e339]:
                        - generic [ref=f1e340]: <0.1
                        - generic [ref=f1e341]: s
                    - generic: No data
                - region [ref=f1e342]:
                  - generic [ref=f1e343]:
                    - generic [ref=f1e344]:
                      - heading [level=2] [ref=f1e345]: Podiums
                      - button [ref=f1e346]
                    - list [ref=f1e349]:
                      - listitem [ref=f1e350]:
                        - generic [ref=f1e351]: 1st
                        - generic [ref=f1e358]: —
                      - listitem [ref=f1e360]:
                        - generic [ref=f1e361]: 2nd
                        - generic [ref=f1e368]: —
                      - listitem [ref=f1e370]:
                        - generic [ref=f1e371]: 3rd
                        - generic [ref=f1e378]: —
                    - generic [ref=f1e380]: "Total podiums: —"
                  - paragraph [ref=f1e385]: No confirmed race finishing positions available.
                - generic [ref=f1e386]:
                  - region [ref=f1e388]:
                    - generic [ref=f1e389]:
                      - generic [ref=f1e390]:
                        - heading [level=2] [ref=f1e391]: Track time distribution
                        - button [ref=f1e392]
                      - generic [ref=f1e395]:
                        - generic [ref=f1e396]:
                          - term [ref=f1e397]: Tracks
                          - definition [ref=f1e398]:
                            - generic [ref=f1e399]: —
                        - generic [ref=f1e400]:
                          - term [ref=f1e401]: Cars
                          - definition [ref=f1e402]:
                            - generic [ref=f1e403]: —
                    - generic [ref=f1e404]:
                      - img [ref=f1e405]:
                        - generic [ref=f1e410]:
                          - generic [ref=f1e411]: —
                          - generic [ref=f1e413]: Total
                        - generic: No data
                      - list [ref=f1e414]:
                        - listitem [ref=f1e415]:
                          - generic [ref=f1e417]: —
                          - generic [ref=f1e418]: —
                        - listitem [ref=f1e419]:
                          - generic [ref=f1e421]: —
                          - generic [ref=f1e422]: —
                        - listitem [ref=f1e423]:
                          - generic [ref=f1e425]: —
                          - generic [ref=f1e426]: —
                        - listitem [ref=f1e427]:
                          - generic [ref=f1e429]: —
                          - generic [ref=f1e430]: —
                        - listitem [ref=f1e431]:
                          - generic [ref=f1e433]: —
                          - generic [ref=f1e434]: —
                        - listitem [ref=f1e435]:
                          - generic [ref=f1e437]: —
                          - generic [ref=f1e438]: —
                  - region [ref=f1e440]:
                    - generic [ref=f1e441]:
                      - generic [ref=f1e442]:
                        - heading [level=2] [ref=f1e443]: Session time
                        - button [ref=f1e444]
                      - generic [ref=f1e447]:
                        - generic [ref=f1e448]:
                          - term [ref=f1e449]: Sessions
                          - definition [ref=f1e450]:
                            - generic [ref=f1e451]: "0"
                        - generic [ref=f1e452]:
                          - term [ref=f1e453]: Time Driven
                          - definition [ref=f1e454]:
                            - generic [ref=f1e455]: 0m
                    - generic [ref=f1e456]:
                      - img [ref=f1e457]:
                        - generic [ref=f1e462]:
                          - generic [ref=f1e463]: —
                          - generic [ref=f1e465]: Total
                      - list [ref=f1e466]:
                        - listitem [ref=f1e467]:
                          - generic [ref=f1e469]: Practice
                          - generic [ref=f1e470]: —
                        - listitem [ref=f1e472]:
                          - generic [ref=f1e474]: Qualifying
                          - generic [ref=f1e475]: —
                        - listitem [ref=f1e477]:
                          - generic [ref=f1e479]: Race
                          - generic [ref=f1e480]: —
                        - listitem [ref=f1e482]:
                          - generic [ref=f1e484]: Other
                          - generic [ref=f1e485]: —
                    - paragraph [ref=f1e487]: Session duration unavailable. Empty observed sums are not measured zero.
          - generic [ref=f1e488]:
            - generic [ref=f1e490]:
              - heading [level=2] [ref=f1e491]: Recent sessions
              - generic [ref=f1e492]:
                - table [ref=f1e494]:
                  - rowgroup [ref=f1e495]:
                    - row [ref=f1e496]:
                      - columnheader [ref=f1e497]: Game
                      - columnheader [ref=f1e498]: Track
                      - columnheader [ref=f1e499]: Car
                      - columnheader [ref=f1e500]: Type
                      - columnheader [ref=f1e501]: Laps
                      - columnheader [ref=f1e502]: Best Lap
                      - columnheader [ref=f1e503]: When
                  - rowgroup [ref=f1e504]:
                    - row [ref=f1e505]:
                      - cell [ref=f1e506]:
                        - generic [ref=f1e507]: No sessions recorded yet. Start driving to see data here.
                      - cell [ref=f1e508]:
                        - generic [ref=f1e509]: —
                      - cell [ref=f1e510]:
                        - generic [ref=f1e511]: —
                      - cell [ref=f1e512]:
                        - generic [ref=f1e513]: —
                      - cell [ref=f1e514]:
                        - generic [ref=f1e515]: —
                      - cell [ref=f1e516]:
                        - generic [ref=f1e517]: —
                      - cell [ref=f1e518]:
                        - generic [ref=f1e519]: —
                    - row [ref=f1e520]:
                      - cell [ref=f1e521]:
                        - generic [ref=f1e522]: —
                      - cell [ref=f1e523]:
                        - generic [ref=f1e524]: —
                      - cell [ref=f1e525]:
                        - generic [ref=f1e526]: —
                      - cell [ref=f1e527]:
                        - generic [ref=f1e528]: —
                      - cell [ref=f1e529]:
                        - generic [ref=f1e530]: —
                      - cell [ref=f1e531]:
                        - generic [ref=f1e532]: —
                      - cell [ref=f1e533]:
                        - generic [ref=f1e534]: —
                    - row [ref=f1e535]:
                      - cell [ref=f1e536]:
                        - generic [ref=f1e537]: —
                      - cell [ref=f1e538]:
                        - generic [ref=f1e539]: —
                      - cell [ref=f1e540]:
                        - generic [ref=f1e541]: —
                      - cell [ref=f1e542]:
                        - generic [ref=f1e543]: —
                      - cell [ref=f1e544]:
                        - generic [ref=f1e545]: —
                      - cell [ref=f1e546]:
                        - generic [ref=f1e547]: —
                      - cell [ref=f1e548]:
                        - generic [ref=f1e549]: —
                    - row [ref=f1e550]:
                      - cell [ref=f1e551]:
                        - generic [ref=f1e552]: —
                      - cell [ref=f1e553]:
                        - generic [ref=f1e554]: —
                      - cell [ref=f1e555]:
                        - generic [ref=f1e556]: —
                      - cell [ref=f1e557]:
                        - generic [ref=f1e558]: —
                      - cell [ref=f1e559]:
                        - generic [ref=f1e560]: —
                      - cell [ref=f1e561]:
                        - generic [ref=f1e562]: —
                      - cell [ref=f1e563]:
                        - generic [ref=f1e564]: —
                    - row [ref=f1e565]:
                      - cell [ref=f1e566]:
                        - generic [ref=f1e567]: —
                      - cell [ref=f1e568]:
                        - generic [ref=f1e569]: —
                      - cell [ref=f1e570]:
                        - generic [ref=f1e571]: —
                      - cell [ref=f1e572]:
                        - generic [ref=f1e573]: —
                      - cell [ref=f1e574]:
                        - generic [ref=f1e575]: —
                      - cell [ref=f1e576]:
                        - generic [ref=f1e577]: —
                      - cell [ref=f1e578]:
                        - generic [ref=f1e579]: —
                    - row [ref=f1e580]:
                      - cell [ref=f1e581]:
                        - generic [ref=f1e582]: —
                      - cell [ref=f1e583]:
                        - generic [ref=f1e584]: —
                      - cell [ref=f1e585]:
                        - generic [ref=f1e586]: —
                      - cell [ref=f1e587]:
                        - generic [ref=f1e588]: —
                      - cell [ref=f1e589]:
                        - generic [ref=f1e590]: —
                      - cell [ref=f1e591]:
                        - generic [ref=f1e592]: —
                      - cell [ref=f1e593]:
                        - generic [ref=f1e594]: —
                    - row [ref=f1e595]:
                      - cell [ref=f1e596]:
                        - generic [ref=f1e597]: —
                      - cell [ref=f1e598]:
                        - generic [ref=f1e599]: —
                      - cell [ref=f1e600]:
                        - generic [ref=f1e601]: —
                      - cell [ref=f1e602]:
                        - generic [ref=f1e603]: —
                      - cell [ref=f1e604]:
                        - generic [ref=f1e605]: —
                      - cell [ref=f1e606]:
                        - generic [ref=f1e607]: —
                      - cell [ref=f1e608]:
                        - generic [ref=f1e609]: —
                    - row [ref=f1e610]:
                      - cell [ref=f1e611]:
                        - generic [ref=f1e612]: —
                      - cell [ref=f1e613]:
                        - generic [ref=f1e614]: —
                      - cell [ref=f1e615]:
                        - generic [ref=f1e616]: —
                      - cell [ref=f1e617]:
                        - generic [ref=f1e618]: —
                      - cell [ref=f1e619]:
                        - generic [ref=f1e620]: —
                      - cell [ref=f1e621]:
                        - generic [ref=f1e622]: —
                      - cell [ref=f1e623]:
                        - generic [ref=f1e624]: —
                - generic: No data
            - region [ref=f1e625]:
              - heading [level=2] [ref=f1e626]: Activity
              - generic [ref=f1e628]:
                - list [ref=f1e629]:
                  - listitem [ref=f1e630]:
                    - generic [ref=f1e631]: 0m
                    - generic [ref=f1e633]:
                      - generic [ref=f1e634]: Mon
                      - generic [ref=f1e635]: "19"
                  - listitem [ref=f1e636]:
                    - generic [ref=f1e637]: 0m
                    - generic [ref=f1e639]:
                      - generic [ref=f1e640]: Tue
                      - generic [ref=f1e641]: "20"
                  - listitem [ref=f1e642]:
                    - generic [ref=f1e643]: 0m
                    - generic [ref=f1e645]:
                      - generic [ref=f1e646]: Wed
                      - generic [ref=f1e647]: "21"
                  - listitem [ref=f1e648]:
                    - generic [ref=f1e649]: 0m
                    - generic [ref=f1e651]:
                      - generic [ref=f1e652]: Thu
                      - generic [ref=f1e653]: "22"
                  - listitem [ref=f1e654]:
                    - generic [ref=f1e655]: 0m
                    - generic [ref=f1e657]:
                      - generic [ref=f1e658]: Fri
                      - generic [ref=f1e659]: "23"
                  - listitem [ref=f1e660]:
                    - generic [ref=f1e661]: 0m
                    - generic [ref=f1e663]:
                      - generic [ref=f1e664]: Sat
                      - generic [ref=f1e665]: "24"
                  - listitem [ref=f1e666]:
                    - generic [ref=f1e667]: 0m
                    - generic [ref=f1e669]:
                      - generic [ref=f1e670]: Sun
                      - generic [ref=f1e671]: "25"
                  - listitem [ref=f1e672]:
                    - generic [ref=f1e673]: 0m
                    - generic [ref=f1e675]:
                      - generic [ref=f1e676]: Mon
                      - generic [ref=f1e677]: "26"
                - paragraph [ref=f1e678]: No activity
    - dialog [ref=f1e683]:
      - generic [ref=f1e684]:
        - heading "Settings" [level=2] [ref=f1e685]
        - button "Close settings" [active] [ref=f1e686] [cursor=pointer]: ×
      - generic [ref=f1e688]:
        - navigation [ref=f1e689]:
          - button "General" [ref=f1e690] [cursor=pointer]
          - button "Upload" [ref=f1e691] [cursor=pointer]
          - button "Games" [ref=f1e692] [cursor=pointer]
          - button "Connection" [ref=f1e693] [cursor=pointer]
          - button "Access & security" [ref=f1e694] [cursor=pointer]
          - button "Wheel" [ref=f1e695] [cursor=pointer]
          - button "Units" [ref=f1e696] [cursor=pointer]
          - button "Sound" [ref=f1e697] [cursor=pointer]
          - button "Storage" [ref=f1e698] [cursor=pointer]
          - button "AI Analysis" [ref=f1e699] [cursor=pointer]
          - button "Diagnostics" [ref=f1e700] [cursor=pointer]
          - button "Updates" [ref=f1e701] [cursor=pointer]
          - button "About" [ref=f1e702] [cursor=pointer]
          - button "Setup Wizard" [ref=f1e704] [cursor=pointer]
        - generic [ref=f1e706]:
          - heading "Access & security" [level=2] [ref=f1e707]
          - paragraph [ref=f1e708]: Password protection is enabled on every dashboard address.
          - generic [ref=f1e709]:
            - group [ref=f1e710]:
              - group "Password protection" [ref=f1e711]:
                - button "Change password" [pressed] [ref=f1e712] [cursor=pointer]
                - button "Disable password protection" [ref=f1e713] [cursor=pointer]
            - generic [ref=f1e714]:
              - group [ref=f1e715]:
                - generic [ref=f1e716]: Current password
                - group [ref=f1e718]:
                  - textbox "Current password" [ref=f1e719]
                  - group [ref=f1e720]:
                    - button "Show password" [ref=f1e721] [cursor=pointer]
              - group [ref=f1e722]:
                - generic [ref=f1e723]:
                  - generic [ref=f1e724]: New password
                  - paragraph [ref=f1e725]: Minimum 8 characters.
                - group [ref=f1e726]:
                  - textbox "New password" [ref=f1e727]
                  - group [ref=f1e728]:
                    - button "Show password" [ref=f1e729] [cursor=pointer]
              - group [ref=f1e730]:
                - generic [ref=f1e731]: Confirm new password
                - group [ref=f1e733]:
                  - textbox "Confirm new password" [ref=f1e734]
                  - group [ref=f1e735]:
                    - button "Show password" [ref=f1e736] [cursor=pointer]
            - button "Save password settings" [disabled]
          - button "Sign out" [ref=f1e737] [cursor=pointer]
          - separator [ref=f1e738]
          - generic [ref=f1e739]:
            - group "Network interfaces" [ref=f1e740]:
              - paragraph [ref=f1e742]: Select exactly which interfaces may serve the dashboard. UDP telemetry is unaffected. Interface changes require a restart.
              - generic [ref=f1e743]:
                - group [ref=f1e744]:
                  - switch "Localhost · 127.0.0.1" [checked] [ref=f1e745]
                  - checkbox [checked] [ref=f1e746]
                  - generic [ref=f1e747]: Localhost · 127.0.0.1
                - group [ref=f1e748]:
                  - switch "en0 · 192.168.1.90 (LAN)" [ref=f1e749]
                  - checkbox [ref=f1e750]
                  - generic [ref=f1e751]: en0 · 192.168.1.90 (LAN)
                - group [ref=f1e752]:
                  - switch "utun3 · 100.97.219.59 (Tailscale)" [ref=f1e753]
                  - checkbox [ref=f1e754]
                  - generic [ref=f1e755]: utun3 · 100.97.219.59 (Tailscale)
                - group [ref=f1e756]:
                  - switch "bridge100 · 192.168.139.3 (LAN)" [ref=f1e757]
                  - checkbox [ref=f1e758]
                  - generic [ref=f1e759]: bridge100 · 192.168.139.3 (LAN)
                - group [ref=f1e760]:
                  - switch "bridge102 · 192.168.147.0 (LAN)" [ref=f1e761]
                  - checkbox [ref=f1e762]
                  - generic [ref=f1e763]: bridge102 · 192.168.147.0 (LAN)
                - group [ref=f1e764]:
                  - switch "bridge103 · 192.168.117.0 (LAN)" [ref=f1e765]
                  - checkbox [ref=f1e766]
                  - generic [ref=f1e767]: bridge103 · 192.168.117.0 (LAN)
                - group [ref=f1e768]:
                  - switch "bridge104 · 172.30.0.0 (LAN)" [ref=f1e769]
                  - checkbox [ref=f1e770]
                  - generic [ref=f1e771]: bridge104 · 172.30.0.0 (LAN)
                - group [ref=f1e772]:
                  - switch "bridge105 · 192.168.97.0 (LAN)" [ref=f1e773]
                  - checkbox [ref=f1e774]
                  - generic [ref=f1e775]: bridge105 · 192.168.97.0 (LAN)
                - group [ref=f1e776]:
                  - switch "bridge106 · 192.168.107.0 (LAN)" [ref=f1e777]
                  - checkbox [ref=f1e778]
                  - generic [ref=f1e779]: bridge106 · 192.168.107.0 (LAN)
                - group [ref=f1e780]:
                  - switch "bridge107 · 192.168.148.0 (LAN)" [ref=f1e781]
                  - checkbox [ref=f1e782]
                  - generic [ref=f1e783]: bridge107 · 192.168.148.0 (LAN)
                - group [ref=f1e784]:
                  - switch "bridge108 · 192.168.155.0 (LAN)" [ref=f1e785]
                  - checkbox [ref=f1e786]
                  - generic [ref=f1e787]: bridge108 · 192.168.155.0 (LAN)
                - group [ref=f1e788]:
                  - switch "bridge101 · 192.168.156.0 (LAN)" [ref=f1e789]
                  - checkbox [ref=f1e790]
                  - generic [ref=f1e791]: bridge101 · 192.168.156.0 (LAN)
                - group [ref=f1e792]:
                  - switch "Browser-origin whitelist" [ref=f1e793]
                  - checkbox [ref=f1e794]
                  - generic [ref=f1e795]:
                    - generic [ref=f1e796]: Browser-origin whitelist
                    - paragraph [ref=f1e797]: Off by default. Enable to restrict browser access to selected interfaces and the origins listed below.
                - group [ref=f1e798]:
                  - generic [ref=f1e799]: Browser origins for MagicDNS or Cloudflare Tunnel
                  - textbox "Browser origins for MagicDNS or Cloudflare Tunnel" [disabled] [ref=f1e800]:
                    - /placeholder: http://raceiq.example-tailnet.ts.net:3117
                  - paragraph [ref=f1e801]: One exact HTTP(S) origin per line, including the port. No paths or wildcards. Add your MagicDNS URL or public HTTPS domain. These addresses do not install a tunnel or open additional interfaces.
                - paragraph [ref=f1e802]: Saving network access requires a RaceIQ restart. Turning this off does not erase saved origins. Same-origin protections continue.
            - paragraph [ref=f1e803]: Install and configure Cloudflare Tunnel separately. Point it at a selected localhost address, forward HTTP and WebSockets, and add its public HTTPS origin above.
            - link "Cloudflare Tunnel connection instructions" [ref=f1e804] [cursor=pointer]:
              - /url: https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/
            - button "Save network access" [ref=f1e805] [cursor=pointer]
          - group "Dashboard URLs" [ref=f1e806]:
            - paragraph [ref=f1e808]: URLs for your saved configuration. Remote addresses require their interface, firewall, DNS, or tunnel to be available. Restart after changing interfaces.
            - list [ref=f1e809]:
              - listitem [ref=f1e810]:
                - link "http://localhost:4118" [ref=f1e811] [cursor=pointer]:
                  - /url: http://localhost:4118
              - listitem [ref=f1e812]:
                - link "http://127.0.0.1:4118" [ref=f1e813] [cursor=pointer]:
                  - /url: http://127.0.0.1:4118
            - paragraph [ref=f1e814]:
              - text: "Currently listening on:"
              - code [ref=f1e815]: 127.0.0.1
  - button "Open TanStack Devtools" [ref=f1e817] [cursor=pointer]
```

# Test source

```ts
  176 |       expect(errors, `unexpected browser errors:\n${errors.join("\n")}`).toEqual([]);
  177 |     });
  178 | 
  179 | 
  180 |     test("replaying the wizard keeps the default recording folder", async ({ page }) => {
  181 |       await resetFreshInstallState();
  182 |       await page.goto("/", { waitUntil: "domcontentloaded" });
  183 |       await page.getByRole("button", { name: "Get Started" }).click();
  184 |       await page.getByRole("radio", { name: "Offline", exact: true }).check();
  185 |       await page.getByRole("group", { name: "Password protection", exact: true }).getByRole("button", { name: "Continue without a password" }).click();
  186 |       await page.getByRole("button", { name: "Next", exact: true }).click();
  187 |       for (const heading of ["What's your name?", "Choose the steering wheel displayed during live telemetry.", "Units", "Sound", "Launch on Login"]) {
  188 |         await expect(page.getByRole("heading", { name: heading })).toBeVisible();
  189 |         await page.getByRole("button", { name: "Next" }).click();
  190 |       }
  191 |       await expect(page.getByRole("heading", { name: "Storage" })).toBeVisible();
  192 |       const storageResponse = await page.request.get("/api/storage/recording-directory");
  193 |       const storage = await storageResponse.json() as { directory: string };
  194 |       expect(storage.directory.replaceAll("\\", "/")).toMatch(/\/sessions$/);
  195 |       await page.getByRole("button", { name: "Next" }).click();
  196 |       await expect(page.getByRole("heading", { name: "You're all set!" })).toBeVisible();
  197 |       const saveSettings = page.waitForResponse((response) =>
  198 |         response.request().method() === "PUT" && response.url().endsWith("/api/settings")
  199 |         && (response.request().postDataJSON() as { onboardingComplete?: boolean } | null)?.onboardingComplete === true);
  200 |       await page.getByRole("button", { name: "Next" }).click();
  201 |       expect((await saveSettings).ok()).toBe(true);
  202 |       const settings = JSON.parse(readFileSync(SETTINGS_PATH, "utf8"));
  203 |       expect(settings.recordingDirectory ?? null).toBeNull();
  204 |     });
  205 | 
  206 |   for (const prefix of GAME_ROUTE_PREFIXES) {
  207 |     test(`${prefix} tracks page lists tracks`, async ({ page }) => {
  208 |       const { errors } = collectBrowserErrors(page, [/THREE\.GLTFLoader: Couldn't load texture/]);
  209 |       await page.goto(`/${prefix}/tracks`, { waitUntil: "domcontentloaded" });
  210 |       await expect(page.getByRole("link", { name: "Tracks" })).toBeVisible();
  211 | 
  212 |       // TrackViewer shows a summary "N with outlines, M without". Wait for it,
  213 |       // then assert total tracks > 0.
  214 |       const summary = page.getByText(/\d+ with outlines, \d+ without/);
  215 |       await expect(summary).toBeVisible({ timeout: 10_000 });
  216 |       const match = (await summary.textContent())?.match(/(\d+) with outlines, (\d+) without/);
  217 |       const withOutlines = Number(match?.[1] ?? 0);
  218 |       const withoutOutlines = Number(match?.[2] ?? 0);
  219 |       expect(withOutlines + withoutOutlines, `${prefix} has no tracks`).toBeGreaterThan(0);
  220 | 
  221 |       await assertImagesLoaded(page);
  222 |       expect(errors, `unexpected browser errors:\n${errors.join("\n")}`).toEqual([]);
  223 |     });
  224 |   }
  225 | 
  226 |   test("sidebar navigation selects games and persists collapse", async ({ page }) => {
  227 |     const { errors } = collectBrowserErrors(page, [/THREE\.GLTFLoader: Couldn't load texture/]);
  228 |     await page.setViewportSize({ width: 1280, height: 800 });
  229 |     await page.goto("/fm23/sessions", { waitUntil: "domcontentloaded" });
  230 | 
  231 |     const navigation = page.getByRole("navigation", { name: "Navigation" });
  232 |     await expect(navigation).toBeVisible();
  233 |     await expect(page.getByRole("combobox", { name: "Games" })).toHaveText("Forza Motorsport 2023");
  234 |     for (const name of ["Dashboard", "Sessions", "Compare", "Driver", "Chats", "Tracks", "Cars", "Setups", "Raw"]) {
  235 |       await expect(navigation.getByRole("link", { name })).toBeVisible();
  236 |     }
  237 |     await expect(navigation.getByRole("link", { name: "Experiments" })).toHaveCount(0);
  238 |     await expect(navigation.getByRole("button", { name: "Settings", exact: true })).toBeVisible();
  239 |     await expect(navigation.getByRole("status")).toBeVisible();
  240 | 
  241 |     await expect(navigation).toHaveAttribute("data-collapsed", "false");
  242 |     await page.getByRole("button", { name: "Collapse sidebar" }).click();
  243 |     await expect(navigation).toHaveAttribute("data-collapsed", "true");
  244 | 
  245 |     await navigation.getByRole("link", { name: "Sessions" }).hover();
  246 |     await expect(page.getByRole("tooltip", { name: "Sessions" })).toBeVisible();
  247 | 
  248 |     const gameSelect = page.getByRole("combobox", { name: "Games" });
  249 |     await gameSelect.hover();
  250 |     await expect(page.getByRole("listbox")).toBeVisible();
  251 |     await page.getByRole("option", { name: "F1 2025" }).click();
  252 |     await expect(page).toHaveURL(/\/f125\/sessions$/);
  253 |     await expect(navigation.getByRole("link", { name: "Experiments" })).toBeVisible();
  254 | 
  255 |     await page.reload({ waitUntil: "domcontentloaded" });
  256 |     await expect(navigation).toHaveAttribute("data-collapsed", "true");
  257 |     await assertImagesLoaded(page);
  258 |     expect(errors, `unexpected browser errors:\n${errors.join("\n")}`).toEqual([]);
  259 |   });
  260 | 
  261 | 
  262 |   test("dash catalogue lists dashboards", async ({ page }) => {
  263 |     const { errors } = collectBrowserErrors(page, [/THREE\.GLTFLoader: Couldn't load texture/]);
  264 |     await page.goto("/portable", { waitUntil: "domcontentloaded" });
  265 |     await expect(page.getByRole("heading", { name: "Dashboards" })).toBeVisible();
  266 |     await expect(page.getByText(/Combo Dash 1/)).toBeVisible();
  267 |     await expect(page.getByText(/Combo Dash 2/)).toBeVisible();
  268 |     await assertImagesLoaded(page);
  269 |     expect(errors, `unexpected browser errors:\n${errors.join("\n")}`).toEqual([]);
  270 |   });
  271 | 
  272 | 
  273 |   test("dashboard passwords support login, logout, change, disable and authenticated WebSockets", async ({ page, browser, baseURL }) => {
  274 |     await page.goto("/");
  275 |     async function openAccess() {
> 276 |       await page.getByRole("navigation", { name: "Navigation" }).getByRole("button", { name: "Settings" }).click();
      |                                                                                                            ^ TimeoutError: locator.click: Timeout 10000ms exceeded.
  277 |       await page.getByRole("button", { name: "Access & security", exact: true }).click();
  278 |     }
  279 |     await openAccess();
  280 |     await page.getByRole("group", { name: "Password protection", exact: true }).getByRole("button", { name: "Enable password protection", exact: true }).click();
  281 |     const passwordForm = page.locator("form").filter({ has: page.getByLabel("Password", { exact: true }) });
  282 |     const formBounds = await passwordForm.boundingBox();
  283 |     const dialogBounds = await page.locator('[class~="@container/settings"]').boundingBox();
  284 |     expect(formBounds!.width).toBeLessThan(dialogBounds!.width * 0.75);
  285 |     await page.getByLabel("Password", { exact: true }).fill("abcdefg");
  286 |     await page.getByLabel("Confirm password", { exact: true }).fill("different");
  287 |     await expect(page.getByText("Passwords do not match.")).toBeVisible();
  288 |     await expect(passwordForm.getByRole("button", { name: "Enable password protection", exact: true }).and(passwordForm.locator('[type="submit"]'))).toBeDisabled();
  289 |     await page.getByLabel("Password", { exact: true }).fill("abcdefgh");
  290 |     await page.getByLabel("Confirm password", { exact: true }).fill("abcdefgh");
  291 |     await page.getByRole("button", { name: "Show password", exact: true }).first().click();
  292 |     await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("type", "text");
  293 |     await passwordForm.getByRole("button", { name: "Enable password protection", exact: true }).and(passwordForm.locator('[type="submit"]')).click();
  294 |     await expect(page.getByText("Password protection is enabled on every dashboard address.")).toBeVisible();
  295 |     await expect(page.getByRole("group", { name: "Password protection", exact: true }).getByRole("button", { name: "Change password", exact: true })).toHaveAttribute("aria-pressed", "true");
  296 |     await expect(page.getByRole("group", { name: "Password protection", exact: true }).getByRole("button", { name: "Disable password protection", exact: true })).toBeVisible();
  297 |     await expect(page.getByLabel("New password", { exact: true })).toHaveValue("");
  298 |     await expect(page.getByRole("button", { name: "Save password settings" })).toBeDisabled();
  299 |     await page.reload();
  300 |     expect((await page.request.get("/api/status")).status()).toBe(200);
  301 |     expect((await page.request.put("/api/settings", { data: { driverName: "CSRF must fail" } })).status()).toBe(403);
  302 |     const opened = await page.evaluate(
  303 |       () =>
  304 |         new Promise<boolean>((resolve) => {
  305 |           const socket = new WebSocket(`${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws`);
  306 |           socket.onopen = () => {
  307 |             socket.close();
  308 |             resolve(true);
  309 |           };
  310 |           socket.onerror = () => resolve(false);
  311 |         }),
  312 |     );
  313 |     expect(opened).toBe(true);
  314 |     const visitor = await browser.newContext({ baseURL });
  315 |     try {
  316 |       expect((await visitor.request.get("/api/status")).status()).toBe(401);
  317 |       const guest = await visitor.newPage();
  318 |       await guest.goto("/fm23/tracks?auth-return=1");
  319 |       await expect(guest.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  320 |       await expect(guest.getByText("Continue without a password")).toHaveCount(0);
  321 |       await expect(guest).toHaveURL(/\/login\?redirect=/);
  322 |       await expect(guest.getByRole("button", { name: "Get Started", exact: true })).toHaveCount(0);
  323 |       await guest.getByLabel("Password", { exact: true }).fill("abcdefgh");
  324 |       await guest.getByRole("button", { name: "Sign in", exact: true }).click();
  325 |       await expect(guest).toHaveURL(/\/fm23\/tracks\?auth-return=1$/);
  326 |       expect((await visitor.request.get("/api/status")).status()).toBe(200);
  327 |     } finally {
  328 |       await visitor.close();
  329 |     }
  330 |     await openAccess();
  331 |     await expect(page.getByLabel("Current password", { exact: true })).toHaveValue("");
  332 |     await expect(page.getByLabel("New password", { exact: true })).toHaveValue("");
  333 |     const staleStatusRelease = Promise.withResolvers<void>();
  334 |     const staleStatusStarted = Promise.withResolvers<void>();
  335 |     const staleStatusDelivered = Promise.withResolvers<void>();
  336 |     let holdNextStatus = true;
  337 |     await page.route("**/api/auth/status", async (route) => {
  338 |       if (!holdNextStatus) {
  339 |         await route.continue();
  340 |         return;
  341 |       }
  342 |       holdNextStatus = false;
  343 |       const response = await route.fetch();
  344 |       staleStatusStarted.resolve();
  345 |       await staleStatusRelease.promise;
  346 |       await route.fulfill({ response });
  347 |       staleStatusDelivered.resolve();
  348 |     });
  349 |     await page.evaluate(() => window.dispatchEvent(new Event("raceiq-auth-required")));
  350 |     await staleStatusStarted.promise;
  351 |     await page.getByRole("group", { name: "Password protection", exact: true }).getByRole("button", { name: "Change password", exact: true }).click();
  352 |     await page.getByLabel("Current password", { exact: true }).fill("abcdefgh");
  353 |     await page.getByLabel("New password", { exact: true }).fill("ijklmnop");
  354 |     await page.getByLabel("Confirm new password", { exact: true }).fill("ijklmnop");
  355 |     const changed = page.waitForResponse((response) => response.url().endsWith("/api/auth/password") && response.request().method() === "PUT");
  356 |     await page.getByRole("button", { name: "Save password settings" }).click();
  357 |     expect((await changed).ok()).toBe(true);
  358 |     await expect(page.getByLabel("New password", { exact: true })).toHaveValue("");
  359 |     staleStatusRelease.resolve();
  360 |     await staleStatusDelivered.promise;
  361 |     await page.unroute("**/api/auth/status");
  362 |     await page.getByRole("button", { name: "Sign out", exact: true }).click();
  363 |     await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  364 |     await expect(page).toHaveURL(/\/login\?redirect=/);
  365 |     await page.getByLabel("Password", { exact: true }).fill("abcdefgh");
  366 |     await page.getByRole("button", { name: "Sign in", exact: true }).click();
  367 |     await expect(page.getByText("The password is incorrect.")).toBeVisible();
  368 |     await page.getByLabel("Password", { exact: true }).fill("ijklmnop");
  369 |     await page.getByRole("button", { name: "Sign in", exact: true }).click();
  370 |     await openAccess();
  371 |     await page.getByRole("group", { name: "Password protection", exact: true }).getByRole("button", { name: "Change password", exact: true }).focus();
  372 |     await page.keyboard.press("ArrowRight");
  373 |     await page.keyboard.press("Enter");
  374 |     await expect(page.getByRole("group", { name: "Password protection", exact: true }).getByRole("button", { name: "Disable password protection", exact: true })).toHaveAttribute("aria-pressed", "true");
  375 |     await expect(page.getByRole("button", { name: "Save password settings" })).toHaveCount(0);
  376 |     await expect(page.getByRole("button", { name: "Confirm settings", exact: true })).toBeDisabled();
```