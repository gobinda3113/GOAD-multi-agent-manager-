// User Settings — profile, change password, preferences (matches reference image)
import { api, $, $$, I, modal, openEditProfileModal, toast, esc, copyFieldHTML, bindCopyHandlers } from './shared.js';

export async function initUserSettings({ me, onSaved, onBack }) {
  const wrap = $('#settings-wrap');
  wrap.innerHTML = `<div class="goad-loader-screen"><span class="goad-spinner" aria-hidden="true"></span><span>Loading settings…</span></div>`;
  const boot = await api('/api/me');
  const user = boot.user;
  const isAgent = user.role === 'agent';

  wrap.innerHTML = `
  <div class="settings-card">
    <h2 class="settings-title">Settings</h2>
    <div class="profile-row">
      <div class="profile-photo"><img src="${esc(user.avatar || '/assets/avatars/user-default.svg')}" alt="${esc(user.name)}"></div>
      <div>
        <div class="profile-name">${esc(user.name)}</div>
        <div class="profile-email">${esc(user.email)}</div>
      </div>
      <button class="btn-outline" id="edit-profile-btn">Edit profile</button>
    </div>

    <div class="section-heading" style="margin-top:6px">Change Password</div>
    ${passwordRow('Current password', 'pw-current')}
    ${passwordRow('New password', 'pw-new')}
    ${passwordRow('Confirm password', 'pw-confirm')}
    <div id="pw-msg" class="form-success" hidden></div>
    <div id="pw-err" class="form-error" hidden></div>

    <div class="section-heading">Preferences</div>
    <div class="pref-row">
      <span class="grow">Email notifications</span>
      <label class="switch"><input type="checkbox" id="pref-email" ${user.emailNotifications ? 'checked' : ''}><span class="slider"></span></label>
    </div>
    <div class="pref-row">
      <span class="grow">Online status</span>
      <label class="switch"><input type="checkbox" id="pref-online" ${user.onlineStatus ? 'checked' : ''}><span class="slider"></span></label>
    </div>
    <div id="pref-msg" class="form-success" hidden></div>

    <div class="settings-actions" style="gap:10px">
      ${isAgent ? `<button class="btn-outline" id="agent-token-btn" style="margin-right:auto;display:inline-flex;align-items:center;gap:7px">${I.key}<span>Show API token</span></button>` : ''}
      <button class="btn-primary" id="save-changes">Save Changes</button>
    </div>
  </div>`;

  function passwordRow(label, id) {
    return `<div class="pref-row">
      <span style="min-width:180px">${label}</span>
      <input class="field-input" id="${id}" type="password" style="border:0;background:transparent;height:auto;padding:0;max-width:520px" placeholder="••••••••">
      <button class="icon-btn" style="margin-left:auto;color:#9b7a5f" data-show="${id}" title="Show">${I.eye}</button>
    </div>`;
  }

  for (const btn of $$('[data-show]')) {
    btn.addEventListener('click', () => {
      const input = document.getElementById(btn.dataset.show);
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      btn.innerHTML = showing ? I.eye : I.eyeOff;
    });
  }

  // Edit profile
  $('#edit-profile-btn').addEventListener('click', () => openEditProfileModal(user, (updated) => {
    Object.assign(user, updated);
    const img = wrap.querySelector('.profile-photo img');
    const nameEl = wrap.querySelector('.profile-name');
    const emailEl = wrap.querySelector('.profile-email');
    if (img && updated.avatar) img.src = updated.avatar;
    if (nameEl && updated.name) nameEl.textContent = updated.name;
    if (emailEl && updated.email) emailEl.textContent = updated.email;
    if (onSaved) onSaved(updated);
  }));

  if (!isAgent) {
    // Change password is submitted together with Save Changes
  }

  // API token (agents only)
  let cachedAgentToken = null;
  $('#agent-token-btn')?.addEventListener('click', async () => {
    try {
      if (!cachedAgentToken) {
        const res = await api('/api/me/agent-token');
        if (res.token) {
          cachedAgentToken = res.token;
        } else {
          const postRes = await api('/api/me/agent-token', { method: 'POST' });
          cachedAgentToken = postRes.token;
        }
      }
      modal({
        title: 'Agent API token',
        body: `<p>Use this permanent API token for check-ins and the Outbound Webhook Bridge (only expires after 1 check-in if Admin turns “Agent token auto-expire” ON without a permanent lock).</p>
          ${copyFieldHTML('me-agent-token', 'API token (tap box or Copy)', cachedAgentToken)}`,
        actions: `<button class="btn-ghost" data-regen>Regenerate</button><button class="btn-primary" data-ok>Done</button>`,
        onMount(el, close) {
          bindCopyHandlers(el);
          el.querySelector('[data-ok]').addEventListener('click', close);
          el.querySelector('[data-regen]')?.addEventListener('click', async (e) => {
            const b = e.currentTarget;
            b.disabled = true;
            try {
              const res = await api('/api/me/agent-token', { method: 'POST' });
              cachedAgentToken = res.token;
              const inp = el.querySelector('#me-agent-token');
              if (inp) inp.value = cachedAgentToken;
              toast('New token generated', 'success');
            } catch (err) { toast(err.message, 'error'); }
            finally { b.disabled = false; }
          });
        },
      });
    } catch (err) { toast(err.message, 'error'); }
  });

  // Save
  $('#save-changes').addEventListener('click', async (e) => {
    const btn = e.target;
    btn.disabled = true;
    btn.textContent = 'Saving…';
    $('#pw-msg').hidden = true;
    $('#pw-err').hidden = true;
    $('#pref-msg').hidden = true;
    const current = $('#pw-current').value;
    const next = $('#pw-new').value;
    const confirm = $('#pw-confirm').value;
    try {
      const res = await api('/api/preferences', {
        method: 'POST',
        body: {
          emailNotifications: $('#pref-email').checked,
          onlineStatus: $('#pref-online').checked,
        },
      });
      Object.assign(user, res.user);
      if (current || next || confirm) {
        if (!current) throw new Error('Enter your current password to change it.');
        if (next.length < 8) throw new Error('New password must be at least 8 characters.');
        if (next !== confirm) throw new Error('New passwords do not match.');
        const pwRes = await api('/api/auth/change-password', { method: 'POST', body: { current, newPassword: next, confirm } });
        $('#pw-current').value = '';
        $('#pw-new').value = '';
        $('#pw-confirm').value = '';
        const ok = $('#pw-msg');
        ok.hidden = false;
        ok.textContent = pwRes?.requireRelogin
          ? 'Password changed — please sign in again.'
          : 'Password changed successfully.';
        if (pwRes?.requireRelogin) {
          toast('Password changed — please sign in again', 'success');
          setTimeout(() => location.replace('/login?pw=changed'), 1500);
          return;
        }
      }
      user.emailNotifications = $('#pref-email').checked;
      user.onlineStatus = $('#pref-online').checked;
      const prefMsg = $('#pref-msg');
      prefMsg.hidden = false;
      prefMsg.textContent = 'Preferences saved.';
      if (onSaved) onSaved(user);
      toast('Changes saved', 'success');
    } catch (err) {
      const box = err.message.includes('password') || err.message.includes('Password') ? $('#pw-err') : $('#pw-err');
      box.hidden = false;
      box.textContent = err.message;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Save Changes';
    }
  });
}
