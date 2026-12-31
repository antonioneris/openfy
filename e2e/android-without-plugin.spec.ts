import { test, expect } from '@playwright/test';
import { ANDROID_UA } from './fixtures/android-plugin-mock';

// An Android user agent alone (no native bridge) must not offer online features.
test.use({ userAgent: ANDROID_UA, isMobile: true, hasTouch: true, viewport: { width: 360, height: 800 } });

test('without the native bridge there is no online search', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.mobile-bottom-nav')).toBeVisible();
  await page.locator('.mobile-bottom-nav').getByRole('button', { name: 'Buscar' }).click();
  await expect(page.getByPlaceholder(/O que você quer ouvir/)).toBeVisible();
  await expect(page.getByRole('button', { name: /Fonte de teste|Buscar na internet/ })).toHaveCount(0);
});
