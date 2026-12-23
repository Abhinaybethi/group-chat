'use strict';
(function () {
  const form = document.getElementById('reset-form');
  if (!form) return;
  const password = document.getElementById('password');
  const confirmPassword = document.getElementById('confirmPassword');
  const status = document.getElementById('form-status');
  const invalidBox = document.getElementById('reset-invalid');
  const successBox = document.getElementById('reset-success');
  const submit = form.querySelector('[data-submit]');
  const label = form.querySelector('[data-submit-label]');
  const strength = document.getElementById('password-strength');
  const token = new URLSearchParams(window.location.search).get('token') || '';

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
  function showInvalid(msg) {
    form.hidden = true;
    if (invalidBox) {
      invalidBox.hidden = false;
      const msgEl = invalidBox.querySelector('.form-status');
      if (msgEl && msg) msgEl.textContent = msg;
    }
  }
  function showSuccess(msg) {
    form.hidden = true;
    if (successBox) {
      successBox.hidden = false;
      const msgEl = successBox.querySelector('.form-status');
      if (msgEl && msg) msgEl.textContent = msg;
    }
  }

  function scorePassword(pw) {
    let score = 0;
    if (pw.length >= 8) score++;
    if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
    if (/d/.test(pw)) score++;
    if (/[^A-Za-z0-9]/.test(pw) || pw.length >= 12) score++;
    return score;
  }
  function renderStrength() {
    if (!strength) return;
    const pw = password.value || '';
    if (!pw) { strength.textContent = ''; return; }
    const s = scorePassword(pw);
    const labels = ['Weak', 'Fair', 'Good', 'Strong'];
    strength.textContent = 'Password strength: ' + labels[Math.max(0, s - 1)];
    strength.style.color = s <= 1 ? '#f08a8a' : s === 2 ? '#f3c46b' : '#7fe3c4';
  }
  password.addEventListener('input', renderStrength);


  if (!token || token.length < 20) {
    showInvalid('This password reset link is invalid or has expired.');
    return;
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    setStatus('', false);
    setError(password, '');
    setError(confirmPassword, '');

    const pw = password.value || '';
    const confirm = confirmPassword.value || '';
    const pwCheck = (window.validatePassword ? window.validatePassword(pw) : { valid: pw.length >= 8, message: 'Password must be at least 8 characters.' });
    if (!pwCheck.valid) { setError(password, pwCheck.message); password.focus(); return; }
    if (pw !== confirm) { setError(confirmPassword, 'Passwords do not match.'); confirmPassword.focus(); return; }

    submit.disabled = true;
    if (label) label.textContent = 'Resetting...';
    try {
      const res = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password: pw, confirmPassword: confirm })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        showSuccess(data.message || 'Your password has been reset. Please log in with your new password.');
        form.reset();
      } else if (data.code === 'TOKEN_EXPIRED' || data.code === 'TOKEN_USED' || data.code === 'INVALID_TOKEN' || data.code === 'TOKEN_REVOKED') {
        showInvalid(data.message || 'This password reset link is invalid or has expired.');
      } else if (data.code === 'VALIDATION_ERROR') {
        if (data.errors && data.errors.password) setError(password, data.errors.password);
        if (data.errors && data.errors.confirmPassword) setError(confirmPassword, data.errors.confirmPassword);
        setStatus(data.message || 'Please check the form.', true);
      } else {
        setStatus(data.message || 'Could not reset password. Please try again.', true);
      }
    } catch {
      setStatus('Something went wrong. Please try again.', true);
    } finally {
      submit.disabled = false;
      if (label) label.textContent = 'Reset password';
    }
  });
})();