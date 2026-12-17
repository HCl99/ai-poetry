import { test, expect, type Page } from '@playwright/test';

/** 使用种子账号登录（种子数据见 e2e/seed.sql，无 AI 调用，CI 可稳定复现） */
async function login(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.getByPlaceholder('请输入邮箱或用户名').fill(email);
  await page.getByPlaceholder('请输入密码').fill(password);
  await page.getByRole('button', { name: /登\s*录/ }).click();
  // 管理员登录后可能直接落在 /admin，普通用户落在 /home 或 /workbench
  await expect(page).not.toHaveURL(/\/login/, { timeout: 30_000 });
}

test.describe('关键回归：周报 / 权限 / 审核闭环', () => {
  test('周报指标严格按当前用户统计', async ({ page }) => {
    await login(page, 'test@poetry.ai', 'test123456');
    await page.goto('/workbench/weekly');

    await expect(page.getByRole('heading', { name: '研习周报' })).toBeVisible();
    await expect(page.getByText('100%').first()).toBeVisible(); // 2/2 注解日志四节齐全
    await expect(page.getByText('75%').first()).toBeVisible(); // 背诵 3/4
    await expect(page.getByText('3/4').first()).toBeVisible();
    await expect(page.getByText(/注解完成率只统计当前账号本周产生的注解日志/)).toBeVisible();
  });

  test('普通用户无法访问后台页面与接口', async ({ page }) => {
    await login(page, 'test@poetry.ai', 'test123456');
    await page.goto('/admin/users');
    await expect(page).toHaveURL(/\/workbench/);

    const res = await page.request.get('/api/admin/stats');
    expect(res.status()).toBe(403);
  });

  test('帖子先审后发闭环：提交 → 管理员通过 → 作者可见', async ({ browser, page }) => {
    await login(page, 'test@poetry.ai', 'test123456');
    const title = `E2E 审核闭环 ${Date.now()}`;

    const created = await page.request.post('/api/posts', {
      data: { title, content: '这条帖子用于验证先审后发与作者可见性。', category: '学习心得' },
    });
    expect([200, 201]).toContain(created.status());
    const body = (await created.json()) as { id?: string | number };
    expect(body.id).toBeTruthy();
    const id = String(body.id);

    const mine = (await (await page.request.get('/api/posts')).json()) as {
      items: { id: string; status: string }[];
    };
    expect(mine.items.find((p) => p.id === id)?.status).toBe('pending');

    const adminContext = await browser.newContext();
    const adminPage = await adminContext.newPage();
    await login(adminPage, 'admin@poetry.ai', 'admin123');
    const approved = await adminContext.request.put('/api/admin/posts', {
      data: { id, action: 'approve' },
    });
    expect(approved.status()).toBe(200);
    await adminContext.close();

    const after = (await (await page.request.get('/api/posts')).json()) as {
      items: { id: string; status: string }[];
    };
    expect(after.items.find((p) => p.id === id)?.status).toBe('approved');
  });
});
