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

  // Allowed upload MIME types, mirrored from the server-side Multer filter.
  const ALLOWED_MIME_TYPES = {
    image: ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/svg+xml'],
    video: ['video/mp4', 'video/quicktime', 'video/x-msvideo', 'video/3gpp'],
    audio: ['audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/flac'],
    document: [
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-powerpoint',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'text/plain',
      'text/csv'
    ]
  };

  const clock = (at) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  function node(tag, cls, value) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (value !== undefined) e.textContent = value;
    return e;
  }
  function bottom() { timeline.scrollTop = timeline.scrollHeight; $('jump').hidden = true; }
  function nearBottom() { return timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight < 80; }
  const CONNECTION_LABELS = { live: 'Live', connecting: 'Connecting...', reconnecting: 'Reconnecting', offline: 'Offline' };
  function connection(state) {
    const el = $('connection');
    el.dataset.state = state;
    el.textContent = CONNECTION_LABELS[state];
    el.setAttribute('aria-label', 'Connection: ' + CONNECTION_LABELS[state]);
  }
  function status(text) { $('chat-status').textContent = text || ''; }
  function escId(value) { return encodeURIComponent(value); }
  function isDirect(chat) { return chat && chat.type === 'direct'; }
  function chatKind(chat) {
    if (!chat) return 'Public conversation';
    if (chat.type === 'direct') return 'Direct message';
    if (chat.type === 'group') return 'Private group';
    if (chat.type === 'community') return 'Public community';
    return 'Public conversation';
  }
  function chatBadge(chat) {
    if (!chat) return 'PUBLIC';
    if (chat.type === 'direct') return 'DIRECT';
    if (chat.type === 'group') return 'GROUP';
    if (chat.type === 'community') return 'COMMUNITY';
    return 'PUBLIC';
  }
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
      memberCount: typeof c.memberCount === 'number' ? c.memberCount : 0,
      isAdmin: c.isAdmin === true,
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
      if (typeof c.memberCount === 'number') existing.memberCount = c.memberCount;
      if (typeof c.isAdmin === 'boolean') existing.isAdmin = c.isAdmin;
      return existing;
    }
    existing = normalizeConversation(c);
    chats.push(existing);
    return existing;
  }

  function sortChats() {
    chats.sort((a, b) => {
      const aLast = a.messages.length ? String(a.messages[a.messages.length - 1].at || '') : '';
      const bLast = b.messages.length ? String(b.messages[b.messages.length - 1].at || '') : '';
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
    const preview = last ? (last.pending ? 'Sending...' : last.failed ? 'Failed to send' : (last.attachment ? '📎 ' + (last.attachment.originalFilename || 'Attachment') : last.text)) : (isDirect(c) ? 'Start a private conversation' : 'No messages');
    info.append(node('strong', '', c.name), node('small', '', preview));
    const meta = node('span', 'meta');
    meta.append(node('time', '', last ? clock(last.at) : ''));
    if (isFavourite(c)) meta.append(node('span','fav-star','★'));
    if (c.unread > 0 && c !== active) meta.append(node('span', 'unread', String(c.unread)));
    b.append(node('span', 'avatar', c.initials), info, meta);
    b.addEventListener('click', () => selectConversation(c.id, true));
    return b;
  }

  function isFavourite(chat) {
    return user && localStorage.getItem('cove:fav:' + user.id + ':' + chat.id) === '1';
  }
  function paintFavourite() {
    const selected = !!active && isFavourite(active);
    $('favorite').textContent = selected ? '★' : '☆';
    $('favorite').setAttribute('aria-pressed', String(selected));
  }
  $('favorite').onclick = () => {
    if (!active || !user) return;
    localStorage.setItem('cove:fav:' + user.id + ':' + active.id, isFavourite(active) ? '0' : '1');
    paintFavourite();
    list();
  };
  $('new-chat').onclick = () => { switchPanel('contacts'); $('user-email').focus(); };
  let activePanel = 'chats';
  let chatFilter = 'all';

  function switchPanel(name) {
    activePanel = name;
    if (name === 'media') syncDetailsPanel();
    $('new-chat').hidden = name !== 'chats';
    document.querySelectorAll('.nav-item[data-panel]').forEach((btn) => {
      const on = btn.dataset.panel === name;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', String(on));
    });
    ['chats','contacts','groups','communities','media'].forEach((p) => {
      const el = $('panel-' + p);
      if (el) el.hidden = p !== name;
    });
    const title = $('panel-title');
    if (title) title.textContent = name.charAt(0).toUpperCase() + name.slice(1);
    // No socket reconnection, no history reload needed.
    list();
  }

  function matchesFilter(chat) {
    if (chatFilter === 'favorite') return isFavourite(chat);
    if (chatFilter === 'all') return true;
    if (chatFilter === 'unread') return chat.unread > 0 && chat !== active;
    if (chatFilter === 'direct') return chat.type === 'direct';
    if (chatFilter === 'group') return chat.type === 'group';
    if (chatFilter === 'community') return chat.type === 'community';
    return true;
  }

  function list() {
    const query = String(($('search') && $('search').value) || '').trim().toLowerCase();
    // Unified Chats list (All/Unread/Direct/Groups/Communities)
    const unified = chats.filter((c) => matchesFilter(c) && c.name.toLowerCase().includes(query));
    // Sort: latest activity first (chats already sorted, but keep stable)
    const chatList = $('chat-list');
    if (chatList) {
      chatList.replaceChildren();
      unified.forEach((c) => chatList.append(conversationButton(c)));
      const empty = $('chat-list-empty');
      if (empty) empty.hidden = unified.length > 0;
    }

    // Contacts panel: direct conversations (existing contacts)
    const contactsList = $('contacts-list');
    if (contactsList) {
      const directs = chats.filter((c) => isDirect(c));
      contactsList.replaceChildren();
      directs.forEach((c) => contactsList.append(conversationButton(c)));
      const ce = $('contacts-empty'); if (ce) ce.hidden = directs.length > 0;
    }

    // Groups panel
    const groupsList = $('groups-list');
    if (groupsList) {
      const gs = chats.filter((c) => c.type === 'group');
      groupsList.replaceChildren();
      gs.forEach((c) => groupsList.append(groupButton(c)));
      const ge = $('groups-panel-empty'); if (ge) ge.hidden = gs.length > 0;
    }

    // Communities panel
    const communitiesList = $('communities-list');
    if (communitiesList) {
      const cs = chats.filter((c) => c.type === 'community');
      communitiesList.replaceChildren();
      cs.forEach((c) => communitiesList.append(conversationButton(c)));
      const cpe = $('communities-panel-empty'); if (cpe) cpe.hidden = cs.length > 0;
    }

    const empty = $('empty'); if (empty) empty.hidden = true;
    const de = $('direct-empty'); if (de) de.hidden = true;
    const ge2 = $('groups-empty'); if (ge2) ge2.hidden = true;
    const ce2 = $('communities-empty'); if (ce2) ce2.hidden = true;

    updatePresenceUI(active ? active.id : null);
  }

  // Nav rail / filters wiring
  document.querySelectorAll('.nav-item[data-panel]').forEach((btn) => {
    btn.addEventListener('click', () => switchPanel(btn.dataset.panel));
  });
  document.querySelectorAll('.filter-btn[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      chatFilter = btn.dataset.filter;
      document.querySelectorAll('.filter-btn[data-filter]').forEach((b) => {
        const on = b.dataset.filter === chatFilter;
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', String(on));
      });
      list();
    });
  });

  function groupButton(c) {
    const b = node('button', 'conversation group');
    b.type = 'button';
    b.dataset.chatId = c.id;
    b.setAttribute('aria-current', String(c === active));
    const last = c.messages[c.messages.length - 1];
    const info = node('span', 'info');
    const preview = last ? (last.pending ? 'Sending...' : last.failed ? 'Failed to send' : (last.attachment ? '📎 ' + (last.attachment.originalFilename || 'Attachment') : last.text)) : 'Start group conversation';
    info.append(node('strong', '', c.name), node('small', '', preview));
    const meta = node('span', 'meta');
    meta.append(node('time', '', last ? clock(last.at) : ''));
    if (c.unread > 0 && c !== active) meta.append(node('span', 'unread', String(c.unread)));
    const members = node('span', 'members');
    const count = typeof c.memberCount === 'number' ? c.memberCount : 0;
    members.textContent = count === 1 ? '1 member' : count + ' members';
    b.append(node('span', 'avatar', c.initials), info, meta, members);
    b.addEventListener('click', () => selectConversation(c.id, true));
    return b;
  }

  // ---------------------------------------------------------------------------
  // Group creation modal
  // ---------------------------------------------------------------------------
  const groupMembers = new Map(); // userId -> { id, fullName, email }
  let groupModalToken = 0;
  let lastFocusedBeforeModal = null;
  let groupModalMode = 'group'; // 'group' | 'community'

  function openGroupModal(mode) {
    groupModalMode = mode === 'community' ? 'community' : 'group';
    lastFocusedBeforeModal = document.activeElement;
    groupMembers.clear();
    $('group-name').value = '';
    $('group-member-email').value = '';
    $('group-member-status').textContent = '';
    const isCommunity = groupModalMode === 'community';
    $('group-modal-title').textContent = isCommunity ? 'New public community' : 'New private group';
    $('group-modal-create').textContent = isCommunity ? 'Create community' : 'Create group';
    $('group-name').placeholder = isCommunity ? 'e.g. Book Club' : 'e.g. Design Crew';
    $('group-members-section').hidden = isCommunity;
    renderGroupMembers();
    const modal = $('group-modal');
    modal.hidden = false;
    $('group-name').focus();
    document.addEventListener('keydown', onGroupModalKeydown);
  }

  function closeGroupModal() {
    const modal = $('group-modal');
    if (!modal || modal.hidden) return;
    modal.hidden = true;
    groupMembers.clear();
    renderGroupMembers();
    document.removeEventListener('keydown', onGroupModalKeydown);
    if (lastFocusedBeforeModal && typeof lastFocusedBeforeModal.focus === 'function') {
      lastFocusedBeforeModal.focus();
    }
  }

  function onGroupModalKeydown(event) {
    if (event.key === 'Escape') { closeGroupModal(); return; }
    if (event.key !== 'Tab') return;
    // Keep keyboard focus inside the dialog while it is open.
    const focusable = $('group-modal').querySelectorAll('button, input, [href], select, textarea');
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function renderGroupMembers() {
    const list = $('group-member-list');
    list.replaceChildren();
    if (!groupMembers.size) {
      list.append(node('li', 'subtle', 'No members added yet.'));
      return;
    }
    for (const member of groupMembers.values()) {
      const li = node('li', 'group-member');
      li.append(node('span', 'group-member-name', member.fullName));
      li.append(node('span', 'group-member-email', member.email));
      const remove = node('button', 'group-member-remove', 'x');
      remove.type = 'button';
      remove.setAttribute('aria-label', 'Remove ' + member.fullName);
      remove.addEventListener('click', () => {
        groupMembers.delete(member.id);
        renderGroupMembers();
      });
      li.append(remove);
      list.append(li);
    }
  }

  async function lookupGroupMember(email) {
    const token = ++groupModalToken;
    const status = $('group-member-status');
    if (!email) { status.textContent = 'Enter an email address.'; return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { status.textContent = 'Enter a valid email address.'; return; }
    status.textContent = 'Looking up user...';
    $('group-member-add').disabled = true;
    try {
      const data = await api('/api/chat/users?email=' + encodeURIComponent(email));
      if (token !== groupModalToken) return;
      const found = data && data.user;
      if (!found) { status.textContent = 'No user found with that email address.'; return; }
      if (groupMembers.has(found.id)) { status.textContent = found.fullName + ' is already a member.'; return; }
      groupMembers.set(found.id, { id: found.id, fullName: found.fullName, email: found.email });
      $('group-member-email').value = '';
      status.textContent = found.fullName + ' added.';
      renderGroupMembers();
    } catch (err) {
      if (token !== groupModalToken) return;
      if (err && err.status === 404) status.textContent = 'No user found with that email address.';
      else if (err && err.status === 400) status.textContent = 'You cannot add yourself.';
      else if (err && err.status === 429) status.textContent = 'Too many lookups. Please wait a moment.';
      else status.textContent = 'Could not look up that user.';
    } finally {
      if (token === groupModalToken) $('group-member-add').disabled = false;
    }
  }

  $('group-member-form').addEventListener('submit', (e) => {
    e.preventDefault();
    lookupGroupMember($('group-member-email').value.trim().toLowerCase());
  });

  $('group-modal-close').addEventListener('click', closeGroupModal);
  $('group-modal-cancel').addEventListener('click', closeGroupModal);
  $('group-modal').addEventListener('click', (e) => {
    if (e.target === $('group-modal')) closeGroupModal();
  });

  $('group-modal-create').addEventListener('click', async () => {
    const name = $('group-name').value.trim();
    if (!name) {
      $('group-name').focus();
      showToast(groupModalMode === 'community' ? 'Enter a name for the community.' : 'Enter a name for the group.', 'error');
      return;
    }
    const members = Array.from(groupMembers.keys());
    $('group-modal-create').disabled = true;
    status(groupModalMode === 'community' ? 'Creating community...' : 'Creating group...');
    try {
      const isCommunity = groupModalMode === 'community';
      const endpoint = isCommunity ? '/api/chat/conversations/community' : '/api/chat/conversations/group';
      const payload = isCommunity ? { name } : { groupName: name, members };
      const data = await api(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      closeGroupModal();
      const conv = upsertConversation(data.conversation || data.group || data.community);
      sortChats();
      list();
      await selectConversation(conv.id, true);
      await load(conv);
      status(isCommunity ? 'Community created' : 'Group created');
      showToast(isCommunity ? 'Community created.' : 'Group created.', 'success');
    } catch (e) {
      if (e && e.status === 422) showToast('That name is not valid.', 'error');
      else if (e && e.status === 429) showToast('Too many requests. Please wait a moment.', 'error');
      else showToast(groupModalMode === 'community' ? 'Could not create community. Try again.' : 'Could not create group. Try again.', 'error');
      status('Could not create conversation. Try again.');
    } finally {
      $('group-modal-create').disabled = false;
    }
  });

  async function createGroup() {
    openGroupModal('group');
  }

  async function createCommunity() {
    openGroupModal('community');
  }

  function render(follow) {
    const stick = follow === undefined ? nearBottom() : follow;
    const previous = timeline.scrollTop;
    if (!active) { if (window.__coveSyncDetailsPanel) window.__coveSyncDetailsPanel(); return; }
    paintFavourite();
    $('chat-name').textContent = active.name;
    $('chat-kind').textContent = chatKind(active);
    $('chat-badge').textContent = chatBadge(active);
    $('avatar').textContent = active.initials;
    if (window.__coveSyncDetailsPanel) window.__coveSyncDetailsPanel();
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
      row.dataset.messageId = m.id;
      const bubble = node('div', 'bubble' + (m.pending ? ' pending' : '') + (m.failed ? ' failed' : ''));
      if (!m.out) bubble.append(node('span', 'sender', m.sender));
      const t = node('time', '', clock(m.at));
      t.dateTime = m.at;
      // Media attachments are rendered from the authorized signed URL.
      if (m.attachment) bubble.append(renderAttachment(active, m));
      if (m.text && !m.attachment) {
        const body = node('p');
        for (const part of m.text.split(/(https?:\/\/[^\s]+)/gi)) {
          const href = /^https?:/i.test(part) && safeLink(part);
          if (!href) { body.append(part); continue; }
          const link = node('a', '', part);
          link.href = href;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          body.append(link);
        }
        bubble.append(body);
      }
      if (m.attachment && m.text && m.text.startsWith('(media:')) {
        bubble.append(node('p', 'attachment-caption', m.text));
      }
      bubble.append(t);
      if (m.out && (m.pending || m.failed)) {
        bubble.append(node('span', 'msg-state' + (m.failed ? ' failed' : ''), m.failed ? 'Not delivered' : 'Sending...'));
      } else if (m.out && m.delivered) {
        bubble.append(node('span', 'msg-state', m.read ? 'Read' : 'Delivered'));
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
    const next = Math.min(input.scrollHeight, 120);
    input.style.height = next + 'px';
    input.style.overflowY = input.scrollHeight > 120 ? 'auto' : 'hidden';
    const hasText = !!input.value.trim();
    send.disabled = !active || !user || !hasText || !active.joined;
  }

  // Render an attachment from its authorized signed URL. Expired URLs are
  // refreshed on demand through the backend.
  function renderAttachment(chat, message) {
    const wrap = node('div', 'attachment');
    const attachment = message.attachment || {};
    const type = attachment.messageType || message.messageType || 'document';
    const filename = attachment.originalFilename || 'Attachment';

    const placeholder = node('div', 'attachment-loading', 'Loading attachment...');
    wrap.append(placeholder);

    const applyUrl = (url) => {
      placeholder.remove();
      wrap.replaceChildren();
      if (type === 'image') {
        const img = node('img', 'attachment-image');
        img.alt = filename;
        // The image must load eagerly: a lazy-loaded <img> with no intrinsic
        // dimensions (no width/height attributes) has a zero-size box, and
        // Chrome then defers the fetch forever, so the attachment never
        // appears after a reload.
        img.loading = 'eager';
        img.decoding = 'async';
        img.addEventListener('click', () => openMediaLightbox(url, filename));
        img.addEventListener('error', () => {
          wrap.replaceChildren(node('p', 'attachment-error', 'Image unavailable'));
        });
        img.src = url;
        wrap.append(img);
      } else if (type === 'video') {
        const video = node('video', 'attachment-video');
        video.controls = true;
        video.preload = 'metadata';
        const source = node('source');
        source.src = url;
        source.type = attachment.mimeType || 'video/mp4';
        video.append(source);
        video.addEventListener('error', () => {
          wrap.replaceChildren(node('p', 'attachment-error', 'Video unavailable'));
        });
        wrap.append(video);
      } else if (type === 'audio') {
        // Voice message bubble with VoicePlayer controls
        const bubble = node('div', 'voice-message-bubble');
        bubble.setAttribute('role', 'button');
        bubble.setAttribute('tabindex', '0');
        bubble.setAttribute('aria-label', 'Voice message');
        const icon = node('span', 'voice-message-icon', '🎤');
        const duration = node('span', 'voice-message-duration', '00:00');
        duration.id = 'voice-duration';
        const seek = node('input', 'voice-message-seek');
        seek.type = 'range';
        seek.min = '0';
        seek.step = '1';
        seek.setAttribute('aria-label', 'Seek');
        const speedContainer = node('div', 'voice-message-speed');
        const speedCurrent = node('span', 'voice-message-speed-current', '1x');
        speedCurrent.id = 'voice-message-speed-current';
        const speedOptions = node('span', 'voice-message-speed-options');
        [0.5, 1, 1.5, 2].forEach(s => {
          const btn = node('button', 'voice-message-speed-btn');
          btn.type = 'button';
          btn.dataset.speed = s;
          btn.setAttribute('aria-label', `${s}x speed`);
          btn.textContent = s === 0.5 ? '½' : `${s}x`;
          speedOptions.append(btn);
        });
        speedContainer.append(speedCurrent, speedOptions);
        bubble.append(icon, duration, seek, speedContainer);
        // Set up VoicePlayer playback - blob will be replaced after upload
        const blob = message.attachment && message.attachment.signedUrl
          ? new Blob() // placeholder - will be replaced
          : new Blob(); // will be set by upload handler
        bubble.dataset.voiceMessage = 'true';
        bubble.dataset.messageId = message.id;
        // Replace the placeholder blob with the actual one after signed URL is available
        if (message.signedUrl && message.signedAt && Date.now() - message.signedAt < 30000) {
          VoicePlayer.play(new Blob(), bubble);
        }
        wrap.append(bubble);
      } else {
        const link = node('a', 'attachment-document');
        link.href = url;
        link.download = filename;
        link.rel = 'noopener';
        const icon = node('span', 'attachment-icon', '📄');
        const meta = node('span', 'attachment-meta');
        meta.append(node('strong', '', filename), node('small', '', formatBytes(attachment.fileSize || 0)));
        link.append(icon, meta, node('span', 'attachment-download', '⬇'));
        wrap.append(link);
      }
    };

    if (message.signedUrl && message.signedAt && Date.now() - message.signedAt < 30000) {
      applyUrl(message.signedUrl);
    } else {
      refreshSignedUrl(chat, message).then((url) => {
        if (url) applyUrl(url);
        else { placeholder.textContent = 'Attachment unavailable'; placeholder.className = 'attachment-error'; }
      }).catch(() => {
        placeholder.textContent = 'Attachment unavailable';
        placeholder.className = 'attachment-error';
      });
    }
    return wrap;
  }

  // Ask the backend for a fresh signed URL for one attachment.
  async function refreshSignedUrl(chat, message) {
    if (!chat || !message || !message.id) return null;
    if (message.signedUrl && message.signedAt && Date.now() - message.signedAt < 30000) return message.signedUrl;
    if (message.urlRequest) return message.urlRequest;
    message.urlRequest = requestMediaUrl(chat, message).finally(() => { delete message.urlRequest; });
    return message.urlRequest;
  }

  async function requestMediaUrl(chat, message) {
    const data = await api('/api/chat/conversations/' + escId(chat.id) + '/media/' + escId(message.id) + '/url');
    if (data && data.signedUrl) {
      message.signedAt = Date.now();
      message.signedUrl = data.signedUrl;
      return data.signedUrl;
    }
    return null;
  }

  // Expandable image preview.
  function openMediaLightbox(url, filename) {
    const existing = document.getElementById('media-lightbox');
    if (existing) existing.remove();
    const box = node('div', 'media-lightbox');
    box.id = 'media-lightbox';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', 'Image preview: ' + filename);
    const img = node('img', 'media-lightbox-image');
    img.alt = filename;
    img.src = url;
    const close = node('button', 'media-lightbox-close', 'x');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close preview');
    const closeBox = () => { box.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape') closeBox(); };
    close.addEventListener('click', closeBox);
    box.addEventListener('click', (e) => { if (e.target === box) closeBox(); });
    document.addEventListener('keydown', onKey);
    box.append(img, close);
    document.body.append(box);
    close.focus();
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
      const existing = chat.messages[byId];
      chat.messages[byId] = { ...existing, ...incoming, pending: false, failed: false };
      // A receipt may arrive before the send acknowledgement. Never let a
      // weaker state overwrite a stronger one.
      chat.messages[byId].delivered = Boolean(existing.delivered || incoming.delivered);
      chat.messages[byId].read = Boolean(existing.read || incoming.read);
      return { changed: true, appended: false };
    }
    if (incoming.clientMessageId) {
      const pendingIndex = chat.messages.findIndex((m) => m.pending && m.clientMessageId && m.clientMessageId === incoming.clientMessageId);
      if (pendingIndex !== -1) {
        const existing = chat.messages[pendingIndex];
        chat.messages[pendingIndex] = { ...existing, ...incoming, pending: false, failed: false };
        chat.messages[pendingIndex].delivered = Boolean(existing.delivered || incoming.delivered);
        chat.messages[pendingIndex].read = Boolean(existing.read || incoming.read);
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
    // Only persisted messages belong in the timeline. Presence and typing
    // notifications arrive on their own event names, but guard anyway so a
    // malformed payload can never become a broken message row.
    if (typeof d.message.id !== 'string' || typeof d.message.at !== 'string') return;
    let chat = chats.find((x) => x.id === d.conversationId);
    if (!chat) chat = await ensureConversation(d.conversationId);
    if (!chat) return;
    const stick = active === chat && nearBottom();
    const result = upsertMessage(chat, d.message, { unread: true });
    if (!result.changed) return;
    sortMessages(chat);
    sortChats();
    if (active === chat) {
      render(stick);
      // The message is on screen: acknowledge delivery and, when the user has
      // read receipts enabled, mark it as read.
      acknowledgeMessage(chat, d.message, { delivered: true, read: allowReadReceipts });
      // Offer smart replies for what the other participant just wrote.
      // In economical mode smart replies are on demand only.
      if (!economicalMode && user && d.message.userId !== user.id && d.message.messageType !== 'system') {
        fetchSmartReplies(d.message.text);
      }
    } else {
      list();
    }
  }

  // Send delivery/read receipts for a message the user can see.
  function acknowledgeMessage(chat, message, options) {
    if (!chat || !message || !message.id) return;
    if (!user || message.userId === user.id) return;
    if (!socket || !socket.connected) return;
    if (options && options.delivered) {
      socket.emit('message:delivered', { messageId: message.id, conversationId: chat.id });
      message.delivered = true;
    }
    if (options && options.read) {
      socket.emit('message:read', { messageId: message.id, conversationId: chat.id });
      message.read = true;
    }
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
    status('Joining conversation...');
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
    // Tell the other members that this participant is online.
    announcePresence(chat.id, 'online');
    return true;
  }

  async function leaveRoom(chat) {
    if (!chat || !socket || !socket.connected || !chat.joined) return;
    try { socket.emit('leave_room', { conversationId: chat.id }); } catch {}
    announcePresence(chat.id, 'offline');
    chat.joined = false;
  }

  /**
   * Report this user's presence for a conversation.
   *
   * The server relays the event to the other members, who use it to show the
   * online/offline label next to the conversation.
   */
  function announcePresence(conversationId, status) {
    if (!socket || !socket.connected || !conversationId) return;
    try {
      socket.emit('presence:update', { conversationId, status });
    } catch {
      // A presence update is best-effort and must never break the UI.
    }
  }

  async function selectConversation(chatId, userInitiated) {
    const chat = chats.find((c) => c.id === chatId);
    if (!chat) return;
    if (active === chat && userInitiated) {
      $('shell').classList.add('open');
      return;
    }
    if (active) {
      try { if (socket && socket.connected) socket.emit('typing:stopped', { conversationId: active.id }); } catch {}
      clearTypingForConversation(active.id);
      closeAttachmentPreview();
      closeAttachmentMenu();
      drafts.set(active.id, input.value);
      // Stop voice recognition when switching conversations (idempotent cancel)
      try { VoiceRecognition?.dispose?.(); } catch {}
      await leaveRoom(active);
    }
    active = chat;
    active.unread = 0;
    input.value = drafts.get(chat.id) || '';
    closeArchivePanel();
    $('shell').classList.add('open');
    $('chat-name').setAttribute('tabindex', '-1');
    $('chat-name').focus();
    render(true);
    updateTypingUI(chat.id);
    resize();
    await load(chat);
    // Opening a conversation marks the messages in it as read.
    markConversationRead(chat);
    if (socket && socket.connected) await joinActiveRoom(chat);
    else { status('Connecting...'); resize(); }
  }

  // Acknowledge every inbound message in a conversation the user has open.
  function markConversationRead(chat) {
    if (!chat || !allowReadReceipts) return;
    chat.messages.forEach((message) => {
      if (!message.out && !message.pending && !message.failed) {
        acknowledgeMessage(chat, message, { delivered: true, read: true });
      }
    });
  }

  // Global token variable - set after auth response
  let authToken = null;

  // Function to set the auth token from the session cookie (server-side rendered)
  function setAuthToken(token) {
    authToken = token;
  }

  // Presence state
  const onlineUsers = new Set();   // userIds with at least one live socket
  const typingUsers = new Map();   // conversationId -> Set(userId)
  const typingTimeouts = new Map();
  let lastTypingEmit = 0;
  let typingStopTimer = null;

  // Emit a rate-limited typing:started event for the active conversation.
  function notifyTyping() {
    if (!socket || !socket.connected || !active || !active.joined) return;
    const now = Date.now();
    if (now - lastTypingEmit < 1200) return;
    lastTypingEmit = now;
    socket.emit('typing:started', { conversationId: active.id });
    if (typingStopTimer) clearTimeout(typingStopTimer);
    typingStopTimer = setTimeout(() => {
      if (socket && socket.connected && active) {
        socket.emit('typing:stopped', { conversationId: active.id });
      }
    }, 2500);
  }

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
      const ind=$('typing-indicator'); if(ind) ind.hidden=true;
      chats.forEach((c) => { c.joined = false; });
      resize();
      if (reason === 'io server disconnect') {
        connection('offline');
        status('Signed out or session expired.');
        api('/api/auth/me').then(() => socket.connect()).catch(() => {});
      } else {
        connection('reconnecting');
        status('Disconnected - reconnecting...');
      }
    });
    socket.on('connect_error', (error) => {
      if (error && error.data && error.data.code === 'UNAUTHENTICATED') {
        connection('offline');
        location.replace('/login');
        return;
      }
      connection('reconnecting');
      status('Live unavailable - retrying...');
    });
    // Support both event names through the same ingestion path.
    socket.on('message.created', liveMessage);
    socket.on('new_message', liveMessage);
    // Delivery and read receipts for the messages this user sent.
    socket.on('message:receipt', onMessageReceipt);
    // The user was added to a new conversation.
    socket.on('conversation:added', onConversationAdded);
    // Presence and typing indicators.
    socket.on('presence:update', onPresenceUpdate);
    socket.on('typing:started', onTypingStarted);
    socket.on('typing:stopped', onTypingStopped);
  }

  /**
   * Refresh the conversation list when the server reports that this user was
   * added to a new group or community.
   */
  async function onConversationAdded(data) {
    const conversation = data && data.conversation;
    if (!conversation || !conversation.id) return;
    try {
      await loadConversations();
      await loadGroups();
      status('You were added to "' + (conversation.name || 'a new conversation') + '".');
    } catch (e) {
      // Non-fatal: the list refreshes on the next page load.
    }
  }

  /**
   * Apply a delivery or read receipt to one of the user's own messages.
   *
   * The receipt is broadcast by the server when a recipient acknowledges the
   * message. Only outgoing messages are updated, so a receipt raised by a
   * third member of a group never changes someone else's message.
   */
  function onMessageReceipt(data) {
    if (!data || !data.conversationId || !data.messageId) return;
    const chat = chats.find((c) => c.id === data.conversationId);
    if (!chat) return;
    const message = chat.messages.find((m) => m.id === data.messageId);
    if (!message || !message.out) return;
    if (data.delivered) message.delivered = true;
    if (data.read) {
      message.read = true;
      message.delivered = true;
    }
    if (chat === active) render(nearBottom());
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
  $('create-community').addEventListener('click', createCommunity);

  $('settings').addEventListener('click', () => {
    window.location.href = '/settings';
  });

  // Drag-and-drop upload onto the composer.
  const composer = $('compose');
  ['dragenter', 'dragover'].forEach((evt) => {
    composer.addEventListener(evt, (e) => {
      e.preventDefault();
      e.stopPropagation();
      composer.classList.add('drag-over');
    });
  });
  ['dragleave', 'drop'].forEach((evt) => {
    composer.addEventListener(evt, (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (evt === 'dragleave' && composer.contains(e.relatedTarget)) return;
      composer.classList.remove('drag-over');
    });
  });
  composer.addEventListener('drop', (e) => {
    const dt = e.dataTransfer;
    if (!dt || !dt.files || !dt.files.length) return;
    const file = dt.files[0];
    const kind = detectAttachmentKind(file);
    if (!kind) { showToast('That file type is not supported.', 'error'); return; }
    handleFileSelect(file, kind);
  });

  // Clipboard image paste.
  input.addEventListener('paste', (e) => {
    const dt = e.clipboardData;
    if (!dt || !dt.items) return;
    for (const item of dt.items) {
      if (item.kind === 'file' && item.type.indexOf('image/') === 0) {
        const file = item.getAsFile();
        if (!file) continue;
        e.preventDefault();
        handleFileSelect(file, 'image');
        return;
      }
    }
  });

  // Map a file to its attachment category.
  function detectAttachmentKind(file) {
    if (!file) return null;
    for (const [kind, list] of Object.entries(ALLOWED_MIME_TYPES)) {
      if (list.includes(file.type)) return kind;
    }
    return null;
  }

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
      <button type="button" class="attachment-option" data-type="contact">Share contact</button>
      <button type="button" class="attachment-option" data-type="meeting">Schedule meeting</button>
      <button type="button" class="attachment-option" data-type="reminder">Remind me</button>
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

  function openCard(type) {
    const dialog = $('share-card');
    const contact = type === 'contact';
    const meeting = type === 'meeting';
    const form = $('card-form');
    const chat = active;
    form.reset();
    $('share-title').textContent = contact ? 'Share a contact' : meeting ? 'Schedule a meeting' : 'Remind me';
    $('card-label').textContent = contact ? 'Name' : 'Title';
    $('card-submit').textContent = type === 'reminder' ? 'Set reminder' : 'Add to draft';
    $('card-note').textContent = type === 'reminder'
      ? 'Private to this browser. Alerts appear while Cove is open or when you return.'
      : 'Review your draft before sending to ' + chat.name + '.';
    for (const [field, id, visible] of [['mail','mail',contact],['time','time',!contact],['url','url',meeting]]) {
      $(field+'-field').hidden = !visible;
      $('card-'+id).required = visible;
      $('card-'+id).setCustomValidity('');
      $('card-'+id).oninput = event => event.target.setCustomValidity('');
    }
    $('dismiss-card').onclick = () => dialog.close();
    form.onsubmit = event => {
      event.preventDefault();
      if (chat !== active) return dialog.close();
      const title = $('card-name').value.trim();
      if (!title) return $('card-name').focus();
      const when = new Date($('card-time').value);
      const url = $('card-url').value.trim();
      if (!contact && !(when > new Date())) {
        $('card-time').setCustomValidity('Choose a future time.');
        return form.reportValidity();
      }
      if (meeting && !/^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/i.test(url)) {
        $('card-url').setCustomValidity('Paste a Google Meet link with a meeting code.');
        return form.reportValidity();
      }
      if (type === 'reminder') {
        localStorage.setItem('cove:alarm:'+user.id+':'+makeClientMessageId(), JSON.stringify({title, at:+when}));
        showToast('Reminder set for ' + when.toLocaleString());
      } else {
        const card = contact ? 'Contact · '+title+'\n'+$('card-mail').value :
          'Meeting · '+title+'\n'+when.toLocaleString(undefined,{dateStyle:'medium',timeStyle:'long'})+'\n'+url;
        const draft = [input.value, card].filter(Boolean).join('\n');
        if (draft.length > input.maxLength) {
          $('card-note').textContent = 'Draft too long. Shorten your message first.';
          return;
        }
        input.value = draft;
        input.dispatchEvent(new Event('input'));
      }
      dialog.close();
      input.focus();
    };
    dialog.showModal();
  }

  function checkReminders() {
    if (!user || document.hidden) return;
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith('cove:alarm:'+user.id+':')) continue;
      try {
        const alarm = JSON.parse(localStorage.getItem(key));
        if (alarm.at <= Date.now()) {
          const alert = node('button','alarm','Reminder · '+alarm.title+'   ×');
          alert.onclick = () => { localStorage.removeItem(key); alert.remove(); };
          alert.dataset.alarm = key;
          if (![...document.querySelectorAll('.alarm')].some(el => el.dataset.alarm === key)) $('alarms').append(alert);
        }
      } catch {}
    }
  }
  document.body.append(Object.assign(node('div'), {id:'alarms'}));
  setInterval(checkReminders, 5000);
  document.addEventListener('visibilitychange', checkReminders);

  function handleAttachmentType(type) {
    closeAttachmentMenu();
    if (!type || !active) return;
    if (['contact','meeting','reminder'].includes(type)) return openCard(type);
    const destination = active;
    const allowedTypes = ALLOWED_MIME_TYPES[type] || [];
    const fileInput = createElement('input', 'attachment-input');
    fileInput.type = 'file';
    fileInput.multiple = false;
    fileInput.accept = allowedTypes.join(',');
    $('compose').append(fileInput);
    fileInput.oncancel = () => fileInput.remove();
    fileInput.click();
    fileInput.addEventListener('change', () => {
      if (active !== destination) return fileInput.remove();
      const file = fileInput.files && fileInput.files[0];
      fileInput.remove();
      handleFileSelect(file, type);
    }, { once: true });
  }

  async function handleFileSelect(file, type) {
    if (!file) return closeAttachmentMenu();
    // Validate file size (25MB max)
    const maxSize = 25 * 1024 * 1024;
    if (file.size > maxSize) {
      showToast('File too large. The maximum size is 25MB.', 'error');
      return closeAttachmentMenu();
    }
    // Validate MIME type
    const allowed = ALLOWED_MIME_TYPES[type] || [];
    if (!allowed.includes(file.type)) {
      showToast('Unsupported file type: ' + (file.type || 'unknown'), 'error');
      return closeAttachmentMenu();
    }
    // Show preview, then upload with real progress.
    showAttachmentPreview(file, type);

  }

  // Perform the upload, wire progress and offer a retry on failure.
  async function runUpload(file, type) {
    const preview = $('compose').querySelector('.attachment-preview');
    const destination = active;
    const progress = preview ? preview.querySelector('.upload-progress') : null;
    const bar = progress ? progress.querySelector('span') : null;
    if (progress) {
      progress.setAttribute('role', 'progressbar');
      progress.setAttribute('aria-valuemin', '0');
      progress.setAttribute('aria-valuemax', '100');
      progress.setAttribute('aria-valuenow', '0');
    }
    try {
      const data = await uploadFile(file, type, bar);
      preview?.remove();
      applyUploadedMessage(data, destination);
      showToast('Attachment sent.', 'success');
    } catch (err) {
      const code = err && err.code ? err.code : (err && err.message) || '';
      if (code === 'FILE_TOO_LARGE') showToast('File too large. The maximum size is 25MB.', 'error');
      else if (code === 'INVALID_FILE_TYPE') showToast('That file type is not allowed.', 'error');
      else if (code === 'FORBIDDEN') showToast('You cannot upload to this conversation.', 'error');
      else if (code === 'UNAUTHENTICATED') showToast('Your session expired. Please sign in again.', 'error');
      else showToast('Upload failed. Check your connection and retry.', 'error');
      // Offer a retry that reuses the same file.
      if (preview) {
        preview.querySelector('.attachment-close').disabled = false;
        const retryBtn = createElement('button', 'attachment-retry');
        retryBtn.type = 'button';
        retryBtn.textContent = 'Retry upload';
        retryBtn.addEventListener('click', () => { retryBtn.remove(); preview.querySelector('.attachment-close').disabled = true; runUpload(file, type); });
        preview.append(retryBtn);
      }
    }
  }

  // Insert the persisted attachment message into the active conversation.
  function applyUploadedMessage(data, chat) {
    if (!chat || !data || !data.message) return;
    const message = { ...data.message, signedAt: Date.now(), signedUrl: (data.attachment && data.attachment.signedUrl) || null };
    upsertMessage(chat, message, { append: true });
    sortMessages(chat);
    sortChats();
    if (active === chat) { render(nearBottom()); resize(); } else list();
  }

  // Build a safe attachment preview (no innerHTML with user-controlled values).
  function showAttachmentPreview(file, type) {
    closeAttachmentMenu();
    closeAttachmentPreview();
    const preview = createElement('div', 'attachment-preview');
    preview.dataset.type = type;
    preview.dataset.file = file.name;

    $('compose').append(preview);
    const reader = new FileReader();
    reader.onerror = () => { preview.remove(); showToast('Cannot read file.', 'error'); };
    reader.onload = (evt) => {
      const content = evt.target.result;
      if (type === 'image') {
        const img = createElement('img', 'attachment-preview-image');
        img.alt = file.name;
        img.src = content;
        preview.append(img);
      } else if (type === 'video') {
        const video = createElement('video', 'attachment-preview-video');
        video.controls = true;
        const source = createElement('source');
        source.src = content;
        source.type = file.type;
        video.append(source);
        preview.append(video);
      } else if (type === 'audio') {
        const audio = createElement('audio', 'attachment-preview-audio');
        audio.controls = true;
        const source = createElement('source');
        source.src = content;
        source.type = file.type;
        audio.append(source);
        preview.append(audio);
      } else {
        const doc = createElement('div', 'attachment-preview-document');
        doc.append(createElement('span', 'attachment-icon', '📄'));
        doc.append(createElement('span', 'attachment-name', file.name));
        doc.append(createElement('span', 'attachment-size', formatBytes(file.size)));
        preview.append(doc);
      }

      const progress = createElement('div', 'upload-progress');
      const bar = createElement('span');
      progress.append(bar);
      preview.append(progress);

      const closeBtn = createElement('button', 'attachment-close');
      closeBtn.type = 'button';
      closeBtn.textContent = 'x';
      closeBtn.setAttribute('aria-label', 'Cancel attachment');
      closeBtn.addEventListener('click', () => closeAttachmentPreview());
      preview.append(closeBtn);

      const confirm = node('button', 'attachment-retry', 'Send file');
      confirm.type = 'button';
      confirm.onclick = () => {
        confirm.remove();
        closeBtn.disabled = true;
        runUpload(file, type);
      };
      preview.append(confirm);
    };
    reader.readAsDataURL(file);
  }

  function closeAttachmentPreview() {
    const preview = $('compose').querySelector('.attachment-preview');
    if (preview) preview.remove();
  }

  function formatBytes(bytes) {
    if (!bytes || bytes < 0) return '0 B';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }

  // Upload a file to the conversation media endpoint with real progress.
  function uploadFile(file, type, progressBar, retryTarget) {
    return new Promise((resolve, reject) => {
      const chat = active;
      if (!chat) { reject(new Error('NO_CONVERSATION')); return; }
      const formData = new FormData();
      formData.append('file', file);
      formData.append('type', type);

      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/chat/conversations/' + escId(chat.id) + '/media', true);
      xhr.withCredentials = true;
      xhr.upload.addEventListener('progress', (evt) => {
        if (!evt.lengthComputable || !progressBar) return;
        const pct = Math.round((evt.loaded / evt.total) * 100);
        progressBar.style.width = pct + '%';
        progressBar.parentElement.setAttribute('aria-valuenow', String(pct));
      });
      xhr.addEventListener('load', () => {
        let body = null;
        try { body = JSON.parse(xhr.responseText); } catch {}
        if (xhr.status >= 200 && xhr.status < 300 && body && body.ok) {
          resolve(body);
        } else {
          const err = new Error((body && body.code) || ('UPLOAD_FAILED_' + xhr.status));
          err.status = xhr.status;
          err.code = body && body.code;
          reject(err);
        }
      });
      xhr.addEventListener('error', () => reject(new Error('NETWORK_ERROR')));
      xhr.addEventListener('abort', () => reject(new Error('UPLOAD_ABORTED')));
      xhr.send(formData);
    });
  }
  // Toast notification (rendered above the composer, auto-dismissing).
  function showToast(message, kind = 'info') {
    const toast = createElement('div', 'toast' + (kind === 'error' ? ' error' : kind === 'success' ? ' success' : ' info'));
    toast.textContent = message;
    toast.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    document.body.append(toast);
    setTimeout(() => { toast.remove(); }, 5000);
  }

  function createElement(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  // ---------------------------------------------------------------------------
  // Emoji picker
  // ---------------------------------------------------------------------------
  const EMOJI_SET = [
    '😀','😃','😄','😁','😆','😅','😂','🙂','🙃','😉','😊','😇',
    '🥰','😍','🤩','😘','😗','😚','😙','😋','😛','😜','🤪','😝',
    '🤗','🤭','🤫','🤔','🤐','😐','😑','😶','😏','😒','🙄','😬',
    '😮','😯','😲','😳','🥺','😦','😧','😨','😰','😥','😢','😭',
    '😱','😖','😣','😞','😓','😩','😫','🥱','😤','😡','😠','🤬',
    '👍','👎','👏','🙌','🤝','🙏','💪','✌️','🤞','👌','🤌','🤙',
    '❤️','🧡','💛','💚','💙','💜','🖤','🤍','💔','💯','✅','❌',
    '🔥','✨','⭐','🌟','💫','🎉','🎊','🎁','🏆','🥇','⚡','🌈'
  ];

  function closeEmojiPicker() {
    const picker = document.getElementById('emoji-picker');
    if (picker) picker.remove();
    $('emoji').setAttribute('aria-expanded', 'false');
    document.removeEventListener('click', closeEmojiOnOutside);
    document.removeEventListener('keydown', closeEmojiOnEscape);
  }

  function toggleEmojiPicker() {
    const existing = document.getElementById('emoji-picker');
    if (existing) { closeEmojiPicker(); return; }
    const picker = createElement('div', 'emoji-picker');
    picker.id = 'emoji-picker';
    picker.setAttribute('role', 'dialog');
    picker.setAttribute('aria-label', 'Emoji picker');
    const grid = createElement('div', 'emoji-grid');
    EMOJI_SET.forEach((glyph) => {
      const btn = createElement('button', 'emoji-item');
      btn.type = 'button';
      btn.textContent = glyph;
      btn.setAttribute('aria-label', 'Insert ' + glyph);
      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        const start = input.selectionStart || input.value.length;
        const end = input.selectionEnd || input.value.length;
        input.value = input.value.slice(0, start) + glyph + input.value.slice(end);
        input.focus();
        input.setSelectionRange(start + glyph.length, start + glyph.length);
        resize();
        schedulePredictiveSuggestions();
      });
      grid.append(btn);
    });
    picker.append(grid);
    $('compose').append(picker);
    $('emoji').setAttribute('aria-expanded', 'true');
    // The listener must stay registered: a one-shot listener would be
    // consumed by the first emoji click and the picker could then never be
    // dismissed by clicking outside.
    document.addEventListener('click', closeEmojiOnOutside);
    document.addEventListener('keydown', closeEmojiOnEscape);
  }

  function closeEmojiOnOutside(event) {
    const picker = document.getElementById('emoji-picker');
    if (picker && !picker.contains(event.target) && event.target !== $('emoji')) {
      closeEmojiPicker();
    }
  }

  function closeEmojiOnEscape(event) {
    if (event.key !== 'Escape') return;
    const picker = document.getElementById('emoji-picker');
    if (!picker) return;
    closeEmojiPicker();
    $('emoji').focus();
  }

  $('emoji').addEventListener('click', (e) => {
    e.stopPropagation();
    toggleEmojiPicker();
  });

  // ---------------------------------------------------------------------------
  // Message search within the active conversation
  // ---------------------------------------------------------------------------
  function toggleMessageSearch() {
    const panel = $('message-search');
    const btn = $('search-messages-btn');
    if (!panel.hidden) {
      panel.hidden = true;
      btn.setAttribute('aria-pressed', 'false');
      return;
    }
    panel.hidden = false;
    btn.setAttribute('aria-pressed', 'true');
    const field = $('message-search-input');
    field.value = '';
    field.focus();
    runMessageSearch('');
  }

  function runMessageSearch(query) {
    const results = $('message-search-results');
    results.replaceChildren();
    const chat = active;
    if (!chat) return;
    const q = String(query || '').trim().toLowerCase();
    if (!q) {
      const hint = node('li', 'message-search-empty', 'Type to search this conversation.');
      results.append(hint);
      return;
    }
    const matches = chat.messages.filter((m) => String(m.text || '').toLowerCase().includes(q)).slice(-50).reverse();
    if (!matches.length) {
      const empty = node('li', 'message-search-empty', 'No messages found.');
      results.append(empty);
      return;
    }
    matches.forEach((m) => {
      const li = node('li');
      const btn = node('button', 'message-search-hit');
      btn.type = 'button';
      const text = String(m.text || '');
      const idx = text.toLowerCase().indexOf(q);
      const before = text.slice(Math.max(0, idx - 40), idx);
      const match = text.slice(idx, idx + q.length);
      const after = text.slice(idx + q.length, idx + q.length + 80);
      btn.append(document.createTextNode((idx > 40 ? '...' : '') + before));
      btn.append(node('mark', '', match));
      btn.append(document.createTextNode(after));
      btn.addEventListener('click', () => {
        focusMessage(m.id);
      });
      li.append(btn);
      results.append(li);
    });
  }

  // Scroll to a specific message and highlight it briefly.
  function focusMessage(messageId) {
    const el = timeline.querySelector('[data-message-id="' + messageId + '"]');
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.add('highlight');
    setTimeout(() => el.classList.remove('highlight'), 1800);
  }

  $('search-messages-btn').addEventListener('click', toggleMessageSearch);
  $('message-search-input').addEventListener('input', (e) => runMessageSearch(e.target.value));

  // ---------------------------------------------------------------------------
  // Archived history panel
  //
  // Messages older than the retention window are moved into the archive table
  // by the server-side archive job. They stay readable for authorized members
  // and are fetched newest-first with a (created_at, id) cursor, so the panel
  // always reads chronologically from top to bottom.
  // ---------------------------------------------------------------------------
  const archiveState = { conversationId: null, cursor: null, hasMore: false, loading: false };

  function closeArchivePanel() {
    const panel = $('archive-panel');
    if (!panel) return;
    panel.hidden = true;
    const btn = $('archive-btn');
    if (btn) btn.setAttribute('aria-pressed', 'false');
    archiveState.conversationId = null;
    archiveState.cursor = null;
    archiveState.hasMore = false;
  }

  async function toggleArchivePanel() {
    const panel = $('archive-panel');
    const btn = $('archive-btn');
    if (!panel) return;
    if (!panel.hidden) { closeArchivePanel(); return; }
    const chat = active;
    if (!chat) return;
    panel.hidden = false;
    btn.setAttribute('aria-pressed', 'true');
    $('archive-list').replaceChildren();
    $('archive-more').hidden = true;
    $('archive-status').textContent = 'Loading archived messages...';
    archiveState.conversationId = chat.id;
    archiveState.cursor = null;
    archiveState.hasMore = false;
    await loadArchivedMessages(false);
  }

  async function loadArchivedMessages(append) {
    const chat = active;
    if (!chat || archiveState.loading) return;
    if (archiveState.conversationId !== chat.id) {
      archiveState.conversationId = chat.id;
      archiveState.cursor = null;
      archiveState.hasMore = false;
      append = false;
    }
    archiveState.loading = true;
    const status = $('archive-status');
    try {
      let path = '/api/chat/conversations/' + escId(chat.id) + '/archived-messages?limit=50';
      if (append && archiveState.cursor) {
        path += '&beforeCreatedAt=' + encodeURIComponent(archiveState.cursor.createdAt)
          + '&beforeId=' + encodeURIComponent(archiveState.cursor.id || '');
      }
      const data = await api(path);
      const messages = (data && data.messages) || [];
      archiveState.hasMore = !!(data && data.hasMore);
      const list = $('archive-list');
      if (!append) list.replaceChildren();
      if (!messages.length && !append) {
        list.append(node('li', 'subtle', 'No archived messages for this conversation yet.'));
      }
      // Older pages are prepended so the panel reads oldest -> newest.
      const items = messages.map((message) => archivedMessageItem(chat, message));
      if (append) list.prepend(...items); else list.append(...items);
      if (messages.length) {
        const oldest = messages[0];
        archiveState.cursor = { createdAt: oldest.at, id: oldest.id };
      }
      const total = data && typeof data.total === 'number' ? data.total : null;
      status.textContent = total === null
        ? (messages.length ? 'Showing archived messages.' : 'No archived messages.')
        : (total + ' archived message' + (total === 1 ? '' : 's') + ' in this conversation.');
      $('archive-more').hidden = !archiveState.hasMore;
    } catch (err) {
      status.textContent = 'Could not load archived messages.';
    } finally {
      archiveState.loading = false;
    }
  }

  function archivedMessageItem(chat, message) {
    const li = node('li', 'archive-item');
    const head = node('div', 'archive-item-head');
    head.append(node('strong', '', message.sender || 'Unknown'));
    head.append(node('time', 'subtle', clock(message.at)));
    li.append(head);
    li.append(node('p', 'archive-item-text', message.text || ''));
    if (message.attachment && message.attachment.s3ObjectKey) {
      li.append(renderAttachment(chat, message));
    }
    return li;
  }

  $('archive-btn').addEventListener('click', toggleArchivePanel);
  $('archive-close').addEventListener('click', closeArchivePanel);
  $('archive-more').addEventListener('click', () => loadArchivedMessages(true));

  // Details panel (Phase 24)
  const detailsPanel = $('details-panel');
  const detailsClose = $('details-close');
  function setDetailsOpen(open) {
    const shell = $('shell');
    if (!shell) return;
    shell.classList.toggle('details-collapsed', !open);
    if (detailsPanel) detailsPanel.setAttribute('aria-hidden', open ? 'false' : 'true');
    try { localStorage.setItem('coveDetailsOpen', open ? '1' : '0'); } catch {}
  }
  function clearNode(el){ if (!el) return; el.replaceChildren(); }
  function safeLink(url){ try { const u=new URL(url); if(u.protocol==='http:'||u.protocol==='https:') return u.href; } catch {} return null; }
  function renderDetailsMedia(chat, container, items, kind) {
    if (!container) return;
    clearNode(container);
    if (!items.length) { container.append(node('p','details-muted', kind==='media' ? 'No shared media yet.' : 'No shared files yet.')); return; }
    const list = node('div', kind==='media' ? 'details-media-grid' : 'details-file-list');
    items.slice().reverse().slice(0,20).forEach((m) => {
      const a = m.attachment || {};
      const mime = a.mimeType || '';
      const name = a.originalFilename || 'Attachment';
      const item = node(kind==='media' ? 'button' : 'a', kind==='media' ? 'details-media-item' : 'details-file-item');
      if (kind==='media') { item.type='button'; item.title = name; }
      const thumb = node('div','details-thumb');
      if (mime.startsWith('image/')) {
        const img = node('img','details-thumb-img'); img.alt = name; img.loading='eager';
        thumb.append(img);
        refreshSignedUrl(chat,m).then((url)=>{ if(url) img.src=url; }).catch(()=>{});
      } else if (mime.startsWith('video/')) {
        const vid = document.createElement('video'); vid.className='details-thumb-img'; vid.muted=true; vid.preload='metadata'; vid.playsInline=true;
        thumb.append(vid);
        refreshSignedUrl(chat,m).then((url)=>{ if(url) vid.src=url; }).catch(()=>{});
        thumb.append(node('span','details-thumb-badge','Video'));
      } else if (mime.startsWith('audio/')) {
        thumb.append(node('span','details-thumb-icon','Audio'));
      } else {
        thumb.append(node('span','details-thumb-icon','File'));
      }
      item.append(thumb);
      const meta = node('div','details-item-meta');
      meta.append(node('span','details-item-name', name));
      meta.append(node('span','details-item-sub', formatBytes(a.fileSize || 0)));
      item.append(meta);
      if (kind!=='media') {
        item.href = '#';
        item.addEventListener('click', async (e) => {
          e.preventDefault();
          try { const url = await refreshSignedUrl(chat,m); if (url) window.open(url, '_blank', 'noopener'); } catch {}
        });
      } else {
        item.addEventListener('click', async () => {
          try { const url = await refreshSignedUrl(chat,m); if (url) window.open(url, '_blank', 'noopener'); } catch {}
        });
      }
      list.append(item);
    });
    container.append(list);
  }
  function renderDetailsLinks(container, links) {
    if (!container) return;
    clearNode(container);
    if (!links.length) { container.append(node('p','details-muted','No shared links yet.')); return; }
    const ul = node('ul','details-link-list');
    links.slice(-10).reverse().forEach((u) => {
      const safe = safeLink(u); if (!safe) return;
      const li = node('li');
      const a = node('a','details-link'); a.href = safe; a.target='_blank'; a.rel='noopener noreferrer'; a.textContent = safe;
      li.append(a); ul.append(li);
    });
    if (!ul.children.length) { container.append(node('p','details-muted','No shared links yet.')); return; }
    container.append(ul);
  }
  function syncDetailsPanel() {
    const chat = active;
    const sum = $('details-summary');
    const media = $('details-media');
    const files = $('details-files');
    const links = $('details-links');
    const mediaPanel = $('media-panel-list');
    if (!chat) {
      if (sum) sum.textContent = 'Select a conversation to see details.';
      if (media) { clearNode(media); media.append(node('p','details-muted','No shared media yet.')); }
      if (files) { clearNode(files); files.append(node('p','details-muted','No shared files yet.')); }
      if (links) { clearNode(links); links.append(node('p','details-muted','No shared links yet.')); }
      if (mediaPanel) mediaPanel.textContent = 'Open a conversation to see shared media and files.';
      return;
    }
    if (sum) sum.textContent = chat.name + ' - ' + (chat.type === 'group' ? ((chat.memberCount || 0) + ' members - Private group') : chat.type === 'direct' ? 'Direct message' : 'Public community');
    const msgs = (chat.messages || []);
    const mediaItems = msgs.filter(m => m.attachment && /^(image|video|audio)\//.test((m.attachment.mimeType || '')) && m.attachment.s3ObjectKey);
    const fileItems = msgs.filter(m => m.attachment && !/^(image|video|audio)\//.test((m.attachment.mimeType || '')) && m.attachment.s3ObjectKey);
    const linkItems = [];
    msgs.forEach(m => { const txt = String(m.text||''); const found = txt.match(/https?:\/\/[^\s)]+/g); if (found) found.forEach(u=>linkItems.push(u)); });
    if (!$('shell').classList.contains('details-collapsed')) {
      renderDetailsMedia(chat, media, mediaItems, 'media');
      renderDetailsMedia(chat, files, fileItems, 'file');
      renderDetailsLinks(links, linkItems);
    }
    if (mediaPanel && activePanel === 'media') { clearNode(mediaPanel); const wrap=node('div'); wrap.append(node('p','details-muted',(mediaItems.length+fileItems.length)+' shared item(s).')); if (mediaItems.length||fileItems.length) { renderDetailsMedia(chat, wrap, mediaItems.concat(fileItems).slice(0,12), 'media'); } mediaPanel.append(wrap); }
  }
  window.__coveSyncDetailsPanel = syncDetailsPanel;
  if (detailsClose) detailsClose.addEventListener('click', () => setDetailsOpen(false));
  const infoBtn = $('shared');
  if (infoBtn) infoBtn.addEventListener('click', () => {
    const shell = $('shell');
    if (!shell) return;
    const collapsed = shell.classList.contains('details-collapsed');
    setDetailsOpen(collapsed);
    syncDetailsPanel();
  });
  try { const pref = localStorage.getItem('coveDetailsOpen'); setDetailsOpen(pref === '1' && innerWidth > 1360); } catch { setDetailsOpen(false); }

  // AI toggle wiring
  const aiToggle = $('ai-toggle');
  const aiNavToggle = $('ai-nav-toggle');
  function syncAiToggles() {
    if (aiToggle) aiToggle.checked = !!aiEnabled;
    if (aiNavToggle) {
      aiNavToggle.setAttribute('aria-pressed', aiEnabled ? 'true' : 'false');
      aiNavToggle.title = aiEnabled ? 'AI suggestions: on' : 'AI suggestions: off';
    }
  }
  window.__coveSyncAiToggles = syncAiToggles;
  if (aiToggle) aiToggle.addEventListener('change', () => {
    aiEnabled = !!aiToggle.checked;
    saveAiPreferences();
    if (!aiEnabled) { clearAiSuggestions(); clearSmartReplyBox(); }
    syncAiToggles();
  });
  if (aiNavToggle) aiNavToggle.addEventListener('click', () => {
    aiEnabled = !aiEnabled;
    saveAiPreferences();
    if (!aiEnabled) { clearAiSuggestions(); clearSmartReplyBox(); }
    syncAiToggles();
    status(aiEnabled ? 'AI suggestions enabled.' : 'AI suggestions disabled.');
  });
  setTimeout(syncAiToggles, 0);


  // ---------------------------------------------------------------------------
  // Conversation information panel
  // ---------------------------------------------------------------------------
  async function toggleInfoPanel() {
    const panel = $('info-panel');
    const btn = $('info-btn');
    if (!panel.hidden) {
      panel.hidden = true;
      btn.setAttribute('aria-pressed', 'false');
      return;
    }
    const chat = active;
    if (!chat) return;
    panel.hidden = false;
    btn.setAttribute('aria-pressed', 'true');
    $('info-name').textContent = chat.name;
    $('info-kind').textContent = chat.type === 'group'
      ? (chat.memberCount || 0) + (chat.memberCount === 1 ? ' member - Private group' : ' members - Private group')
      : chat.type === 'direct' ? 'Direct message' : 'Public community';
    const list = $('info-members');
    list.replaceChildren();
    const isGroup = chat.type === 'group';
    $('info-rename').hidden = !isGroup;
    $('info-leave').hidden = !isGroup;
    if (isGroup) {
      try {
        const data = await api('/api/chat/groups/' + escId(chat.id) + '/members');
        const members = (data && data.members) || [];
        if (!members.length) {
          list.append(node('li', 'subtle', 'No members listed.'));
        }
        members.forEach((member) => {
          const li = node('li');
          const label = member.fullName + (member.isAdmin ? ' - admin' : '');
          li.append(node('span', '', label));
          if (chat.isAdmin && member.id !== user.id) {
            const remove = node('button', 'member-remove', 'Remove');
            remove.type = 'button';
            remove.setAttribute('aria-label', 'Remove ' + member.fullName);
            remove.addEventListener('click', async () => {
              try {
                await api('/api/chat/groups/' + escId(chat.id) + '/members', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ remove: [member.id] })
                });
                showToast('Member removed.', 'success');
                toggleInfoPanel();
                await refreshGroups();
              } catch (err) {
                showToast('Could not remove member.', 'error');
              }
            });
            li.append(remove);
          }
          list.append(li);
        });
      } catch (err) {
        list.append(node('li', 'subtle', 'Could not load members.'));
      }
    } else {
      list.append(node('li', 'subtle', chat.type === 'direct' ? 'Only you and the other participant can see this conversation.' : 'Anyone in Cove can join this community.'));
    }
  }

  $('info-btn').addEventListener('click', toggleInfoPanel);

  $('info-rename').addEventListener('click', async () => {
    const chat = active;
    if (!chat) return;
    const name = window.prompt('Rename group', chat.name);
    if (!name || !name.trim()) return;
    try {
      const data = await api('/api/chat/groups/' + escId(chat.id), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim() })
      });
      if (data && data.group) {
        chat.name = data.group.name;
        chat.initials = initials(chat.name);
        chat.memberCount = data.group.memberCount;
        list();
        render(false);
        $('info-name').textContent = chat.name;
        showToast('Group renamed.', 'success');
      }
    } catch (err) {
      showToast(err && err.message === 'FORBIDDEN' ? 'Only group admins can rename this group.' : 'Could not rename group.', 'error');
    }
  });

  $('info-leave').addEventListener('click', async () => {
    const chat = active;
    if (!chat) return;
    if (!window.confirm('Leave this group?')) return;
    try {
      await api('/api/chat/groups/' + escId(chat.id) + '/leave', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      const idx = chats.findIndex((c) => c.id === chat.id);
      if (idx !== -1) chats.splice(idx, 1);
      $('info-panel').hidden = true;
      $('info-btn').setAttribute('aria-pressed', 'false');
      list();
      // Select the next conversation *without* pre-assigning `active`:
      // selectConversation() short-circuits when `active` already points at
      // the target, which would leave the header showing the group we left.
      const next = chats[0] || null;
      if (next) {
        await selectConversation(next.id, true);
      } else {
        active = null;
        $('chat-name').textContent = 'No conversation';
        $('chat-kind').textContent = 'Select a conversation';
        $('chat-badge').textContent = 'PUBLIC';
        render(true);
      }
      showToast('You left the group.', 'success');
    } catch (err) {
      showToast('Could not leave the group.', 'error');
    }
  });

  // Refresh the group list from the backend.
  async function refreshGroups() {
    try {
      const data = await api('/api/chat/groups');
      const groups = (data && data.groups) || [];
      // Remove groups the user is no longer a member of.
      const ids = new Set(groups.map((g) => g.id));
      for (let i = chats.length - 1; i >= 0; i--) {
        if (chats[i].type === 'group' && !ids.has(chats[i].id)) chats.splice(i, 1);
      }
      groups.forEach((g) => {
        const existing = chats.find((c) => c.id === g.id);
        if (existing) {
          existing.name = g.name;
          existing.memberCount = g.memberCount;
          existing.isAdmin = g.isAdmin;
          existing.initials = initials(g.name);
        } else {
          upsertConversation(g);
        }
      });
      sortChats();
      list();
    } catch (err) {
      // Non-fatal: keep the current view.
    }
  }

  // AI Preferences
  let aiEnabled = true;
  let aiTone = 'auto';
  let aiConsent = false; // informed opt-in before sending context to Gemini
  let predictTimer = null;
  let predictToken = 0;
  let smartReplyToken = 0;

  // Privacy Preferences
  let showOnlineStatus = true;
  let allowReadReceipts = true;

  // Save AI preferences to localStorage
  function saveAiPreferences() {
    try {
      localStorage.setItem('coveAiPrefs', JSON.stringify({ enabled: aiEnabled, tone: aiTone, consent: aiConsent }));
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
        aiConsent = p.consent === true;
      }
    } catch (e) {
      // Ignore storage errors
    }
  }

  // Load privacy preferences from localStorage (set on the Settings page).
  function loadPrivacyPreferences() {
    try {
      const prefs = localStorage.getItem('covePrivacyPrefs');
      if (prefs) {
        const p = JSON.parse(prefs);
        showOnlineStatus = p.showOnlineStatus !== false;
        allowReadReceipts = p.allowReadReceipts !== false;
      }
    } catch (e) {
      // Ignore storage errors
    }
  }

  // Request explicit consent the first time AI suggestions are used.
  async function ensureAiConsent() {
    if (aiConsent) return true;
    const ok = window.confirm(
      'Cove can use Google Gemini to suggest replies.\n\n' +
      'This sends your draft text and recent conversation messages to Google\'s Gemini API. ' +
      'Nothing is sent until you agree, and you can turn this off at any time in Settings.\n\n' +
      'Enable AI suggestions?'
    );
    if (!ok) {
      aiEnabled = false;
      saveAiPreferences();
      return false;
    }
    aiConsent = true;
    saveAiPreferences();
    return true;
  }

  // Debounced predictive typing. Stale responses are discarded.
  // Phase 19H: economical mode (AI_ECONOMICAL_MODE) makes smart replies
  // on demand only instead of automatic for incoming messages.
  let economicalMode = window.COVE_AI_ECONOMICAL_MODE === true ||
    (typeof localStorage !== 'undefined' && localStorage.getItem('coveAiEconomicalMode') === 'true');

  function schedulePredictiveSuggestions() {
    if (predictTimer) clearTimeout(predictTimer);
    const draft = input.value.trim();
    if (!aiEnabled || draft.length < 15) {
      clearAiSuggestions();
      return;
    }
    predictTimer = setTimeout(async () => {
      // The informed opt-in is requested once, the first time the feature is
      // used. Without it no conversation text would ever reach Gemini.
      if (!(await ensureAiConsent())) { clearAiSuggestions(); return; }
      fetchPredictiveSuggestions(draft);
    }, 1200);
  }

  // Fetch predictive typing suggestions from backend
  async function fetchPredictiveSuggestions(draftText) {
    if (!aiEnabled || !aiConsent || !active || !user || !active.joined) {
      clearAiSuggestions();
      return;
    }
    const token = ++predictToken;
    const conversationId = active.id;
    try {
      const data = await api('/api/ai/predict', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId, draftText, tone: aiTone })
      });
      // Ignore stale responses (conversation switched or a newer request started).
      if (token !== predictToken || !active || active.id !== conversationId) return;
      displayAiSuggestions(data.suggestions || []);
    } catch (err) {
      if (token === predictToken) clearAiSuggestions();
    }
  }

  // Fetch smart replies for an incoming message
  async function fetchSmartReplies(incomingMessageText) {
    if (!aiEnabled || !active || !user) return;
    if (!(await ensureAiConsent())) return;
    const token = ++smartReplyToken;
    const conversationId = active.id;
    try {
      const data = await api('/api/ai/smart-replies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId, incomingMessageText: incomingMessageText || '', tone: aiTone })
      });
      if (token !== smartReplyToken || !active || active.id !== conversationId) return;
      displaySmartReplies(data.replies || []);
    } catch (err) {
      // Silently fail - normal chat must remain functional without AI.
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
    // De-duplicate against the words already present in the draft.
    const draftWords = new Set(
      input.value.toLowerCase().split(/\s+/).filter(Boolean)
    );
    let shown = 0;
    for (const suggestion of suggestions.slice(0, 3)) {
      const text = String(suggestion || '').trim();
      if (!text) continue;
      const words = text.toLowerCase().split(/\s+/).filter(Boolean);
      // Skip a suggestion whose words all already appear in the draft.
      if (words.length && words.every((w) => draftWords.has(w))) continue;
      const chip = createElement('button', 'ai-chip');
      chip.type = 'button';
      chip.setAttribute('aria-label', 'AI suggestion ' + (shown + 1) + ': ' + text);
      chip.textContent = text;
      chip.addEventListener('click', () => {
        // Append the suggestion without repeating the trailing word.
        const current = input.value.replace(/\s+$/, '');
        const lastWord = (current.split(/\s+/).pop() || '').toLowerCase();
        const suggestionWords = text.split(/\s+/);
        let toAppend = text;
        if (lastWord && suggestionWords[0] && suggestionWords[0].toLowerCase() === lastWord) {
          toAppend = suggestionWords.slice(1).join(' ');
        }
        input.value = toAppend ? (current ? current + ' ' + toAppend : toAppend) : current;
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
        resize();
        clearAiSuggestions();
        schedulePredictiveSuggestions();
      });
      box.append(chip);
      shown += 1;
      if (shown < 3) box.append(node('span', 'ai-separator', '-'));
    }
    if (!shown) { box.hidden = true; box.replaceChildren(); }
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
      if (i < 2) box.append(node('span', 'subtle', ' - '));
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

  // Initialize AI + privacy preferences on load
  loadAiPreferences();
  loadPrivacyPreferences();

  // The AI suggestion containers are declared in chat.html; they are only
  // referenced here so the markup stays the single source of truth.

  // Event listeners
  $('back').addEventListener('click', () => { $('shell').classList.remove('open'); $('search').focus(); });
  timeline.addEventListener('scroll', () => { $('jump').hidden = nearBottom(); });
  $('jump').addEventListener('click', bottom);
  $('search').addEventListener('input', list);
  // The composer form must never navigate: sending is handled over Socket.IO.
  $('compose').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text || send.disabled) return;
    input.value = '';
    resize();
    sendMessage(text);
  });
  input.addEventListener('input', () => {
    resize();
    schedulePredictiveSuggestions();
    notifyTyping();
  });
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
    status('Opening conversation...');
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
    $('user-search-status').textContent = 'Looking up user...';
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
      const profileInitials = user.fullName.slice(0, 2).toUpperCase();
      $('profile-avatar').textContent = profileInitials;
      $('profile-name').textContent = user.fullName;
      // The accessible name must contain the visible text (the initials).
      $('profile').setAttribute('aria-label', profileInitials + '  -  your account');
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

  // Presence and typing indicator handlers.
  function onPresenceUpdate(data) {
    const { userId, status, conversationId } = data || {};
    if (!userId) return;
    if (status === "online") onlineUsers.add(userId);
    else if (status === "offline") onlineUsers.delete(userId);
    updatePresenceUI(conversationId);
  }

  function onTypingStarted(data) {
    const { userId, conversationId, userName } = data || {};
    if (!userId || !conversationId) return;
    if (user && userId === user.id) return; // never show our own typing state
    if (!typingUsers.has(conversationId)) typingUsers.set(conversationId, new Map());
    const byUser = typingUsers.get(conversationId);
    byUser.set(userId, { id: userId, name: userName || resolveTypingName(conversationId, userId), at: Date.now() });
    const key = conversationId + ':' + userId;
    const existing = typingTimeouts.get(key);
    if (existing) clearTimeout(existing);
    typingTimeouts.set(key, setTimeout(() => {
      const users = typingUsers.get(conversationId);
      if (users) { users.delete(userId); if (!users.size) typingUsers.delete(conversationId); }
      typingTimeouts.delete(key);
      updateTypingUI(conversationId);
    }, 5000));
    updateTypingUI(conversationId);
  }

  function onTypingStopped(data) {
    const { userId, conversationId } = data || {};
    if (!userId || !conversationId) return;
    const users = typingUsers.get(conversationId);
    if (users) { users.delete(userId); if (!users.size) typingUsers.delete(conversationId); }
    const key = conversationId + ':' + userId;
    const timer = typingTimeouts.get(key);
    if (timer) { clearTimeout(timer); typingTimeouts.delete(key); }
    updateTypingUI(conversationId);
  }

  // Render the real online/offline state for direct conversations. When the
  // user has opted out of online status, no presence label is shown at all.
  function updatePresenceUI(conversationId) {
    const buttons = document.querySelectorAll('.conversation[data-chat-id]');
    buttons.forEach((btn) => {
      const chat = chats.find((c) => c.id === btn.dataset.chatId);
      if (!chat || chat.type !== 'direct' || !chat.participant) return;
      const existing = btn.querySelector('.presence-status');
      if (!showOnlineStatus) {
        if (existing) existing.remove();
        return;
      }
      const isOnline = onlineUsers.has(chat.participant.id);
      const label = isOnline ? 'Online' : 'Offline';
      const span = existing || node('span', 'presence-status');
      span.textContent = label;
      span.className = 'presence-status ' + (isOnline ? 'online' : 'offline');
      if (!existing) {
        const info = btn.querySelector('.info');
        if (info) info.append(span);
      }
    });
    // Header presence for the active direct conversation.
    if (active && active.type === 'direct' && active.participant) {
      if (!showOnlineStatus) {
        $('chat-kind').textContent = 'Direct message';
        return;
      }
      const isOnline = onlineUsers.has(active.participant.id);
      $('chat-kind').textContent = isOnline ? 'Direct message - Online' : 'Direct message - Offline';
    }
  }

  // Render the typing indicator for the active conversation.
  function updateTypingUI(conversationId) {
    const indicator = $('typing-indicator');
    if (!indicator) return;
    if (!active || active.id !== conversationId) {
      if (active && conversationId !== active.id) return;
      indicator.hidden = true;
      return;
    }
    const users = typingUsers.get(conversationId);
    const entries = users ? Array.from(users.values()) : [];
    // entries may be Set values (userIds) from old code or objects from new code
    const names = entries.map((v) => {
      if (!v) return null;
      if (typeof v === 'string') return resolveTypingName(conversationId, v);
      return v.name || resolveTypingName(conversationId, v.id);
    }).filter(Boolean);
    const count = names.length;
    if (!count) { indicator.hidden = true; return; }
    const text = indicator.querySelector('.typing-text');
    if (text) {
      if (count === 1) text.textContent = names[0] + ' is typing...';
      else if (count === 2) text.textContent = names[0] + ' and ' + names[1] + ' are typing...';
      else text.textContent = count + ' people are typing...';
    }
    indicator.hidden = false;
  }

  function resolveTypingName(conversationId, userId) {
    const chat = chats.find((c) => c.id === conversationId);
    if (chat && chat.participant && chat.participant.id === userId) return chat.participant.name || 'Someone';
    return 'Someone';
  }
  function clearTypingForConversation(conversationId) {
    if (!conversationId) return;
    typingUsers.delete(conversationId);
    for (const [key, timer] of typingTimeouts.entries()) {
      if (String(key).startsWith(conversationId + ':')) { clearTimeout(timer); typingTimeouts.delete(key); }
    }
  }

  resize();
})();


