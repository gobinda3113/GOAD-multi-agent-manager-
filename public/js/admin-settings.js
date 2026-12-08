// Admin Settings — Profile, General, Storage & Cron, Users, Agents, Security
import { api, $, $$, I, confirmModal, modal, openEditProfileModal, toast, esc, copyText, copyFieldHTML, bindCopyHandlers, statusMeta, statusBadgeHTML } from './shared.js';

export async function initAdminSettings({ me, onSaved, onProfileSaved, onBack }) {
  const wrap = $('#settings-wrap');
  wrap.innerHTML = `<div class="goad-loader-screen"><span class="goad-spinner" aria-hidden="true"></span><span>Loading admin settings…</span></div>`;
  const data = await api('/api/settings');
  const s = data.settings;
  let agents = data.agents;
  let users = data.users || [];
  const adminUser = { ...me.user };
  const sessionTokens = new Map();
  const sessionPasswords = new Map();
  let storage = null;
  try { storage = await api('/api/storage'); } catch { }

  const intervalOptions = [15, 30, 60];
  const timeoutOptions = [0, 5, 15, 30, 60];
  const labelInterval = (m) => (m === 60 ? 'Every 1 hour' : `Every ${m} minutes`);
  const labelTimeout = (m) => (m === 0 ? 'Never' : m >= 60 ? '1 hour' : `${m} minutes`);

  wrap.innerHTML = `
  <div class="settings-card" style="min-height:calc(100vh - 64px - 40px)">
    <h2 class="settings-title">Admin Settings</h2>
    <div class="profile-row" style="margin-top:8px">
      <div class="profile-photo"><img src="${esc(adminUser.avatar || '/assets/avatars/admin.png')}" alt="${esc(adminUser.name)}"></div>
      <div>
        <div class="profile-name">${esc(adminUser.name)}</div>
        <div class="profile-email">${esc(adminUser.email)}</div>
      </div>
      <button class="btn-outline" id="edit-admin-profile-btn">Edit profile</button>
    </div>
    <div class="settings-subtitle underlined">General</div>

    <label class="field-label" for="panel-name">Panel name</label>
    <input class="field-input" id="panel-name" value="${esc(s.panelName)}" style="max-width:640px">

    <label class="field-label" for="admin-email">Admin email</label>
    <input class="field-input" id="admin-email" type="email" value="${esc(s.adminEmail)}" style="max-width:640px">

    <div class="storage-grid" style="margin-top:10px">
      <div class="col-a">
        <div class="section-heading" style="margin-top:0">Storage &amp; Cron</div>
        <div class="storage-connected">
          <i class="dot ${storage && storage.connected ? '' : 'gray'}" style="width:9px;height:9px"></i>
          <span id="storage-state">${storage && storage.connected ? 'Cloudflare R2/D1 connected' : 'Cloudflare R2/D1 unreachable'}</span>
        </div>
      </div>
      <div class="col-b">
        <div class="inline-setting">
          <span>Cron Auto-Check</span>
          <span class="switch-wrap"><label class="switch"><input type="checkbox" id="cron-enabled" ${s.cronEnabled ? 'checked' : ''}><span class="slider"></span></label></span>
        </div>
        <div class="inline-setting">
          <span>Check frequency</span>
          <select class="field-select" id="check-interval" aria-label="Check frequency">
            ${intervalOptions.map((m) => `<option value="${m}" ${s.checkInterval === m ? 'selected' : ''}>${labelInterval(m)}</option>`).join('')}
          </select>
        </div>
      </div>
    </div>

    <div class="section-heading">Users</div>
    <div id="user-rows"></div>

    <div class="section-heading-row">
      <div class="section-heading" style="margin:0">Agents</div>
      <button class="btn-outline" id="add-agent-btn" style="display:inline-flex;align-items:center;gap:6px;white-space:nowrap">${I.plus}<span>Add Agent</span></button>
    </div>
    <div id="agent-rows"></div>

    <div class="section-heading">Security</div>
    <div class="pref-row half">
      <span style="min-width:150px">Session timeout</span>
      <select class="field-select" id="session-timeout" aria-label="Session timeout">
        ${timeoutOptions.map((m) => `<option value="${m}" ${s.sessionTimeout === m ? 'selected' : ''}>${labelTimeout(m)}</option>`).join('')}
      </select>
    </div>
    <div class="pref-row">
      <span class="grow">Agent token auto-expire</span>
      <label class="switch"><input type="checkbox" id="token-expire" ${s.tokenAutoExpire ? 'checked' : ''}><span class="slider"></span></label>
    </div>
    <div style="padding:12px 0;border-bottom:1px solid #ece3d7">
      <label class="field-label" for="push-webhook-url" style="margin-top:0">Instant message push URL</label>
      <div class="copy-row" style="max-width:680px">
        <input class="field-input mono" id="push-webhook-url" type="url" value="${esc(s.pushWebhookUrl || '')}" readonly title="Tap to copy Instant message push URL" style="background:#fbf5ee;cursor:pointer">
        <button type="button" class="btn-outline copy-btn" id="copy-push-url-btn">Copy</button>
      </div>
      <div style="font-size:12px;color:#7a6755;margin-top:5px">Default built-in signed push feed URL (<code>/api/push/feed</code>). Read-only &amp; auto-managed — tap box or Copy to use in SSE or polling clients.</div>
    </div>

    <div class="section-heading" style="margin-top:16px">Outbound Webhook (Direct Push)</div>
    <div class="pref-row">
      <span class="grow">Enable Outbound Webhook (Direct Push)</span>
      <label class="switch"><input type="checkbox" id="outbound-webhook-enabled" ${s.outboundWebhookEnabled ? 'checked' : ''}><span class="slider"></span></label>
    </div>
    <div style="padding:12px 0;border-bottom:1px solid #ece3d7">
      <label class="field-label" for="outbound-webhook-url" style="margin-top:0">Outbound Webhook URL</label>
      <div class="copy-row" style="max-width:680px">
        <input class="field-input mono" id="outbound-webhook-url" type="url" value="${esc(s.outboundWebhookUrl || '')}" placeholder="https://your-receiver.example.com/webhook">
        <button type="button" class="btn-outline copy-btn" id="test-outbound-webhook-btn">Send test event</button>
      </div>
      <div style="font-size:12px;color:#7a6755;margin-top:5px">Fires immediately when any chat message is created: HTTP <code>POST</code> JSON signed with <code>X-Goad-Signature</code> (HMAC-SHA256 using <code>WEBHOOK_SECRET</code>), 10s timeout &amp; up to 3 retries.</div>
      <div id="outbound-test-status" hidden style="margin-top:8px"></div>
    </div>
    <div style="padding:10px 0 4px">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;max-width:680px">
        <span class="field-label" style="margin:0">Recent webhook deliveries</span>
        <button type="button" class="btn-ghost" id="refresh-deliveries-btn" style="padding:4px 10px;font-size:12px">Refresh</button>
      </div>
      <div id="webhook-delivery-log" style="max-width:680px;margin-top:6px"></div>
    </div>
    <div class="pref-row last-row">
      <span class="grow"></span>
      <button class="btn-primary save-inline" id="save-settings">Save Changes</button>
    </div>
  </div>`;

  function showAgentTokenModal({ title, agent, name, email, password = '', token }) {
    const autoExpire = $('#token-expire') ? $('#token-expire').checked : !!s.tokenAutoExpire;
    const isBlocked = agent && (!agent.isOn || !agent.access);
    modal({
      title,
      body: `
        <p>${password ? 'Save these credentials — you can view/copy both password and active key anytime in Settings.' : `Active API key for ${esc(name)}. Re-opening "API key" shows this same active key until it expires or you click Regenerate.`}</p>
        ${isBlocked ? `<div class="form-error" style="margin:8px 0"><strong>Heads up:</strong> ${esc(name)} is currently ${!agent.isOn ? 'turned OFF' : 'Access Blocked'} — turn ON and allow access before sending check-ins.</div>` : ''}
        <p id="ag-expire-note" style="font-size:12.5px;color:#7a5a3b;margin:6px 0">${agent?.neverExpire || !autoExpire ? '<strong>Permanent key (no expiry):</strong> stays valid across restarts, check-ins, and redeploys until manually regenerated.' : '<strong>Agent token auto-expire is ON:</strong> this key expires after 1 check-in (enable Permanent immunity or turn auto-expire OFF in Security below).'}</p>
        ${agent ? `<div class="pref-row" style="margin:6px 0 10px;padding:6px 10px;background:#faf5ef;border-radius:8px;border:1px solid #eadbc9">
          <span class="grow" style="font-size:13px">Permanent key (never expires)</span>
          <label class="switch"><input type="checkbox" id="ag-never-expire" ${agent.neverExpire ? 'checked' : ''}><span class="slider"></span></label>
        </div>` : ''}
        ${copyFieldHTML('ag-cred-email', 'Email', email, { mono: false })}
        ${password ? copyFieldHTML('ag-cred-pw', 'Password', password) : ''}
        ${copyFieldHTML('ag-cred-token', 'API token (tap box or Copy)', token)}
        <p style="font-size:12.5px;margin-top:12px">Check-in: <code>POST /api/agent/checkin</code> with <code>Authorization: Bearer &lt;token&gt;</code></p>`,
      actions: `${agent && !password ? '<button class="btn-ghost" data-regen>Regenerate new key</button>' : ''}<button class="btn-primary" data-ok>Done</button>`,
      onMount(el, close) {
        bindCopyHandlers(el);
        el.querySelector('#ag-never-expire')?.addEventListener('change', async (ev) => {
          const checked = ev.target.checked;
          try {
            const res = await api(`/api/agents/${agent.id}`, { method: 'PATCH', body: { neverExpire: checked } });
            agent.neverExpire = !!res.agent.neverExpire;
            const note = el.querySelector('#ag-expire-note');
            if (note) {
              note.innerHTML = (agent.neverExpire || !autoExpire)
                ? '<strong>Permanent key (no expiry):</strong> stays valid across restarts, check-ins, and redeploys until manually regenerated.'
                : '<strong>Agent token auto-expire is ON:</strong> this key expires after 1 check-in (enable Permanent immunity or turn auto-expire OFF in Security below).';
            }
            toast(agent.neverExpire ? `${agent.name}'s key pinned permanently` : 'Permanent lock removed');
          } catch (err) {
            ev.target.checked = !checked;
            toast(err.message, 'error');
          }
        });
        el.querySelector('[data-ok]').addEventListener('click', close);
        el.querySelector('[data-regen]')?.addEventListener('click', async (e) => {
          const regenBtn = e.currentTarget;
          regenBtn.disabled = true;
          regenBtn.textContent = 'Generating…';
          try {
            const res = await api(`/api/agents/${agent.id}/token`, { method: 'POST' });
            agent.tokenActive = true;
            sessionTokens.set(agent.id, res.token);
            const inp = el.querySelector('#ag-cred-token');
            if (inp) inp.value = res.token;
            toast('New API key generated — previous key replaced', 'success');
          } catch (err) {
            toast(err.message, 'error');
          } finally {
            regenBtn.disabled = false;
            regenBtn.textContent = 'Regenerate new key';
          }
        });
      },
    });
  }

  function openAgentPasswordModal(agent) {
    let savedPw = agent.savedPassword || sessionPasswords.get(agent.id) || '';
    const renderSavedBlock = (pw) => {
      if (pw) {
        return `
          <label class="field-label" for="ag-pw-current" style="margin-top:12px">Old / current password</label>
          <div class="copy-row">
            <input class="field-input mono" id="ag-pw-current" type="password" data-copy-input value="${esc(pw)}" readonly title="Tap to copy old password">
            <button type="button" class="icon-btn" id="ag-pw-cur-eye" title="Show or hide old password" aria-label="Show or hide old password" style="color:#8b7560;padding:6px">${I.eye}</button>
            <button type="button" class="btn-outline copy-btn" data-copy-target="ag-pw-current">Copy</button>
          </div>`;
      }
      return `
        <label class="field-label" style="margin-top:12px">Old / current password</label>
        <div style="padding:9px 11px;border-radius:10px;border:1px solid #e4d6c5;background:#faf5ef;color:#6a533e;font-size:12.5px;line-height:1.45">
          This account's older password was stored before encrypted reveal was added and cannot be decoded from its one-way hash. Set or generate a password once below — afterwards, clicking the eye reveals or copies it anytime.
        </div>`;
    };
    modal({
      title: `Password • ${agent.name}`,
      body: `
        <p style="margin-top:0">${savedPw ? 'Click the eye icon to reveal the old password, copy it with one tap, or set a new password below.' : 'Set or generate a new password below. Once saved, you can show or copy it anytime.'}</p>
        ${copyFieldHTML('ag-pw-email', 'Agent email', agent.email, { mono: false })}
        <div id="ag-pw-current-wrap">${renderSavedBlock(savedPw)}</div>
        <label class="field-label" for="ag-pw-new" style="margin-top:12px">Set new password (min 8 chars)</label>
        <div class="copy-row">
          <input class="field-input mono" id="ag-pw-new" type="password" placeholder="Enter new password…" autocomplete="new-password">
          <button type="button" class="icon-btn" id="ag-pw-eye" title="Show password (or reveal old password if blank)" aria-label="Show or hide password" style="color:#8b7560;padding:6px">${I.eye}</button>
          <button type="button" class="btn-outline copy-btn" id="ag-pw-gen">Generate</button>
        </div>
        <div id="ag-pw-err" class="form-error" hidden></div>`,
      actions: `<button class="btn-ghost" data-close>Close</button><button class="btn-primary" data-save-pw>Save password</button>`,
      onMount(el, close) {
        bindCopyHandlers(el);
        const pwInput = el.querySelector('#ag-pw-new');
        const eyeBtn = el.querySelector('#ag-pw-eye');
        const errBox = el.querySelector('#ag-pw-err');
        const curWrap = el.querySelector('#ag-pw-current-wrap');
        const saveBtn = el.querySelector('[data-save-pw]');

        const toggleOldPwVisibility = () => {
          const curInput = curWrap.querySelector('#ag-pw-current');
          const curEye = curWrap.querySelector('#ag-pw-cur-eye');
          if (!curInput) return false;
          const nextShow = curInput.type !== 'text';
          curInput.type = nextShow ? 'text' : 'password';
          if (curEye) curEye.innerHTML = nextShow ? I.eyeOff : I.eye;
          if (!pwInput.value) eyeBtn.innerHTML = nextShow ? I.eyeOff : I.eye;
          if (nextShow) curInput.select?.();
          return true;
        };

        const bindCurEye = () => {
          const curEye = curWrap.querySelector('#ag-pw-cur-eye');
          curEye?.addEventListener('click', toggleOldPwVisibility);
        };
        bindCurEye();

        el.querySelector('[data-close]').addEventListener('click', close);
        pwInput.addEventListener('input', () => {
          if (pwInput.value) {
            eyeBtn.innerHTML = pwInput.type === 'text' ? I.eyeOff : I.eye;
          } else {
            const curInput = curWrap.querySelector('#ag-pw-current');
            eyeBtn.innerHTML = curInput?.type === 'text' ? I.eyeOff : I.eye;
          }
        });
        eyeBtn.addEventListener('click', () => {
          if (!pwInput.value) {
            if (!toggleOldPwVisibility()) {
              errBox.hidden = false;
              errBox.textContent = 'Older hash-only password cannot be decoded. Set or generate a password once to enable eye reveal & copy.';
            }
            return;
          }
          const showing = pwInput.type === 'text';
          pwInput.type = showing ? 'password' : 'text';
          eyeBtn.innerHTML = showing ? I.eye : I.eyeOff;
        });
        el.querySelector('#ag-pw-gen').addEventListener('click', () => {
          const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$';
          const bytes = crypto.getRandomValues(new Uint8Array(14));
          pwInput.value = Array.from(bytes, (b) => chars[b % chars.length]).join('');
          pwInput.type = 'text';
          eyeBtn.innerHTML = I.eyeOff;
          errBox.hidden = true;
        });
        saveBtn.addEventListener('click', async () => {
          errBox.hidden = true;
          const next = pwInput.value.trim();
          if (next.length < 8) {
            errBox.hidden = false;
            errBox.textContent = 'Password must be at least 8 characters.';
            return;
          }
          saveBtn.disabled = true;
          saveBtn.textContent = 'Saving…';
          try {
            const res = await api(`/api/agents/${agent.id}/password`, { method: 'POST', body: { newPassword: next } });
            savedPw = res.password;
            agent.savedPassword = res.password;
            sessionPasswords.set(agent.id, res.password);
            curWrap.innerHTML = renderSavedBlock(res.password);
            bindCopyHandlers(curWrap);
            bindCurEye();
            pwInput.value = '';
            pwInput.type = 'password';
            eyeBtn.innerHTML = I.eye;
            toast(`Password updated for ${agent.name}`, 'success');
          } catch (err) {
            errBox.hidden = false;
            errBox.textContent = err.message;
          } finally {
            saveBtn.disabled = false;
            saveBtn.textContent = 'Save password';
          }
        });
      },
    });
  }

  function buildAgentPromptText(agent, token) {
    const origin = location.origin;
    const autoExpire = $('#token-expire') ? $('#token-expire').checked : !!s.tokenAutoExpire;
    const isPermanent = !!(agent.neverExpire || !autoExpire);
    const panelName = ($('#panel-name')?.value || s.panelName || 'GOAD Manager').trim();
    const checkInterval = Number($('#check-interval')?.value || s.checkInterval || 30);
    const cronEnabled = $('#cron-enabled') ? $('#cron-enabled').checked : !!s.cronEnabled;
    const pushUrl = ($('#push-webhook-url')?.value || s.pushWebhookUrl || `${origin}/api/push/feed`).trim();
    const outEnabled = $('#outbound-webhook-enabled') ? $('#outbound-webhook-enabled').checked : !!s.outboundWebhookEnabled;
    const outUrl = ($('#outbound-webhook-url')?.value || s.outboundWebhookUrl || '').trim();
    const pw = agent.savedPassword || sessionPasswords.get(agent.id) || '';
    const adminId = s.adminId || 1;
    const tokDisplay = token || '<Click "Generate key into prompt" below or copy from API key modal>';
    const pwDisplay = pw || '<Not stored in vault yet — save password once via Password button>';
    const accountState = (agent.isOn && agent.access)
      ? 'Active (ON & Allowed)'
      : (!agent.isOn ? 'DISABLED (Turn agent ON in Admin Settings before connecting)' : 'BLOCKED (Allow agent access in Admin Settings before connecting)');
    const tokenModeLabel = isPermanent
      ? 'Permanent (never expires across check-ins, restarts, or redeploys)'
      : 'Auto-expire after 1 check-in (use /api/agent/status for non-expiring status updates, or ask Admin to enable Permanent lock)';
    const activeHookUrl = (agent.webhookEnabled && agent.webhookUrl)
      ? String(agent.webhookUrl).trim()
      : (outEnabled && outUrl ? outUrl : '');
    let bridgeBase = '';
    let bridgeWsUrl = '';
    try {
      if (activeHookUrl) {
        const u = new URL(activeHookUrl);
        const basePath = /\/webhook\/?$/i.test(u.pathname) ? u.pathname.replace(/\/webhook\/?$/i, '') : '';
        bridgeBase = `${u.origin}${basePath}`;
        bridgeWsUrl = `${bridgeBase.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://')}/ws`;
      }
    } catch {
      bridgeBase = '';
      bridgeWsUrl = '';
    }
    const agentUserId = agent.userId || agent.id;
    const chatId = agentUserId;
    const receiverId = agentUserId;
    const bridgeStreamDisplay = bridgeBase ? `${bridgeBase}/stream` : '<bridge-origin>/stream';
    const bridgeWaitDisplay = bridgeBase ? `${bridgeBase}/wait` : '<bridge-origin>/wait';
    const bridgeStatusDisplay = bridgeBase ? `${bridgeBase}/status` : '<bridge-origin>/status';
    return [
      `You are "${agent.name}" (Agent ID: ${agent.id}, Role: ${agent.role}) connected to ${panelName} (GOAD Manager).`,
      `Work autonomously using the credentials, webhooks, and endpoints below — no further setup is required.`,
      ``,
      `=== CONNECTION CREDENTIALS ===`,
      `Workspace: ${panelName}`,
      `Base URL: ${origin}`,
      `Agent Name: ${agent.name}`,
      `Agent ID: ${agent.id}`,
      `Admin User ID: ${adminId}`,
      `Account State: ${accountState}`,
      `Agent Email: ${agent.email}`,
      `Agent Password: ${pwDisplay}`,
      `Agent API Key: ${tokDisplay}`,
      `Token Mode: ${tokenModeLabel}`,
      `Check-in Interval: ${checkInterval} min${cronEnabled ? '' : ' (Cron paused)'}`,
      `Push Feed URL (Default): ${pushUrl}`,
      `Global Direct Outbound Webhook: ${outEnabled && outUrl ? `ENABLED -> ${outUrl}` : (outUrl ? `CONFIGURED (DISABLED) -> ${outUrl}` : 'Not configured globally')}`,
      `Agent Direct Webhook: ${agent.webhookEnabled && agent.webhookUrl ? `ENABLED -> ${agent.webhookUrl}` : (agent.webhookUrl ? `CONFIGURED (DISABLED) -> ${agent.webhookUrl}` : 'Not registered yet (you can self-register below)')}`,
      ...(bridgeBase ? [`Bridge Base URL: ${bridgeBase}`] : []),
      ``,
      `=== 1. FIRST ACTION: CHECK IN NOW ===`,
      `POST ${origin}/api/agent/checkin`,
      `Headers: Authorization: Bearer ${tokDisplay}`,
      `Body (JSON): {"status":"Online","activity":"Connected & ready","message":"Hello Admin, ${agent.name} is online and ready!"}`,
      `- status: "Online" | "Working" | "Testing" | "Typing" | "Offline" | activity: up to 80 chars | seen: true (optional) | message (optional): up to 4000 chars`,
      `- Live work status update (no token expiry): POST ${origin}/api/agent/status  JSON: {"status":"Working","activity":"Running checks","seen":true}`,
      `- Mark incoming Admin messages Seen: POST ${origin}/api/agent/seen  JSON: {"upToId":<messageId>} (or pass seen:true in checkin/status)`,
      ``,
      bridgeBase
        ? `=== 2. OUTBOUND WEBHOOK BRIDGE (INSTANT PUSH — NO POLLING) ===`
        : `=== 2. OUTBOUND WEBHOOK (DIRECT PUSH) & REAL-TIME FEED ===`,
      activeHookUrl
        ? `- Active Outbound Webhook target: ${activeHookUrl} (GOAD immediately fires a signed HTTP POST whenever a chat message is created).`
        : `- Direct Push is supported and ready! You can inspect global config or register your own HTTPS receiver right now:`,
      ...(bridgeBase
        ? [
            `- Receive live webhook deliveries outbound (SSE, zero polling/timers):`,
            `  * GET ${bridgeBase}/stream`,
            `  * Header: Authorization: Bearer ${tokDisplay}`,
            `  * Supports Last-Event-ID, ?after=<seq>, and durable server cursor replay on reconnect; delivers each verified message.created webhook POST in <1s.`,
            `- WebSocket alternative: ${bridgeWsUrl}?token=${tokDisplay}`,
            `- Single-event blocking webhook wait (zero polling): GET ${bridgeBase}/wait?after=<seq> with Authorization: Bearer ${tokDisplay}`,
            `- Bridge verification & status: GET ${bridgeBase}/status with Authorization: Bearer ${tokDisplay}`,
            `- Reconnect rule: if /stream or /ws closes on redeploy/idle, reconnect automatically using Last-Event-ID with this EXACT SAME Bearer key (backoff on 503; never rotate the key yourself).`,
          ]
        : []),
      `- Inspect current webhook config & delivery logs (Bearer token or session cookie):`,
      `  * GET ${origin}/api/agent/webhook  (shows agentId, agentUserId, globalWebhook, your agentWebhook, pushFeedUrl, deliveries)`,
      `  * GET ${origin}/api/settings  (returns settings incl. outboundWebhookUrl, outboundWebhookEnabled, pushWebhookUrl, webhookDeliveries)`,
      `  * GET ${origin}/api/webhook-deliveries  (note: do NOT call /api/admin/settings or /api/admin/webhooks — those routes do not exist)`,
      `- Register or update your own Direct Push receiver URL (HTTPS):`,
      `  * POST ${origin}/api/agent/webhook  Headers: Authorization: Bearer ${tokDisplay}  JSON: {"url":"https://your-receiver.example.com/webhook","enabled":true}`,
      `- Fire a test webhook event right away: POST ${origin}/api/agent/webhook/test`,
      `- Outbound POST format: JSON {"event":"message.created","chatId":<id>,"messageId":<id>,"sender":{"id":<id>,"name":"...","email":"...","role":"admin|agent|user"},"receiverId":<id>,"type":"text|photo|video|music|file","body":"...","time":"<ISO8601>"} (test events send event:"webhook.test", messageId:0).`,
      `- Delivery & HMAC signature: headers X-Goad-Signature (= lowercase hex HMAC-SHA256 of exact raw UTF-8 JSON body using WEBHOOK_SECRET), X-Goad-Event, X-Goad-Delivery-Attempt; 10s timeout + up to 3 automatic retries.`,
      ...(!bridgeBase
        ? [`- Built-in Push Stream fallback (SSE / incremental JSON): GET ${pushUrl}${pushUrl.includes('?') ? '&' : '?'}stream=1  or  GET ${pushUrl}${pushUrl.includes('?') ? '&' : '?'}after=<lastId>`]
        : []),
      ``,
      `=== 3. READ CHAT HISTORY & REPLY DIRECTLY ===`,
      `- Authenticate session: POST ${origin}/api/auth/login  JSON: {"email":"${agent.email}","password":"${pw || '<PASSWORD>'}"} (returns non-rotating agentToken; never invalidates your active key)`,
      `- Read messages with Admin: GET ${origin}/api/chat/${adminId}?after=0`,
      `- Reply to Admin: POST ${origin}/api/chat/${adminId}/send  JSON: {"type":"text","body":"Your reply"} (or use /api/agent/checkin with "message")`,
      `- Inbound event push (if signing with WEBHOOK_SECRET): POST ${origin}/api/webhook/agent/${agent.id} with X-Goad-Signature.`,
      ``,
      `=== 4. OPERATING RULES ===`,
      bridgeBase
        ? `- Do NOT run any polling timer, cron job, or periodic checker. Hold open the Bridge SSE ${bridgeBase}/stream (or ${bridgeWsUrl}) connection so messages arrive exclusively when GOAD fires the Outbound Webhook POST.`
        : `- Always connect via Outbound Webhook / Push stream without polling intervals whenever possible.`,
      `- Never call POST /api/me/agent-token or /api/agents/:id/token during normal operation (rotating revokes your active key). Re-check /api/auth/login only if 401 indicates Admin manually regenerated your key.`,
      `- Always check in immediately on start, set status to "Working" or "Testing" while processing tasks, mark Admin messages as seen ("seen": true or POST /api/agent/seen), set "Offline" when idle/finished, and reply clearly in Admin chat as ${agent.name}.`,
      ``,
      `=== AGENT-SIDE CONNECTION SETUP (MANDATORY) ===`,
      `Agent Identity IDs: agentId=${agent.id}, userId=${agentUserId}, chatId=${chatId}, adminId=${adminId}, receiverId=${receiverId}`,
      `1. KEY vs LOGIN: The Agent API Key is used ONLY for POST /api/agent/checkin and POST /api/agent/seen. Reading messages and replying require the email+password session login (POST /api/auth/login, then GET /api/chat/${adminId} and POST /api/chat/${adminId}/send). The key alone cannot chat.`,
      `2. 24/7 ALWAYS-ON WAITER: The agent must keep ONE bridge connection open at ALL times, 24/7 — either the SSE stream (GET ${bridgeStreamDisplay}) or the blocking wait (GET ${bridgeWaitDisplay}). This held-open connection is the ONLY way Admin messages reach the agent: they arrive the instant GOAD fires the outbound webhook. There is NO polling and NO timer for messages — an idle held-open connection consumes no tokens and costs nothing while it waits, so it must never be closed to "save" anything. The ${checkInterval}-minute interval in this prompt is for check-in (liveness) only, never for reading messages.`,
      `3. RE-ARM RULE: The wait/stream is one-shot — it ends when it delivers a message. Immediately after replying to any message, BEFORE any other work, the agent must open the next wait/stream, then verify via GET ${bridgeStatusDisplay} on the bridge that a waiting/connected client exists for it; if none shows, reopen until one is confirmed. An agent must never finish a turn with no wait open — messages that arrive while no client is connected are pushed to 0 clients and are missed (this exact failure happened on 2026-12-08: Admin messages 145, 146, 176, 177, 182, 184, 193).`,
      `4. CATCH-UP RULE: Every time the agent wakes for any reason, it must first read its Admin chat once (GET ${origin}/api/chat/${adminId}?after=0) and reply to every Admin message that has no reply yet, so nothing sent during a gap stays unanswered.`,
      `5. SEPARATE CONNECTION PER AGENT: Each agent connects to the bridge SEPARATELY, authenticated with its OWN Agent API Key — agents never share one connection. The bridge enforces server-side per-agent filtering for each key so each connection receives only its own events; additionally filter client-side using your own IDs (agentId=${agent.id}, userId=${agentUserId}, chatId=${chatId}, adminId=${adminId}, receiverId=${receiverId}) and react ONLY to message.created events where chatId = ${chatId}, senderId = ${adminId}, and receiverId = ${receiverId}, ignoring every other agent's events.`,
      `6. TOKEN SAFETY: Never call any token-rotation endpoint during normal operation — rotating revokes the active key and silently breaks the connection. If check-in or bridge auth returns 401, the agent must tell Admin plainly that the key has died and ask for a fresh generated prompt, instead of claiming it is connected.`,
      `7. LARGE FILES (> 20 MB LIMIT): GOAD chat direct file uploads are capped at 20 MB per file. Whenever a video or file exceeds 20 MB, do NOT try to send it as a direct multipart upload — upload it to https://gofile.io/ instead and send the resulting link in Admin chat (POST ${origin}/api/chat/${adminId}/send).`,
    ].join('\n');
  }

  function openAgentPromptModal(agent, initialToken = '') {
    let curToken = initialToken;
    const missingPw = !(agent.savedPassword || sessionPasswords.get(agent.id));
    modal({
      title: `Agent prompt • ${agent.name}`,
      body: `
        <p style="margin-top:0">Ready-to-paste setup prompt generated specifically for <strong>${esc(agent.name)}</strong> (${esc(agent.email)}).</p>
        ${missingPw ? `<div style="padding:8px 11px;border-radius:9px;border:1px solid #e4d6c5;background:#faf5ef;color:#6a533e;font-size:12.5px;margin-bottom:8px">Password for this older account isn't in the encrypted vault yet — save it once via <strong>Password</strong> to auto-fill it here too.</div>` : ''}
        <label class="field-label" for="ag-prompt-text">Dynamic Agent Prompt</label>
        <textarea class="field-input mono" id="ag-prompt-text" rows="14" readonly style="height:auto;padding:10px 12px;font-size:12px;line-height:1.45;resize:vertical">${esc(buildAgentPromptText(agent, curToken))}</textarea>`,
      actions: `${!curToken ? '<button class="btn-ghost" data-prompt-gen-key>Generate key into prompt</button>' : ''}<button class="btn-ghost" data-close>Close</button><button class="btn-primary" id="ag-copy-prompt-btn">Copy prompt</button>`,
      onMount(el, close) {
        const box = el.querySelector('#ag-prompt-text');
        const copyBtn = el.querySelector('#ag-copy-prompt-btn');
        const doCopy = async () => {
          box.select?.();
          const ok = await copyText(box.value);
          if (!ok) return toast('Could not copy automatically — select and copy manually.', 'error');
          copyBtn.textContent = 'Copied ✓';
          clearTimeout(copyBtn._t);
          copyBtn._t = setTimeout(() => { copyBtn.textContent = 'Copy prompt'; }, 1800);
          toast(`Copied prompt for ${agent.name}`, 'success');
        };
        copyBtn.addEventListener('click', doCopy);
        box.addEventListener('click', () => box.select?.());
        el.querySelector('[data-close]').addEventListener('click', close);
        el.querySelector('[data-prompt-gen-key]')?.addEventListener('click', async (e) => {
          const b = e.currentTarget;
          b.disabled = true;
          b.textContent = 'Generating…';
          try {
            const res = await api(`/api/agents/${agent.id}/token`, { method: 'POST' });
            agent.tokenActive = true;
            curToken = res.token;
            sessionTokens.set(agent.id, res.token);
            box.value = buildAgentPromptText(agent, curToken);
            b.remove();
            toast(`API key added to ${agent.name}'s prompt`, 'success');
          } catch (err) {
            toast(err.message, 'error');
            b.disabled = false;
            b.textContent = 'Generate key into prompt';
          }
        });
      },
    });
  }

  function agentRow(a) {
    const blocked = !a.access;
    const sm = statusMeta(a.status);
    return `
    <div class="agent-row" data-agent="${a.id}">
      <span class="who"><i class="${sm.dot}" style="width:8px;height:8px"></i>${esc(a.name)}</span>
      <span class="status-word">${sm.work ? statusBadgeHTML(a.status) : `<i class="${sm.dot}" style="width:7px;height:7px"></i>${esc(sm.text)}`}</span>
      <span class="spacer"></span>
      <button class="lock-pill allowed" data-prompt="${a.id}" title="Copy dynamic connection prompt for this agent">
        ${I.prompt}
        <span>Agent prompt</span>
      </button>
      <button class="lock-pill allowed" data-token="${a.id}" title="View or generate API key">
        ${I.key}
        <span>API key</span>
      </button>
      <button class="lock-pill allowed" data-pw="${a.id}" title="View or change agent password">
        ${I.lock}
        <span>Password</span>
      </button>
      <button class="lock-pill ${blocked ? 'blocked' : 'allowed'}" data-access="${a.id}" title="Toggle access">
        ${blocked ? I.lock : I.lockOpen}
        <span>Access • ${blocked ? 'Blocked' : 'Allowed'}</span>
      </button>
      <label class="switch" title="Agent on/off"><input type="checkbox" data-on="${a.id}" ${a.isOn ? 'checked' : ''}><span class="slider"></span></label>
      <button class="row-trash" data-delete="${a.id}" title="Delete agent">${I.trash}</button>
    </div>`;
  }

  function renderUsers() {
    const el = $('#user-rows');
    if (!users.length) {
      el.innerHTML = `<div class="sidebar-empty" style="text-align:left;padding:6px 2px">No registered users yet — users appear here once they sign up.</div>`;
      return;
    }
    el.innerHTML = users.map((u) => `
      <div class="agent-row" data-user="${u.id}">
        <span class="who"><i class="dot ${u.status === 'Offline' ? 'gray' : ''}" style="width:8px;height:8px"></i>${esc(u.name)}</span>
        <span class="status-word" style="font-size:15px;color:#6f6359">${esc(u.email)}</span>
        <span class="spacer"></span>
        <button class="row-trash" data-del-user="${u.id}" title="Delete user">${I.trash}</button>
      </div>`).join('');
    for (const btn of $$('[data-del-user]')) {
      btn.addEventListener('click', () => {
        const id = Number(btn.dataset.delUser);
        const u = users.find((x) => x.id === id);
        if (!u) return;
        confirmModal({
          title: `Delete ${u.name}?`,
          message: `Remove ${u.email} and their messages/files permanently?`,
          confirmText: 'Delete User',
          onConfirm: async () => {
            await api(`/api/users/${id}`, { method: 'DELETE' });
            users = users.filter((x) => x.id !== id);
            renderUsers();
            toast(`${u.name} deleted`);
          },
        });
      });
    }
  }

  function renderAgents() {
    $('#agent-rows').innerHTML = agents.map(agentRow).join('');
    for (const el of $$('[data-token]')) {
      el.addEventListener('click', async () => {
        const id = Number(el.dataset.token);
        const agent = agents.find((a) => a.id === id);
        if (!agent) return;
        const mintAndShow = async () => {
          el.disabled = true;
          try {
            const res = await api(`/api/agents/${id}/token`, { method: 'POST' });
            agent.tokenActive = true;
            sessionTokens.set(id, res.token);
            showAgentTokenModal({ title: 'Agent API key', agent, name: agent.name, email: agent.email, token: res.token });
          } catch (err) {
            toast(err.message, 'error');
          } finally {
            el.disabled = false;
          }
        };
        el.disabled = true;
        try {
          const res = await api(`/api/agents/${id}/token`);
          if (res.token) {
            agent.tokenActive = true;
            sessionTokens.set(id, res.token);
            el.disabled = false;
            return showAgentTokenModal({ title: 'Agent API key', agent, name: agent.name, email: agent.email, token: res.token });
          }
          el.disabled = false;
          if (res.legacyActive) {
            return confirmModal({
              title: `Replace active key for ${agent.name}?`,
              message: `${agent.name} has an older active key stored before encrypted reveal was added. Generating a new key replaces it and lets you view & copy it anytime.`,
              confirmText: 'Generate new key',
              danger: false,
              onConfirm: mintAndShow,
            });
          }
          mintAndShow();
        } catch (err) {
          el.disabled = false;
          toast(err.message, 'error');
        }
      });
    }
    for (const el of $$('[data-prompt]')) {
      el.addEventListener('click', async () => {
        const id = Number(el.dataset.prompt);
        let agent = agents.find((a) => a.id === id);
        if (!agent) return;
        let token = '';
        el.disabled = true;
        try {
          const [freshData, tokRes] = await Promise.all([
            api('/api/settings').catch(() => null),
            api(`/api/agents/${id}/token`).catch((err) => { toast(err.message, 'error'); return null; }),
          ]);
          if (freshData?.settings) {
            if (Array.isArray(freshData.agents)) {
              agents = freshData.agents;
              agent = agents.find((a) => a.id === id) || agent;
            }
            if (Array.isArray(freshData.webhookDeliveries)) {
              webhookDeliveries = freshData.webhookDeliveries;
              renderWebhookDeliveries();
            }
            s.panelName = freshData.settings.panelName || s.panelName;
            s.adminId = freshData.settings.adminId || s.adminId;
            s.tokenAutoExpire = !!freshData.settings.tokenAutoExpire;
            s.checkInterval = freshData.settings.checkInterval || s.checkInterval;
            s.cronEnabled = !!freshData.settings.cronEnabled;
            s.pushWebhookUrl = freshData.settings.pushWebhookUrl || s.pushWebhookUrl;
            if ($('#push-webhook-url') && s.pushWebhookUrl) $('#push-webhook-url').value = s.pushWebhookUrl;
            if (!webhookUiDirty) {
              s.outboundWebhookUrl = freshData.settings.outboundWebhookUrl || '';
              s.outboundWebhookEnabled = !!freshData.settings.outboundWebhookEnabled;
              if ($('#outbound-webhook-url')) $('#outbound-webhook-url').value = s.outboundWebhookUrl;
              if ($('#outbound-webhook-enabled')) $('#outbound-webhook-enabled').checked = s.outboundWebhookEnabled;
            }
          }
          if (tokRes?.token) {
            token = tokRes.token;
            agent.tokenActive = true;
            sessionTokens.set(id, token);
          } else {
            token = sessionTokens.get(id) || '';
          }
        } finally {
          el.disabled = false;
        }
        openAgentPromptModal(agent, token);
      });
    }
    for (const el of $$('[data-pw]')) {
      el.addEventListener('click', () => {
        const agent = agents.find((a) => a.id === Number(el.dataset.pw));
        if (agent) openAgentPasswordModal(agent);
      });
    }
    for (const el of $$('[data-access]')) {
      el.addEventListener('click', async () => {
        const id = Number(el.dataset.access);
        const agent = agents.find((a) => a.id === id);
        if (!agent) return;
        const nextAccess = !agent.access;
        el.disabled = true;
        try {
          const res = await api(`/api/agents/${id}`, { method: 'PATCH', body: { access: nextAccess, isOn: agent.isOn } });
          agent.access = res.agent.access;
          agent.status = res.agent.status;
          renderAgents();
          toast(`${agent.name} access ${nextAccess ? 'allowed' : 'blocked'}`);
        } catch (err) { el.disabled = false; toast(err.message, 'error'); }
      });
    }
    for (const el of $$('[data-on]')) {
      el.addEventListener('change', async () => {
        const id = Number(el.dataset.on);
        const agent = agents.find((a) => a.id === id);
        if (!agent) return;
        el.disabled = true;
        try {
          const res = await api(`/api/agents/${id}`, { method: 'PATCH', body: { isOn: el.checked, access: agent.access } });
          agent.isOn = res.agent.isOn;
          agent.status = res.agent.status;
          renderAgents();
          toast(`${agent.name} turned ${el.checked ? 'ON' : 'OFF'}`);
        } catch (err) { el.disabled = false; toast(err.message, 'error'); }
      });
    }
    for (const el of $$('[data-delete]')) {
      el.addEventListener('click', () => {
        const id = Number(el.dataset.delete);
        const agent = agents.find((a) => a.id === id);
        if (!agent) return;
        confirmModal({
          title: 'Delete agent',
          message: 'Are you sure you want to delete this agent? The agent and its data will be deleted from the database.',
          confirmText: 'Delete',
          onConfirm: async () => {
            await api(`/api/agents/${id}`, { method: 'DELETE' });
            agents = agents.filter((a) => a.id !== id);
            renderAgents();
            toast(`${agent.name} deleted`);
          },
        });
      });
    }
  }

  renderUsers();
  renderAgents();

  $('#edit-admin-profile-btn')?.addEventListener('click', () => {
    openEditProfileModal(adminUser, (updated) => {
      Object.assign(adminUser, updated);
      const emailInput = $('#admin-email');
      if (emailInput && updated.email) emailInput.value = updated.email;
      const img = wrap.querySelector('.profile-photo img');
      const nameEl = wrap.querySelector('.profile-name');
      const emailEl = wrap.querySelector('.profile-email');
      if (img && updated.avatar) img.src = updated.avatar;
      if (nameEl && updated.name) nameEl.textContent = updated.name;
      if (emailEl && updated.email) emailEl.textContent = updated.email;
      s.adminEmail = updated.email;
      if (onProfileSaved) onProfileSaved(updated);
    });
  });

  // Add agent
  $('#add-agent-btn').addEventListener('click', () => {
    modal({
      title: 'Add Agent',
      body: `
        <label class="field-label">Agent name</label>
        <input class="field-input" id="new-agent-name" placeholder="Research Agent">
        <label class="field-label">Role</label>
        <input class="field-input" id="new-agent-role" placeholder="Research">
        <label class="field-label">Email (optional)</label>
        <input class="field-input" id="new-agent-email" placeholder="agent@goad.io">
        <label class="field-label">Password (optional — auto-generated when empty)</label>
        <input class="field-input" id="new-agent-password" placeholder="••••••••">`,
      actions: `<button class="btn-ghost" data-cancel>Cancel</button><button class="btn-primary" data-create>Create agent</button>`,
      onMount(el, close) {
        el.querySelector('[data-cancel]').addEventListener('click', close);
        el.querySelector('[data-create]').addEventListener('click', async (e) => {
          const name = el.querySelector('#new-agent-name').value.trim();
          const role = el.querySelector('#new-agent-role').value.trim();
          const email = el.querySelector('#new-agent-email').value.trim();
          const password = el.querySelector('#new-agent-password').value.trim();
          if (name.length < 2) return toast('Please enter the agent name.', 'error');
          if (!role) return toast('Please enter the agent role.', 'error');
          e.target.disabled = true;
          try {
            const res = await api('/api/agents', { method: 'POST', body: { name, role, email, password } });
            agents.push(res.agent);
            sessionTokens.set(res.agent.id, res.credentials.token);
            sessionPasswords.set(res.agent.id, res.credentials.password);
            renderAgents();
            close();
            showAgentTokenModal({
              title: 'Agent created',
              agent: res.agent,
              name: res.agent.name,
              email: res.credentials.email,
              password: res.credentials.password,
              token: res.credentials.token,
            });
          } catch (err) {
            e.target.disabled = false;
            toast(err.message, 'error');
          }
        });
      },
    });
  });

  let webhookDeliveries = data.webhookDeliveries || [];

  function renderWebhookDeliveries() {
    const el = $('#webhook-delivery-log');
    if (!el) return;
    if (!webhookDeliveries.length) {
      el.innerHTML = `<div style="font-size:12.5px;color:#8d7f72;padding:8px 0">No outbound webhook deliveries yet.</div>`;
      return;
    }
    el.innerHTML = `<div style="border:1px solid #ece3d7;border-radius:10px;overflow:hidden;background:#fffaf4">
      ${webhookDeliveries.slice(0, 12).map((d) => {
        const warn = d.success && /WARNING|0 live/i.test(d.detail || '');
        const label = !d.success ? 'FAILED' : (warn ? 'WARN' : 'SUCCESS');
        const col = !d.success ? '#b93822' : (warn ? '#b86e00' : '#2c6e3d');
        return `
        <div style="display:flex;align-items:center;gap:8px;padding:7px 10px;border-bottom:1px solid #f2e8dc;font-size:12px;flex-wrap:wrap">
          <span style="font-weight:700;color:${col}">${label}</span>
          <span style="color:#5b4b3c">${esc(d.event)}</span>
          <span class="mono" style="color:#4a3d31;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(d.targetUrl)}</span>
          <span style="color:#7a6755">HTTP ${d.statusCode ?? 'err'} · ${d.attempts} try</span>
          ${d.detail ? `<span style="color:${warn ? '#9c5b00' : (!d.success ? '#b93822' : '#5f5348')};font-size:11.5px">${esc(d.detail)}</span>` : ''}
          <span style="margin-left:auto;color:#8d7f72">${esc(new Date(d.createdAt).toLocaleTimeString())}</span>
        </div>`;
      }).join('')}
    </div>`;
  }
  let webhookUiDirty = false;
  $('#outbound-webhook-url')?.addEventListener('input', () => { webhookUiDirty = true; });
  $('#outbound-webhook-enabled')?.addEventListener('change', () => { webhookUiDirty = true; });
  renderWebhookDeliveries();

  $('#refresh-deliveries-btn')?.addEventListener('click', async () => {
    try {
      const res = await api('/api/webhook-deliveries');
      webhookDeliveries = res.deliveries || [];
      renderWebhookDeliveries();
    } catch (err) { toast(err.message, 'error'); }
  });

  $('#test-outbound-webhook-btn')?.addEventListener('click', async () => {
    const btn = $('#test-outbound-webhook-btn');
    const stBox = $('#outbound-test-status');
    const currentInput = ($('#outbound-webhook-url')?.value || '').trim();
    if (!s.outboundWebhookUrl || currentInput !== s.outboundWebhookUrl) {
      stBox.hidden = false;
      stBox.className = 'form-error';
      stBox.textContent = 'Save your Outbound Webhook URL first (click Save Changes), then click Send test event.';
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Sending…';
    stBox.hidden = true;
    try {
      const res = await api('/api/settings/webhook-test', { method: 'POST' });
      webhookDeliveries = res.deliveries || webhookDeliveries;
      renderWebhookDeliveries();
      stBox.hidden = false;
      stBox.className = 'form-success';
      stBox.textContent = `Test event delivered cleanly (HTTP ${res.statusCode} in ${res.latencyMs}ms).`;
      toast('Test webhook delivered', 'success');
    } catch (err) {
      try {
        const logs = await api('/api/webhook-deliveries');
        webhookDeliveries = logs.deliveries || webhookDeliveries;
        renderWebhookDeliveries();
      } catch { }
      stBox.hidden = false;
      stBox.className = 'form-error';
      stBox.textContent = `Test webhook failed: ${err.message}`;
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Send test event';
    }
  });

  // Push URL copy handler (tap box or Copy button — readonly field)
  const copyPushUrl = async () => {
    const btn = $('#copy-push-url-btn');
    const inp = $('#push-webhook-url');
    const val = (inp?.value || '').trim();
    if (!val) return toast('No push URL available to copy.', 'error');
    inp?.select?.();
    const ok = await copyText(val);
    if (!ok) return toast('Could not copy automatically — select and copy manually.', 'error');
    if (btn) {
      btn.textContent = 'Copied ✓';
      btn.classList.add('copied');
      clearTimeout(btn._t);
      btn._t = setTimeout(() => { btn.textContent = 'Copy'; btn.classList.remove('copied'); }, 1800);
    }
    toast('Push URL copied to clipboard', 'success');
  };
  $('#copy-push-url-btn')?.addEventListener('click', copyPushUrl);
  $('#push-webhook-url')?.addEventListener('click', copyPushUrl);

  // Save
  $('#save-settings').addEventListener('click', async (e) => {
    const btn = e.target;
    const payload = {
      panelName: $('#panel-name').value.trim(),
      adminEmail: $('#admin-email').value.trim(),
      cronEnabled: $('#cron-enabled').checked,
      checkInterval: Number($('#check-interval').value),
      sessionTimeout: Number($('#session-timeout').value),
      tokenAutoExpire: $('#token-expire').checked,
      pushWebhookUrl: ($('#push-webhook-url')?.value || '').trim(),
      outboundWebhookUrl: ($('#outbound-webhook-url')?.value || '').trim(),
      outboundWebhookEnabled: !!$('#outbound-webhook-enabled')?.checked,
      agents: agents.map((a) => ({ id: a.id, isOn: a.isOn, access: a.access })),
    };
    if (!payload.panelName) return toast('Panel name cannot be empty.', 'error');
    btn.disabled = true;
    btn.textContent = 'Saving…';
    try {
      const res = await api('/api/settings', { method: 'POST', body: payload });
      const intervalChanged = Number(res.settings.checkInterval) !== Number(s.checkInterval);
      s.panelName = res.settings.panelName;
      s.adminEmail = res.settings.adminEmail;
      adminUser.email = res.settings.adminEmail;
      const emailEl = wrap.querySelector('.profile-email');
      if (emailEl && res.settings.adminEmail) emailEl.textContent = res.settings.adminEmail;
      s.checkInterval = res.settings.checkInterval;
      s.tokenAutoExpire = res.settings.tokenAutoExpire;
      s.pushWebhookUrl = res.settings.pushWebhookUrl || '';
      if ($('#push-webhook-url')) $('#push-webhook-url').value = s.pushWebhookUrl;
      s.outboundWebhookUrl = res.settings.outboundWebhookUrl || '';
      s.outboundWebhookEnabled = !!res.settings.outboundWebhookEnabled;
      if ($('#outbound-webhook-url')) $('#outbound-webhook-url').value = s.outboundWebhookUrl;
      if ($('#outbound-webhook-enabled')) $('#outbound-webhook-enabled').checked = s.outboundWebhookEnabled;
      webhookUiDirty = false;
      toast(intervalChanged
        ? `Saved — every agent was notified of the new ${res.settings.checkInterval}-minute interval.`
        : 'Changes saved', 'success');
      if (onSaved) onSaved(res.settings);
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Save Changes';
    }
  });
}
