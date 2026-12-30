import type { Page } from '@playwright/test';

export async function openTool(page: Page, id: 'pick' | 'newgame' | 'settings' | 'libraryOpen' | 'menuFit') {
  await page.locator('#gameMenuOpen').click();
  await page.locator('#' + id).click();
}
