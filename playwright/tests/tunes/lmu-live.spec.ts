import { expect, test as base } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { rm } from 'node:fs/promises';
import { runtime } from '../../config/runtime';

const fixture = resolve(__dirname, '../../../packages/game-lmu-metadata/test/fixtures/SECTORFLOW_DRY_LMP3DKR_FUJ_0904_V2_Q.svm');
const test = base.extend<{ name: string }>({
  name: async ({ browserName }, use) => {
    const name = `e2e-${browserName}-${randomUUID()}`;
    try {
      await use(name);
    } finally {
      const root = resolve(runtime.tunes.dataDir, 'setup-home/LMU/UserData/player/Settings');
      for (const suffix of ['.svm', '-copy.svm']) await rm(resolve(root, name + suffix), { force: true });
    }
  },
});

test('LMU imports reach connected lists and reconnect catches missed saves', async ({ page, context, name }) => {
  const observer = await context.newPage();
  // Disconnect only the observer's application socket; keep HTTP and the writer online.
  let disconnect: (() => void) | undefined;
  const reconnect = Promise.withResolvers<void>();
  let holdReconnect: Promise<void> | undefined;
  await observer.routeWebSocket(/\/ws(?:\?|$)/, async (socket) => {
    if (holdReconnect) await holdReconnect;
    const server = socket.connectToServer();
    disconnect = () => { server.close(); socket.close(); };
  });
  await observer.goto('/lmu/setups');
  await expect(observer.getByRole('button', { name: /^baseline\.svm/ })).toBeVisible();
  await expect.poll(() => Boolean(disconnect)).toBe(true);
  await page.goto('/lmu/setups');
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('input[type=file]').setInputFiles(fixture);
  await dialog.getByRole('combobox', { name: 'Existing track folder' }).click();
  await page.getByRole('option', { name: 'Settings root' }).click();
  await dialog.getByLabel('New setup filename').fill(`${name}.svm`);
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Active setup' })).toContainText(`${name}.svm`);
  const row = (filename: string) => observer.getByRole('checkbox', { name: filename, exact: true });
  await expect(row(`${name}.svm`)).toBeVisible();

  holdReconnect = reconnect.promise;
  disconnect!();
  await page.getByRole('button', { name: /Increase.*GENERAL\.FuelSetting/ }).click();
  await page.getByRole('button', { name: /Save.*Download/i }).click();
  await dialog.getByRole('checkbox').check();
  await dialog.getByLabel('New setup filename').fill(`${name}.svm`);
  await dialog.getByRole('button', { name: 'Save new game-folder file' }).click();
  await expect(dialog.getByRole('alert')).toContainText('already exists');
  await dialog.getByLabel('New setup filename').fill(`${name}-copy.svm`);
  await dialog.getByRole('button', { name: 'Save new game-folder file' }).click();
  await expect(page.getByRole('region', { name: 'Active setup' })).toContainText(`${name}-copy.svm`);
  await expect(row(`${name}-copy.svm`)).toHaveCount(0);
  reconnect.resolve();
  await expect(row(`${name}-copy.svm`)).toBeVisible();
  await expect(row(`${name}.svm`)).toHaveCount(1);
  await page.goto('/lmu/setups/edit?path=missing.svm');
  await expect(page.getByRole('alert')).toContainText('not found');
  await expect(page.getByRole('region', { name: 'Active setup' })).toHaveCount(0);
});
