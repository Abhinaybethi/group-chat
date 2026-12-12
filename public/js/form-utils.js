/* Shared DOM helpers for the authentication forms. */
(function (global) {
  'use strict';

  function errorElementFor(input) {
    return document.getElementById(input.id + '-error');
  }

  function setFieldError(input, message) {
    if (!input) return;

    var field = input.closest('.field');
    var error = errorElementFor(input);

    if (message) {
      if (field) field.classList.add('has-error');
      input.setAttribute('aria-invalid', 'true');
      if (error) error.textContent = message;
      return;
    }

    if (field) field.classList.remove('has-error');
    input.removeAttribute('aria-invalid');
    if (error) error.textContent = '';
  }

  function clearErrors(form) {
    var inputs = form.querySelectorAll('[aria-invalid="true"]');
    Array.prototype.forEach.call(inputs, function (input) {
      setFieldError(input, '');
    });
  }

  function focusFirstInvalid(form) {
    var first = form.querySelector('.field.has-error input, .field.has-error select');
    if (first) {
      first.focus();
    }
  }

  function setFormStatus(statusElement, message, tone) {
    if (!statusElement) return;

    statusElement.textContent = '';
    statusElement.className = 'form-status';

    if (!message) {
      statusElement.hidden = true;
      return;
    }

    statusElement.hidden = false;
    statusElement.classList.add('form-status--' + (tone || 'info'));

    var icon = document.createElement('span');
    icon.className = 'form-status__icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = tone === 'error' ? '!' : 'i';

    var text = document.createElement('span');
    text.className = 'form-status__text';
    text.textContent = message;

    statusElement.appendChild(icon);
    statusElement.appendChild(text);
  }

  function setSubmitting(form, isSubmitting, loadingLabel) {
    var button = form.querySelector('[data-submit]');
    if (!button) return;

    var label = button.querySelector('[data-submit-label]');

    if (isSubmitting) {
      if (label && !button.dataset.defaultLabel) {
        button.dataset.defaultLabel = label.textContent;
      }
      if (label) {
        label.textContent = loadingLabel || 'Checking details…';
      }
      button.disabled = true;
      button.classList.add('is-loading');
      form.setAttribute('aria-busy', 'true');
      return;
    }

    if (label && button.dataset.defaultLabel) {
      label.textContent = button.dataset.defaultLabel;
    }
    button.disabled = false;
    button.classList.remove('is-loading');
    form.removeAttribute('aria-busy');
  }

  function bindPasswordToggle(button) {
    if (!button) return;

    button.addEventListener('click', function () {
      var input = document.getElementById(button.getAttribute('data-password-toggle'));
      if (!input) return;

      var willShow = input.type === 'password';
      input.type = willShow ? 'text' : 'password';
      button.setAttribute('aria-pressed', String(willShow));
      button.setAttribute('aria-label', willShow ? 'Hide password' : 'Show password');
    });
  }

  function bindPasswordToggles(root) {
    var buttons = (root || document).querySelectorAll('[data-password-toggle]');
    Array.prototype.forEach.call(buttons, bindPasswordToggle);
  }

  function setDetectedType(element, labelElement, value) {
    if (!element || !labelElement) return;

    var raw = String(value || '').trim();
    var type = 'none';

    if (raw) {
      type = raw.indexOf('@') !== -1 ? 'email' : 'phone';
    }

    element.setAttribute('data-type', type);
    labelElement.textContent =
      type === 'email' ? 'Email' : type === 'phone' ? 'Phone' : 'Auto-detect';
  }

  global.FormUtils = {
    setFieldError: setFieldError,
    clearErrors: clearErrors,
    focusFirstInvalid: focusFirstInvalid,
    setFormStatus: setFormStatus,
    setSubmitting: setSubmitting,
    bindPasswordToggles: bindPasswordToggles,
    setDetectedType: setDetectedType
  };
})(window);
