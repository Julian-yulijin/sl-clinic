import { once } from 'node:events';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { expect, test } from '@playwright/test';

test('整段上传、复核、继续补充与推理失败（隔离的测试端点）', async ({ page, browser }) => {
  const uploads: Buffer[] = [];
  const endpoint = createServer((request, response) => {
    if (request.url === '/health') {
      response.end(
        JSON.stringify({
          status: 'ready',
          model: { name: 'uni-sign-clinic', version: 'test-only' },
        }),
      );
      return;
    }
    if (request.method !== 'POST' || request.url !== '/v1/translate') {
      response.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      uploads.push(Buffer.concat(chunks));
      if (uploads.length === 2) {
        response.writeHead(422).end();
        return;
      }
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          timing_ms: { total: 1450 },
          text: '自动化测试专用标记',
          model: { name: 'uni-sign-clinic', version: 'test-only' },
        }),
      );
    });
  });
  endpoint.listen(18010, '127.0.0.1');
  await once(endpoint, 'listening');
  try {
    await page.goto('/clinician');
    const sessionResponse = page.waitForResponse(
      (response) => response.url().endsWith('/api/sessions') && response.status() === 201,
    );
    await page.getByRole('button', { name: '创建本次问诊', exact: true }).click();
    const { sessionId } = (await (await sessionResponse).json()) as { sessionId: string };
    const directory = join('var', 'e2e', 'recordings', sessionId);
    const received = () =>
      readdirSync(directory).filter((file) => statSync(join(directory, file)).size > 0).length;
    const url = await page.getByRole('link', { name: '打开患者页' }).getAttribute('href');
    const patient = await browser.newPage({ permissions: ['camera'] });
    await patient.goto(url!);
    await patient.getByRole('button', { name: '加入问诊', exact: true }).click();
    await expect(patient.getByText('整句翻译', { exact: true })).toBeVisible();
    for (const action of ['开始录制', '继续补充一段']) {
      await patient.getByRole('button', { name: action, exact: true }).click();
      await expect(patient.getByRole('status')).toHaveText('正在录制并上传');
      await expect.poll(received).toBe(action === '开始录制' ? 1 : 2);
      expect(uploads).toHaveLength(action === '开始录制' ? 0 : 1);
      await patient.getByRole('button', { name: '结束录制', exact: true }).click();
      await expect(patient.getByRole('status')).toHaveText('已发送，等待医护核对');
      if (action === '开始录制') {
        await expect(page.getByRole('heading', { name: '自动化测试专用标记' })).toBeVisible();
        await expect(page.getByText(/实拍译文尚未进行风险分析/)).toBeVisible();
        await expect(page.getByText('推理就绪 · test-only')).toBeVisible();
        await page.getByRole('button', { name: '急诊核对', exact: true }).click();
        await page.getByRole('button', { name: '不清楚', exact: true }).click();
        await expect(page.getByText('药物过敏 · 不清楚')).toBeVisible();
        await page.reload();
        await expect(page.getByText('药物过敏 · 不清楚')).toBeVisible();
        await expect(page.getByText(/服务端处理 1.45 秒/)).toBeVisible();
        await page.getByRole('button', { name: '回放原视频' }).click();
        await expect(page.locator('video')).toHaveAttribute('src', /^blob:/);
        await expect
          .poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.videoWidth))
          .toBeGreaterThan(0);
        expect(uploads).toHaveLength(1);
        expect(uploads[0].includes('name="file"')).toBe(true);
        expect(
          uploads[0].includes(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) || uploads[0].includes('ftyp'),
        ).toBe(true);
        await page.locator('#review-note').fill('已向测试人员核对');
        await page.getByRole('button', { name: '确认无误，下一句', exact: true }).click();
        await expect(page.getByText(/1 句已全部确认/)).toBeVisible();
        await expect(page.locator('.review-record')).toContainText('医护备注：已向测试人员核对');
        await page.getByRole('button', { name: '回看已核对语句' }).click();
        await expect(page.getByRole('button', { name: '回放原视频' })).toBeVisible();
        await page.getByRole('button', { name: '返回确认结果' }).click();
      }
    }
    await expect(page.getByRole('alert')).toContainText('视频无法识别');
    await expect(
      page.getByRole('button', { name: '确认无误，下一句', exact: true }),
    ).toBeDisabled();
    await expect(page.locator('.clip-row')).toHaveCount(2);
    expect(uploads).toHaveLength(2);
    await page.getByRole('button', { name: '重新翻译原视频' }).click();
    await expect(page.getByRole('heading', { name: '自动化测试专用标记' })).toBeVisible();
    await expect(page.locator('.clip-row')).toHaveCount(2);
    expect(uploads).toHaveLength(3);
    await patient.close();
  } finally {
    endpoint.close();
    endpoint.closeAllConnections();
  }
});
