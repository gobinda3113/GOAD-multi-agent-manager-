// Render 8 tour frames from the real app screens with a moving orange zoom target
const { chromium } = require('playwright-core');
const os = require('node:os');
const path = require('node:path');
const BASE = 'http://localhost:3000';
const OUT = process.env.OUT_DIR || path.join(os.tmpdir(), 'goad-tour');
const fs = require('node:fs');
fs.mkdirSync(OUT, { recursive: true });

(async () => {
  const b = await chromium.launch({ args: ['--no-sandbox'] });
  const ctx = await b.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  const log = [];
  p.on('pageerror', (e) => log.push('PAGEERROR ' + e.message));
  await p.goto(BASE + '/login');
  await p.fill('#login-email', 'admin@goad.io');
  await p.fill('#login-password', 'Goad@Admin!2025');
  await p.click('#login-submit');
  await p.waitForURL('**/admin', { timeout: 15000 });
  await p.waitForTimeout(2200);

  let ok = false;
  const shots = [];
  const snap = async (name) => { await p.screenshot({ path: path.join(OUT, name + '.png') }); shots.push(name); };
  await snap('01_admin');

  // click each agent to show selection
  for (let i = 1; i < 5; i++) {
    const row = p.locator('.agent-item').nth(i);
    await row.click({ timeout: 4000 }).catch(() => {});
    await p.waitForTimeout(600);
  }
  await p.locator('.agent-item').nth(0).click({ timeout: 4000 }).catch(() => {});
  await p.waitForTimeout(900);

  // attach menu open
  await p.click('#attach-btn');
  await p.waitForTimeout(500);
  await p.screenshot({ path: path.join(OUT, '02_attach.png') });
  await p.keyboard.press('Escape');
  await p.mouse.click(600, 200);

  // admin settings
  await p.goto(BASE + '/admin/settings');
  await p.waitForTimeout(1500);
  await p.screenshot({ path: path.join(OUT, '03_settings.png') });

  // logout to user
  await p.evaluate(async () => { await fetch('/api/auth/logout', { method: 'POST' }); });
  await p.goto(BASE + '/login');
  await p.fill('#login-email', 'alex.morgan@example.com');
  await p.fill('#login-password', 'Goad@12345');
  await p.click('#login-submit');
  await p.waitForURL('**/dashboard', { timeout: 15000 });
  await p.waitForTimeout(1800);
  await p.screenshot({ path: path.join(OUT, '04_user.png') });

  await p.goto(BASE + '/settings');
  await p.waitForTimeout(1200);
  await p.screenshot({ path: path.join(OUT, '05_user_settings.png') });

  // back to login for the last frame
  await p.evaluate(async () => { await fetch('/api/auth/logout', { method: 'POST' }); });
  await p.goto(BASE + '/login');
  await p.waitForTimeout(1200);
  ok = await p.isVisible('#login-email');
  log.push('login form visible: ' + ok);
  await p.screenshot({ path: path.join(OUT, '06_login.png') });

  console.log(JSON.stringify({ shots, log }, null, 2));
  await b.close();
})();
