import { expect, test } from "@playwright/test";

import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors"
import { sessionsFor, sessionRows, useSessionsListView } from "@raceiq/e2e-support/support/session-fixtures";

test.beforeEach(({ context }) => useSessionsListView(context));

test("a session row's track name and outline open the track page without expanding the row", async ({ page }) => {
  await page.goto("/fm23/sessions", { waitUntil: "domcontentloaded" });
  const row = (await sessionRows(page)).first();
  for (const link of [row.locator("h3 a"), row.locator("a:has(.ses-trk)")]) {
    const href = await link.getAttribute("href");
    expect(href).toMatch(/^\/fm23\/tracks\/.+/);
    await link.click();
    await expect(page).toHaveURL((url) => url.pathname === href);
    await page.goBack();
    await expect(row).toBeVisible();
    await expect(row).not.toHaveAttribute("data-state", "selected");
  }
  await row.click();
  await expect(row).toHaveAttribute("data-state", "selected");
});

test("sessions filter, analysis, notes, export, deletion confirmation, true-empty tabs and pagination preserve seeded data", async ({ page, request }) => {
  const browserErrors = collectBrowserErrors(page);
  const seededBefore = await sessionsFor(request, "fm-2023");
  await page.goto("/fm23/sessions", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

  const search = page.getByPlaceholder("Search track, car or note");
  await search.fill("definitely-no-seeded-session");
  await expect(page.getByText("No sessions match", { exact: true })).toBeVisible();
  await search.fill("");

  const firstRow = (await sessionRows(page)).first();
  await expect(firstRow).toBeVisible();
  await firstRow.getByRole("button", { name: "Analyse Session", exact: true }).click();
  await expect(page).toHaveURL(/\/fm23\/sessions\/\d+\/analyse\/debrief(?:\?.*)?$/);
  await page.goto("/fm23/sessions", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const returnedFirstRow = (await sessionRows(page)).first();
  await returnedFirstRow.click();
  const exportReplay = page.getByRole("button", { name: "Replay", exact: true }).first();
  await exportReplay.locator("xpath=ancestor::tr[1]").getByRole("checkbox").check();
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export", exact: true }).click();
  expect((await downloadPromise).suggestedFilename()).toMatch(/\.zip$/);

  const noteButton = firstRow.locator(".ses-note");
  const replacementNote = `seeded-e2e-note-${Date.now()}`;
  await noteButton.click();
  const noteDialog = page.getByRole("dialog");
  const originalNote = await noteDialog.getByRole("textbox").inputValue();
  let noteRestored = false;
  try {
    await noteDialog.getByRole("textbox").fill(replacementNote);
    const saveResponse = page.waitForResponse((response) => response.request().method() === "PATCH" && /\/api\/sessions\/\d+\/notes$/.test(new URL(response.url()).pathname));
    await noteDialog.getByRole("button", { name: "Save", exact: true }).click();
    expect((await saveResponse).ok()).toBe(true);
    await page.reload({ waitUntil: "domcontentloaded" });
    await search.fill(replacementNote);
    await expect(page.getByText(replacementNote, { exact: true }).last()).toBeVisible();

    await search.fill("");
    const selection = (await sessionRows(page)).first().getByRole("checkbox");
    await selection.check();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page.getByText("This cannot be undone.", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByRole("button", { name: "Delete", exact: true })).toBeVisible();
    await selection.uncheck();

    const restored = await request.patch(`/api/sessions/${seededBefore[0]?.id}/notes`, { data: { notes: originalNote || null } });
    expect(restored.ok(), "restore seeded note").toBe(true);
    noteRestored = true;
    const seededAfter = await sessionsFor(request, "fm-2023");
    expect(new Set(seededAfter.map((session) => session.id))).toEqual(new Set(seededBefore.map((session) => session.id)));
    expect(seededAfter.find((session) => session.id === seededBefore[0]?.id)?.notes ?? null).toBe(originalNote || null);
    expect(browserErrors.errors).toEqual([]);
  } finally {
    if (!noteRestored) {
      const restored = await request.patch(`/api/sessions/${seededBefore[0]?.id}/notes`, { data: { notes: originalNote || null } });
      expect(restored.ok(), "restore seeded note after failure").toBe(true);
    }
  }

  // Other drivers' tab of another game shows its own true-empty state.
  {
    await page.goto("/ac-evo/sessions?tab=others", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("button", { name: "Others", exact: true })).toHaveAttribute("aria-pressed", "true");
    const search = page.getByPlaceholder("Search track, car or note");
    await search.fill("definitely-no-imported-session");
    await expect(page.getByText("No sessions match", { exact: true })).toBeVisible();
    await search.fill("");
    await page.getByRole("button", { name: "Mine", exact: true }).click();
    await expect(page).toHaveURL(/\/ac-evo\/sessions(?:\?.*)?$/);
    await expect(page.getByRole("button", { name: "Mine", exact: true })).toHaveAttribute("aria-pressed", "true");
  }

  // Pagination is client-side over the sessions list, so 26 listed sessions are
  // enough; importing 26 captures would only rerun lap detection.
  const label = `pagination-${crypto.randomUUID()}`;
  const template = seededBefore[0];
  if (!template) throw new Error("Pagination requires a seeded session");
  const listed = Array.from({ length: 26 }, (_, index) => ({ ...template, id: 1_000_000_000 + index, notes: label }));
  const stubbedSessionRequests: string[] = [];
  page.on("request", (request) => {
    if (listed.some(({ id }) => request.url().includes(`/${id}`))) stubbedSessionRequests.push(request.url());
  });
  await page.route(
    (url) => url.pathname === "/api/sessions",
    async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: [...(await response.json()), ...listed] });
    },
  );
  await page.goto("/fm23/sessions", { waitUntil: "domcontentloaded" });
  await search.fill(label);
  await expect(page.getByText("Showing 1–25 of 26", { exact: true })).toBeVisible();
  await expect(sessionRows(page)).toHaveCount(25);
  const next = page.getByRole("button", { name: "Next", exact: true });
  await next.focus();
  await next.press("Enter");
  await expect(page.getByText("Showing 26–26 of 26", { exact: true })).toBeVisible();
  await expect(sessionRows(page)).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Next", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Prev", exact: true })).toBeEnabled();
  await search.fill(`${label}-no-match`);
  await expect(page.getByText("No sessions match", { exact: true })).toBeVisible();
  await search.fill(label);
  await expect(page.getByText("Showing 1–25 of 26", { exact: true })).toBeVisible();
  expect(browserErrors.errors).toEqual([]);
  expect(stubbedSessionRequests, "stubbed sessions exist only in the list response").toEqual([]);
});
