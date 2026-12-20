import { expect, type Route, test } from '@playwright/test';
import { logIn, mailTokenOf, removeUser, updatesOf } from './session.js';

const users: string[] = [];
test.afterEach(() => {
  for (const id of users.splice(0)) removeUser(id);
});

test('the login form asks for update mails without a preset tick, the link confirms it', async ({ page, browser, baseURL }) => {
  // An existing account, a full Music Hub turns new addresses away
  const other = await browser.newContext();
  const id = await logIn(other, baseURL!);
  users.push(id);
  await other.close();

  await page.goto('/login?tab=magic');
  const optIn = page.getByRole('checkbox', { name: /Schick mir Updates/ });
  await expect(optIn).not.toBeChecked();
  await page.getByLabel('E-Mail').fill(updatesOf(id).email);
  await optIn.check();
  await page.getByRole('button', { name: 'Login-Link senden' }).click();
  await expect(page.getByLabel('Login-Code')).toBeVisible();

  // Counts only once the link is opened
  expect(updatesOf(id)).toMatchObject({ optIn: true, consent: null });
});

test('update mails turn on in the account and off through the link in the mail', async ({ page, context, baseURL }) => {
  const id = await logIn(context, baseURL!);
  users.push(id);
  await page.goto('/account');
  const updates = page.getByRole('checkbox', { name: /Updates per Mail/ });
  await expect(updates).not.toBeChecked();
  await updates.check();
  await expect(page.getByText('Eingeschaltet am', { exact: false })).toBeVisible();
  expect(updatesOf(id).consent).not.toBeNull();

  await page.goto(`/abbestellen?liste=updates&t=${mailTokenOf(id)}`);
  await expect(page.getByRole('heading', { name: 'Updates per Mail' })).toBeVisible();
  await page.getByRole('button', { name: 'Abbestellen' }).click();
  await expect(page.getByText('Abbestellt.')).toBeVisible();
  expect(updatesOf(id).consent).toBeNull();
  await page.getByRole('button', { name: 'Doch wieder bestellen' }).click();
  await expect(page.getByText('Wieder bestellt.')).toBeVisible();
  expect(updatesOf(id).consent).not.toBeNull();
});

test('admins write an update and see the mail as recipients will', async ({ page, context, baseURL }, testInfo) => {
  const id = await logIn(context, baseURL!, 'Admin', `e2e-admin-${testInfo.project.name}@example.com`);
  users.push(id);
  await page.goto('/admin/updates');
  await page.getByRole('button', { name: 'Neues Update' }).click();
  const title = `Spuren als ZIP (${testInfo.project.name})`;
  await page.getByLabel('Titel').fill(title);
  await page.getByLabel('Features, eins pro Zeile').fill('Ein Klick lädt alle Spuren');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('button', { name: title })).toBeVisible();
  await expect(page.frameLocator('iframe[title="Vorschau"]').getByText('Ein Klick lädt alle Spuren')).toBeVisible();
  // The English text sits next to it, its preview follows the tab
  await page.getByRole('tab', { name: 'English' }).click();
  await page.getByLabel('Titel').fill(`Stems as a ZIP (${testInfo.project.name})`);
  await page.getByLabel('Features, eins pro Zeile').fill('One click downloads all stems');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.frameLocator('iframe[title="Vorschau"]').getByText('One click downloads all stems')).toBeVisible();
  await expect(page.getByText('Zum Senden braucht das Update')).toHaveCount(0);
  await page.getByRole('button', { name: 'Entwurf löschen' }).click();
  await expect(page.getByRole('button', { name: title })).toHaveCount(0);
});

test('the admin page stays closed to everyone else', async ({ page, context, baseURL }) => {
  users.push(await logIn(context, baseURL!));
  expect((await page.request.get('/api/v1/updates')).status()).toBe(403);
  await page.goto('/admin/updates');
  await expect(page).toHaveURL(/\/dashboard$/);
});

test('regression: saving a draft blocks other update actions', async ({ page, context, baseURL }, testInfo) => {
  users.push(await logIn(context, baseURL!, 'Admin', `e2e-admin-${testInfo.project.name}@example.com`));
  await page.goto('/admin/updates');
  const create = page.getByRole('button', { name: 'Neues Update' });
  await create.click();
  const pending = Promise.withResolvers<Route>();
  await page.route('**/api/v1/updates/*', (route) =>
    route.request().method() === 'PUT' ? pending.resolve(route) : route.continue(),
  );
  await page.getByRole('button', { name: 'Speichern' }).click();
  const request = await pending.promise;
  const remove = page.getByRole('button', { name: 'Entwurf löschen' });
  await expect(page.getByLabel('Titel')).toBeDisabled();
  await expect(page.getByRole('tab', { name: 'English' })).toBeDisabled();
  await expect(page.getByLabel('Bild wählen')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Testmail an mich' })).toBeDisabled();
  await expect(remove).toBeDisabled();
  await expect(create).toBeDisabled();
  await request.continue();
  await expect(page.getByText('Gespeichert')).toBeVisible();
  await expect(create).toBeEnabled();
  await remove.click();
});

test('regression: a pending image read allows switching drafts or saving without the image', async ({ page, context, baseURL }, testInfo) => {
  users.push(await logIn(context, baseURL!, 'Admin', `e2e-admin-${testInfo.project.name}@example.com`));
  await page.goto('/admin/updates');
  const create = page.getByRole('button', { name: 'Neues Update' });
  await create.click();
  const save = page.getByRole('button', { name: 'Speichern' });
  await page.evaluate(() => {
    const read = FileReader.prototype.readAsDataURL;
    FileReader.prototype.readAsDataURL = function (file) {
      window.addEventListener('read-image', () => read.call(this, file), { once: true });
    };
  });
  await page.getByLabel('Bild wählen').setInputFiles({
    name: 'pixel.png',
    mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'),
  });
  await expect(create).toBeDisabled();
  await expect(save).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new Event('read-image')));
  await expect(page.getByRole('button', { name: 'Bild entfernen' })).toBeVisible();
  await expect(save).toBeEnabled();
  await page.getByRole('button', { name: 'Entwurf löschen' }).click();
});
