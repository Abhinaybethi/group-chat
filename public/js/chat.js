(function () {
  'use strict';

  const M = window.CoveChat;
  const chats = [];
  const $ = (id) => document.getElementById(id);

  let active = null;
  let user = null;
  let socket = null;
  let joinedRoomId = null;
  let joinToken = 0;
  let searchToken = 0;

  const drafts = new Map();
  const timeline = $('timeline');
  const input = $('message');
  const send = $('send');

  const clock = (at) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  function node(tag, cls, value) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (value !== undefined) e.textContent = value;
    return e;
  }
  function bottom() { timeline.scrollTop = timeline.scrollHeight; $('jump').hidden = true; }
  function nearBottom() { return timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight < 80; }
  const CONNECTION_LABELS = { live: 'Live', connecting: 'Connecting', reconnecting: 'Reconnecting', offline: 'Offline' };
  function connection(state) {
    const el = $('connection');
    el.dataset.state = state;
    el.textContent = CONNECTION_LABELS[state];
    el.setAttribute('aria-label', 'Connection: ' + CONNECTION_LABELS[state]);
  }
  function status(text) { $('chat-status').textContent = text || ''; }
  function escId(value) { return encodeURIComponent(value); }
  function isDirect(chat) { return chat && chat.type === 'direct'; }
  function chatKind(chat) { return isDirect(chat) ? 'Direct message' : 'Public conversation'; }
  function chatBadge(chat) { return isDirect(chat) ? 'DIRECT' : 'PUBLIC'; }
  function initials(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    return (parts[0] ? parts[0][0] : '?') + (parts[1] ? parts[1][0] : '');
  }
  function normalizeConversation(c) {
    return {
      id: c.id,
      name: c.name,
      type: c.type || 'public',
      participant: c.participant || null,
      initials: initials(c.name),
      messages: [],
      unread: 0,
      joined: false
    };
  }
  function upsertConversation(c) {
    let existing = chats.find((x) => x.id === c.id);
    if (existing) {
      existing.name = c.name;
      existing.type = c.type || existing.type || 'public';
      existing.participant = c.participant || existing.participant || null;
      existing.initials = initials(c.name);
      return existing;
    }
    existing = normalizeConversation(c);
    chats.push(existing);
    return existing;
  }

  function sortChats() {
    chats.sort((a, b) => {
      const aLast = a.messages.length ? a.messages[a.messages.length - 1].at : '';
      const bLast = b.messages.length ? b.messages[b.messages.length - 1].at : '';
      if (aLast !== bLast) return bLast.localeCompare(aLast);
      if (a.type !== b.type) return a.type === 'direct' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }

  function conversationButton(c) {
    const b = node('button', 'conversation');
    b.type = 'button';
    b.dataset.chatId = c.id;
    b.setAttribute('aria-current', String(c === active));
    const last = c.messages[c.messages.length - 1];
    const info = node('span', 'info');
    const preview = last ? (last.pending ? 'Sending…' : last.failed ? 'Failed to send' : last.text) : (isDirect(c) ? 'Start a private conversation' : 'No messages');
    info.append(node('strong', '', c.name), node('small', '', preview));
    const meta = node('span', 'meta');
    meta.append(node('time', '', last ? clock(last.at) : ''));
    if (c.unread > 0 && c !== active) meta.append(node('span', 'unread', String(c.unread)));
    b.append(node('span', 'avatar', c.initials), info, meta);
    b.addEventListener('click', () => selectConversation(c.id, true));
    return b;
  }

  function list() {
    const matches = M.filterChats(chats, $('search').value);
    const publicMatches = matches.filter((c) => !isDirect(c));
    const directMatches = chats.filter((c) => isDirect(c)).filter((c) => c.name.toLowerCase().includes(String($('search').value || '').trim().toLowerCase()));

    const publicList = $('conversations');
    publicList.replaceChildren();
    publicMatches.forEach((c) => publicList.append(conversationButton(c)));
    $('empty').hidden = publicMatches.length > 0;

    const directList = $('direct-conversations');
    directList.replaceChildren();
    directMatches.forEach((c) => directList.append(conversationButton(c)));
    $('direct-empty').hidden = directMatches.length > 0;
  }

  function render(follow) {
    const stick = follow === undefined ? nearBottom() : follow;
    const previous = timeline.scrollTop;
    if (!active) return;
    $('chat-name').textContent = active.name;
    $('chat-kind').textContent = chatKind(active);
    $('chat-badge').textContent = chatBadge(active);
    $('avatar').textContent = active.initials;
    timeline.replaceChildren();
    if (!active.messages.length) {
      const empty = node('div', 'empty-note', isDirect(active) ? 'No messages yet. Say hello.' : 'No messages yet.');
      timeline.append(empty);
    }
    let day = '';
    active.messages.forEach((m) => {
      const d = new Date(m.at).toLocaleDateString([], { dateStyle: 'medium' });
      if (d !== day) { timeline.append(node('div', 'date', d)); day = d; }
      const row = node('div', 'message-row' + (m.out ? ' out' : ''));
      const bubble = node('div', 'bubble' + (m.pending ? ' pending' : '') + (m.failed ? ' failed' : ''));
      if (!m.out) bubble.append(node('span', 'sender', m.sender));
      const t = node('time', '', clock(m.at));
      t.dateTime = m.at;
      bubble.append(node('p', '', m.text), t);
      if (m.out && (m.pending || m.failed)) {
        bubble.append(node('span', 'msg-state' + (m.failed ? ' failed' : ''), m.failed ? 'Not delivered' : 'Sending…'));
      }
      if (m.out && m.failed) {
        const retry = node('button', 'retry', 'Retry');
        retry.type = 'button';
        retry.addEventListener('click', () => retryMessage(m));
        bubble.append(retry);
      }
      row.append(bubble);
      timeline.append(row);
    });
    list();
    if (stick) bottom();
    else { timeline.scrollTop = previous; $('jump').hidden = nearBottom(); }
  }

  function resize() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 120) + 'px';
    const hasText = !!input.value.trim();
    send.disabled = !active || !user || !hasText || !active.joined;
  }

  async function api(path, options) {
    const r = await fetch(path, { cache: 'no-store', ...options });
    if (r.status === 401) { location.replace('/login'); throw new Error('Session expired'); }
    let body = null;
    try { body = await r.json(); } catch {}
    if (!r.ok) {
      const err = new Error((body && body.code) || ('Request failed (' + r.status + ')'));
      err.status = r.status;
      err.body = body;
      throw err;
    }
    return body;
  }

  function mapped(m) {
    return { ...m, out: user && m.userId === user.id, pending: false, failed: false };
  }

  function upsertMessage(chat, message, options) {
    const incoming = mapped(message);
    const byId = chat.messages.findIndex((m) => m.id === incoming.id);
    if (byId !== -1) {
      chat.messages[byId] = { ...chat.messages[byId], ...incoming, pending: false, failed: false };
      return { changed: true, appended: false };
    }
    if (incoming.clientMessageId) {
      const pendingIndex = chat.messages.findIndex((m) => m.pending && m.clientMessageId && m.clientMessageId === incoming.clientMessageId);
      if (pendingIndex !== -1) {
        chat.messages[pendingIndex] = { ...chat.messages[pendingIndex], ...incoming, pending: false, failed: false };
        return { changed: true, appended: false };
      }
    }
    chat.messages.push(incoming);
    if (options && options.unread && active !== chat && !incoming.out) chat.unread += 1;
    return { changed: true, appended: true };
  }

  function sortMessages(chat) {
    chat.messages.sort((a, b) => String(a.at).localeCompare(String(b.at)) || String(a.id || '').localeCompare(String(b.id || '')));
  }

  async function load(chat) {
    if (!chat) return;
    try {
      const d = await api('/api/chat/conversations/' + escId(chat.id) + '/messages');
      const existingPending = chat.messages.filter((m) => m.pending || m.failed);
      const merged = new Map();
      d.messages.map(mapped).forEach((m) => merged.set(m.id, m));
      existingPending.forEach((m) => {
        if (!m.clientMessageId || ![...merged.values()].some((x) => x.clientMessageId === m.clientMessageId)) {
          merged.set('pending:' + m.clientMessageId, m);
        }
      });
      chat.messages = [...merged.values()];
      sortMessages(chat);
      if (active === chat) render(nearBottom());
      sortChats();
      list();
    } catch (e) {
      if (active === chat) status('Could not load messages. Refresh to retry.');
    }
  }

  async function ensureConversation(conversationId) {
    let chat = chats.find((x) => x.id === conversationId);
    if (chat) return chat;
    try {
      await loadConversations();
      chat = chats.find((x) => x.id === conversationId);
      if (chat) await load(chat);
      return chat || null;
    } catch {
      return null;
    }
  }

  async function liveMessage(d) {
    if (!d || (d.type !== 'message.created' && d.type !== 'new_message') || !d.conversationId || !d.message) return;
    let chat = chats.find((x) => x.id === d.conversationId);
    if (!chat) chat = await ensureConversation(d.conversationId);
    if (!chat) return;
    const stick = active === chat && nearBottom();
    const result = upsertMessage(chat, d.message, { unread: true });
    if (!result.changed) return;
    sortMessages(chat);
    sortChats();
    if (active === chat) render(stick);
    else list();
  }

  function resync() {
    chats.forEach((c) => { load(c); });
  }

  function emitAck(event, payload) {
    return new Promise((resolve) => {
      if (!socket || !socket.connected) return resolve({ ok: false, code: 'OFFLINE' });
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve({ ok: false, code: 'TIMEOUT' });
      }, 5000);
      socket.timeout(5000).emit(event, payload, (err, response) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) return resolve({ ok: false, code: 'TIMEOUT' });
        resolve(response || { ok: false, code: 'NO_ACK' });
      });
    });
  }

  async function joinActiveRoom(chat) {
    if (!chat || !socket || !socket.connected) return false;
    const token = ++joinToken;
    chat.joined = false;
    resize();
    status('Joining conversation…');
    const ack = await emitAck('join_room', { conversationId: chat.id });
    if (token !== joinToken || active !== chat) return false;
    if (!ack || !ack.ok) {
      chat.joined = false;
      resize();
      if (ack && ack.code === 'UNAUTHENTICATED') { location.replace('/login'); return false; }
      status(ack && ack.code === 'FORBIDDEN' ? 'You do not have access to this conversation.' : 'Could not join conversation. Try again.');
      return false;
    }
    chat.joined = true;
    resize();
    status('Live connected');
    return true;
  }

  async function leaveRoom(chat) {
    if (!chat || !socket || !socket.connected || !chat.joined) return;
    try { socket.emit('leave_room', { conversationId: chat.id }); } catch {}
    chat.joined = false;
  }

  async function selectConversation(chatId, userInitiated) {
    const chat = chats.find((c) => c.id === chatId);
    if (!chat) return;
    if (active === chat && userInitiated) {
      $('shell').classList.add('open');
      return;
    }
    if (active) {
      drafts.set(active.id, input.value);
      await leaveRoom(active);
    }
    active = chat;
    active.unread = 0;
    input.value = drafts.get(chat.id) || '';
    $('shell').classList.add('open');
    $('chat-name').setAttribute('tabindex', '-1');
    $('chat-name').focus();
    render(true);
    resize();
    await load(chat);
    if (socket && socket.connected) await joinActiveRoom(chat);
    else { status('Connecting…'); resize(); }
  }

  function connectLive() {
    if (socket) return;
    socket = io();
    socket.on('connect', async () => {
      connection('live');
      status('Live connected');
      if (active) {
        await load(active);
        await joinActiveRoom(active);
      }
      resync();
    });
    socket.on('disconnect', (reason) => {
      chats.forEach((c) => { c.joined = false; });
      resize();
      if (reason === 'io server disconnect') {
        connection('offline');
        status('Signed out or session expired.');
        api('/api/auth/me').then(() => socket.connect()).catch(() => {});
      } else {
        connection('reconnecting');
        status('Disconnected · reconnecting…');
      }
    });
    socket.on('connect_error', (error) => {
      if (error && error.data && error.data.code === 'UNAUTHENTICATED') {
        connection('offline');
        location.replace('/login');
        return;
      }
      connection('reconnecting');
      status('Live unavailable · retrying…');
    });
    // Support both event names through the same ingestion path.
    socket.on('message.created', liveMessage);
    socket.on('new_message', liveMessage);
  }

  function makeClientMessageId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
    return 'cmsg-' + Date.now() + '-' + Math.random().toString(16).slice(2);
  }

  async function sendMessage(text, existingClientMessageId) {
    if (!active || !user || !socket || !socket.connected || !active.joined) return;
    const chat = active;
    const clientMessageId = existingClientMessageId || makeClientMessageId();
    let pending = chat.messages.find((m) => m.clientMessageId === clientMessageId && m.out);
    if (!pending) {
      pending = {
        id: 'pending-' + clientMessageId,
        clientMessageId,
        userId: user.id,
        sender: user.fullName,
        text,
        at: new Date().toISOString(),
        out: true,
        pending: true,
        failed: false
      };
      chat.messages.push(pending);
      sortMessages(chat);
    } else {
      pending.pending = true;
      pending.failed = false;
      pending.text = text;
    }
    if (active === chat) render(true);
    else list();

    const ack = await emitAck('new_message', { conversationId: chat.id, message: text, clientMessageId });
    const target = chats.find((c) => c.id === chat.id);
    if (!target) return;
    const msg = target.messages.find((m) => m.clientMessageId === clientMessageId && m.out);
    if (ack && ack.ok && ack.message) {
      if (msg) {
        Object.assign(msg, mapped(ack.message), { pending: false, failed: false });
      } else {
        upsertMessage(target, ack.message, { unread: false });
      }
      if (active === target && input.value === text) input.value = '';
      if (drafts.get(target.id) === text) drafts.delete(target.id);
      status('Sent');
    } else {
      if (msg) { msg.pending = false; msg.failed = true; }
      status(ack && ack.code === 'UNAUTHENTICATED' ? 'Session expired. Please sign in again.' : 'Could not send message. Retry when ready.');
      if (ack && ack.code === 'UNAUTHENTICATED') location.replace('/login');
    }
    sortMessages(target);
    sortChats();
    if (active === target) { render(nearBottom()); resize(); } else list();
  }

  function retryMessage(message) {
    if (!active || !message.failed) return;
    sendMessage(message.text, message.clientMessageId);
  }

  $('compose').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text || !active || !user || !active.joined) return;
    const clientMessageId = makeClientMessageId();
    drafts.set(active.id, text);
    input.value = '';
    resize();
    await sendMessage(text, clientMessageId);
  });

  $('back').addEventListener('click', () => { $('shell').classList.remove('open'); $('search').focus(); });
  timeline.addEventListener('scroll', () => { $('jump').hidden = nearBottom(); });
  $('jump').addEventListener('click', bottom);
  $('search').addEventListener('input', list);
  input.addEventListener('input', resize);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (!send.disabled) $('compose').requestSubmit();
    }
  });

  function showSearchResult(foundUser) {
    const box = $('user-result');
    box.replaceChildren();
    if (!foundUser) { box.hidden = true; return; }
    box.hidden = false;
    box.append(node('strong', '', foundUser.fullName));
    box.append(node('small', '', foundUser.email));
    const btn = node('button', '', 'Start conversation');
    btn.type = 'button';
    btn.addEventListener('click', () => startDirectConversation(foundUser.email));
    box.append(btn);
  }

  async function startDirectConversation(email) {
    status('Opening conversation…');
    try {
      const data = await api('/api/chat/conversations/direct', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email })
      });
      showSearchResult(null);
      $('user-email').value = '';
      $('user-search-status').textContent = '';
      const conv = upsertConversation(data.conversation);
      sortChats();
      list();
      await selectConversation(conv.id, true);
      await load(conv);
      status('Conversation ready');
    } catch (e) {
      if (e && e.status === 404) $('user-search-status').textContent = 'No user found with that email address.';
      else if (e && e.status === 400) $('user-search-status').textContent = 'You cannot start a conversation with yourself.';
      else if (e && e.status === 429) $('user-search-status').textContent = 'Too many lookups. Please wait a moment.';
      else $('user-search-status').textContent = 'Could not start conversation.';
    }
  }

  $('user-search').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = $('user-email').value.trim().toLowerCase();
    const token = ++searchToken;
    showSearchResult(null);
    if (!email) { $('user-search-status').textContent = 'Enter an email address.'; return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { $('user-search-status').textContent = 'Enter a valid email address.'; return; }
    $('user-search-status').textContent = 'Looking up user…';
    $('user-search-btn').disabled = true;
    try {
      const data = await api('/api/chat/users?email=' + encodeURIComponent(email));
      if (token !== searchToken) return;
      $('user-search-status').textContent = 'User found.';
      showSearchResult(data.user);
    } catch (err) {
      if (token !== searchToken) return;
      if (err && err.status === 404) $('user-search-status').textContent = 'No user found with that email address.';
      else if (err && err.status === 400) $('user-search-status').textContent = 'You cannot start a conversation with yourself.';
      else if (err && err.status === 429) $('user-search-status').textContent = 'Too many lookups. Please wait a moment.';
      else $('user-search-status').textContent = 'Could not search right now.';
    } finally {
      if (token === searchToken) $('user-search-btn').disabled = false;
    }
  });

  async function loadConversations() {
    const data = await api('/api/chat/conversations');
    data.conversations.forEach((c) => upsertConversation(c));
    sortChats();
    list();
  }

  (async () => {
    try {
      const d = await api('/api/auth/me');
      user = d.user;
      $('profile').textContent = user.fullName.slice(0, 2).toUpperCase();
      await loadConversations();
      active = chats.find((c) => c.type !== 'direct') || chats[0] || null;
      if (active) {
        active.unread = 0;
        render(true);
      } else {
        $('chat-name').textContent = 'No conversation';
        $('chat-kind').textContent = 'Select a conversation';
      }
      resize();
      connectLive();
      await Promise.all(chats.map((c) => load(c)));
      if (active && socket && socket.connected) await joinActiveRoom(active);
      list();
    } catch (e) {
      status('Unable to load chats. Refresh to retry.');
    }
  })();

  resize();
})();
