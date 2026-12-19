import { expect, test } from '@playwright/test';

async function assertFits(page: import('@playwright/test').Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

test('Mock 预览：风险摘要、回放切换与平板/窄屏布局', async ({ page }) => {
  await page.goto('/clinician?mock=1');
  const guide = page.getByRole('dialog', { name: '操作引导' });
  if (await guide.isVisible()) await guide.getByRole('button', { name: '跳过' }).click();
  await expect(page.getByRole('heading', { name: '风险速览' })).toBeVisible();
  await page.setViewportSize({ width: 1024, height: 768 });
  await expect(page.locator('.review-actions')).toBeInViewport({ ratio: 1 });
  const rows = page.locator('.clip-list .clip-row');
  await expect(rows).toHaveCount(12);
  expect(
    await rows.evaluateAll((buttons) => buttons.every((b) => b.scrollHeight <= b.clientHeight + 1)),
  ).toBe(true);
  const pendingMetric = page.locator('.triage-metric').first();
  await expect(pendingMetric).toContainText('待确认');
  await expect(pendingMetric).toContainText('6');
  await page.locator('.triage-list').first().getByRole('button').nth(2).click();
  await expect(page.getByRole('heading', { name: '患者存在药物过敏史。' })).toBeVisible();
  await page.locator('.clip-list').getByRole('button').nth(2).click();
  await expect(page.getByText(/校订失败，已保留原文/)).toBeVisible();

  await page.setViewportSize({ width: 1024, height: 768 });
  await assertFits(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await assertFits(page);

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole('button', { name: /看一遍完整流程/ }).click();
  await expect(page.getByRole('heading', { name: 'CSL-Clinic 演示回放' })).toBeVisible();
  await expect(page.getByText('演示数据').first()).toBeVisible();
  await page.getByRole('button', { name: '下一段', exact: true }).click();
  await expect(page.getByRole('heading', { name: '患者昨日开始服用退烧药。' })).toBeVisible();
  await expect(page.getByText('不写入 MySQL，不参与真实复核', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: '退出回放', exact: true }).click();
  await expect(page.locator('.patient-bar')).toBeVisible();
});

test('急诊标记定位、独立备注草稿和只读回放切换', async ({ page }) => {
  await page.goto('/clinician?mock=1');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '急诊核对', exact: true }).click();
  await page.getByRole('button', { name: '不清楚', exact: true }).click();
  await expect(page.getByText('药物过敏 · 不清楚')).toBeVisible();
  const nav = page.getByRole('region', { name: '急诊重点核对' });
  await nav
    .getByRole('button', { name: /第 1 句/ })
    .first()
    .click();
  const note = page.locator('#review-note');
  await note.fill('本句尚待核实');
  await page.locator('.clip-list button').nth(1).click();
  await expect(note).not.toHaveValue('本句尚待核实');
  await page.locator('.clip-list button').first().click();
  await page.getByRole('button', { name: /看一遍完整流程/ }).click();
  await expect(page.getByText(/当前为合成文字示例/)).toBeVisible();
  await page.getByRole('button', { name: '退出回放' }).click();
  await expect(note).toHaveValue('本句尚待核实');
  await page.getByRole('button', { name: '撤销修改' }).click();
  await expect(note).not.toHaveValue('本句尚待核实');
});
