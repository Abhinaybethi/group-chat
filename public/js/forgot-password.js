'use strict';
(function () {
  const form = document.getElementById('forgot-form');
  if (!form) return;
  const email = document.getElementById('email');
  const status = document.getElementById('form-status');
  const submit = form.querySelector('[data-submit]');
  const label = form.querySelector('[data-submit-label]');

  function setStatus(msg, isError) {
    if (!status) return;
    status.hidden = !msg;
    status.textContent = msg || '';
    status.style.display = msg ? 'block' : '';
    status.style.color = isError ? '#f08a8a' : '#9ce6d2';
  }
  function setError(input, msg) {
    const el = document.getElementById(input.id + '-error');
    if (el) el.textContent = msg || '';
    input.setAttribute('aria-invalid', msg ? 'true' : 'false');
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    setStatus('', false);
    setError(email, '');
    const value = (email.value || '').trim().toLowerCase();
    if (!value || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      setError(email, 'Please enter a valid email address.');
      email.focus();
      return;
    }
    submit.disabled = true;
    if (label) label.textContent = 'Sending...';
    try {
      const res = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: value })
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 429) {
        setStatus(data.message || 'Too many requests. Please try again later.', true);
      } else if (!res.ok && data.code === 'INVALID_EMAIL') {
        setError(email, data.message || 'Please enter a valid email address.');
      } else if (!res.ok && data.code === 'RESET_DISABLED') {
        setStatus(data.message || 'Password reset is not available right now. Please try again later.', true);
      } else {
        setStatus(data.message || 'If an account exists with this email, a password reset link will be sent.', false);
        form.reset();
      }
    } catch {
      setStatus('Something went wrong. Please try again.', true);
    } finally {
      submit.disabled = false;
      if (label) label.textContent = 'Send reset link';
    }
  });
})();