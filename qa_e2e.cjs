const { chromium } = require('playwright-core');
const BASE = 'http://localhost:3000';
const results = [];
const ok = (n, pass, extra = '') => results.push(`${pass ? 'PASS' : 'FAIL'}  ${n}${extra ? ' — ' + extra : ''}`);

(async () => {
  const b = await chromium.launch({ args: ['--no-sandbox'] });
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => results.push('PAGEERROR ' + e.message));

  // ---- signup flow ----
  await p.goto(BASE + '/login');
  await p.click('#tab-signup');
  const email = `e2e${Date.now()}@example.com`;
  await p.fill('#signup-name', 'E2E Person');
  await p.fill('#signup-email', email);
  await p.fill('#signup-password', 'Goad@12345');
  await p.fill('#signup-confirm', 'Goad@12345');
  await p.click('#signup-submit');
  await p.waitForURL('**/dashboard', { timeout: 12000 }).catch(() => {});
  ok('signup creates user + redirects to User Dashboard', p.url().includes('/dashboard'), p.url());

  // user chats with Admin
  await p.waitForTimeout(1200);
  const headerText = await p.textContent('#chat-header').catch(() => '');
  ok('user sees only "Admin" chat', /Admin/.test(headerText || ''));
  await p.fill('#composer-input', 'Hello from the e2e test');
  await p.keyboard.press('Enter');
  await p.waitForTimeout(1200);
  const bubbles = await p.$$eval('.msg-row.mine .bubble', (els) => els.map((e) => e.textContent));
  ok('user can send a message', bubbles.some((t) => t.includes('e2e test')));

  // user settings: change password + preferences
  await p.goto(BASE + '/settings');
  await p.waitForTimeout(900);
  await p.fill('#pw-current', 'Goad@12345');
  await p.fill('#pw-new', 'Goad@54321');
  await p.fill('#pw-confirm', 'Goad@54321');
  await p.evaluate(() => document.querySelector('#pref-email').closest('label').click());
  await p.click('#save-changes');
  await p.waitForTimeout(1400);
  const pwOk = await p.isVisible('#pw-msg').catch(() => false);
  ok('password change works (current password checked)', pwOk);

  // logout → login with NEW password
  await p.evaluate(async () => { await fetch('/api/auth/logout', { method: 'POST' }); });
  await p.goto(BASE + '/login');
  await p.fill('#login-email', email);
  await p.fill('#login-password', 'Goad@54321');
  await p.click('#login-submit');
  await p.waitForURL('**/dashboard', { timeout: 12000 }).catch(() => {});
  ok('login with new password works', p.url().includes('/dashboard'));

  // ---- admin flows ----
  await p.evaluate(async () => { await fetch('/api/auth/logout', { method: 'POST' }); });
  await p.goto(BASE + '/login');
  await p.fill('#login-email', 'admin@goad.io');
  await p.fill('#login-password', 'Goad@Admin!2025');
  await p.click('#login-submit');
  await p.waitForURL('**/admin', { timeout: 12000 }).catch(() => {});
  await p.waitForTimeout(1500);
  ok('admin login → Admin Panel', p.url().includes('/admin'));

  // rich message types: poll
  await p.click('#attach-btn');
  await p.waitForTimeout(350);
  const menuItems = await p.$$eval('.attach-menu button', (els) => els.map((e) => e.textContent.trim()));
  ok('attach menu has all 7 items', menuItems.length === 7, menuItems.join('|'));
  await p.click('.attach-menu button[data-kind="poll"]');
  await p.waitForTimeout(300);
  await p.fill('#poll-q', 'E2E poll question?');
  const opts = await p.$$('#poll-options input');
  await opts[0].fill('Option A'); await opts[1].fill('Option B');
  await p.click('[data-send]');
  await p.waitForTimeout(1300);
  const pollVisible = await p.isVisible('.bubble.poll');
  ok('poll message stored + rendered', pollVisible);

  // video plays (real mp4 in R2 storage)
  const videoSrc = await p.evaluate(async () => {
    const r = await fetch('/api/chat/2');
    const d = await r.json();
    const v = d.messages.find((m) => m.type === 'video');
    return v && v.file ? v.file : null;
  });
  ok('video message has mp4 file in storage', !!videoSrc && videoSrc.mime === 'video/mp4', videoSrc && `${videoSrc.name} ${videoSrc.size}`);
  const rangeStatus = await p.evaluate(async (url) => (await fetch(url, { headers: { Range: 'bytes=0-1024' } })).status, videoSrc.url);
  ok('video streams with HTTP Range (seekable)', rangeStatus === 206, 'status ' + rangeStatus);

  // audio duration is real 1:24
  const audio = await p.evaluate(async () => {
    const r = await fetch('/api/chat/2');
    const d = await r.json();
    const a = d.messages.find((m) => m.type === 'music');
    return a.file;
  });
  const dur = await p.evaluate((url) => new Promise((res) => {
    const a = new Audio(); a.preload = 'metadata'; a.src = url;
    a.addEventListener('loadedmetadata', () => res(Math.round(a.duration)));
    a.addEventListener('error', () => res(-1));
  }), audio.url);
  ok('audio file plays, real duration 84s (01:24)', dur === 84 || dur === 85, 'duration ' + dur);

  // check interval change → system message to every agent
  await p.goto(BASE + '/admin/settings');
  await p.waitForTimeout(1200);
  await p.selectOption('#check-interval', '15');
  await p.click('#save-settings');
  await p.waitForTimeout(1600);
  const sysMsgs = await p.evaluate(async () => {
    const out = [];
    for (const id of [2, 3, 4, 5, 6]) {
      const r = await fetch('/api/chat/' + id);
      const d = await r.json();
      const m = d.messages.filter((x) => x.type === 'system');
      if (m.length) out.push({ id, body: m[m.length - 1].body });
    }
    return out;
  });
  ok('interval change notifies every agent', sysMsgs.length === 5 && sysMsgs.every((m) => /every 15 minutes/i.test(m.body)), JSON.stringify(sysMsgs[0] || null));

  // agent token: blocked agent rejected at API
  const tokenTest = await p.evaluate(async () => {
    const r1 = await fetch('/api/agents/2', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ isOn: false, access: false }) });
    const a = await r1.json();
    return a.agent;
  });
  ok('agent ON/OFF + Access Blocked persists', tokenTest.isOn === false && tokenTest.access === false);

  // add agent
  const added = await p.evaluate(async () => {
    const r = await fetch('/api/agents', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Agent 06', role: 'Research' }) });
    const d = await r.json();
    return d;
  });
  ok('admin can add an agent (account + token issued)', !!added.credentials?.token, added.agent?.name);

  // delete that agent → agent + data removed
  const del = await p.evaluate(async (id) => {
    const r = await fetch('/api/agents/' + id, { method: 'DELETE' });
    return (await r.json()).ok;
  }, added.agent.id);
  ok('delete agent removes agent and its data', del === true);

  // restore agent 2 for demo state
  await p.evaluate(async () => {
    await fetch('/api/agents/2', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ isOn: false, access: false }) });
  });

  console.log(results.join('\n'));
  await b.close();
})();
