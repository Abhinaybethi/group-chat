/*!
 * AuthValidation — shared validation for Cove (group-chat-app).
 *
 * This module is intentionally environment-agnostic:
 *  - Browser: exposes `window.AuthValidation`
 *  - Node:    `const AuthValidation = require('./public/js/validation')`
 *
 * Keeping one implementation means the browser and the Express server
 * enforce exactly the same rules. No passwords are ever stored or logged.
 */
(function (root, factory) {
  'use strict';

  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.AuthValidation = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var EMAIL_PATTERN =
    /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
  var NAME_PATTERN = /^[\p{L}\p{M}][\p{L}\p{M}\s'.-]*$/u;
  var MIN_PASSWORD_LENGTH = 8;
  var MAX_PASSWORD_LENGTH = 128;

  var COUNTRIES = [
    { iso2: 'AR', name: 'Argentina', dial: '54', lengths: [10], example: '11 2345 6789' },
    { iso2: 'AU', name: 'Australia', dial: '61', lengths: [9], example: '412 345 678' },
    { iso2: 'AT', name: 'Austria', dial: '43', lengths: [10], example: '664 123456' },
    { iso2: 'BH', name: 'Bahrain', dial: '973', lengths: [8], example: '3612 3456' },
    { iso2: 'BD', name: 'Bangladesh', dial: '880', lengths: [10], example: '1712 345678' },
    { iso2: 'BE', name: 'Belgium', dial: '32', lengths: [9], example: '470 12 34 56' },
    { iso2: 'BR', name: 'Brazil', dial: '55', lengths: [10, 11], example: '11 91234 5678' },
    { iso2: 'CA', name: 'Canada', dial: '1', lengths: [10], leading: [2, 3, 4, 5, 6, 7, 8, 9], example: '416 555 0134' },
    { iso2: 'CL', name: 'Chile', dial: '56', lengths: [9], example: '9 6123 4567' },
    { iso2: 'CN', name: 'China', dial: '86', lengths: [11], example: '138 0013 8000' },
    { iso2: 'CO', name: 'Colombia', dial: '57', lengths: [10], example: '300 123 4567' },
    { iso2: 'CZ', name: 'Czechia', dial: '420', lengths: [9], example: '601 123 456' },
    { iso2: 'DK', name: 'Denmark', dial: '45', lengths: [8], example: '20 12 34 56' },
    { iso2: 'EG', name: 'Egypt', dial: '20', lengths: [10], example: '100 123 4567' },
    { iso2: 'ET', name: 'Ethiopia', dial: '251', lengths: [9], example: '91 123 4567' },
    { iso2: 'FI', name: 'Finland', dial: '358', lengths: [9, 10], example: '40 123 4567' },
    { iso2: 'FR', name: 'France', dial: '33', lengths: [9], example: '6 12 34 56 78' },
    { iso2: 'DE', name: 'Germany', dial: '49', lengths: [10, 11], example: '1512 3456789' },
    { iso2: 'GH', name: 'Ghana', dial: '233', lengths: [9], example: '24 123 4567' },
    { iso2: 'GR', name: 'Greece', dial: '30', lengths: [10], example: '691 234 5678' },
    { iso2: 'IN', name: 'India', dial: '91', lengths: [10], leading: [6, 7, 8, 9], example: '98765 43210' },
    { iso2: 'ID', name: 'Indonesia', dial: '62', lengths: [9, 10, 11, 12], example: '812 3456 7890' },
    { iso2: 'IE', name: 'Ireland', dial: '353', lengths: [9], example: '85 123 4567' },
    { iso2: 'IL', name: 'Israel', dial: '972', lengths: [9], example: '54 123 4567' },
    { iso2: 'IT', name: 'Italy', dial: '39', lengths: [9, 10], example: '312 345 6789' },
    { iso2: 'JP', name: 'Japan', dial: '81', lengths: [10], example: '90 1234 5678' },
    { iso2: 'JO', name: 'Jordan', dial: '962', lengths: [9], example: '79 123 4567' },
    { iso2: 'KE', name: 'Kenya', dial: '254', lengths: [9], example: '712 345678' },
    { iso2: 'KW', name: 'Kuwait', dial: '965', lengths: [8], example: '500 12345' },
    { iso2: 'LB', name: 'Lebanon', dial: '961', lengths: [8], example: '71 234 567' },
    { iso2: 'MY', name: 'Malaysia', dial: '60', lengths: [9, 10], example: '12 345 6789' },
    { iso2: 'MU', name: 'Mauritius', dial: '230', lengths: [8], example: '5251 2345' },
    { iso2: 'MX', name: 'Mexico', dial: '52', lengths: [10], example: '55 1234 5678' },
    { iso2: 'MA', name: 'Morocco', dial: '212', lengths: [9], example: '6 12 34 56 78' },
    { iso2: 'NP', name: 'Nepal', dial: '977', lengths: [10], example: '984 1234567' },
    { iso2: 'NL', name: 'Netherlands', dial: '31', lengths: [9], example: '6 12345678' },
    { iso2: 'NZ', name: 'New Zealand', dial: '64', lengths: [9], example: '21 123 4567' },
    { iso2: 'NG', name: 'Nigeria', dial: '234', lengths: [10], example: '802 123 4567' },
    { iso2: 'NO', name: 'Norway', dial: '47', lengths: [8], example: '412 34 567' },
    { iso2: 'OM', name: 'Oman', dial: '968', lengths: [8], example: '9123 4567' },
    { iso2: 'PK', name: 'Pakistan', dial: '92', lengths: [10], example: '300 1234567' },
    { iso2: 'PE', name: 'Peru', dial: '51', lengths: [9], example: '912 345 678' },
    { iso2: 'PH', name: 'Philippines', dial: '63', lengths: [10], example: '917 123 4567' },
    { iso2: 'PL', name: 'Poland', dial: '48', lengths: [9], example: '512 345 678' },
    { iso2: 'PT', name: 'Portugal', dial: '351', lengths: [9], example: '912 345 678' },
    { iso2: 'QA', name: 'Qatar', dial: '974', lengths: [8], example: '3312 3456' },
    { iso2: 'RO', name: 'Romania', dial: '40', lengths: [9], example: '712 345 678' },
    { iso2: 'RU', name: 'Russia', dial: '7', lengths: [10], example: '912 345 67 89' },
    { iso2: 'SA', name: 'Saudi Arabia', dial: '966', lengths: [9], example: '50 123 4567' },
    { iso2: 'SG', name: 'Singapore', dial: '65', lengths: [8], example: '8123 4567' },
    { iso2: 'ZA', name: 'South Africa', dial: '27', lengths: [9], example: '71 123 4567' },
    { iso2: 'KR', name: 'South Korea', dial: '82', lengths: [9, 10], example: '10 1234 5678' },
    { iso2: 'ES', name: 'Spain', dial: '34', lengths: [9], example: '612 34 56 78' },
    { iso2: 'LK', name: 'Sri Lanka', dial: '94', lengths: [9], example: '71 234 5678' },
    { iso2: 'SE', name: 'Sweden', dial: '46', lengths: [9], example: '70 123 45 67' },
    { iso2: 'CH', name: 'Switzerland', dial: '41', lengths: [9], example: '78 123 45 67' },
    { iso2: 'TZ', name: 'Tanzania', dial: '255', lengths: [9], example: '71 234 5678' },
    { iso2: 'TH', name: 'Thailand', dial: '66', lengths: [9], example: '81 234 5678' },
    { iso2: 'TN', name: 'Tunisia', dial: '216', lengths: [8], example: '20 123 456' },
    { iso2: 'TR', name: 'Turkey', dial: '90', lengths: [10], example: '532 123 4567' },
    { iso2: 'UG', name: 'Uganda', dial: '256', lengths: [9], example: '77 123 4567' },
    { iso2: 'UA', name: 'Ukraine', dial: '380', lengths: [9], example: '50 123 4567' },
    { iso2: 'AE', name: 'United Arab Emirates', dial: '971', lengths: [9], example: '50 123 4567' },
    { iso2: 'GB', name: 'United Kingdom', dial: '44', lengths: [10], example: '7911 123456' },
    { iso2: 'US', name: 'United States', dial: '1', lengths: [10], leading: [2, 3, 4, 5, 6, 7, 8, 9], example: '416 555 0134' },
    { iso2: 'VN', name: 'Vietnam', dial: '84', lengths: [9, 10], example: '91 234 5678' }
  ].map(Object.freeze);

  var COUNTRY_BY_ISO = COUNTRIES.reduce(function (map, country) {
    map[country.iso2] = country;
    return map;
  }, Object.create(null));

  function asString(value) {
    return value === null || value === undefined ? '' : String(value);
  }

  function trim(value) {
    return asString(value).trim();
  }

  function pass(message) {
    return { valid: true, message: null };
  }

  function fail(message) {
    return { valid: false, message: message };
  }

  function findCountryByIso(iso2) {
    return COUNTRY_BY_ISO[trim(iso2).toUpperCase()] || null;
  }

  function findCountryByDialPrefix(internationalDigits) {
    var matches = COUNTRIES.filter(function (country) {
      return internationalDigits.indexOf(country.dial) === 0;
    }).sort(function (a, b) {
      return b.dial.length - a.dial.length;
    });

    return matches.length > 0 ? matches[0] : null;
  }

  function digitsOnly(value) {
    return asString(value).replace(/\D/g, '');
  }

  function validateFullName(value) {
    var name = trim(value).replace(/\s+/g, ' ');

    if (!name) {
      return fail('Enter your full name.');
    }
    if (name.length < 2) {
      return fail('Your name must be at least 2 characters.');
    }
    if (name.length > 60) {
      return fail('Your name must be 60 characters or fewer.');
    }
    if (!NAME_PATTERN.test(name)) {
      return fail('Use letters, spaces, apostrophes or hyphens only.');
    }

    var letterCount = (name.match(/\p{L}/gu) || []).length;
    if (letterCount < 2) {
      return fail('Enter your full name.');
    }

    return pass();
  }

  function normalizeFullName(value) {
    return trim(value).replace(/\s+/g, ' ');
  }

  function validateEmail(value) {
    var email = trim(value);

    if (!email) {
      return fail('Enter your email address.');
    }
    if (email.length > 254) {
      return fail('That email address is too long.');
    }
    if (/\s/.test(email)) {
      return fail('Email addresses cannot contain spaces.');
    }

    var parts = email.split('@');
    if (parts.length !== 2) {
      return fail('Enter a valid email address, like name@example.com.');
    }

    var local = parts[0];
    var domain = parts[1];

    if (
      !local ||
      !domain ||
      local.length > 64 ||
      local.indexOf('..') !== -1 ||
      domain.indexOf('..') !== -1 ||
      !EMAIL_PATTERN.test(email) ||
      !/\.[A-Za-z]{2,}$/.test(domain)
    ) {
      return fail('Enter a valid email address, like name@example.com.');
    }

    return pass();
  }

  function normalizeEmail(value) {
    return trim(value).toLowerCase();
  }

  function passwordChecks(value) {
    var password = asString(value);

    return {
      length: password.length >= MIN_PASSWORD_LENGTH,
      letter: /[A-Za-z]/.test(password),
      number: /\d/.test(password),
      long: password.length >= 12,
      mixedCase: /[a-z]/.test(password) && /[A-Z]/.test(password),
      symbol: /[^A-Za-z0-9\s]/.test(password)
    };
  }

  function validatePassword(value) {
    var password = asString(value);

    if (!password) {
      return fail('Enter your password.');
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      return fail('Password must be at least 8 characters.');
    }
    if (password.length > MAX_PASSWORD_LENGTH) {
      return fail('Password must be 128 characters or fewer.');
    }
    if (/\s/.test(password)) {
      return fail('Password cannot contain spaces.');
    }
    if (!/[A-Za-z]/.test(password)) {
      return fail('Password must include at least one letter.');
    }
    if (!/\d/.test(password)) {
      return fail('Password must include at least one number.');
    }

    return pass();
  }

  function getPasswordStrength(value) {
    var password = asString(value);
    var checks = passwordChecks(password);

    if (!password) {
      return { score: 0, label: '', percent: 0, checks: checks };
    }

    var score = 0;
    if (checks.length) score += 1;
    if (checks.letter) score += 1;
    if (checks.number) score += 1;
    if (checks.long || checks.mixedCase || checks.symbol) score += 1;

    var labels = ['Too weak', 'Weak', 'Fair', 'Good', 'Strong'];

    return {
      score: score,
      label: labels[score],
      percent: score * 25,
      checks: checks
    };
  }

  function parsePhone(value, countryIso) {
    var raw = trim(value);
    var fallbackCountry = findCountryByIso(countryIso) || findCountryByIso('IN');

    if (!raw) {
      return { valid: false, message: 'Enter your phone number.', country: fallbackCountry };
    }
    if (!/^[+()\d\s.\-/]+$/.test(raw)) {
      return {
        valid: false,
        message: 'Use digits only, with an optional + country code.',
        country: fallbackCountry
      };
    }

    var digits = digitsOnly(raw);
    if (digits.length < 6) {
      return { valid: false, message: 'Enter a valid phone number.', country: fallbackCountry };
    }

    var country = fallbackCountry;
    var national;
    var usesInternationalPrefix = raw.charAt(0) === '+' || raw.indexOf('00') === 0;

    if (usesInternationalPrefix) {
      var internationalDigits = raw.charAt(0) === '+' ? digits : digits.slice(2);
      var detected = findCountryByDialPrefix(internationalDigits);

      if (!detected) {
        return {
          valid: false,
          message: 'That country code is not supported yet. Pick a country from the list.',
          country: fallbackCountry
        };
      }

      country = detected;
      national = internationalDigits.slice(country.dial.length);
    } else {
      national = digits;
      var longestLength = Math.max.apply(Math, country.lengths);

      // Accept a pasted international number even without the leading "+".
      if (
        national.length > longestLength &&
        national.indexOf(country.dial) === 0 &&
        country.lengths.indexOf(national.slice(country.dial.length).length) !== -1
      ) {
        national = national.slice(country.dial.length);
      }
    }

    // Strip a single national trunk prefix (e.g. UK 07911… -> 7911…).
    if (national.charAt(0) === '0' && country.lengths.indexOf(national.length - 1) !== -1) {
      national = national.slice(1);
    }

    if (country.lengths.indexOf(national.length) === -1) {
      var expected = country.lengths.join(' or ');
      return {
        valid: false,
        message:
          'Enter a ' +
          expected +
          '-digit number for ' +
          country.name +
          ' (without the leading 0).',
        country: country
      };
    }

    if (country.leading && country.leading.indexOf(Number(national.charAt(0))) === -1) {
      var hint =
        country.iso2 === 'IN'
          ? 'Indian mobile numbers start with 6, 7, 8 or 9.'
          : 'Enter a valid ' + country.name + ' phone number.';
      return { valid: false, message: hint, country: country };
    }

    return {
      valid: true,
      message: null,
      country: country,
      iso2: country.iso2,
      dial: country.dial,
      national: national,
      e164: '+' + country.dial + national
    };
  }

  function validateSignup(input) {
    var data = input || {};
    var fullName = validateFullName(data.fullName);
    var email = validateEmail(data.email);
    var phone = parsePhone(data.phone, data.country);
    var password = validatePassword(data.password);
    var country = findCountryByIso(data.country);
    var errors = {};

    if (!fullName.valid) errors.fullName = fullName.message;
    if (!email.valid) errors.email = email.message;
    if (!phone.valid) errors.phone = phone.message;
    if (!password.valid) errors.password = password.message;
    if (!country) errors.country = 'Choose a country for your phone number.';

    return {
      valid: Object.keys(errors).length === 0,
      errors: errors,
      values: {
        fullName: normalizeFullName(data.fullName),
        email: normalizeEmail(data.email),
        phone: phone.valid ? phone.e164 : '',
        country: country ? country.iso2 : ''
      },
      phone: phone.valid ? phone : null,
      passwordStrength: getPasswordStrength(data.password)
    };
  }

  function validateLoginIdentifier(value) {
    var identifier = trim(value);

    if (!identifier) {
      return { valid: false, type: null, message: 'Enter your email or phone number.' };
    }

    if (identifier.indexOf('@') !== -1) {
      var email = validateEmail(identifier);
      return {
        valid: email.valid,
        type: 'email',
        message: email.valid ? null : 'Enter a valid email address, like name@example.com.',
        normalized: email.valid ? normalizeEmail(identifier) : ''
      };
    }

    var phone = parsePhone(identifier, 'IN');
    if (!phone.valid) {
      return {
        valid: false,
        type: 'phone',
        message:
          'Enter a valid phone number with its country code, like +91 98765 43210.',
        normalized: ''
      };
    }

    return {
      valid: true,
      type: 'phone',
      message: null,
      normalized: phone.e164,
      phone: phone
    };
  }

  function validateLogin(input) {
    var data = input || {};
    var identifier = validateLoginIdentifier(data.identifier);
    var password = asString(data.password);
    var errors = {};

    if (!identifier.valid) {
      errors.identifier = identifier.message;
    }

    if (!password) {
      errors.password = 'Enter your password.';
    } else if (password.length < MIN_PASSWORD_LENGTH) {
      errors.password = 'Password must be at least 8 characters.';
    } else if (password.length > MAX_PASSWORD_LENGTH) {
      errors.password = 'Password must be 128 characters or fewer.';
    }

    return {
      valid: Object.keys(errors).length === 0,
      errors: errors,
      values: {
        identifier: identifier.normalized || '',
        identifierType: identifier.type || ''
      }
    };
  }

  return Object.freeze({
    countries: COUNTRIES,
    findCountryByIso: findCountryByIso,
    findCountryByDialPrefix: findCountryByDialPrefix,
    validateFullName: validateFullName,
    normalizeFullName: normalizeFullName,
    validateEmail: validateEmail,
    normalizeEmail: normalizeEmail,
    validatePassword: validatePassword,
    getPasswordStrength: getPasswordStrength,
    parsePhone: parsePhone,
    validateSignup: validateSignup,
    validateLoginIdentifier: validateLoginIdentifier,
    validateLogin: validateLogin,
    MIN_PASSWORD_LENGTH: MIN_PASSWORD_LENGTH,
    MAX_PASSWORD_LENGTH: MAX_PASSWORD_LENGTH
  });
});
