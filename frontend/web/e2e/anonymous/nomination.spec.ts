import type { APIRequestContext } from '@playwright/test';
import { test, expect } from '../fixtures';
import { unique, uniqueEmail } from '../helpers/data';
import { nominationTokenFor } from '../helpers/outbox';

// The public ballot opened from a personal nomination link: no sign-in, names only, the voter
// never on their own ballot, and a closed nomination says so.

interface Nomination {
  id: number;
  title: string;
  voter: string;
  others: string[];
}

/** An open one-pick nomination of three outside people, links sent; the first is the voter. */
async function openNomination(adminApi: APIRequestContext): Promise<Nomination> {
  const title = unique('Best player');
  const res = await adminApi.post('/api/activities', { data: { kind: 'Nomination', title } });
  expect(res.ok()).toBeTruthy();
  const { id } = (await res.json()) as { id: number };

  const people = ['Ana', 'Ben', 'Cara'].map((n) => ({ name: unique(n), email: uniqueEmail() }));
  for (const p of people) {
    const add = await adminApi.post(`/api/activities/${id}/participants/external`, {
      data: { name: p.name, email: p.email, gender: null, photo: null },
    });
    expect(add.ok(), `add ${p.name}`).toBeTruthy();
  }
  expect(
    (await adminApi.put(`/api/activities/${id}`, { data: { title, maxPicks: 1, places: 1 } })).ok(),
  ).toBeTruthy();
  expect((await adminApi.post(`/api/activities/${id}/open`)).ok()).toBeTruthy();
  expect((await adminApi.post(`/api/activities/${id}/invites/send`)).ok()).toBeTruthy();

  const email = people[0].email;
  await expect.poll(() => nominationTokenFor(email), { message: 'link email' }).not.toBeNull();
  return { id, title, voter: nominationTokenFor(email)!, others: [people[1].name, people[2].name] };
}

test('a voter picks one person from the others and can update the vote', async ({
  page,
  adminApi,
}) => {
  const n = await openNomination(adminApi);
  await page.goto(`/nomination/${n.voter}`);

  await expect(page.getByRole('heading', { name: n.title })).toBeVisible();
  await expect(page.getByText('Choose one person.')).toBeVisible();
  const choices = page.getByRole('checkbox');
  await expect(choices).toHaveCount(2);
  const submit = page.getByRole('button', { name: 'Submit my vote' });
  await expect(submit).toBeDisabled();

  // One pick: choosing another name swaps it.
  await page.getByRole('checkbox', { name: n.others[0] }).click();
  await page.getByRole('checkbox', { name: n.others[1] }).click();
  await expect(page.getByRole('checkbox', { name: n.others[0] })).toHaveAttribute(
    'aria-checked',
    'false',
  );
  await expect(page.getByRole('checkbox', { name: n.others[1] })).toHaveAttribute(
    'aria-checked',
    'true',
  );

  await submit.click();
  await expect(page.getByRole('heading', { name: 'Thank you!' })).toBeVisible();

  // Coming back shows the saved pick and offers an update.
  await page.reload();
  await expect(page.getByRole('checkbox', { name: n.others[1] })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await expect(page.getByRole('button', { name: 'Update my vote' })).toBeEnabled();

  const live = await (await adminApi.get(`/api/activities/${n.id}/live`)).json();
  expect(live.submitted).toBe(1);
});

test('a closed nomination says it is no longer available', async ({ page, adminApi }) => {
  const n = await openNomination(adminApi);
  expect((await adminApi.post(`/api/activities/${n.id}/close`)).ok()).toBeTruthy();

  await page.goto(`/nomination/${n.voter}`);
  await expect(page.getByText('This nomination is no longer available.')).toBeVisible();
  await expect(page.getByRole('checkbox')).toHaveCount(0);
});

test('an unknown link is reported as invalid', async ({ page }) => {
  await page.goto('/nomination/00000000-0000-0000-0000-000000000000');
  await expect(
    page.getByRole('heading', { name: 'This nomination link is invalid' }),
  ).toBeVisible();
});
