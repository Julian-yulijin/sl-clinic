import { expect, test } from '@playwright/test';

async function assertFits(page: import('@playwright/test').Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

test('双端录制、实时推送、复核、刷新恢复与响应式布局', async ({ page, browser }) => {
  await page.goto('/clinician');
  await page.getByRole('button', { name: '创建本次问诊', exact: true }).click();
  const link = page.getByRole('link', { name: '打开患者页' });
  await expect(link).toBeVisible();
  await expect(page.getByRole('img', { name: '患者加入本次问诊的二维码' })).toBeVisible();
  const patientContext = await browser.newContext({
    permissions: ['camera'],
    viewport: { width: 390, height: 844 },
  });
  const patient = await patientContext.newPage();
  await patient.goto((await link.getAttribute('href'))!);
  await patient.getByRole('button', { name: '加入问诊', exact: true }).click();
  await expect(patient).toHaveURL(/\/patient$/);
  await patient.getByRole('button', { name: '开始录制', exact: true }).click();
  await expect(patient.getByRole('status')).toHaveText('正在录制并上传');
  await expect(page.getByRole('heading', { name: '以前用过，最近没有用' })).toBeVisible();
  await expect(page.locator('.patient-meta')).toContainText('录制中');
  await expect(page.getByText('来源：模拟识别')).toBeVisible();
  await assertFits(patient);
  await assertFits(page);
  await patient.screenshot({ path: 'artifacts/patient-recording.png', fullPage: true });
  await page.getByLabel('补充说明（可选）').fill('已核对两段时间和各自用药状态');
  await page.getByRole('button', { name: '确认无误，下一句', exact: true }).click();
  await expect(page.locator('.review-state')).toHaveText('已确认');
  await page.screenshot({ path: 'artifacts/clinician-desktop.png', fullPage: true });
  await patient.getByRole('button', { name: '结束录制', exact: true }).click();
  await expect(patient.getByRole('button', { name: '继续补充一段', exact: true })).toBeEnabled();
  await expect(patient.locator('.record-status')).toHaveText('已发送，等待医护核对');
  expect(
    await patient.locator('video').evaluate((video: HTMLVideoElement) => video.srcObject),
  ).toBeNull();
  await patient.getByRole('button', { name: '完成表达', exact: true }).click();
  await expect(patient.locator('.record-status')).toHaveText('已完成表达，请将手机交给医护');
  await expect(patient.getByText('可以放下手机了')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('补充说明（可选）')).toHaveValue('已核对两段时间和各自用药状态');
  await expect(page.locator('.review-state')).toHaveText('已确认');
  await page.setViewportSize({ width: 1024, height: 768 });
  await assertFits(page);
  await page.screenshot({ path: 'artifacts/clinician-tablet.png', fullPage: true });
  await page.setViewportSize({ width: 375, height: 812 });
  await assertFits(page);
  await page.screenshot({ path: 'artifacts/clinician-mobile.png', fullPage: true });
  await patientContext.close();
});

test('无效配对令牌给出明确错误', async ({ page }) => {
  await page.goto('/patient#pair=invalid');
  await page.getByRole('button', { name: '加入问诊', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('配对码已失效');
});

test('拒绝摄像头权限后可以重试且不创建录制流', async ({ page, request }) => {
  const created = await (await request.post('/api/sessions')).json();
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () =>
      Promise.reject(new DOMException('摄像头权限被拒绝', 'NotAllowedError'));
  });
  await page.goto(`/patient#pair=${created.pairToken}`);
  await page.getByRole('button', { name: '加入问诊', exact: true }).click();
  await page.getByRole('button', { name: '开始录制', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('摄像头权限被拒绝');
  await expect(page.getByRole('button', { name: '开始录制', exact: true })).toBeEnabled();
  const snapshot = await (
    await request.get(`/api/sessions/${created.sessionId}`, {
      headers: { Authorization: `Bearer ${created.clinicianToken}` },
    })
  ).json();
  expect(snapshot.streams).toEqual([]);
});

test('断线后停止旧流，重新开始使用新流', async ({ page, request, context }) => {
  const created = await (await request.post('/api/sessions')).json();
  await page.goto(`/patient#pair=${created.pairToken}`);
  await page.getByRole('button', { name: '加入问诊', exact: true }).click();
  await page.getByRole('button', { name: '开始录制', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('正在录制并上传');
  await page.reload();
  await expect(page.getByRole('button', { name: '开始录制', exact: true })).toBeVisible();
  const snapshot = async () =>
    (
      await request.get(`/api/sessions/${created.sessionId}`, {
        headers: { Authorization: `Bearer ${created.clinicianToken}` },
      })
    ).json();
  await expect.poll(async () => (await snapshot()).streams[0]?.state).toBe('interrupted');
  await page.getByRole('button', { name: '开始录制', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('正在录制并上传');
  await page.getByRole('button', { name: '结束录制', exact: true }).click();
  await expect.poll(async () => (await snapshot()).streams.length).toBe(2);
  await context.clearPermissions();
});

test('快照请求首次失败后自动恢复，无需手动刷新', async ({ page }) => {
  let count = 0;
  await page.route(/\/api\/sessions\/[^/]+$/, (route) => {
    if (route.request().method() === 'GET' && ++count === 1) return route.abort();
    return route.continue();
  });
  await page.goto('/clinician');
  await page.getByRole('button', { name: '创建本次问诊', exact: true }).click();
  await expect(page.getByText(/自动重连/)).toBeVisible();
  await expect.poll(() => count, { timeout: 12000 }).toBeGreaterThan(1);
  await expect(page.getByText(/自动重连/)).toHaveCount(0);
  await expect(page.getByRole('link', { name: '打开患者页' })).toBeVisible();
});

test('预览不上传，关闭释放摄像头，重新预览后可直接录制', async ({ page, request }) => {
  const created = await (await request.post('/api/sessions')).json();
  await page.goto(`/patient#pair=${created.pairToken}`);
  await page.getByRole('button', { name: '加入问诊', exact: true }).click();
  const preview = page.getByRole('button', { name: '先看取景' });
  await preview.click();
  await expect(page.getByRole('status')).toContainText('仅预览');
  const snapshot = await (
    await request.get('/api/sessions/' + created.sessionId, {
      headers: { Authorization: 'Bearer ' + created.clinicianToken },
    })
  ).json();
  expect(snapshot.streams).toEqual([]);
  const track = await page
    .locator('video')
    .evaluateHandle((v: HTMLVideoElement) => (v.srcObject as MediaStream).getVideoTracks()[0]!);
  await page.getByRole('button', { name: '关闭预览' }).click();
  expect(await track.evaluate((t) => t.readyState)).toBe('ended');
  expect(await page.locator('video').evaluate((v: HTMLVideoElement) => v.srcObject)).toBeNull();
  await preview.click();
  await expect(page.getByRole('status')).toContainText('仅预览');
  await page.getByRole('button', { name: '开始录制', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('正在录制并上传');
  await page.getByRole('button', { name: '结束录制', exact: true }).click();
  await expect(page.locator('.record-status')).toHaveText('已发送，等待医护核对');
});
