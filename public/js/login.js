(function () {
  'use strict';

  var V = window.AuthValidation;
  var F = window.FormUtils;
  var form = document.getElementById('login-form');

  if (!V || !F || !form) return;

  var inputs = {
    identifier: document.getElementById('identifier'),
    password: document.getElementById('password')
  };

  var detectElement = document.getElementById('identifier-type');
  var detectLabel = document.getElementById('identifier-type-label');
  var statusElement = document.getElementById('form-status');
  var submitting = false;

  function collect() {
    return {
      identifier: inputs.identifier.value,
      password: inputs.password.value
    };
  }

  function errorsFor(values) {
    return V.validateLogin(values).errors;
  }

  function paintErrors(errors) {
    F.setFieldError(inputs.identifier, errors.identifier || '');
    F.setFieldError(inputs.password, errors.password || '');
  }

  function validateSingle(name) {
    var errors = errorsFor(collect());
    F.setFieldError(inputs[name], errors[name] || '');
  }

  function isShowingError(name) {
    return inputs[name].getAttribute('aria-invalid') === 'true';
  }

  function clearStatus() {
    if (statusElement && !statusElement.hidden) {
      F.setFormStatus(statusElement, '', 'info');
    }
  }

  Object.keys(inputs).forEach(function (name) {
    var input = inputs[name];

    input.addEventListener('blur', function () {
      validateSingle(name);
    });

    input.addEventListener('input', function () {
      clearStatus();

      if (isShowingError(name)) {
        validateSingle(name);
      }
    });
  });

  inputs.identifier.addEventListener('input', function () {
    F.setDetectedType(detectElement, detectLabel, inputs.identifier.value);
  });

  form.addEventListener('submit', async function (event) {
    event.preventDefault();

    if (submitting) return;

    var values = collect();
    var result = V.validateLogin(values);

    paintErrors(result.errors);
    F.setDetectedType(detectElement, detectLabel, values.identifier);

    if (!result.valid) {
      F.setFormStatus(
        statusElement,
        'Please check the highlighted fields and try again.',
        'error'
      );
      F.focusFirstInvalid(form);
      return;
    }

    F.setFormStatus(statusElement, '', 'info');
    submitting = true;
    F.setSubmitting(form, true, 'Checking details…');

    try {
      var response = await fetch('/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify(values)
      });

      var data = null;
      try {
        data = await response.json();
      } catch (parseError) {
        data = null;
      }

      if (response.status === 422 && data && data.errors) {
        paintErrors(data.errors);
        F.setFormStatus(
          statusElement,
          data.message || 'Please check the highlighted fields and try again.',
          'error'
        );
        F.focusFirstInvalid(form);
      } else if (response.ok && data && data.code === 'LOGIN_SUCCESS') {
        inputs.password.value = '';
        window.location.assign('/account');
      } else if (response.status === 401 || response.status === 429) {
        F.setFormStatus(statusElement, (data && data.message) || 'Sign-in failed.', 'error');
      } else {
        F.setFormStatus(
          statusElement,
          'The server could not check this form right now. Please try again.',
          'error'
        );
      }
    } catch (error) {
      F.setFormStatus(
        statusElement,
        'We could not reach the server. Check your connection and try again.',
        'error'
      );
    } finally {
      submitting = false;
      F.setSubmitting(form, false);
    }
  });

  F.setDetectedType(detectElement, detectLabel, '');
  F.bindPasswordToggles(form);
})();
