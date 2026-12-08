// Chat engine shared by the Admin Panel and the User Dashboard
import {
  api, $, $$, I, topbarHTML, fmtStorageLabel, modal, confirmModal, toast, esc, linkify, safeHref, fmtTime, fmtRelative, fmtBytes,
  fmtDuration, statusMeta, statusBadgeHTML, renderSidebar, waveformBars, openProfileMenu, agentAvatar, timeAgoCompact, copyText,
} from './shared.js';

function messageCopyText(m) {
  if (!m) return '';
  if (m.type === 'poll' && m.payload) {
    const opts = (m.payload.options || []).map((o) => `- ${typeof o === 'string' ? o : (o.text || o.label || '')}`).filter((s) => s !== '- ');
    return [m.payload.question || m.body, ...opts].filter(Boolean).join('\n');
  }
  if (m.type === 'checklist' && m.payload) {
    const items = (m.payload.items || []).map((it) => `- [${it.done ? 'x' : ' '}] ${it.text || it.label || ''}`);
    return [m.payload.title || m.body, ...items].filter(Boolean).join('\n');
  }
  if (m.type === 'date' && m.payload) {
    return [m.payload.title, m.payload.date || m.payload.when, m.body].filter(Boolean).join('\n');
  }
  if (m.type === 'article' && m.payload) {
    return [m.payload.title, m.payload.summary || m.body, safeHref(m.payload.url) || m.payload.url].filter(Boolean).join('\n');
  }
  return String(m.body || m.file?.name || '').trim();
}

export function initChat(ctx) {
  const { me, isAdmin, onStorage, onOpenSettings } = ctx;
  const state = {
    agents: [],
    users: [],
    active: null,          // { id, kind, name, role, status, avatar, title }
    messages: [],          // rendered messages
    pending: [],           // optimistic in-flight or failed messages
    signature: '',
    filter: '',
    replyTo: null,         // { id, senderName, type, preview }
    polling: null,
    storage: null,
    settings: null,
  };

  const els = {
    sidebarList: $('#agent-list'),
    search: $('#agent-search'),
    messages: $('#chat-messages'),
    replyBar: $('#reply-bar'),
    composer: $('#composer'),
    voiceComposer: $('#voice-composer'),
    voiceDiscard: $('#voice-discard-btn'),
    voiceDot: $('#voice-rec-dot'),
    voiceWave: $('#voice-live-wave'),
    voiceTimer: $('#voice-timer'),
    voicePause: $('#voice-pause-btn'),
    voiceSend: $('#voice-send-btn'),
    input: $('#composer-input'),
    header: $('#chat-header'),
  };

  function isGroupable(m) {
    return m && !['system'].includes(m.type);
  }

  function messageSignature(list) {
    const last = list[list.length - 1];
    const seenIds = list.filter((m) => m.seenAt).map((m) => m.id);
    const lastSeenId = seenIds.length ? seenIds[seenIds.length - 1] : 0;
    return `${list.length}:${last ? last.id : 0}:${seenIds.length}:${lastSeenId}`;
  }

  let lastMarkedSeenId = 0;
  async function markThreadRead(list = state.messages) {
    if (!state.active?.id || document.hidden) return;
    const unreadIncoming = list.filter((m) => !m.mine && !m.seenAt && m.id);
    if (!unreadIncoming.length) return;
    const maxId = unreadIncoming[unreadIncoming.length - 1].id;
    if (!maxId || maxId <= lastMarkedSeenId) return;
    lastMarkedSeenId = maxId;
    try {
      const r = await api(`/api/chat/${state.active.id}/read`, { method: 'POST', body: { upToId: maxId } });
      if (r?.seenAt) {
        for (const m of state.messages) {
          if (!m.mine && !m.seenAt && m.id <= maxId) m.seenAt = r.seenAt;
        }
      }
    } catch {
      lastMarkedSeenId = Math.min(lastMarkedSeenId, maxId - 1);
    }
  }

  // ── data loads ─────────────────────────────────────────────────────
  async function loadPeople({ silent = false } = {}) {
    try {
      if (isAdmin) {
        const res = await api('/api/people', silent ? { headers: { 'x-goad-poll': '1' } } : {});
        state.agents = res.agents;
        state.users = res.users;
        if (state.active && state.active.kind === 'agent') {
          const fresh = state.agents.find((a) => Number(a.userId ?? a.id) === Number(state.active.id));
          if (fresh) {
            const nextAvatar = agentAvatar(fresh.code, fresh.name, fresh.avatar);
            const avChanged = nextAvatar !== state.active.avatar;
            const nextAct = fresh.lastActivity || '';
            const hdChanged = avChanged || fresh.status !== state.active.status || fresh.name !== state.active.name || fresh.role !== state.active.role || nextAct !== (state.active.lastActivity || '');
            state.active.status = fresh.status;
            state.active.name = fresh.name;
            state.active.role = fresh.role;
            state.active.lastActivity = nextAct;
            state.active.avatar = nextAvatar;
            if (hdChanged) renderHeader();
            if (avChanged) renderMessages();
          }
        }
        if (state.active && state.active.kind === 'user') {
          const fresh = state.users.find((u) => Number(u.id) === Number(state.active.id));
          if (fresh) {
            const nextAvatar = fresh.avatar || '/assets/avatars/user-default.svg';
            const avChanged = nextAvatar !== state.active.avatar;
            const nextStatus = fresh.status || 'Offline';
            const hdChanged = avChanged || fresh.name !== state.active.name || nextStatus !== state.active.status;
            state.active.name = fresh.name;
            state.active.status = nextStatus;
            state.active.avatar = nextAvatar;
            if (hdChanged) renderHeader();
            if (avChanged) renderMessages();
          }
        }
        renderList();
      }
      if (isAdmin && !state.active && (state.users.length || state.agents.length)) {
        loadStorage(silent);
        if (state.users.length) {
          return selectPeer({ id: state.users[0].id, kind: 'user' }, { openMobile: false });
        }
        return selectPeer({ id: state.agents[0].userId ?? state.agents[0].id, kind: 'agent' }, { openMobile: false });
      }
      loadStorage(silent);
    } catch (err) {
      if (err?.status === 401) { location.replace('/login?expired=1'); return; }
      if (!silent) toast(err.message, 'error');
    }
  }

  async function loadStorage(silent = false) {
    if (!isAdmin) return;
    try {
      const s = await api('/api/storage');
      state.storage = s;
      const st = fmtStorageLabel(s);
      const usedEl = $('#storage-used');
      const leftEl = $('#storage-left');
      const fillEl = $('#storage-fill');
      const metaEl = $('#cron-meta');
      if (usedEl) usedEl.textContent = st.usedText;
      if (leftEl) leftEl.textContent = `${st.leftGb} GB left`;
      if (fillEl) fillEl.style.width = `${Math.max(2, s.percent)}%`;
      if (metaEl) metaEl.textContent = `Cloudflare R2/D1 • Cron Auto-Check every ${s.cron.replace('Every ', '').replace(' minutes', 'm').replace(' hour', 'h')}`;
      if (onStorage) onStorage(s);
    } catch (err) {
      if (!silent) console.warn(err.message);
    }
  }

  // ── sidebar ────────────────────────────────────────────────────────
  let lastListSig = '';
  function listSignature() {
    return JSON.stringify([
      state.active?.id, state.filter,
      state.users.map((u) => [u.id, u.name, u.avatar, u.status, u.lastMessage, u.lastMessageAt]),
      state.agents.map((a) => [a.userId, a.name, a.role, a.avatar, a.status, a.lastActivity, a.lastActivityAt]),
    ]);
  }
  function renderList(force = false) {
    if (!els.sidebarList) return;
    const sig = listSignature();
    if (!force && sig === lastListSig) return;
    lastListSig = sig;
    renderSidebar(els.sidebarList, {
      agents: state.agents,
      users: state.users,
      activeId: state.active?.id,
      filter: state.filter,
      kind: 'both',
    });
    for (const btn of $$('.agent-item', els.sidebarList)) {
      btn.addEventListener('click', () => selectPeer({ id: Number(btn.dataset.id), kind: btn.dataset.kind }, { openMobile: true }));
    }
  }

  // ── chat header ────────────────────────────────────────────────────
  function renderHeader() {
    if (!els.header) return;
    if (!state.active) {
      els.header.innerHTML = `<div class="chat-title" style="color:#8d7f72;font-weight:600">${isAdmin && !state.users.length && !state.agents.length ? 'No users or agents yet' : 'Select a conversation'}</div>`;
      return;
    }
    const a = state.active;
    const isAgentPeer = a.kind === 'agent';
    const meta = statusMeta(isAgentPeer ? a.status : (a.status || 'Online'));
    const avatar = a.avatar || (isAgentPeer ? '/assets/avatars/agent1.png' : '/assets/avatars/admin.png');
    const avatarUrl = avatar + (avatar.includes('?') ? '' : '?v=3');
    const showDot = meta.text !== 'Offline';
    els.header.innerHTML = `
      ${isAdmin ? `<button type="button" class="icon-btn mobile-back-btn" id="mobile-back-btn" title="Back to chats" aria-label="Back to chats">${I.back}</button>` : ''}
      <span class="agent-avatar"><img src="${esc(avatarUrl)}" alt=""></span>
      <div>
        <div class="chat-title">${esc(a.name)} ${showDot ? `<i class="${meta.dot}" style="width:8px;height:8px"></i>` : ''}</div>
        <div class="chat-status">${statusBadgeHTML(meta.text, { activity: a.lastActivity, showActivity: true })}</div>
      </div>
      ${isAdmin ? `<div class="chat-header-actions"><button type="button" class="btn-clear-chat" id="delete-chat-btn" title="Clear all messages in this chat for both sides">${I.trash}<span>Clear Chat</span></button></div>` : ''}`;
    $('#mobile-back-btn')?.addEventListener('click', () => {
      $('#chat-layout')?.classList.remove('mobile-open');
    });
    $('#delete-chat-btn')?.addEventListener('click', () => {
      confirmModal({
        title: `Clear chat with ${state.active.name}?`,
        message: 'This clears all messages and uploaded files in this conversation from the database for both sides. The user stays listed in your sidebar.',
        confirmText: 'Clear Chat',
        onConfirm: async () => {
          await api(`/api/chat/${state.active.id}`, { method: 'DELETE' });
          state.messages = [];
          state.signature = '';
          clearReplyTo();
          renderMessages();
          await loadPeople({ silent: true });
          loadStorage(true);
          toast('Chat cleared for both sides');
        },
      });
    });
  }

  async function selectPeer({ id, kind }, { openMobile = true } = {}) {
    const source = kind === 'agent' ? state.agents : state.users;
    const peer = source.find((p) => Number(p.userId ?? p.id) === Number(id));
    if (!peer) return;
    if (openMobile) $('#chat-layout')?.classList.add('mobile-open');
    state.active = {
      id: Number(peer.userId ?? peer.id), kind, name: peer.name, role: peer.role,
      status: peer.status || 'Online',
      lastActivity: peer.lastActivity || '',
      avatar: kind === 'agent'
        ? agentAvatar(peer.code, peer.name, peer.avatar)
        : (peer.avatar || '/assets/avatars/admin.png'),
    };
    state.messages = [];
    state.signature = '';
    lastMarkedSeenId = 0;
    renderList();
    renderHeader();
    els.messages.innerHTML = `<div class="sidebar-empty">Loading messages…</div>`;
    await fetchMessages(true);
    scrollToBottom();
    els.input?.focus();
    renderList();
  }

  async function fetchMessages(reset = false, { poll = false } = {}) {
    if (!state.active || !state.active.id) return;
    try {
      const res = await api(`/api/chat/${state.active.id}?after=0`, poll ? { headers: { 'x-goad-poll': '1' } } : {});
      const list = res.messages;
      const sig = messageSignature(list);
      if (sig !== state.signature) {
        const wasBottom = isNearBottom();
        state.signature = sig;
        state.messages = list;
        renderMessages();
        if (reset || wasBottom) scrollToBottom();
      }
      if (res.peer) {
        const nextName = res.peer.name || state.active.name;
        const nextStatus = res.peer.status || state.active.status;
        const nextAct = res.peer.lastActivity || '';
        const nextAvatar = (res.peer.avatar && !String(res.peer.avatar).includes('chatbot'))
          ? res.peer.avatar
          : state.active.avatar;
        const avatarChanged = nextAvatar !== state.active.avatar;
        const headerChanged = avatarChanged || nextName !== state.active.name || nextStatus !== state.active.status || nextAct !== (state.active.lastActivity || '');
        state.active.name = nextName;
        state.active.status = nextStatus;
        state.active.lastActivity = nextAct;
        state.active.avatar = nextAvatar;
        if (headerChanged) renderHeader();
        if (avatarChanged) renderMessages();
      }
      await markThreadRead(list);
    } catch (err) {
      if (err?.status === 401) { location.replace('/login?expired=1'); return; }
      console.warn('poll failed', err.message);
      if (reset) {
        els.messages.innerHTML = `<div class="sidebar-empty" style="margin:auto">Could not load this conversation.<br><button class="btn-outline" id="retry-load" style="margin-top:12px">Retry</button></div>`;
        document.getElementById('retry-load')?.addEventListener('click', () => fetchMessages(true));
      }
    }
  }

  function isNearBottom() {
    const el = els.messages;
    return el.scrollHeight - el.scrollTop - el.clientHeight < 160;
  }
  function scrollToBottom() {
    requestAnimationFrame(() => { els.messages.scrollTop = els.messages.scrollHeight; });
  }

  // ── message rendering ──────────────────────────────────────────────
  function messagePreview(m) {
    if (!m) return '';
    if (m.body) return String(m.body).slice(0, 120);
    if (m.file?.name) return `${m.type === 'music' ? 'Voice / Audio' : m.type}: ${m.file.name}`;
    if (m.type === 'poll') return m.payload?.question || 'Poll';
    if (m.type === 'checklist') return m.payload?.title || 'Checklist';
    if (m.type === 'article') return m.payload?.title || 'Article';
    if (m.type === 'date') return m.payload?.title || 'Date';
    return m.type || 'Message';
  }
  function renderReplyBar() {
    if (!els.replyBar) return;
    if (!state.replyTo) { els.replyBar.hidden = true; els.replyBar.innerHTML = ''; return; }
    els.replyBar.hidden = false;
    els.replyBar.innerHTML = `
      <div class="reply-bar-text">
        <strong>Replying to ${esc(state.replyTo.senderName)}</strong>
        <span>${esc(state.replyTo.preview)}</span>
      </div>
      <button type="button" class="icon-btn" id="cancel-reply-btn" aria-label="Cancel reply">${I.x}</button>`;
    $('#cancel-reply-btn')?.addEventListener('click', clearReplyTo);
  }
  function setReplyTo(m) {
    state.replyTo = {
      id: m.id,
      senderName: m.mine ? (me.name || 'You') : (state.active?.name || 'User'),
      type: m.type,
      preview: messagePreview(m),
    };
    renderReplyBar();
    els.input?.focus();
  }
  function clearReplyTo() {
    state.replyTo = null;
    renderReplyBar();
  }
  function replyQuoteHTML(m) {
    const rq = m.payload?.replyTo;
    if (!rq || !rq.id) return '';
    return `<button type="button" class="reply-quote" data-jump="${Number(rq.id)}"><strong>${esc(rq.senderName || 'Message')}</strong><span>${esc(rq.preview || '')}</span></button>`;
  }

  function renderMessages() {
    if (!state.active) {
      els.messages.innerHTML = isAdmin && !state.users.length && !state.agents.length
        ? `<div class="sidebar-empty" style="margin:auto">Users will appear here as soon as they sign up and log in.<br>You can also add agents from Settings.</div>`
        : '';
      return;
    }
    const visiblePending = state.pending.filter((p) => Number(p._peerId) === Number(state.active.id));
    const allMessages = [...state.messages, ...visiblePending];
    if (!allMessages.length) {
      els.messages.innerHTML = `<div class="sidebar-empty" style="margin:auto">No messages yet — say hello 👋</div>`;
      return;
    }
    const peerAvatar = state.active.avatar || (state.active.kind === 'agent' ? '/assets/avatars/agent1.png' : '/assets/avatars/admin.png');
    const myAvatar = me.avatar || '/assets/avatars/user-default.svg';
    els.messages.innerHTML = allMessages.map((m, i) => {
      const mine = m.mine;
      // Group consecutive messages from the same sender (like the approved design):
      // the avatar is shown once, and file cards sit under the text bubble.
      const prev = allMessages[i - 1];
      const groupHead = !prev || prev.mine !== mine || !isGroupable(prev);
      const hasInlineKebab = m.file && ['video', 'music', 'file'].includes(m.type);
      const kebabBtn = (m.type === 'system' || hasInlineKebab || m._pending)
        ? ''
        : `<button class="kebab msg-kebab" data-menu="${m.id}" aria-label="Message options">${I.kebab}</button>`;
      const stateCls = m._pending ? (m._status === 'failed' ? ' is-failed' : ' is-sending') : '';
      return `
      <div class="msg-row ${mine ? 'mine' : ''}${stateCls}" data-msg="${m.id}">
        ${mine ? '' : `<span class="msg-avatar" ${groupHead ? '' : 'style="visibility:hidden"'}><img src="${esc(peerAvatar)}" alt=""></span>`}
        <div class="msg-stack">${renderBubble(m)}</div>
        ${kebabBtn}
      </div>`;
    }).join('');
    for (const btn of $$('[data-retry]', els.messages)) {
      btn.addEventListener('click', () => {
        const p = state.pending.find((x) => x.id === btn.dataset.retry);
        p?._retry?.().catch(() => {});
      });
    }
    for (const btn of $$('[data-discard]', els.messages)) {
      btn.addEventListener('click', () => {
        const p = state.pending.find((x) => x.id === btn.dataset.discard);
        if (p?._localUrl) URL.revokeObjectURL(p._localUrl);
        state.pending = state.pending.filter((x) => x.id !== btn.dataset.discard);
        renderMessages();
      });
    }
    wireMessageActions();
    hydrateVideoThumbs();
    primeAudioDurations();
  }

  function renderBubble(m) {
    const seenBadge = (m.mine && !m._pending && m.seenAt)
      ? `<span class="msg-seen" title="Seen ${esc(fmtTime(m.seenAt))}">${I.seen}<span>Seen</span></span>`
      : '';
    const inside = m._pending
      ? `<span class="send-state">${m._status === 'failed' ? 'Failed' : 'Sending…'}</span>`
      : `<span class="stamp">${fmtTime(m.createdAt)}</span>`;
    const outside = m._pending
      ? (m._status === 'failed'
        ? `<span class="send-state failed">Not sent · <button type="button" class="send-state-btn" data-retry="${esc(m.id)}">Retry</button> · <button type="button" class="send-state-btn" data-discard="${esc(m.id)}">Remove</button></span>`
        : `<span class="send-state">Sending…</span>`)
      : `<span class="out-stamp">${fmtTime(m.createdAt)}${seenBadge}</span>`;
    const stamp = m.mine ? outside : inside;
    if (m.type === 'system') {
      return `<div class="bubble notice">${linkify(m.body || '')}${m.mine ? '' : inside}</div>`;
    }
    if (m.file && ['photo', 'video', 'music', 'file'].includes(m.type)) {
      const cardHtml = renderMediaBubble(m, stamp, seenBadge);
      return (m._pending || (m.mine && m.seenAt && m.type !== 'photo')) ? `${cardHtml}${stamp}` : cardHtml;
    }
    switch (m.type) {
      case 'poll': {
        const p = m.payload || {};
        const options = Array.isArray(p.options) ? p.options : [];
        const votes = p.votes || {};
        const total = Object.values(votes).reduce((a, b) => a + Number(b || 0), 0);
        const userVotes = p.votesByUser && Array.isArray(p.votesByUser[me.id])
          ? p.votesByUser[me.id]
          : (Array.isArray(p.myVotes) ? p.myVotes : []);
        return `<div class="bubble poll">
          ${replyQuoteHTML(m)}
          <h4>${esc(p.question || 'Poll')}</h4>
          ${options.map((opt, i) => {
            const count = Number(votes[i] || 0);
            const pct = total ? Math.round((count / total) * 100) : 0;
            const chosen = userVotes.includes(i);
            return `<label class="option"><input type="radio" name="poll-${m.id}" data-poll="${m.id}" data-opt="${i}" ${chosen ? 'checked' : ''}>
              <span class="label">${esc(opt)}</span><span class="count">${total ? `${pct}%` : ''}</span></label>`;
          }).join('')}
          <div style="font-size:12px;color:#8d7f72;margin-top:6px">${total} vote${total === 1 ? '' : 's'}</div>
          ${stamp}</div>`;
      }
      case 'checklist': {
        const p = m.payload || {};
        const items = Array.isArray(p.items) ? p.items : [];
        return `<div class="bubble checklist">
          ${replyQuoteHTML(m)}
          <h4>${esc(p.title || 'Checklist')}</h4>
          ${items.map((it, i) => `
            <label class="option ${it.done ? 'done' : ''}"><input type="checkbox" data-check="${m.id}" data-idx="${i}" ${it.done ? 'checked' : ''}>
              <span class="label">${esc(it.text || '')}</span></label>`).join('')}
          <div style="font-size:12px;color:#8d7f72;margin-top:6px">${items.filter((i) => i.done).length}/${items.length} done</div>
          ${stamp}</div>`;
      }
      case 'date': {
        const p = m.payload || {};
        const d = p.date ? new Date(p.date + 'T00:00:00') : new Date();
        return `<div class="bubble date">
          ${replyQuoteHTML(m)}
          <div class="date-card">
            <div class="cal"><span>${d.toLocaleDateString('en-US', { month: 'short' })}</span><span>${d.getDate()}</span></div>
            <div><h4 style="margin:0 0 4px">${esc(p.title || 'Event')}</h4>
            <div style="font-size:13px;color:#6b5d50">${linkify(p.note || '')}</div>
            <div style="font-size:12px;color:#8d7f72;margin-top:6px">${d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}${p.time ? ` · ${esc(p.time)}` : ''}</div></div>
          </div>${stamp}</div>`;
      }
      case 'article': {
        const p = m.payload || {};
        const link = safeHref(p.url);
        return `<div class="bubble article">
          ${replyQuoteHTML(m)}
          <div class="article-card">
            ${p.kicker ? `<span class="kicker">${esc(p.kicker)}</span>` : ''}
            <h4 style="margin:0">${esc(p.title || 'Article')}</h4>
            <div style="font-size:13.5px;color:#4b4036;line-height:1.5">${linkify(p.body || '')}</div>
            ${link ? `<a href="${esc(link)}" target="_blank" rel="noopener noreferrer" style="font-size:13px">Read more →</a>` : ''}
          </div>${stamp}</div>`;
      }
      default: {
        const rq = replyQuoteHTML(m);
        if (m.mine) return `<div class="bubble">${rq}${linkify(m.body || '')}</div>${stamp}`;
        return `<div class="bubble">${rq}${linkify(m.body || '')}${stamp}</div>`;
      }
    }
  }

  function renderMediaBubble(m, stamp, seenBadge = '') {
    const f = m.file;
    if (!f) return `<div class="bubble">${linkify(m.body || 'Attachment')}${stamp}</div>`;
    const caption = m.body ? `<div class="media-caption">${linkify(m.body)}</div>` : '';
    if (m.type === 'photo') {
      return `<div class="media-card" style="flex-direction:column;align-items:flex-start;gap:0;padding:8px;${m.mine ? 'margin-left:auto' : ''}">
        ${replyQuoteHTML(m)}
        <img src="${esc(f.url)}" alt="${esc(f.name)}" style="max-width:340px;width:100%;max-height:360px;object-fit:contain;background:#f8efe6;border-radius:8px;display:block;cursor:pointer" data-photo="${esc(f.url)}">
        <div style="padding:8px 4px 2px;font-size:12.5px;color:#6b5d50">${esc(f.name)} · ${fmtBytes(f.size)}</div>
        ${caption}
        ${m._pending ? '' : `<span class="stamp" style="position:static;margin-left:auto;padding-top:4px">${fmtTime(m.createdAt)}${seenBadge}</span>`}</div>`;
    }
    if (m.type === 'video') {
      return `<div class="media-card video-card" style="position:relative">
        <div class="video-thumb" data-playvideo="${esc(f.url)}">
          ${f.thumb ? `<img src="${esc(f.thumb)}" alt="">` : ''}
          <span class="play-badge">${I.play}</span>
        </div>
        <div class="media-info">
          ${replyQuoteHTML(m)}
          <div class="media-name">${esc(f.name)}</div>
          <div class="media-size">${fmtBytes(f.size)}</div>
          ${caption}
          <span class="media-tag">video</span>
        </div>
        <button class="kebab" data-menu="${m.id}" aria-label="Message options">${I.kebab}</button>
      </div>`;
    }
    if (m.type === 'music') {
      const bars = Array.isArray(m.payload?.peaks) && m.payload.peaks.length >= 8
        ? m.payload.peaks.map((h) => Math.max(3, Math.min(28, Math.round(Number(h) || 4))))
        : waveformBars((Number(m.id) || 17) * 97 + 13, 56);
      const totalStr = m.payload && m.payload.duration ? fmtDuration(m.payload.duration) : '--:--';
      return `<div class="media-card audio-card" style="position:relative;flex-wrap:wrap">
        <div class="audio-glyph">${I.wave}</div>
        <div class="audio-body" style="min-width:0">
          ${replyQuoteHTML(m)}
          <div class="media-name">${esc(f.name)}</div>
          <div class="media-size">${fmtBytes(f.size)}</div>
          ${caption}
          <div class="audio-row">
            <div class="audio-wave-wrap">
              <div class="waveform" data-wave="${m.id}">${bars.map((h) => `<i style="height:${h}px"></i>`).join('')}</div>
              <input class="audio-seek" type="range" min="0" max="1000" value="0" data-seek="${m.id}" aria-label="Seek voice or audio">
            </div>
            <span class="audio-duration" data-dur="${m.id}" data-total="${totalStr}">00:00 / ${totalStr}</span>
            <button class="play-btn" data-audio-url="${esc(f.url)}" data-audio-id="${m.id}" aria-label="Play audio">${I.play}</button>
          </div>
        </div>
        <button class="kebab" data-menu="${m.id}" aria-label="Message options" style="position:absolute;top:10px;right:10px">${I.kebab}</button>
      </div>`;
    }
    return `<div class="media-card file-card" style="position:relative">
      <div class="audio-glyph">${I.file}</div>
      <div class="media-info">
        ${replyQuoteHTML(m)}
        <div class="media-name">${esc(f.name)}</div>
        <div class="media-size">${fmtBytes(f.size)}</div>
        ${caption}
        <a class="media-tag" href="${esc(f.url)}" download="${esc(f.name)}" style="text-decoration:none">download</a>
      </div>
      <button class="kebab" data-menu="${m.id}" aria-label="Message options">${I.kebab}</button>
    </div>`;
  }

  let currentAudio = null;
  let currentAudioBtn = null;
  // preload durations for audio cards so the reference-style length is visible before playback
  const durationCache = new Map();
  function primeAudioDurations() {
    for (const card of $$('.audio-card [data-audio-url]')) {
      const url = card.dataset.audioUrl;
      if (!url || durationCache.has(url)) continue;
      durationCache.set(url, true);
      const a = new Audio();
      a.preload = 'metadata';
      a.src = url;
      a.addEventListener('loadedmetadata', () => {
        const el = document.querySelector(`[data-dur="${card.dataset.audioId}"]`);
        if (el && isFinite(a.duration) && a.duration > 0) {
          const tot = fmtDuration(a.duration);
          el.dataset.total = tot;
          el.textContent = `00:00 / ${tot}`;
        }
      }, { once: true });
    }
  }
  function hydrateVideoThumbs() {
    for (const thumb of $$('[data-playvideo]')) {
      thumb.addEventListener('click', () => {
        if (thumb.querySelector('video')) return;
        const url = thumb.dataset.playvideo;
        const video = document.createElement('video');
        video.src = url;
        video.controls = true;
        video.autoplay = true;
        video.playsInline = true;
        video.style.cssText = 'position:fixed;inset:0;margin:auto;max-width:min(920px,92vw);max-height:86vh;border-radius:12px;background:#000;z-index:300;box-shadow:0 30px 80px rgba(0,0,0,.45)';
        const backdrop = document.createElement('div');
        backdrop.className = 'overlay';
        backdrop.style.zIndex = 290;
        backdrop.appendChild(video);
        document.body.appendChild(backdrop);
        const close = () => { video.pause(); backdrop.remove(); };
        backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
        video.addEventListener('error', () => {
          toast('This video could not be played in the browser.', 'error');
          close();
        });
      });
    }
  }

  function wireMessageActions() {
    // photo lightbox
    for (const img of $$('[data-photo]')) {
      img.addEventListener('click', () => {
        modal({
          title: 'Photo',
          body: `<img src="${esc(img.dataset.photo)}" style="width:100%;border-radius:10px" alt="">`,
          actions: `<button class="btn-ghost" data-close>Close</button>`,
          onMount(el, close) { el.querySelector('[data-close]').addEventListener('click', close); },
        });
      });
    }
    // audio play buttons & scrubbable waveform / range slider
    for (const btn of $$('[data-audio-url]')) {
      btn.addEventListener('click', () => toggleAudio(btn));
    }
    for (const bar of $$('[data-wave]')) {
      const card = bar.closest('.audio-card');
      const btn = card.querySelector('[data-audio-url]');
      const pctAt = (ev) => {
        const r = bar.getBoundingClientRect();
        return r.width > 0 ? Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)) : 0;
      };
      let dragging = false;
      bar.addEventListener('pointerdown', (ev) => {
        dragging = true;
        bar.setPointerCapture?.(ev.pointerId);
        seekAudio(btn, pctAt(ev));
      });
      bar.addEventListener('pointermove', (ev) => {
        if (dragging) seekAudio(btn, pctAt(ev));
      });
      bar.addEventListener('pointerup', () => { dragging = false; });
      bar.addEventListener('pointercancel', () => { dragging = false; });
    }
    for (const slider of $$('[data-seek]')) {
      const card = slider.closest('.audio-card');
      const btn = card.querySelector('[data-audio-url]');
      slider.addEventListener('input', () => {
        seekAudio(btn, Math.max(0, Math.min(1, Number(slider.value) / 1000)));
      });
    }
    // jump to replied message
    for (const q of $$('[data-jump]')) {
      q.addEventListener('click', (e) => {
        e.stopPropagation();
        const target = els.messages?.querySelector(`[data-msg="${q.dataset.jump}"]`);
        if (!target) return toast('Original message is not in view.');
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.classList.add('flash');
        setTimeout(() => target.classList.remove('flash'), 1400);
      });
    }
    // poll voting
    for (const input of $$('[data-poll]')) {
      input.addEventListener('change', async () => {
        const id = Number(input.dataset.poll);
        const opt = Number(input.dataset.opt);
        const msg = state.messages.find((m) => m.id === id);
        if (!msg) return;
        const payload = msg.payload || {};
        payload.votes = payload.votes || {};
        payload.votesByUser = payload.votesByUser || {};
        const prev = Array.isArray(payload.votesByUser[me.id]) ? payload.votesByUser[me.id] : [];
        if (prev.length) payload.votes[prev[0]] = Math.max(0, (payload.votes[prev[0]] || 1) - 1);
        payload.votes[opt] = (payload.votes[opt] || 0) + 1;
        payload.votesByUser[me.id] = [opt];
        try {
          await api(`/api/messages/${id}`, { method: 'PATCH', body: { payload } });
          await fetchMessages();
        } catch (err) { toast(err.message, 'error'); }
      });
    }
    // checklist toggles
    for (const input of $$('[data-check]')) {
      input.addEventListener('change', async () => {
        const id = Number(input.dataset.check);
        const idx = Number(input.dataset.idx);
        const msg = state.messages.find((m) => m.id === id);
        if (!msg) return;
        const payload = msg.payload || {};
        payload.items = payload.items || [];
        if (payload.items[idx]) payload.items[idx].done = input.checked;
        try {
          await api(`/api/messages/${id}`, { method: 'PATCH', body: { payload } });
          await fetchMessages();
        } catch (err) { toast(err.message, 'error'); }
      });
    }
    // kebab menus & right-click context menu on every message
    for (const btn of $$('[data-menu]')) {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const m = state.messages.find((x) => x.id === Number(btn.dataset.menu));
        if (!m) return;
        openMessageMenu(btn, m);
      });
    }
    for (const row of $$('.msg-row[data-msg]')) {
      row.addEventListener('contextmenu', (e) => {
        const m = state.messages.find((x) => x.id === Number(row.dataset.msg));
        if (!m || m.type === 'system') return;
        e.preventDefault();
        openMessageMenu({ left: e.clientX, bottom: e.clientY }, m);
      });
    }
  }

  function updateAudioUi(id, current, duration) {
    const ratio = duration && isFinite(duration) ? Math.max(0, Math.min(1, current / duration)) : 0;
    const wave = document.querySelector(`[data-wave="${id}"]`);
    const slider = document.querySelector(`[data-seek="${id}"]`);
    const durEl = document.querySelector(`[data-dur="${id}"]`);
    if (slider) slider.value = String(Math.round(ratio * 1000));
    if (durEl) {
      const total = duration && isFinite(duration) ? fmtDuration(duration) : (durEl.dataset.total || '--:--');
      if (duration && isFinite(duration)) durEl.dataset.total = total;
      durEl.textContent = `${fmtDuration(current)} / ${total}`;
    }
    if (wave) {
      const bars = wave.querySelectorAll('i');
      bars.forEach((b, i) => b.classList.toggle('on', ratio > 0 && i / bars.length <= ratio));
    }
  }

  function seekAudio(btn, pct) {
    if (!btn) return;
    const id = btn.dataset.audioId;
    if (currentAudio && currentAudioBtn === btn) {
      if (currentAudio.duration && isFinite(currentAudio.duration)) {
        const t = pct * currentAudio.duration;
        currentAudio.currentTime = t;
        updateAudioUi(id, t, currentAudio.duration);
      }
      return;
    }
    toggleAudio(btn, pct);
  }

  function toggleAudio(btn, startPct = null) {
    const id = btn.dataset.audioId;
    if (currentAudio && currentAudioBtn === btn) {
      if (currentAudio.paused) { currentAudio.play(); btn.innerHTML = I.pause; btn.classList.add('playing'); }
      else { currentAudio.pause(); btn.innerHTML = I.play; btn.classList.remove('playing'); }
      return;
    }
    if (currentAudio) {
      currentAudio.pause();
      if (currentAudioBtn) { currentAudioBtn.innerHTML = I.play; currentAudioBtn.classList.remove('playing'); }
    }
    const audio = new Audio(btn.dataset.audioUrl);
    currentAudio = audio;
    currentAudioBtn = btn;
    audio.addEventListener('loadedmetadata', () => {
      if (startPct !== null && isFinite(audio.duration) && audio.duration > 0) {
        audio.currentTime = startPct * audio.duration;
      }
      updateAudioUi(id, audio.currentTime || 0, audio.duration);
    });
    audio.addEventListener('timeupdate', () => updateAudioUi(id, audio.currentTime, audio.duration));
    audio.addEventListener('ended', () => {
      btn.innerHTML = I.play; btn.classList.remove('playing');
      updateAudioUi(id, 0, audio.duration);
    });
    audio.play().then(() => { btn.innerHTML = I.pause; btn.classList.add('playing'); })
      .catch(() => toast('Audio could not be played.', 'error'));
  }

  function openMessageMenu(anchor, m) {
    const existing = $('.menu.message-menu');
    if (existing) existing.remove();
    const menu = document.createElement('div');
    menu.className = 'menu message-menu';
    const r = typeof anchor.getBoundingClientRect === 'function'
      ? anchor.getBoundingClientRect()
      : { left: anchor.left, bottom: anchor.bottom };
    menu.style.top = `${Math.min(r.bottom + 6, window.innerHeight - 160)}px`;
    menu.style.left = `${Math.min(Math.max(12, r.left), window.innerWidth - 190)}px`;
    const canDelete = m.mine || isAdmin;
    const link = m.type === 'article' ? safeHref(m.payload?.url) : null;
    const copyValue = messageCopyText(m);
    menu.innerHTML = `
      <button data-act="reply">${I.reply} Reply</button>
      ${copyValue ? `<button data-act="copy">${I.copy} Copy</button>` : ''}
      ${m.file ? `<button data-act="download">${I.download} Download</button>` : ''}
      ${link ? `<button data-act="open">${I.file} Open link</button>` : ''}
      ${canDelete ? `<hr><button class="danger" data-act="delete">${I.trash} Delete message</button>` : ''}`;
    document.body.appendChild(menu);
    const off = (e) => { if (!menu.contains(e.target)) { menu.remove(); document.removeEventListener('mousedown', off); } };
    setTimeout(() => document.addEventListener('mousedown', off), 0);
    menu.addEventListener('click', async (e) => {
      const b = e.target.closest('button[data-act]');
      if (!b) return;
      menu.remove();
      if (b.dataset.act === 'reply') {
        setReplyTo(m);
      }
      if (b.dataset.act === 'copy' && copyValue) {
        const ok = await copyText(copyValue);
        toast(ok === false ? 'Could not copy message' : 'Copied to clipboard', ok === false ? 'error' : 'success');
      }
      if (b.dataset.act === 'download' && m.file) {
        const a = document.createElement('a');
        a.href = m.file.url; a.download = m.file.name; a.click();
      }
      if (b.dataset.act === 'open' && link) window.open(link, '_blank', 'noopener,noreferrer');
      if (b.dataset.act === 'delete') {
        confirmModal({
          title: 'Delete message?',
          message: 'This will permanently delete the message.',
          confirmText: 'Delete',
          onConfirm: async () => {
            await api(`/api/messages/${m.id}`, { method: 'DELETE' });
            state.signature = '';
            await fetchMessages(true);
            toast('Message deleted');
          },
        });
      }
    });
  }

  // ── sending ────────────────────────────────────────────────────────
  async function sendPayload({ type = 'text', body = '', payload = null, file = null, thumb = null, label = '' }) {
    if (!state.active) return;
    const peerId = state.active.id;
    const mergedPayload = state.replyTo
      ? { ...(payload || {}), replyTo: state.replyTo }
      : payload;
    clearReplyTo();

    const tempId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const localUrl = file && type === 'photo' ? URL.createObjectURL(file) : null;
    const pendingItem = {
      id: tempId,
      _pending: true,
      _status: 'sending',
      _peerId: peerId,
      _localUrl: localUrl,
      mine: true,
      senderId: me.id,
      receiverId: peerId,
      type,
      body: body || null,
      payload: mergedPayload || null,
      file: file
        ? { id: 0, name: file.name || label || 'Attachment', mime: file.type || '', size: file.size || 0, url: localUrl || '#' }
        : null,
      createdAt: new Date().toISOString(),
    };

    const attemptSend = async () => {
      pendingItem._status = 'sending';
      renderMessages();
      scrollToBottom();
      const fd = new FormData();
      fd.append('type', type);
      if (body) fd.append('body', body);
      if (mergedPayload) fd.append('payload', JSON.stringify(mergedPayload));
      if (file) fd.append('file', file, file.name);
      if (thumb) fd.append('thumb', thumb, 'thumb.jpg');
      try {
        const res = await api(`/api/chat/${peerId}/send`, { method: 'POST', form: fd });
        if (localUrl) URL.revokeObjectURL(localUrl);
        state.pending = state.pending.filter((p) => p.id !== tempId);
        if (res?.message && Number(state.active?.id) === Number(peerId)) {
          if (!state.messages.some((m) => Number(m.id) === Number(res.message.id))) {
            state.messages = [...state.messages, res.message];
            state.signature = messageSignature(state.messages);
          }
        }
        renderMessages();
        if (Number(state.active?.id) === Number(peerId)) scrollToBottom();
        loadStorage(true);
        if (isAdmin) loadPeople({ silent: true });
        return res;
      } catch (err) {
        pendingItem._status = 'failed';
        renderMessages();
        toast(err.message, 'error');
        throw err;
      }
    };
    pendingItem._retry = attemptSend;
    state.pending.push(pendingItem);
    return attemptSend();
  }

  function submitMessage() {
    const text = els.input.value.trim();
    if (!text || !state.active) return;
    els.input.value = '';
    sendPayload({ type: 'text', body: text }).catch(() => {});
    els.input.focus();
  }
  els.composer?.addEventListener('submit', (e) => {
    e.preventDefault();
    submitMessage();
  });
  $('#send-btn')?.addEventListener('click', (e) => {
    if (els.composer?.requestSubmit) { e.preventDefault(); submitMessage(); }
  });

  if (els.input) {
    els.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        submitMessage();
      }
    });
  }

  // drag-and-drop & clipboard image/file paste
  const chatPanelEl = $('.chat-panel');
  if (chatPanelEl) {
    let dragDepth = 0;
    chatPanelEl.addEventListener('dragenter', (e) => {
      if (!e.dataTransfer?.types?.includes('Files') || !state.active) return;
      e.preventDefault();
      dragDepth += 1;
      chatPanelEl.classList.add('drag-over');
    });
    chatPanelEl.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types?.includes('Files') || !state.active) return;
      e.preventDefault();
    });
    chatPanelEl.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) chatPanelEl.classList.remove('drag-over');
    });
    chatPanelEl.addEventListener('drop', (e) => {
      dragDepth = 0;
      chatPanelEl.classList.remove('drag-over');
      if (!e.dataTransfer?.files?.length || !state.active) return;
      e.preventDefault();
      const valid = filterValidFiles(e.dataTransfer.files);
      if (valid.length) openMediaConfirmModal(valid, null, '*/*');
    });
  }
  els.input?.addEventListener('paste', (e) => {
    const files = Array.from(e.clipboardData?.files || []);
    if (!files.length || !state.active) return;
    e.preventDefault();
    const valid = filterValidFiles(files);
    if (valid.length) openMediaConfirmModal(valid, null, '*/*');
  });

  // attachment menu
  $('#attach-btn')?.addEventListener('click', openAttachMenu);
  $('#record-video-btn')?.addEventListener('click', () => recordModal('video'));
  $('#record-audio-btn')?.addEventListener('click', () => startInlineVoiceRecorder());

  function openAttachMenu(ev) {
    const anchor = ev.currentTarget;
    const existing = $('.menu.attach-menu');
    if (existing) { existing.remove(); return; }
    const menu = document.createElement('div');
    menu.className = 'menu attach-menu';
    const r = anchor.getBoundingClientRect();
    menu.style.left = `${r.left - 10}px`;
    menu.style.top = `${r.top - 8}px`;
    menu.style.transform = 'translateY(-100%)';
    menu.style.minWidth = '210px';
    const items = [
      ['photo', I.image, 'Photo or Video'],
      ['file', I.file, 'File'],
      ['music', I.music, 'Music'],
      ['poll', I.poll, 'Poll'],
      ['checklist', I.checklist, 'Checklist'],
      ['date', I.calendar, 'Date'],
      ['article', I.article, 'Article'],
    ];
    menu.innerHTML = items.map(([k, icon, label]) => `<button data-kind="${k}">${icon} ${label}</button>`).join('');
    document.body.appendChild(menu);
    const off = (e) => { if (!menu.contains(e.target)) { menu.remove(); document.removeEventListener('mousedown', off); } };
    setTimeout(() => document.addEventListener('mousedown', off), 0);
    menu.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-kind]');
      if (!b) return;
      menu.remove();
      const kind = b.dataset.kind;
      if (kind === 'photo') return pickFiles('image/*,video/*', (files) => openMediaConfirmModal(files, null, 'image/*,video/*'));
      if (kind === 'file') return pickFiles('*/*', (files) => openMediaConfirmModal(files, 'file', '*/*'));
      if (kind === 'music') return pickFiles('audio/*', (files) => openMediaConfirmModal(files, 'music', 'audio/*'));
      if (kind === 'poll') return pollModal();
      if (kind === 'checklist') return checklistModal();
      if (kind === 'date') return dateModal();
      if (kind === 'article') return articleModal();
    });
  }

  function filterValidFiles(fileList) {
    const max = 20 * 1024 * 1024;
    const all = Array.from(fileList || []);
    const valid = all.filter((f) => f.size <= max);
    const skipped = all.length - valid.length;
    if (skipped > 0) {
      toast(`${skipped} file${skipped > 1 ? 's' : ''} skipped (limit is 20 MB per file).`, 'error');
    }
    return valid;
  }

  function pickFiles(accept, cb) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = true;
    input.addEventListener('change', () => {
      const valid = filterValidFiles(input.files);
      if (!valid.length) return;
      cb(valid);
    });
    input.click();
  }

  function inferMediaType(file, forced) {
    if (forced) return forced;
    const mime = (file.type || '').toLowerCase();
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (mime.startsWith('image/') && !mime.includes('svg')) return 'photo';
    if (!mime && /^(png|jpe?g|gif|webp|avif|bmp)$/.test(ext)) return 'photo';
    if (mime.startsWith('video/') || /^(mp4|webm|mov|m4v|mkv|avi)$/.test(ext)) return 'video';
    if (mime.startsWith('audio/') || /^(mp3|wav|ogg|m4a|flac|aac|opus)$/.test(ext)) return 'music';
    return 'file';
  }

  function openMediaConfirmModal(initialFiles, forced = null, acceptMore = '*/*') {
    if (!state.active || !initialFiles.length) return;
    let items = initialFiles.map((file) => ({ file, type: inferMediaType(file, forced) }));
    const draft = els.input ? els.input.value.trim() : '';
    let urls = [];

    const revokeUrls = () => {
      for (const u of urls) URL.revokeObjectURL(u);
      urls = [];
    };

    const previewTitle = () => {
      if (items.length === 1) {
        const t = items[0].type;
        if (t === 'photo') return 'Send photo';
        if (t === 'video') return 'Send video';
        if (t === 'music') return 'Send audio';
        return 'Send file';
      }
      if (forced === 'file') return `Send ${items.length} files`;
      if (forced === 'music') return `Send ${items.length} audio files`;
      const allMedia = items.every((it) => it.type === 'photo' || it.type === 'video');
      return allMedia ? `Send ${items.length} photos & videos` : `Send ${items.length} attachments`;
    };

    modal({
      title: previewTitle(),
      body: `
        <div class="media-preview-toolbar">
          <span id="mp-summary"></span>
          <button type="button" class="btn-outline" id="mp-add-more" style="padding:5px 11px;font-size:12.5px">+ Add more</button>
        </div>
        <div class="media-preview-grid" id="mp-grid"></div>
        <label class="field-label" style="margin-top:12px">Caption (optional)</label>
        <input class="field-input" id="mp-caption" placeholder="Add a message with your media…" value="${esc(draft)}">`,
      actions: `<button class="btn-ghost" data-cancel>Cancel</button>
        <button class="btn-primary" data-send>Send (${items.length})</button>`,
      onMount(el, close) {
        el.querySelector('.modal')?.classList.add('modal-wide');
        const titleEl = el.querySelector('h3');
        const summaryEl = el.querySelector('#mp-summary');
        const gridEl = el.querySelector('#mp-grid');
        const addBtn = el.querySelector('#mp-add-more');
        const captionEl = el.querySelector('#mp-caption');
        const cancelBtn = el.querySelector('[data-cancel]');
        const sendBtn = el.querySelector('[data-send]');

        const obs = new MutationObserver(() => {
          if (!document.body.contains(el)) {
            revokeUrls();
            obs.disconnect();
          }
        });
        obs.observe(document.body, { childList: true });

        let sending = false;
        const renderPreview = () => {
          revokeUrls();
          if (!items.length) { close(); return; }
          if (titleEl) titleEl.textContent = previewTitle();
          const totalBytes = items.reduce((sum, it) => sum + (it.file.size || 0), 0);
          summaryEl.textContent = `${items.length} selected · ${fmtBytes(totalBytes)}`;
          sendBtn.textContent = sending ? sendBtn.textContent : `Send (${items.length})`;
          gridEl.className = `media-preview-grid${items.length === 1 ? ' single' : ''}`;
          gridEl.innerHTML = items.map((it, idx) => {
            let bodyHTML = '';
            if (it.type === 'photo') {
              const url = URL.createObjectURL(it.file);
              urls.push(url);
              bodyHTML = `<div class="media-preview-thumb"><img src="${esc(url)}" alt="${esc(it.file.name)}"></div>`;
            } else if (it.type === 'video') {
              const url = URL.createObjectURL(it.file);
              urls.push(url);
              bodyHTML = `<div class="media-preview-thumb"><video src="${esc(url)}" controls muted playsinline preload="metadata"></video></div>`;
            } else if (it.type === 'music') {
              const url = URL.createObjectURL(it.file);
              urls.push(url);
              bodyHTML = `<div class="media-preview-audio">${I.music}<audio src="${esc(url)}" controls preload="metadata"></audio></div>`;
            } else {
              const ext = (it.file.name.split('.').pop() || 'FILE').slice(0, 6).toUpperCase();
              bodyHTML = `<div class="media-preview-doc">${I.file}<span>${esc(ext)}</span></div>`;
            }
            return `<div class="media-preview-item">
              <button type="button" class="media-preview-remove" data-rm="${idx}" title="Remove" aria-label="Remove">${I.x}</button>
              ${bodyHTML}
              <div class="media-preview-meta">
                <div class="media-preview-name" title="${esc(it.file.name)}">${esc(it.file.name)}</div>
                <div class="media-preview-size">${fmtBytes(it.file.size)}</div>
              </div>
            </div>`;
          }).join('');
        };

        renderPreview();

        gridEl.addEventListener('click', (e) => {
          if (sending) return;
          const btn = e.target.closest('button[data-rm]');
          if (!btn) return;
          const idx = Number(btn.dataset.rm);
          items.splice(idx, 1);
          renderPreview();
        });

        addBtn.addEventListener('click', () => {
          if (sending) return;
          pickFiles(acceptMore, (more) => {
            items.push(...more.map((file) => ({ file, type: inferMediaType(file, forced) })));
            renderPreview();
          });
        });

        cancelBtn.addEventListener('click', () => {
          if (!sending) close();
        });

        sendBtn.addEventListener('click', async () => {
          if (sending || !items.length) return;
          sending = true;
          cancelBtn.disabled = true;
          addBtn.disabled = true;
          sendBtn.disabled = true;
          captionEl.disabled = true;
          const caption = captionEl.value.trim();
          const total = items.length;
          let sentCount = 0;
          try {
            while (items.length) {
              const current = items[0];
              sendBtn.textContent = total > 1 ? `Sending ${sentCount + 1}/${total}…` : 'Sending…';
              let thumb = null;
              if (current.type === 'video') thumb = await videoThumb(current.file).catch(() => null);
              await sendPayload({
                type: current.type,
                body: sentCount === 0 ? caption : '',
                file: current.file,
                thumb,
                label: current.file.name,
              });
              items.shift();
              sentCount += 1;
            }
            if (draft && els.input) els.input.value = '';
            close();
            toast(total > 1 ? `Sent ${total} files` : 'Sent', 'success');
          } catch {
            sending = false;
            cancelBtn.disabled = false;
            addBtn.disabled = false;
            sendBtn.disabled = false;
            captionEl.disabled = false;
            renderPreview();
          }
        });
      },
    });
  }

  // Video thumbnail extraction (for the reference-style video card)
  function videoThumb(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const video = document.createElement('video');
      video.src = url;
      video.muted = true;
      video.playsInline = true;
      video.addEventListener('loadeddata', () => {
        video.currentTime = Math.min(0.6, (video.duration || 1) * 0.15);
      }, { once: true });
      video.addEventListener('seeked', () => {
        const canvas = document.createElement('canvas');
        canvas.width = 480;
        canvas.height = Math.round(480 * (video.videoHeight / video.videoWidth || 0.62));
        canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
        canvas.toBlob((blob) => { URL.revokeObjectURL(url); resolve(new File([blob], 'thumb.jpg', { type: 'image/jpeg' })); }, 'image/jpeg', 0.82);
      }, { once: true });
      video.addEventListener('error', () => { URL.revokeObjectURL(url); reject(new Error('thumb failed')); }, { once: true });
    });
  }

  // rich message modals
  function pollModal() {
    modal({
      title: 'Create poll',
      body: `<label class="field-label">Question</label>
        <input class="field-input" id="poll-q" placeholder="What should we ship next?">
        <label class="field-label">Options</label>
        <div id="poll-options">
          <input class="field-input" style="margin-bottom:8px" placeholder="Option 1">
          <input class="field-input" style="margin-bottom:8px" placeholder="Option 2">
        </div>
        <button class="btn-outline" id="poll-add" style="margin-top:6px;width:100%">+ Add option</button>`,
      actions: `<button class="btn-ghost" data-cancel>Cancel</button><button class="btn-primary" data-send>Send poll</button>`,
      onMount(el, close) {
        el.querySelector('[data-cancel]').addEventListener('click', close);
        el.querySelector('#poll-add').addEventListener('click', () => {
          const input = document.createElement('input');
          input.className = 'field-input';
          input.style.marginBottom = '8px';
          input.placeholder = `Option ${el.querySelectorAll('#poll-options input').length + 1}`;
          el.querySelector('#poll-options').appendChild(input);
        });
        el.querySelector('[data-send]').addEventListener('click', async (e) => {
          const question = el.querySelector('#poll-q').value.trim();
          const options = [...el.querySelectorAll('#poll-options input')].map((i) => i.value.trim()).filter(Boolean);
          if (!question || options.length < 2) return toast('Add a question and at least two options.', 'error');
          e.target.disabled = true;
          try {
            await sendPayload({ type: 'poll', payload: { question, options, votes: {}, votesByUser: {} } });
            close();
          } catch { e.target.disabled = false; }
        });
      },
    });
  }

  function checklistModal() {
    modal({
      title: 'Create checklist',
      body: `<label class="field-label">Title</label>
        <input class="field-input" id="cl-title" placeholder="Task list">
        <label class="field-label">Items</label>
        <div id="cl-items"><input class="field-input" style="margin-bottom:8px" placeholder="Item 1"><input class="field-input" style="margin-bottom:8px" placeholder="Item 2"></div>
        <button class="btn-outline" id="cl-add" style="margin-top:6px;width:100%">+ Add item</button>`,
      actions: `<button class="btn-ghost" data-cancel>Cancel</button><button class="btn-primary" data-send>Send checklist</button>`,
      onMount(el, close) {
        el.querySelector('[data-cancel]').addEventListener('click', close);
        el.querySelector('#cl-add').addEventListener('click', () => {
          const input = document.createElement('input');
          input.className = 'field-input';
          input.style.marginBottom = '8px';
          input.placeholder = `Item ${el.querySelectorAll('#cl-items input').length + 1}`;
          el.querySelector('#cl-items').appendChild(input);
        });
        el.querySelector('[data-send]').addEventListener('click', async (e) => {
          const title = el.querySelector('#cl-title').value.trim() || 'Checklist';
          const items = [...el.querySelectorAll('#cl-items input')].map((i) => ({ text: i.value.trim(), done: false })).filter((i) => i.text);
          if (!items.length) return toast('Add at least one item.', 'error');
          e.target.disabled = true;
          try { await sendPayload({ type: 'checklist', payload: { title, items } }); close(); }
          catch { e.target.disabled = false; }
        });
      },
    });
  }

  function dateModal() {
    const today = new Date().toISOString().slice(0, 10);
    modal({
      title: 'Share a date',
      body: `<label class="field-label">Title</label>
        <input class="field-input" id="date-title" placeholder="Launch review">
        <label class="field-label">Date</label>
        <input class="field-input" id="date-value" type="date" value="${today}">
        <label class="field-label">Time (optional)</label>
        <input class="field-input" id="date-time" type="time">
        <label class="field-label">Note</label>
        <textarea id="date-note" placeholder="Add details…"></textarea>`,
      actions: `<button class="btn-ghost" data-cancel>Cancel</button><button class="btn-primary" data-send>Send date</button>`,
      onMount(el, close) {
        el.querySelector('[data-cancel]').addEventListener('click', close);
        el.querySelector('[data-send]').addEventListener('click', async (e) => {
          const title = el.querySelector('#date-title').value.trim();
          if (!title) return toast('Add a title.', 'error');
          e.target.disabled = true;
          try {
            await sendPayload({
              type: 'date',
              payload: {
                title, date: el.querySelector('#date-value').value,
                time: el.querySelector('#date-time').value, note: el.querySelector('#date-note').value.trim(),
              },
            });
            close();
          } catch { e.target.disabled = false; }
        });
      },
    });
  }

  function articleModal() {
    modal({
      title: 'Share an article',
      body: `<label class="field-label">Kicker (optional)</label>
        <input class="field-input" id="art-kicker" placeholder="PRODUCT UPDATE">
        <label class="field-label">Title</label>
        <input class="field-input" id="art-title" placeholder="Article title">
        <label class="field-label">Body</label>
        <textarea id="art-body" placeholder="Write the summary…"></textarea>
        <label class="field-label">Link (optional)</label>
        <input class="field-input" id="art-url" placeholder="https://…">`,
      actions: `<button class="btn-ghost" data-cancel>Cancel</button><button class="btn-primary" data-send>Send article</button>`,
      onMount(el, close) {
        el.querySelector('[data-cancel]').addEventListener('click', close);
        el.querySelector('[data-send]').addEventListener('click', async (e) => {
          const title = el.querySelector('#art-title').value.trim();
          if (!title) return toast('Add a title.', 'error');
          e.target.disabled = true;
          try {
            await sendPayload({
              type: 'article',
              payload: {
                kicker: el.querySelector('#art-kicker').value.trim(),
                title, body: el.querySelector('#art-body').value.trim(),
                url: el.querySelector('#art-url').value.trim(),
              },
            });
            close();
          } catch { e.target.disabled = false; }
        });
      },
    });
  }

  // inline Telegram-style voice recorder + video recording modal
  let stopVoiceRecording = null;

  function fmtVoiceClock(ms) {
    const totalCs = Math.max(0, Math.floor(ms / 10));
    const cs = totalCs % 100;
    const totalSec = Math.floor(totalCs / 100);
    const s = totalSec % 60;
    const m = Math.floor(totalSec / 60);
    return `${m}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
  }

  function resamplePeaks(samples, count = 56) {
    if (!samples.length) return [];
    const out = [];
    for (let i = 0; i < count; i++) {
      const a = Math.floor((i * samples.length) / count);
      const b = Math.max(a + 1, Math.floor(((i + 1) * samples.length) / count));
      let peak = 0;
      for (let j = a; j < b; j++) peak = Math.max(peak, samples[j]);
      out.push(Math.max(3, Math.min(28, Math.round(peak))));
    }
    return out;
  }

  async function startInlineVoiceRecorder() {
    if (stopVoiceRecording || !state.active) return;
    if (!navigator.mediaDevices || !window.MediaRecorder) {
      toast('Voice recording is not supported in this browser — attach an audio file instead.', 'error');
      return;
    }
    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      toast(`${err.message} — allow microphone access or use the paperclip to attach audio.`, 'error');
      return;
    }

    let audioCtx = null;
    let analyser = null;
    let dataArr = null;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) {
        audioCtx = new AC();
        analyser = audioCtx.createAnalyser();
        analyser.fftSize = 128;
        audioCtx.createMediaStreamSource(stream).connect(analyser);
        dataArr = new Uint8Array(analyser.fftSize);
      }
    } catch { }

    const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
    const recorder = new MediaRecorder(stream, { mimeType: mime });
    const chunks = [];
    const recordedPeaks = [];
    const liveBars = [];
    let paused = false;
    let cancelled = false;
    let elapsedMs = 0;
    let segmentStart = performance.now();

    els.composer.hidden = true;
    els.voiceComposer.hidden = false;
    els.voiceWave.innerHTML = '';
    els.voiceTimer.textContent = '0:00.00';
    els.voiceDot.classList.remove('paused');
    els.voicePause.innerHTML = I.pause;
    els.voiceSend.disabled = false;

    const pushWaveBar = () => {
      let level = 4;
      if (analyser && dataArr) {
        analyser.getByteTimeDomainData(dataArr);
        let peak = 0;
        for (let i = 0; i < dataArr.length; i++) {
          const d = Math.abs(dataArr[i] - 128);
          if (d > peak) peak = d;
        }
        level = Math.max(3, Math.min(26, Math.round(3 + (peak / 64) * 23)));
      } else {
        level = Math.max(3, Math.round(4 + Math.random() * 14));
      }
      recordedPeaks.push(level);
      liveBars.push(level);
      if (liveBars.length > 52) liveBars.shift();
      els.voiceWave.innerHTML = liveBars.map((h) => `<i style="height:${h}px"></i>`).join('');
    };

    const clockId = setInterval(() => {
      if (paused) return;
      const curMs = elapsedMs + (performance.now() - segmentStart);
      els.voiceTimer.textContent = fmtVoiceClock(curMs);
      if (curMs >= 180000 && !els.voiceSend.disabled) onSend();
    }, 50);

    const waveId = setInterval(() => {
      if (!paused) pushWaveBar();
    }, 70);

    const teardown = () => {
      clearInterval(clockId);
      clearInterval(waveId);
      stopVoiceRecording = null;
      els.voiceDiscard.removeEventListener('click', onDiscard);
      els.voicePause.removeEventListener('click', onTogglePause);
      els.voiceSend.removeEventListener('click', onSend);
      if (audioCtx) audioCtx.close().catch(() => {});
      if (stream) stream.getTracks().forEach((t) => t.stop());
      els.voiceComposer.hidden = true;
      els.composer.hidden = false;
    };

    const onDiscard = () => {
      cancelled = true;
      if (recorder.state !== 'inactive') recorder.stop();
      else teardown();
      els.input?.focus();
    };

    const onTogglePause = () => {
      if (recorder.state === 'inactive') return;
      if (!paused) {
        elapsedMs += performance.now() - segmentStart;
        paused = true;
        if (typeof recorder.pause === 'function') recorder.pause();
        els.voiceDot.classList.add('paused');
        els.voicePause.innerHTML = I.play;
        els.voicePause.title = 'Resume recording';
      } else {
        segmentStart = performance.now();
        paused = false;
        if (typeof recorder.resume === 'function') recorder.resume();
        els.voiceDot.classList.remove('paused');
        els.voicePause.innerHTML = I.pause;
        els.voicePause.title = 'Pause recording';
      }
    };

    const onSend = () => {
      if (els.voiceSend.disabled) return;
      els.voiceSend.disabled = true;
      if (!paused) elapsedMs += performance.now() - segmentStart;
      cancelled = false;
      if (recorder.state !== 'inactive') recorder.stop();
    };

    recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    recorder.onstop = async () => {
      const duration = Math.max(1, Math.round(elapsedMs / 1000));
      const peaks = resamplePeaks(recordedPeaks, 56);
      const type = recorder.mimeType || 'audio/webm';
      const blob = new Blob(chunks, { type });
      teardown();
      if (cancelled || !blob.size) return;
      const file = new File([blob], `voice-note-${new Date().toISOString().slice(11, 19).replace(/:/g, '-')}.webm`, { type });
      try {
        await sendPayload({ type: 'music', file, payload: { duration, peaks } });
        toast('Voice note sent');
      } catch { }
    };

    els.voiceDiscard.addEventListener('click', onDiscard);
    els.voicePause.addEventListener('click', onTogglePause);
    els.voiceSend.addEventListener('click', onSend);
    stopVoiceRecording = onDiscard;
    recorder.start(250);
  }

  // media recording (video modal)
  function recordModal(kind) {
    const isVideo = kind === 'video';
    modal({
      title: isVideo ? 'Record video' : 'Record audio',
      body: `
        <p id="rec-status">Preparing ${isVideo ? 'camera' : 'microphone'}…</p>
        <video id="rec-video" class="rec-preview" ${isVideo ? '' : 'hidden'} muted playsinline autoplay></video>
        <div id="rec-wave" style="font-size:13px;color:#8d7f72;margin-top:10px;display:flex;align-items:center;gap:8px"><span class="rec-dot"></span><span id="rec-time">00:00</span></div>
        <div id="rec-error" class="form-error" hidden></div>`,
      actions: `<button class="btn-ghost" data-cancel>Cancel</button>
        <button class="btn-primary" data-start>Start recording</button>
        <button class="btn-primary" data-stop hidden>Stop &amp; send</button>`,
      onMount(el, close) {
        let stream = null, recorder = null, chunks = [], timer = null, started = 0;
        const videoEl = el.querySelector('#rec-video');
        const statusEl = el.querySelector('#rec-status');
        const errEl = el.querySelector('#rec-error');
        const startBtn = el.querySelector('[data-start]');
        const stopBtn = el.querySelector('[data-stop]');
        const timeEl = el.querySelector('#rec-time');

        const cleanup = () => {
          clearInterval(timer);
          if (stream) stream.getTracks().forEach((t) => t.stop());
          if (recorder && recorder.state !== 'inactive') recorder.stop();
        };
        el.querySelector('[data-cancel]').addEventListener('click', () => { cleanup(); close(); });

        startBtn.addEventListener('click', async () => {
          startBtn.disabled = true;
          try {
            if (!navigator.mediaDevices || !window.MediaRecorder) throw new Error('Recording is not supported by this browser.');
            stream = await navigator.mediaDevices.getUserMedia(isVideo ? { video: { width: 960, height: 540 }, audio: true } : { audio: true });
            if (isVideo) videoEl.srcObject = stream;
            statusEl.textContent = 'Recording… speak now.';
            const mime = isVideo ? (MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ? 'video/webm;codecs=vp9' : 'video/webm')
              : (MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm');
            recorder = new MediaRecorder(stream, { mimeType: mime });
            chunks = [];
            recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
            recorder.start();
            started = Date.now();
            timer = setInterval(() => {
              timeEl.textContent = fmtDuration((Date.now() - started) / 1000);
              if (Date.now() - started > 120000) stopBtn.click();
            }, 250);
            startBtn.hidden = true;
            stopBtn.hidden = false;
            stopBtn.focus();
          } catch (err) {
            errEl.hidden = false;
            errEl.textContent = `${err.message} — you can still use the paperclip to attach a ${isVideo ? 'video' : 'audio'} file.`;
            startBtn.disabled = false;
          }
        });

        stopBtn.addEventListener('click', () => {
          stopBtn.disabled = true;
          statusEl.textContent = 'Saving recording…';
          recorder.onstop = async () => {
            const type = recorder.mimeType || (isVideo ? 'video/webm' : 'audio/webm');
            const blob = new Blob(chunks, { type });
            const ext = isVideo ? 'webm' : 'webm';
            const file = new File([blob], `${isVideo ? 'recording' : 'voice-note'}-${new Date().toISOString().slice(11, 19).replace(/:/g, '-')}.${ext}`, { type });
            cleanup();
            try {
              if (isVideo) {
                const thumb = await videoThumb(file).catch(() => null);
                await sendPayload({ type: 'video', file, thumb });
              } else {
                await sendPayload({ type: 'music', file });
              }
              close();
              toast('Recording sent');
            } catch (err) {
              errEl.hidden = false;
              errEl.textContent = err.message;
              stopBtn.disabled = false;
            }
          };
          recorder.stop();
        });
      },
    });
  }

  // ── boot ───────────────────────────────────────────────────────────
  els.search?.addEventListener('input', () => {
    state.filter = els.search.value;
    renderList();
  });

  (async () => {
    if (isAdmin) {
      if (els.sidebarList) els.sidebarList.innerHTML = `<div class="goad-loader-screen" style="min-height:140px"><span class="goad-spinner" aria-hidden="true"></span><span>Loading chats…</span></div>`;
      if (els.messages) els.messages.innerHTML = `<div class="goad-loader-screen"><span class="goad-spinner" aria-hidden="true"></span><span>Loading messages…</span></div>`;
      await loadPeople();
    } else {
      if (els.messages) els.messages.innerHTML = `<div class="goad-loader-screen"><span class="goad-spinner" aria-hidden="true"></span><span>Loading chat…</span></div>`;
      // Users and agents always have exactly one conversation: with Admin.
      const boot = await api('/api/me');
      const ap = boot.adminPeer || {};
      state.active = {
        id: ap.id || boot.adminId,
        kind: 'user',
        name: ap.name || 'Admin',
        role: ap.title || 'Administrator',
        status: ap.status || 'Online',
        avatar: ap.avatar || '/assets/avatars/admin.jpg',
      };
      renderHeader();
      await fetchMessages(true);
      scrollToBottom();
      loadStorage(true);
    }
    const onVis = () => { if (!document.hidden) markThreadRead(); };
    document.addEventListener('visibilitychange', onVis);
    state.polling = setInterval(() => {
      fetchMessages(false, { poll: true });
      if (isAdmin) loadPeople({ silent: true });
    }, 4000);
    window.__goadChatCleanup = () => {
      clearInterval(state.polling);
      document.removeEventListener('visibilitychange', onVis);
      if (stopVoiceRecording) stopVoiceRecording();
    };
  })();

  state.refresh = async () => {
    if (isAdmin) {
      await loadPeople({ silent: true });
    }
    await fetchMessages(true);
    loadStorage(true);
  };

  return state;
}
