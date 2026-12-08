// Dev-only agent runtime simulator.
// Mirrors what happens on Cloudflare: the Cron Trigger fires on the saved
// interval, each enabled agent performs its check-in through the real token
// auth endpoint, posts a status/activity, and its token auto-expires afterwards
// (Security → "Agent token auto-expire").
export async function installDevAgentSim({ app, adapter, server }) {
  const ACTIVITY = ['Auto-check complete', 'Inbox synced', 'Queue scanned — nothing new', 'Heartbeat OK', 'Standing by…'];

  // JSON helper mounted before the Express fallback router would 404.
  server.post('/__dev/agent/checkin', async (req, res) => {
    const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    if (!token) return res.status(401).json({ error: 'Token required' });
    const url = new URL('http://local/api/agent/checkin');
    const request = new Request(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(req.body || {}),
    });
    const resp = await app.handle(request, url);
    res.status(resp.status);
    res.send(await resp.text());
  });

  async function runChecks() {
    const settings = await app.getSettings();
    if (!settings.cron_enabled) return;
    const agents = await adapter.all(`SELECT ag.*, u.email FROM agents ag JOIN users u ON u.id = ag.user_id WHERE ag.is_on = 1 AND ag.access_allowed = 1`);
    for (const ag of agents) {
      // token missing/expired → the agent runtime mints a fresh token via login (mintAgentToken)
      const autoExpire = settings.token_auto_expire && !ag.never_expire;
      const fresh = !ag.api_token_hash || (autoExpire && (!ag.api_token_expires || new Date(ag.api_token_expires) <= new Date()));
      let token = null;
      if (fresh) token = await app.mintAgentToken(ag.user_id);
      if (token) {
        const request = new Request(new URL('http://local/api/agent/checkin'), {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ activity: ACTIVITY[ag.id % ACTIVITY.length] }),
        });
        await app.handle(request, new URL('http://local/api/agent/checkin'));
      }
      // token auto-expire after the check completes (unless permanent / auto-expire off)
      if (autoExpire) {
        await adapter.run('UPDATE agents SET api_token_expires = ? WHERE id = ?', [new Date().toISOString(), ag.id]);
      }
    }
  }

  let last = Date.now(); // first Cron tick only after one full interval — the seeded state stays intact
  setInterval(async () => {
    try {
      const s = await app.getSettings();
      const ms = Math.max(1, Number(s.check_interval) || 30) * 60000;
      if (Date.now() - last >= ms) {
        last = Date.now();
        await runChecks();
      }
    } catch (e) { console.warn('[agent-sim]', e.message); }
  }, 20000).unref();
}
