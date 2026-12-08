// GOAD v3.0 — app controller (Admin Panel, User Dashboard, Settings screens)
import { api, $, $$, I, LOGO_INLINE, topbarHTML, fmtStorageLabel, toast, esc, openProfileMenu, renderSidebar } from './shared.js';
import { initChat } from './chat.js';
import { initAdminSettings } from './admin-settings.js';
import { initUserSettings } from './user-settings.js';

function refreshWorkspace() {
  if (document.body.dataset.screen) {
    showChat();
  } else if (chatState && typeof chatState.refresh === 'function') {
    chatState.refresh();
    toast('Refreshed');
  } else {
    showChat();
  }
}

$('#rail').innerHTML = LOGO_INLINE;
$('#rail').style.cursor = 'pointer';
$('#rail').title = 'Refresh workspace';
$('#rail').addEventListener('click', refreshWorkspace);

const me = await api('/api/me').catch(() => null);
if (!me) {
  location.replace('/login');
  throw new Error('redirecting');
}

const isAdmin = me.user.role === 'admin';
let settings = me.settings;
let storage = null;
let chatState = null;

document.title = `GOAD — ${isAdmin ? 'Admin Panel' : 'User Dashboard'}`;

// Enforce inactivity timeout matching Admin Settings -> Security -> Session timeout
let idleTimer = null;
function scheduleIdleLogout() {
  clearTimeout(idleTimer);
  const mins = Number(settings?.sessionTimeout);
  if (!mins || mins <= 0) return;
  idleTimer = setTimeout(async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    location.replace('/login?expired=1');
  }, mins * 60 * 1000);
}
for (const ev of ['pointerdown', 'keydown', 'input', 'scroll']) {
  window.addEventListener(ev, scheduleIdleLogout, { passive: true });
}
scheduleIdleLogout();

// ── topbar ──────────────────────────────────────────────────────────────
function openSettingsPage() {
  const target = isAdmin ? '/admin/settings' : '/settings';
  history.pushState({}, '', target);
  route();
}

function renderTopbar(title) {
  $('#topbar').innerHTML = topbarHTML({ title, isAdmin, user: me.user, storage: storage || { limitGb: 9 } });
  $('#topbar-logo')?.addEventListener('click', refreshWorkspace);
  const gear = $('#gear-btn');
  gear?.addEventListener('click', openSettingsPage);
  $('#profile-avatar-btn')?.addEventListener('click', (e) => {
    openProfileMenu(e.currentTarget, me.user, async (act) => {
      if (act === 'settings') openSettingsPage();
      if (act === 'logout') {
        await api('/api/auth/logout', { method: 'POST' });
        location.replace('/login');
      }
    });
  });
  if (isAdmin) {
    const st = fmtStorageLabel(storage);
    const usedEl = $('#storage-used');
    const leftEl = $('#storage-left');
    const fillEl = $('#storage-fill');
    if (usedEl) usedEl.textContent = st.usedText;
    if (leftEl) leftEl.textContent = `${st.leftGb} GB left`;
    if (fillEl) fillEl.style.width = storage ? `${Math.max(2, storage.percent)}%` : '2%';
  }
  for (const el of $$('[data-icon]')) el.innerHTML = I[el.dataset.icon] || '';
}

if (isAdmin) api('/api/storage').then((s) => { storage = s; applyStorageToTopbar(); }).catch(() => {});
function applyStorageToTopbar() {
  if (!storage) return;
  const st = fmtStorageLabel(storage);
  const usedEl = $('#storage-used');
  const leftEl = $('#storage-left');
  const fillEl = $('#storage-fill');
  const metaEl = $('#cron-meta');
  if (usedEl) usedEl.textContent = st.usedText;
  if (leftEl) leftEl.textContent = `${st.leftGb} GB left`;
  if (fillEl) fillEl.style.width = `${Math.max(2, storage.percent)}%`;
  if (metaEl) metaEl.textContent = `Cloudflare R2/D1 • Cron Auto-Check every ${String(storage.cron || '').replace('Every ', '').replace(' minutes', 'm').replace(' hour', 'h')}`;
}

// ── chat screens ────────────────────────────────────────────────────────
function chatShellHTML(withSidebar) {
  return `
  <div class="chat-layout${withSidebar ? ' has-sidebar' : ''}" id="chat-layout">
    ${withSidebar ? `
    <aside class="sidebar">
      <div class="search-box">${I.search}<input id="agent-search" type="search" placeholder="Search users or agents…" aria-label="Search users or agents"></div>
      <div class="agent-list" id="agent-list"></div>
    </aside>` : ''}
    <section class="chat-panel">
      <div class="chat-header" id="chat-header"></div>
      <div class="chat-messages" id="chat-messages"></div>
      <div class="reply-bar" id="reply-bar" hidden></div>
      <form class="composer" id="composer" autocomplete="off">
        <div class="composer-icons">
          <button type="button" class="icon-btn" id="attach-btn" title="Attach" aria-label="Attach">${I.paperclip}</button>
          <button type="button" class="icon-btn" id="record-video-btn" title="Record video" aria-label="Record video">${I.video}</button>
          <button type="button" class="icon-btn" id="record-audio-btn" title="Record voice note" aria-label="Record voice note">${I.mic}</button>
        </div>
        <input class="composer-input" id="composer-input" placeholder="Type a message…" aria-label="Message">
        <button class="send-btn" type="submit" id="send-btn">${I.send}<span>Send</span></button>
      </form>
      <div class="voice-composer" id="voice-composer" hidden>
        <button type="button" class="voice-trash-btn" id="voice-discard-btn" title="Discard recording" aria-label="Discard recording">${I.trash}</button>
        <div class="voice-pill">
          <span class="rec-dot" id="voice-rec-dot"></span>
          <div class="voice-live-wave" id="voice-live-wave" aria-hidden="true"></div>
          <span class="voice-timer" id="voice-timer">0:00.00</span>
        </div>
        <button type="button" class="voice-pause-btn" id="voice-pause-btn" title="Pause or resume recording" aria-label="Pause or resume recording">${I.pause}</button>
        <button type="button" class="voice-send-btn" id="voice-send-btn" title="Send voice note" aria-label="Send voice note">${I.send}</button>
      </div>
    </section>
  </div>`;
}

function cleanupView() {
  if (window.__goadChatCleanup) { window.__goadChatCleanup(); window.__goadChatCleanup = null; }
}

async function showChat() {
  cleanupView();
  delete document.body.dataset.screen;
  renderTopbar(isAdmin ? (settings.panelName || 'Admin Panel') : 'User Dashboard');
  $('#view').innerHTML = chatShellHTML(isAdmin);
  chatState = initChat({
    me: me.user,
    isAdmin,
    onStorage: (s) => { storage = s; applyStorageToTopbar(); },
  });
  history.replaceState({}, '', isAdmin ? '/admin' : '/dashboard');
}

// ── settings screens ────────────────────────────────────────────────────
async function showAdminSettings() {
  cleanupView();
  renderTopbar(settings.panelName || 'Admin Panel');
  document.body.dataset.screen = 'admin-settings';
  $('#view').innerHTML = `<div class="settings-wrap" id="settings-wrap"></div>`;
  await initAdminSettings({
    me,
    onSaved: (s) => { settings = s; if (s.adminEmail) me.user.email = s.adminEmail; scheduleIdleLogout(); renderTopbar(s.panelName || 'Admin Panel'); applyStorageToTopbar(); },
    onProfileSaved: (u) => { Object.assign(me.user, u); renderTopbar(settings.panelName || 'Admin Panel'); applyStorageToTopbar(); },
    onBack: () => showChat(),
  });
  history.replaceState({}, '', '/admin/settings');
}

async function showUserSettings() {
  cleanupView();
  renderTopbar('User Dashboard');
  document.body.dataset.screen = 'user-settings';
  $('#view').innerHTML = `<div class="settings-wrap" id="settings-wrap"></div>`;
  await initUserSettings({
    me,
    onSaved: (user) => { Object.assign(me.user, user); renderTopbar('User Dashboard'); },
    onBack: () => showChat(),
  });
  history.replaceState({}, '', '/settings');
}

// ── router ──────────────────────────────────────────────────────────────
function route() {
  const path = location.pathname;
  if (isAdmin) {
    if (path.startsWith('/admin/settings')) return showAdminSettings();
    if (!path.startsWith('/admin')) { history.replaceState({}, '', '/admin'); }
    return showChat();
  }
  if (path.startsWith('/settings')) return showUserSettings();
  if (!path.startsWith('/dashboard')) history.replaceState({}, '', '/dashboard');
  return showChat();
}

route();

window.addEventListener('popstate', route);
