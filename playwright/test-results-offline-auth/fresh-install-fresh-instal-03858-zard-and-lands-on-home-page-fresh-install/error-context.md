# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: fresh-install/fresh-install.spec.ts >> fresh install >> user steps through wizard and lands on home page
- Location: playwright/tests/fresh-install/fresh-install.spec.ts:60:9

# Error details

```
Error: expect(locator).toBeDisabled() failed

Locator:  getByRole('button', { name: 'Next', includeHidden: true })
Expected: disabled
Received: enabled
Timeout:  10000ms

Call log:
  - Expect "toBeDisabled" with timeout 10000ms
  - waiting for getByRole('button', { name: 'Next', includeHidden: true })
    24 × locator resolved to <button tabindex="0" type="button" data-slot="button" data-tsd-source="/src/components/onboarding/OnboardingModal.tsx:207:17" class="group/button inline-flex shrink-0 cursor-pointer items-center justify-center bg-clip-padding font-medium whitespace-nowrap transition-all outline-none select-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/50 active:translate-y-px disabled:pointer-events-none disabled:cursor-default aria-disabled:cursor-default data-disabled:cursor-default ari…>Next</button>
       - unexpected value "enabled"

```

```yaml
- button "Next"
```

# Test source

```ts
  34  | }
  35  | const GAME_ROUTE_PREFIXES = ["fm23", "f125", "acc", "ac-evo"] as const;
  36  | 
  37  | // Waits for every visible HTML image on the current page to finish loading.
  38  | // Three.js creates detached image loaders for model textures; those are not
  39  | // page-facing images and must not block this browser smoke assertion.
  40  | async function assertImagesLoaded(page: Page) {
  41  |   await page.waitForFunction(
  42  |     () =>
  43  |       Array.from(document.querySelectorAll("img"))
  44  |         .filter((img) => img.getClientRects().length > 0 && img.currentSrc)
  45  |         .every((img) => img.complete && img.naturalWidth > 0),
  46  |     undefined,
  47  |     { timeout: 15_000 },
  48  |   );
  49  |   const broken = await page.evaluate(() =>
  50  |     Array.from(document.querySelectorAll("img"))
  51  |       .filter((img) => img.getClientRects().length > 0 && img.currentSrc)
  52  |       .filter((img) => !img.complete || img.naturalWidth === 0)
  53  |       .map((img) => img.currentSrc),
  54  |   );
  55  |   expect(broken, `broken images:\n${broken.join("\n")}`).toEqual([]);
  56  | }
  57  | 
  58  | test.describe.serial("fresh install", () => {
  59  |     test.setTimeout(140_000);
  60  |     test("user steps through wizard and lands on home page", async ({ page, request }) => {
  61  |       await resetFreshInstallState();
  62  |       page.setDefaultNavigationTimeout(60_000);
  63  |       await page.setViewportSize({ width: 390, height: 844 });
  64  |       const { errors } = collectBrowserErrors(page, [/THREE\.GLTFLoader: Couldn't load texture/]);
  65  |       await page.goto("/", { waitUntil: "domcontentloaded" });
  66  | 
  67  |       // Welcome enters combined Discord/offline and protection setup screen.
  68  |       await expect(page.getByRole("button", { name: "Get Started" })).toBeVisible({ timeout: 15_000 });
  69  |       await page.getByRole("button", { name: "Get Started" }).click();
  70  |       const discordChoice = page.getByRole("radio", { name: /RaceIQ Online/ });
  71  |       const offlineChoice = page.getByRole("radio", { name: "Offline", exact: true });
  72  |       await expect(discordChoice).toBeVisible();
  73  |       await expect(page.getByLabel("Password", { exact: true })).toHaveCount(0);
  74  |       await expect(page.getByLabel("Confirm password", { exact: true })).toHaveCount(0);
  75  |       await discordChoice.focus();
  76  |       await page.keyboard.press("ArrowRight");
  77  |       await expect(offlineChoice).toBeChecked();
  78  |       expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  79  | 
  80  |       // Offline exposes protection controls in place and keeps validation.
  81  |       await page.getByLabel("Password", { exact: true }).fill("short");
  82  |       await page.getByLabel("Confirm password", { exact: true }).fill("different");
  83  |       await expect(page.getByText("Passwords do not match.")).toBeVisible();
  84  |       await expect(page.getByRole("button", { name: "Next", exact: true })).toBeDisabled();
  85  |       await page.getByRole("group", { name: "Password protection", exact: true }).getByRole("button", { name: "Continue without a password" }).click();
  86  |       await expect(page.getByRole("alert")).toBeVisible();
  87  |       await expect(page.getByRole("button", { name: "Next", exact: true })).toBeEnabled();
  88  |       await page.getByRole("button", { name: "Next", exact: true }).click();
  89  | 
  90  |       // Step 4: Profile
  91  |       await expect(page.getByRole("heading", { name: "What's your name?" })).toBeVisible();
  92  |       await page.getByLabel("Driver name").fill("TestDriver");
  93  |       await page.getByRole("button", { name: "Next" }).click();
  94  | 
  95  |       // Step 5: Wheel
  96  |       await expect(page.getByText(/Choose the steering wheel/i)).toBeVisible();
  97  |       await page.getByRole("button", { name: "Next" }).click();
  98  | 
  99  |       // Step 4: Units
  100 |       await expect(page.getByRole("heading", { name: "Units" })).toBeVisible();
  101 |       await page.getByRole("button", { name: /^Metric/ }).click();
  102 |       await page.getByRole("button", { name: "Next" }).click();
  103 | 
  104 |       // Step 5: Sound
  105 |       await expect(page.getByRole("heading", { name: "Sound" })).toBeVisible();
  106 |       await page.getByRole("switch", { name: "Sector blip" }).click();
  107 |       await page.getByRole("button", { name: "Next" }).click();
  108 | 
  109 |       // Step 6: Startup (Launch on Login)
  110 |       await expect(page.getByRole("heading", { name: "Launch on Login" })).toBeVisible();
  111 |       await page.getByRole("button", { name: "Next" }).click();
  112 | 
  113 |       // Step 7: Native chooser selection applies immediately without a dialog.
  114 |       await expect(page.getByRole("heading", { name: "Storage" })).toBeVisible();
  115 |       const frequencyGroup = page.getByRole("group", { name: "Recording frequency", exact: true });
  116 |       await expect(frequencyGroup.getByRole("button")).toHaveText(["50 Hz", "60 Hz", "70 Hz", "80 Hz", "90 Hz", "100 Hz"]);
  117 |       await expect(frequencyGroup.getByRole("button", { name: "100 Hz", exact: true })).toHaveAttribute("aria-pressed", "true");
  118 |       await frequencyGroup.getByRole("button", { name: "50 Hz", exact: true }).click();
  119 |       await expect(frequencyGroup.getByRole("button", { name: "50 Hz", exact: true })).toHaveAttribute("aria-pressed", "true");
  120 |       const initialDirectory = await (await page.request.get("/api/storage/recording-directory")).json() as { directory: string };
  121 |       const destination = resolve(initialDirectory.directory, "raceiq");
  122 |       let releaseMoveRequest!: () => void;
  123 |       const moveRequestGate = new Promise<void>((resolve) => { releaseMoveRequest = resolve; });
  124 |       await page.route("**/api/storage/select-directory", (route) => route.fulfill({ json: { directory: destination } }));
  125 |       await page.route("**/api/storage/recording-directory", async (route) => {
  126 |         if (route.request().method() === "POST") await moveRequestGate;
  127 |         await route.continue();
  128 |       });
  129 |       try {
  130 |         await page.getByRole("button", { name: "Change folder" }).click();
  131 |         await expect(page.getByRole("dialog")).toHaveCount(0);
  132 |         await expect(page.getByRole("button", { name: "Apply", exact: true })).toHaveCount(0);
  133 |         await expect(page.getByRole("button", { name: "Use this folder", exact: true })).toHaveCount(0);
> 134 |         await expect(page.getByRole("button", { name: "Next", includeHidden: true })).toBeDisabled();
      |                                                                                       ^ Error: expect(locator).toBeDisabled() failed
  135 |         const backButtons = page.getByRole("button", { name: "Back", includeHidden: true });
  136 |         await expect(backButtons).toHaveCount(1);
  137 |         await expect(backButtons).toBeDisabled();
  138 |       } finally {
  139 |         releaseMoveRequest();
  140 |       }
  141 |       await expect.poll(async () => {
  142 |         const response = await page.request.get("/api/storage/recording-directory");
  143 |         const state = await response.json() as { state: string; directory: string };
  144 |         return state.state === "complete" && state.directory === realpathSync(destination);
  145 |       }, { timeout: 60_000 }).toBe(true);
  146 |       await page.getByRole("button", { name: "Next" }).click();
  147 | 
  148 |       // Step 8: Community — final. Button reads "Next" when not receiving telemetry; clicking it finishes.
  149 |       await expect(page.getByRole("heading", { name: "You're all set!" })).toBeVisible();
  150 |       const saveSettings = page.waitForResponse((response) => {
  151 |         if (response.request().method() !== "PUT" || !response.url().endsWith("/api/settings")) return false;
  152 |         const body = response.request().postDataJSON() as { onboardingComplete?: boolean } | null;
  153 |         return body?.onboardingComplete === true;
  154 |       }, { timeout: 60_000 });
  155 |       await page.getByRole("button", { name: /^(Next|Finish)$/ }).click();
  156 |       expect((await saveSettings).ok(), "onboarding settings save").toBe(true);
  157 | 
  158 |       // Onboarding modal closes after settings mutation invalidates cached settings.
  159 |       await expect(page.getByRole("heading", { name: "You're all set!" })).toBeHidden({ timeout: 15_000 });
  160 |       await expect(page.getByRole("link", { name: "Home" })).toBeVisible();
  161 | 
  162 |       // Server persisted driver name + onboardingComplete to settings.json
  163 |       await page.reload({ waitUntil: "domcontentloaded" });
  164 |       const persistedResponse = await request.get(`http://127.0.0.1:${runtime.freshInstall.port}/api/settings`);
  165 |       expect(persistedResponse.ok()).toBe(true);
  166 |       expect(await persistedResponse.json()).toMatchObject({
  167 |         recordingDirectory: realpathSync(destination),
  168 |         resolvedRecordingDirectory: realpathSync(destination),
  169 |         driverName: "TestDriver",
  170 |         onboardingComplete: true,
  171 |         recordingFrequencyHz: 50,
  172 |       });
  173 | 
  174 |       await assertImagesLoaded(page);
  175 |       rmSync(destination, { recursive: true, force: true });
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
```