import { type Page } from "@playwright/test";
import { freshCode, secondsToNextCode } from "./two-factor";

/**
 * Sign in with nickname + password, and with the second factor when the
 * account has one (ТЗ §47: a staff member always does).
 *
 * The login page also carries the Taler ID button — itself the submit button of
 * a separate form, rendered above the credentials form — so a bare
 * `button[type="submit"]` click lands on Taler ID. Scope to the form that holds
 * the password field.
 *
 * The second step may be refused once: a code works exactly once inside its
 * thirty seconds, and two sign-ins of the same fixture inside one step hand up
 * the same six digits. That is the replay guard doing its job, so the helper
 * waits for the next code instead of calling it a failure.
 */
export async function signInWithPassword(
  page: Page,
  user: { username: string; password: string; totpSecret?: string },
  locale = "en",
) {
  await page.goto(`/${locale}/login`);
  await page.fill('input[name="username"]', user.username);
  await page.fill('input[name="password"]', user.password);
  await page.locator('form:has(input[name="password"]) button[type="submit"]').click();

  if (user.totpSecret) {
    const field = page.locator('input[name="code"]');
    await field.waitFor({ state: "visible" });
    for (let attempt = 0; attempt < 3; attempt++) {
      await field.fill(await freshCode(user.totpSecret));
      await page.locator('form:has(input[name="code"]) button[type="submit"]').click();
      // Ушли со страницы входа — код приняли.
      await page.waitForTimeout(500);
      if (!(await field.isVisible().catch(() => false))) break;
      await page.waitForTimeout(secondsToNextCode() * 1000 + 500);
    }
  }

  await page.waitForURL(new RegExp(`/${locale}/me(/|$)`));
}
