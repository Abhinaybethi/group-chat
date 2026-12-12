(function () {
  'use strict';

  var V = window.AuthValidation;
  var F = window.FormUtils;
  var form = document.getElementById('signup-form');

  if (!V || !F || !form) return;

  var inputs = {
    fullName: document.getElementById('fullName'),
    email: document.getElementById('email'),
    phone: document.getElementById('phone'),
    password: document.getElementById('password')
  };

  var countrySelect = document.getElementById('country');
  var statusElement = document.getElementById('form-status');
  var strengthElement = document.getElementById('password-strength');
  var strengthLabel = document.getElementById('strength-label');
  var strengthChecks = strengthElement
    ? strengthElement.querySelectorAll('li[data-check]')
    : [];

  var submitting = false;

  function populateCountries() {
    if (!countrySelect) return;

    var fragment = document.createDocumentFragment();

    V.countries.forEach(function (country) {
      var option = document.createElement('option');
      option.value = country.iso2;
      option.textContent = country.name + ' (+' + country.dial + ')';
      fragment.appendChild(option);
    });

    countrySelect.appendChild(fragment);
    countrySelect.value = 'IN';
    updatePhonePlaceholder();
  }

  function selectedCountry() {
    return V.findCountryByIso(countrySelect ? countrySelect.value : 'IN') || V.findCountryByIso('IN');
  }

  function updatePhonePlaceholder() {
    var country = selectedCountry();
    if (inputs.phone && country) {
      inputs.phone.placeholder = country.example;
    }
  }

  function collect() {
    return {
      fullName: inputs.fullName.value,
      email: inputs.email.value,
      phone: inputs.phone.value,
      country: countrySelect ? countrySelect.value : 'IN',
      password: inputs.password.value
    };
  }

  function errorsFor(values) {
    return V.validateSignup(values).errors;
  }

  function errorFor(name, errors) {
    if (name === 'phone') {
      return errors.phone || errors.country || '';
    }
    return errors[name] || '';
  }

  function paintErrors(errors) {
    Object.keys(inputs).forEach(function (name) {
      F.setFieldError(inputs[name], errorFor(name, errors));
    });
  }

  function validateSingle(name) {
    var errors = errorsFor(collect());
    F.setFieldError(inputs[name], errorFor(name, errors));
  }

  function isShowingError(name) {
    return inputs[name].getAttribute('aria-invalid') === 'true';
  }

  function clearStatus() {
    if (statusElement && !statusElement.hidden) {
      F.setFormStatus(statusElement, '', 'info');
    }
  }

  function updateStrength() {
    if (!strengthElement || !inputs.password) return;

    var password = inputs.password.value;
    var strength = V.getPasswordStrength(password);

    strengthElement.setAttribute('data-score', String(strength.score));
    if (strengthLabel) {
      strengthLabel.textContent = password ? strength.label : 'Password strength';
    }

    Array.prototype.forEach.call(strengthChecks, function (item) {
      var key = item.getAttribute('data-check');
      var met =
        key === 'extra'
          ? strength.checks.long || strength.checks.mixedCase || strength.checks.symbol
          : strength.checks[key];

      item.setAttribute('data-met', met ? 'true' : 'false');
    });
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

      if (name === 'password') {
        updateStrength();
      }
    });
  });

  if (countrySelect) {
    countrySelect.addEventListener('change', function () {
      clearStatus();
      updatePhonePlaceholder();

      if (inputs.phone.value || isShowingError('phone')) {
        validateSingle('phone');
      }
    });
  }

  form.addEventListener('submit', async function (event) {
    event.preventDefault();

    if (submitting) return;

    var values = collect();
    var result = V.validateSignup(values);

    paintErrors(result.errors);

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
      var response = await fetch('/signup', {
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

      if ((response.status === 422 || response.status === 409) && data && data.errors && Object.keys(data.errors).length) {
        paintErrors(data.errors);
        F.setFormStatus(
          statusElement,
          data.message || 'Please check the highlighted fields and try again.',
          'error'
        );
        F.focusFirstInvalid(form);
      } else if (response.status === 409 && data) {
        F.setFormStatus(statusElement, data.message || 'Account already exists.', 'error');
      } else if (response.status === 201 && data && data.code === 'ACCOUNT_CREATED') {
        inputs.password.value = '';
        window.location.assign('/account');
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

  populateCountries();
  updateStrength();
  F.bindPasswordToggles(form);
})();
