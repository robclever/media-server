import { expect, test } from '@playwright/test';

const theme = {
  backgroundColor: 'rgb(16, 23, 31)',
  color: 'rgb(220, 230, 238)',
  fontFamily: 'Arial, Helvetica, sans-serif',
};

test('desktop and TV share palette, type and wordmark while retaining their own controls', async ({ page }) => {
  const bodyTheme = () => page.locator('body').evaluate(el => {
    const style = getComputedStyle(el);
    return { backgroundColor: style.backgroundColor, color: style.color, fontFamily: style.fontFamily };
  });
  const brandTheme = () => page.locator('.brand > .brand-mark').evaluate(el => ({
    background: getComputedStyle(el).backgroundColor,
    icon: getComputedStyle(el, '::before').borderLeftColor,
  }));
  await page.goto('/');
  expect(await bodyTheme()).toEqual(theme);
  const tvBrand = await brandTheme();
  await expect(page.locator('.brand-text span')).toHaveCSS('color', 'rgb(142, 216, 209)');
  await page.getByRole('link', { name: 'Desktop & photos' }).click();
  expect(await bodyTheme()).toEqual(theme);
  expect(await brandTheme()).toEqual(tvBrand);
  await expect(page.locator('.brand-text span')).toHaveCSS('color', 'rgb(142, 216, 209)');
  await expect(page.getByRole('button', { name: /Photo Album/ })).toBeVisible();
  if (process.env.FAMILY_CINEMA_THEME_PREVIEW) await page.screenshot({ path: '/tmp/family-cinema-desktop-theme-qa.png', fullPage: true });
  await page.getByRole('button', { name: /Parents/ }).click();
  await expect(page.getByLabel('Parents password')).toHaveCSS('background-color', 'rgb(23, 34, 43)');
  await expect(page.getByRole('button', { name: 'Unlock collection' })).toHaveCSS('background-color', 'rgb(34, 50, 62)');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.route('**/api/movies', route => route.fulfill({ json: [
    { id: 1, title: 'Sample Adventure', approved: true },
    { id: 2, title: 'Sample Feature', approved: true },
    { id: 3, title: 'Sample Story', approved: true },
  ] }));
  await page.getByRole('button', { name: /Baby/ }).click();
  await expect(page.locator('#movies .movie')).toHaveCount(3);
  await expect(page.locator('#movies .movie').first()).toHaveCSS('background-color', 'rgb(23, 33, 42)');
  await expect(page.getByRole('button', { name: 'All', exact: true })).toHaveCSS('background-color', 'rgb(32, 57, 65)');
  if (process.env.FAMILY_CINEMA_THEME_PREVIEW) await page.screenshot({ path: '/tmp/family-cinema-desktop-library-qa.png', fullPage: true });
  await page.getByRole('button', { name: 'Switch profile' }).click();
  await page.getByRole('button', { name: 'Play slideshow', exact: true }).click();
  await expect(page.locator('#slideshow-player')).toHaveCSS('background-color', 'rgb(27, 38, 49)');
  await expect(page.locator('#slide-interval')).toHaveCSS('background-color', 'rgb(23, 34, 43)');
  await page.getByRole('button', { name: 'Close slideshow' }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole('link', { name: 'TV view' }).click();
  await expect(page.locator('.mobile-view')).toBeAttached();
  expect(await bodyTheme()).toEqual(theme);
});
