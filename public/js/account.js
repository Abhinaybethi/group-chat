(function () {
  'use strict';
  var greeting = document.getElementById('greeting');
  var details = document.getElementById('details');
  var message = document.getElementById('message');
  var logout = document.getElementById('logout');
  async function load() {
    try {
      var response = await fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' });
      if (response.status === 401) { window.location.replace('/login'); return; }
      if (!response.ok) throw new Error('Could not read account');
      var data = await response.json();
      greeting.textContent = 'Welcome, ' + data.user.fullName;
      details.textContent = data.user.email + ' · ' + data.user.phone;
    } catch (error) {
      greeting.textContent = 'Account unavailable';
      message.textContent = 'Could not load your profile. Refresh to try again.';
    }
  }
  logout.addEventListener('click', async function () {
    logout.disabled = true;
    try {
      var response = await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
      if (!response.ok) throw new Error('Logout failed');
      window.location.replace('/login');
    } catch (error) {
      message.textContent = 'Could not log out. Please try again.';
      logout.disabled = false;
    }
  });
  load();
})();
