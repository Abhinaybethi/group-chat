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

    const groupMatches = chats.filter((c) => c.type === 'group');
    const groupList = $('groups');
    groupList.replaceChildren();
    if (groupMatches.length > 0) {
      groupMatches.forEach((c) => groupList.append(groupButton(c)));
      $('groups-empty').hidden = true;
    } else {
      $('groups-empty').hidden = false;
    }

    const communityMatches = chats.filter((c) => c.type === 'public' && c.name !== 'public');
    const communityList = $('communities');
    communityList.replaceChildren();
    if (communityMatches.length > 0) {
      communityMatches.forEach((c) => communityList.append(conversationButton(c)));
      $('communities-empty').hidden = false;
    } else {
      $('communities-empty').hidden = true;
    }
  }

  function groupButton(c) {
    const b = node('button', 'conversation group');
    b.type = 'button';
    b.dataset.chatId = c.id;
    b.setAttribute('aria-current', String(c === active));
    const last = c.messages[c.messages.length - 1];
    const info = node('span', 'info');
    const preview = last ? (last.pending ? 'Sending…' : last.failed ? 'Failed to send' : last.text) : 'Start group conversation';
    info.append(node('strong', '', c.name), node('small', '', preview));
    const meta = node('span', 'meta');
    meta.append(node('time', '', last ? clock(last.at) : ''));
    if (c.unread > 0 && c !== active) meta.append(node('span', 'unread', String(c.unread)));
    // Show member count
    const memberCount = c.participant ? 2 : 0;
    const members = node('span', 'members');
    members.append(node('text', '', `${memberCount} members`));
    b.append(node('span', 'avatar', c.initials), info, meta, members);
    b.addEventListener('click', () => selectConversation(c.id, true));
    return b;
  }

  async function createGroup() {
    const name = prompt('Enter group name:');
    if (!name || name.trim().length === 0) return;
    status('Creating group…');
    try {
      const data = await api('/api/chat/conversations/group', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name })
      });
      showSearchResult(null);
      const conv = upsertConversation(data.conversation);
      sortChats();
      list();
      await selectConversation(conv.id, true);
      await load(conv);
      status('Group created');
    } catch (e) {
      status('Could not create group. Try again.');
      console.error(e);
    }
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

  // Global token variable - set after auth response
  let authToken = null;

  // Function to set the auth token from the session cookie (server-side rendered)
  function setAuthToken(token) {
    authToken = token;
  }

  // Presence state
  let presenceState = new Map();  // conversationId -> Set of userIds currently typing
  const onlineUsers = new Set();  // Set of userIds currently online
  const userLastSeen = new Map();  // userId -> timestamp

  // Track typing timeout per conversation
  const typingTimeouts = new Map();

  // Connect live with presence
  async function connectLive() {
    if (socket) return;
    // Pass auth token for server-side session validation
    socket = io({ auth: { token: authToken } }, function() {
      // Callback fired after connection attempt
    });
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

  $('create-group').addEventListener('click', createGroup);

  $('settings').addEventListener('click', () => {
    window.location.href = '/settings';
  });

  // Attachment menu state
  let attachmentMenuOpen = false;
  let pendingUpload = null;

  // Open attachment menu
  $('attach').addEventListener('click', (e) => {
    e.stopPropagation();
    if (attachmentMenuOpen) closeAttachmentMenu();
    else openAttachmentMenu();
  });

  function openAttachmentMenu() {
    attachmentMenuOpen = true;
    $('compose').classList.add('has-attachment-menu');
    const menu = createElement('div', 'attachment-menu');
    menu.innerHTML = `
      <button type="button" class="attachment-option" data-type="image" aria-label="Image" tabindex="0">Image</button>
      <button type="button" class="attachment-option" data-type="video" aria-label="Video" tabindex="0">Video</button>
      <button type="button" class="attachment-option" data-type="audio" aria-label="Audio" tabindex="0">Audio</button>
      <button type="button" class="attachment-option" data-type="document" aria-label="Document" tabindex="0">Document</button>
      <button type="button" class="attachment-option cancel" aria-label="Cancel attachment" tabindex="0">Cancel</button>
    `;
    const options = menu.querySelectorAll('.attachment-option');
    options.forEach(btn => {
      btn.addEventListener('click', () => handleAttachmentType(btn.dataset.type));
    });
    $('compose').appendChild(menu);
    // Focus first option
    options[0].focus();
    // Close on outside click
    setTimeout(() => {
      document.addEventListener('click', closeAttachmentMenuOnOutside, { once: true });
    }, 0);
  }

  function closeAttachmentMenu() {
    attachmentMenuOpen = false;
    $('compose').classList.remove('has-attachment-menu');
    const menu = $('compose').querySelector('.attachment-menu');
    if (menu) menu.remove();
    document.removeEventListener('click', closeAttachmentMenuOnOutside);
  }

  function closeAttachmentMenuOnOutside(event) {
    if (!event.target.closest('.attachment-menu') && !event.target.isSameNode($('attach'))) {
      closeAttachmentMenu();
    }
  }

  function handleAttachmentType(type) {
    closeAttachmentMenu();
    const allowedTypes = {
      image: ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/svg+xml'],
      video: ['video/mp4', 'video/quicktime', 'video/x-msvideo', 'video/3gpp'],
      audio: ['audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/flac'],
      document: ['application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.ms-powerpoint']
    };
    const input = createElement('input', 'attachment-input');
    input.type = 'file';
    input.multiple = false;
    input.accept = allowedTypes[type] || '';
    input.style.display = 'none';
    $('compose').appendChild(input);
    input.click();
    input.addEventListener('change', () => handleFileSelect(input.files[0], type), { once: true });
  }

  async function handleFileSelect(file, type) {
    if (!file) return closeAttachmentMenu();
    // Validate file size (25MB max)
    const maxSize = 25 * 1024 * 1024;
    if (file.size > maxSize) {
      showToast('File too large. Maximum size is 25MB.');
      return closeAttachmentMenu();
    }
    // Validate MIME type
    const allowedMimeTypes = {
      image: ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/svg+xml'],
      video: ['video/mp4', 'video/quicktime', 'video/x-msvideo', 'video/3gpp'],
      audio: ['audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/flac'],
      document: ['application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.ms-powerpoint']
    };
    const allowed = allowedMimeTypes[type] || [];
    if (!allowed.includes(file.type) && allowed.length > 0) {
      showToast(`Invalid file type. Allowed: ${allowed.join(', ')}`);
      return closeAttachmentMenu();
    }
    // Show preview and upload
    showAttachmentPreview(file, type);
    await uploadFile(file, type);
  }

  function showAttachmentPreview(file, type) {
    closeAttachmentMenu();
    const preview = createElement('div', 'attachment-preview');
    preview.dataset.type = type;
    preview.dataset.file = file.name;
    const reader = new FileReader();
    reader.onload = (e) => {
      const content = e.target.result;
      if (type === 'image') {
        preview.innerHTML = `<img src="${content}" alt="${file.name}" class="attachment-preview-image" />`;
      } else if (type === 'video') {
        preview.innerHTML = `<video controls class="attachment-preview-video"><source src="${content}" type="${file.type}" /></video>`;
      } else if (type === 'audio') {
        preview.innerHTML = `<audio controls class="attachment-preview-audio"><source src="${content}" type="${file.type}" /></audio>`;
      } else if (type === 'document') {
        const ext = file.name.split('.').pop().toLowerCase();
        const icons = { pdf: '📄', doc: '📝', xls: '📊', ppt: '📈', jpg: '🖼', png: '🖼', mp4: '🎬', mp3: '🎵' };
        const icon = icons[ext] || '📄';
        preview.innerHTML = `<div class="attachment-preview-document"><span>${icon}</span><span>${file.name}</span><span>${formatBytes(file.size)}</span></div>`;
      }
      const closeBtn = createElement('button', 'attachment-close');
      closeBtn.type = 'button';
      closeBtn.ariaLabel = 'Close preview';
      closeBtn.addEventListener('click', closeAttachmentPreview);
      preview.appendChild(closeBtn);
      $('compose').appendChild(preview);
    };
    reader.readAsDataURL(file);
  }

  function closeAttachmentPreview(event) {
    if (event) event.target.parentElement.remove();
    const preview = $('compose').querySelector('.attachment-preview');
    if (preview) preview.remove();
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  // Upload file to S3 via backend
  async function uploadFile(file, type) {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('type', type);
    try {
      const data = await api('/api/media/upload', {
        method: 'POST',
        body: formData,
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      // Send message with media reference
      const mediaRef = data.url ? { url: data.url, type, name: data.name || file.name } : null;
      sendMediaMessage(mediaRef);
      closeAttachmentPreview();
    } catch (err) {
      showToast('Upload failed. Please retry.');
      // Add retry button
      const preview = $('compose').querySelector('.attachment-preview');
      if (preview) {
        const retryBtn = createElement('button', 'attachment-retry');
        retryBtn.type = 'button';
        retryBtn.textContent = 'Retry';
        retryBtn.addEventListener('click', () => uploadFile(file, type));
        preview.appendChild(retryBtn);
      }
    }
  }

  async function sendMediaMessage(mediaRef) {
    if (!active || !user || !socket || !socket.connected || !active.joined) return;
    const chat = active;
    const clientMessageId = makeClientMessageId();
    const msg = {
      id: 'pending-' + clientMessageId,
      clientMessageId,
      userId: user.id,
      sender: user.fullName,
      text: '',
      media: mediaRef,
      out: true,
      pending: true
    };
    // Add pending message to UI immediately
    chat.messages.push(msg);
    sortMessages(chat.messages);
    sortChats();
    list();
    if (active === chat) render(nearBottom());
    // Send via Socket.IO
    socket.emit('message.create', msg);
  }

  // Toast notification
  function showToast(message) {
    const toast = createElement('div', 'toast');
    toast.textContent = message;
    $('compose').appendChild(toast);
    setTimeout(() => toast.remove(), 5000);
  }

  function createElement(tag, className) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    return el;
  }

  // AI Preferences
  let aiEnabled = true;
  let aiTone = 'auto';

  // Save AI preferences to localStorage
  function saveAiPreferences() {
    try {
      localStorage.setItem('coveAiPrefs', JSON.stringify({ enabled: aiEnabled, tone: aiTone }));
    } catch (e) {
      // Ignore storage errors
    }
  }

  // Load AI preferences from localStorage
  function loadAiPreferences() {
    try {
      const prefs = localStorage.getItem('coveAiPrefs');
      if (prefs) {
        const p = JSON.parse(prefs);
        aiEnabled = p.enabled !== false;  // Default to enabled
        aiTone = p.tone || 'auto';
      }
    } catch (e) {
      // Ignore storage errors
    }
  }

  // Fetch predictive typing suggestions from backend
  async function fetchPredictiveSuggestions() {
    if (!aiEnabled || !active || !user || !active.joined) {
      clearAiSuggestions();
      return;
    }
    try {
      const data = await api('/api/ai/predict', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: active.id,
          draftText: input.value.trim(),
          tone: aiTone
        })
      });
      displayAiSuggestions(data.suggestions || []);
    } catch (err) {
      clearAiSuggestions();
    }
  }

  // Fetch smart replies for incoming message
  async function fetchSmartReplies(incomingMessageText) {
    if (!aiEnabled || !active || !user) return;
    try {
      const data = await api('/api/ai/smart-replies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: active.id,
          incomingMessageText: incomingMessageText || '',
          tone: aiTone
        })
      });
      displaySmartReplies(data.replies || []);
    } catch (err) {
      // Silently fail - normal chat should remain functional
    }
  }

  // Display predictive typing suggestions above composer
  function displayAiSuggestions(suggestions) {
    const box = $('ai-suggestions');
    if (!box) return;
    if (suggestions.length === 0) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    box.replaceChildren();
    suggestions.slice(0, 3).forEach((suggestion, i) => {
      const chip = createElement('button', 'ai-chip');
      chip.type = 'button';
      chip.ariaLabel = `AI suggestion ${i + 1}`;
      chip.textContent = suggestion;
      chip.addEventListener('click', () => {
        // Insert suggestion into composer
        const current = input.value.trim();
        const newText = current ? current + ' ' + suggestion : suggestion;
        input.value = newText;
        input.focus();
        clearAiSuggestions();
      });
      box.append(chip);
      if (i < 2) box.append(node('span', 'subtle', ' · '));
    });
  }

  // Clear predictive typing suggestions
  function clearAiSuggestions() {
    const box = $('ai-suggestions');
    if (box) { box.hidden = true; box.replaceChildren(); }
  }

  // Display smart reply buttons for incoming messages
  function displaySmartReplies(replies) {
    const box = $('ai-smart-replies');
    if (!box) return;
    if (replies.length === 0) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    box.replaceChildren();
    replies.slice(0, 3).forEach((reply, i) => {
      const btn = createElement('button', 'smart-reply-btn');
      btn.type = 'button';
      btn.ariaLabel = `Smart reply ${i + 1}`;
      btn.textContent = reply;
      btn.addEventListener('click', () => {
        insertSmartReply(reply);
        clearSmartReplyBox();
      });
      box.append(btn);
      if (i < 2) box.append(node('span', 'subtle', ' · '));
    });
  }

  // Insert smart reply into composer and send
  function insertSmartReply(reply) {
    input.value = (input.value.trim() ? input.value.trim() + ' ' : '') + reply;
    // Don't auto-send - user must press Send
    // Hide the smart reply box after selection
    const box = $('ai-smart-replies');
    if (box) box.hidden = true;
  }

  // Clear smart reply box
  function clearSmartReplyBox() {
    const box = $('ai-smart-replies');
    if (box) { box.hidden = true; box.replaceChildren(); }
  }

  // Toggle AI suggestions enabled/disabled
  function toggleAiEnabled() {
    aiEnabled = !aiEnabled;
    saveAiPreferences();
    if (!aiEnabled) {
      clearAiSuggestions();
      clearSmartReplyBox();
    }
  }

  // Apply tone preference to AI requests
  function setAiTone(tone) {
    aiTone = tone;
    saveAiPreferences();
  }

  // Initialize AI preferences on load
  loadAiPreferences();

  // AI suggestion display element
  const aiSuggestionsBox = createElement('div', 'ai-suggestions-box');
  aiSuggestionsBox.id = 'ai-suggestions';
  aiSuggestionsBox.role = 'status';
  aiSuggestionsBox.ariaLive = 'polite';
  aiSuggestionsBox.hidden = true;
  $('compose').insertBefore(aiSuggestionsBox, $('attach'));

  const aiSmartRepliesBox = createElement('div', 'ai-smart-replies-box');
  aiSmartRepliesBox.id = 'ai-smart-replies';
  aiSmartRepliesBox.role = 'alert';
  aiSmartRepliesBox.hidden = true;
  $('compose').insertBefore(aiSmartRepliesBox, $('attach'));

  // Event listeners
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
    // Copyable invitation link
    const link = node('a', 'subtle', 'Invite via link');
    link.href = '#';
    link.target = '_blank';
    link.rel = 'noopener';
    const copyText = prompt('Copy this invitation link:', window.location.origin + '/signup?ref=' + foundUser.email);
    if (copyText) {
      navigator.clipboard.writeText(copyText).then(() => {
        link.textContent = 'Link copied!';
        setTimeout(() => link.textContent = 'Invite via link', 2000);
      });
    }
    box.append(link);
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

  async function loadGroups() {
    try {
      const data = await api('/api/chat/groups');
      data.groups.forEach((g) => upsertConversation(g));
      sortChats();
      list();
    } catch (e) {
      // Groups may not be enabled; silently continue
    }
  }

  (async () => {
    try {
      const d = await api('/api/auth/me');
      user = d.user;
      $('profile').textContent = user.fullName.slice(0, 2).toUpperCase();
      setAuthToken(d.token);  // Set auth token for Socket.IO connection
      await loadConversations();
      await loadGroups();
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

  // Presence and typing indicators
  socket.on("presence:update", (data) => {
    const { userId, status, conversationId } = data || {};
    if (userId) {
      if (status === "online") {
        onlineUsers.add(userId);
      } else if (status === "offline") {
        onlineUsers.delete(userId);
      }
      updatePresenceUI(conversationId);
    }
  });

  socket.on("typing:started", (data) => {
    const { userId, conversationId } = data || {};
    if (!userId || !conversationId) return;
    if (!presenceState.has(conversationId)) presenceState.set(conversationId, new Set());
    presenceState.get(conversationId).add(userId);
    clearTimeout(typingTimeouts.get(conversationId));
    typingTimeouts.set(conversationId, setTimeout(() => {
      const users = presenceState.get(conversationId);
      if (users) users.delete(userId);
      if (users && users.size > 0) {
        updateTypingUI(conversationId, Array.from(users));
      } else {
        presenceState.delete(conversationId);
        clearTimeout(typingTimeouts.get(conversationId));
        updateTypingUI(conversationId, []);
      }
    }, 3000));
    updateTypingUI(conversationId, [userId]);
  });

  socket.on("typing:stopped", (data) => {
    const { userId, conversationId } = data || {};
    if (!userId || !conversationId) return;
    const users = presenceState.get(conversationId);
    if (users) users.delete(userId);
    if (users && users.size > 0) {
      updateTypingUI(conversationId, Array.from(users));
    } else {
      presenceState.delete(conversationId);
      clearTimeout(typingTimeouts.get(conversationId));
      updateTypingUI(conversationId, []);
    }
  });

  function updatePresenceUI(conversationId) {
    const convButton = document.querySelector("[data-chat-id=\"" + conversationId + "\"]");
    if (convButton) {
      const statusSpan = convButton.querySelector(".presence-status");
      if (statusSpan) {
        if (onlineUsers.has(conversationId === active?.id ? active.userId : 0)) {
          statusSpan.textContent = "Online";
          statusSpan.className = "presence-status online";
        } else {
          statusSpan.textContent = "Offline";
          statusSpan.className = "presence-status offline";
        }
      }
    }
  }

  function updateTypingUI(conversationId, typingUserIds) {
    const typingEl = document.querySelector("#typing-" + conversationId);
    if (!typingEl) return;
    if (typingUserIds.length > 0) {
      typingEl.textContent = typingUserIds.length + " typing…";
      typingEl.hidden = false;
    } else {
      typingEl.hidden = true;
    }
  }

  resize();
})();
