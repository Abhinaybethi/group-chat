/* global document, window, fetch, localStorage */
(function () {
  'use strict';

  var AI_PREFS_KEY = 'coveAiPrefs';
  var PRIVACY_PREFS_KEY = 'covePrivacyPrefs';

  var $ = function (id) { return document.getElementById(id); };

  var displayName = $('display-name');
  var accountEmail = $('account-email');
  var saveDisplayName = $('save-display-name');
  var aiEnabled = $('ai-enabled');
  var aiTone = $('ai-tone');
  var aiConsent = $('ai-consent');
  var showOnlineStatus = $('show-online-status');
  var allowReadReceipts = $('allow-read-receipts');
  var logoutBtn = $('logout-btn');
  var message = $('message');

  function say(text, kind) {
    if (!message) return;
    message.textContent = text;
    message.className = kind === 'error' ? 'error' : 'ok';
    if (text) window.setTimeout(function () { if (message.textContent === text) message.textContent = ''; }, 4000);
  }

  function readJson(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (!raw) return fallback;
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function writeJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (e) {
      return false;
    }
  }

  function saveAiPrefs() {
    var prefs = {
      enabled: aiEnabled.checked,
      tone: aiTone.value,
      consent: aiConsent.checked
    };
    if (!writeJson(AI_PREFS_KEY, prefs)) {
      say('Could not save AI preferences in this browser.', 'error');
      return;
    }
    say('AI preferences saved.');
  }

  function savePrivacyPrefs() {
    var prefs = {
      showOnlineStatus: showOnlineStatus.checked,
      allowReadReceipts: allowReadReceipts.checked
    };
    if (!writeJson(PRIVACY_PREFS_KEY, prefs)) {
      say('Could not save privacy preferences in this browser.', 'error');
      return;
    }
    say('Privacy preferences saved.');
  }

  function loadAccount() {
    return fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' })
      .then(function (response) {
        if (response.status === 401) {
          window.location.replace('/login');
          throw new Error('Session expired');
        }
        if (!response.ok) throw new Error('Could not read account');
        return response.json();
      })
      .then(function (data) {
        displayName.value = data.user.fullName || '';
        accountEmail.value = data.user.email || '';
      })
      .catch(function (error) {
        if (error && error.message === 'Session expired') return;
        say('Could not load your profile. Refresh to try again.', 'error');
      });
  }

  saveDisplayName.addEventListener('click', function () {
    var name = displayName.value.trim();
    if (!name) {
      say('Enter a display name.', 'error');
      displayName.focus();
      return;
    }
    saveDisplayName.disabled = true;
    say('Saving…');
    fetch('/api/auth/profile', {
      method: 'PATCH',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: name })
    })
      .then(function (response) {
        if (response.status === 401) {
          window.location.replace('/login');
          throw new Error('Session expired');
        }
        return response.json().then(function (body) {
          return { ok: response.ok, body: body };
        });
      })
      .then(function (result) {
        if (!result.ok) {
          say(result.body && result.body.code === 'INVALID_DISPLAY_NAME'
            ? 'Display name must be 1-80 characters.'
            : 'Could not save your display name.', 'error');
          return;
        }
        displayName.value = result.body.user.fullName;
        say('Display name updated.');
      })
      .catch(function (error) {
        if (error && error.message === 'Session expired') return;
        say('Could not save your display name. Try again.', 'error');
      })
      .finally(function () {
        saveDisplayName.disabled = false;
      });
  });

  aiEnabled.addEventListener('change', saveAiPrefs);
  aiTone.addEventListener('change', saveAiPrefs);
  aiConsent.addEventListener('change', saveAiPrefs);
  showOnlineStatus.addEventListener('change', savePrivacyPrefs);
  allowReadReceipts.addEventListener('change', savePrivacyPrefs);

  logoutBtn.addEventListener('click', function () {
    logoutBtn.disabled = true;
    fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' })
      .then(function (response) {
        if (!response.ok) throw new Error('Logout failed');
        window.location.replace('/login');
      })
      .catch(function () {
        say('Could not log out. Please try again.', 'error');
        logoutBtn.disabled = false;
      });
  });

  // Restore saved preferences before the account request completes.
  var aiPrefs = readJson(AI_PREFS_KEY, { enabled: true, tone: 'auto', consent: false });
  aiEnabled.checked = aiPrefs.enabled !== false;
  aiTone.value = aiPrefs.tone || 'auto';
  aiConsent.checked = aiPrefs.consent === true;

  var privacyPrefs = readJson(PRIVACY_PREFS_KEY, { showOnlineStatus: true, allowReadReceipts: true });
  showOnlineStatus.checked = privacyPrefs.showOnlineStatus !== false;
  allowReadReceipts.checked = privacyPrefs.allowReadReceipts !== false;

  loadAccount();
})();
