'use strict';

const {
  validateSignup,
  validateLogin,
  validateLoginIdentifier,
  validateEmail,
  validateFullName,
  validatePassword,
  parsePhone,
  getPasswordStrength
} = require('../public/js/validation');

const validSignup = {
  fullName: 'Aarav Sharma',
  email: 'aarav.sharma@example.com',
  phone: '+91 98765 43210',
  country: 'IN',
  password: 'CoveChat2026'
};

describe('signup validation', () => {
  test('1. accepts complete and valid signup information', () => {
    const result = validateSignup(validSignup);

    expect(result.valid).toBe(true);
    expect(result.errors).toEqual({});
    expect(result.values.fullName).toBe('Aarav Sharma');
    expect(result.values.email).toBe('aarav.sharma@example.com');
    expect(result.values.phone).toBe('+919876543210');
    expect(result.values.country).toBe('IN');
    expect(result.values).not.toHaveProperty('password');
    expect(result.passwordStrength.score).toBeGreaterThanOrEqual(3);
  });

  test('2. rejects missing required signup fields with field-level messages', () => {
    const empty = validateSignup({});
    expect(empty.valid).toBe(false);
    expect(empty.errors).toEqual(
      expect.objectContaining({
        fullName: expect.any(String),
        email: expect.any(String),
        phone: expect.any(String),
        password: expect.any(String),
        country: expect.any(String)
      })
    );

    const missingEach = [
      ['fullName', { ...validSignup, fullName: '   ' }],
      ['email', { ...validSignup, email: '' }],
      ['phone', { ...validSignup, phone: '' }],
      ['password', { ...validSignup, password: '' }]
    ];

    missingEach.forEach(([field, input]) => {
      const result = validateSignup(input);
      expect(result.valid).toBe(false);
      expect(result.errors[field]).toBeTruthy();
    });
  });

  test('3. rejects invalid email addresses, phone numbers and names', () => {
    const invalidEmails = [
      'plainaddress',
      'missing@tld',
      'two@@example.com',
      'space in@example.com',
      'dotdot..name@example.com',
      '@example.com',
      'name@example..com',
      'name@example.c'
    ];

    invalidEmails.forEach((email) => {
      expect(validateEmail(email).valid).toBe(false);
    });

    const invalidPhones = [
      ['12345', 'IN'],
      ['98765 4321', 'IN'],
      ['12345 67890', 'IN'],
      ['+91 12345 67890', 'IN'],
      ['abcdefghij', 'IN'],
      ['+999 123456789', 'US'],
      ['+44 7911', 'GB']
    ];

    invalidPhones.forEach(([phone, country]) => {
      expect(parsePhone(phone, country).valid).toBe(false);
    });

    const badNames = ['A', '12345', 'Aarav 9', '!', '@Aarav'];
    badNames.forEach((fullName) => {
      expect(validateFullName(fullName).valid).toBe(false);
    });
  });

  test('4. rejects weak passwords and reports their strength', () => {
    const weakPasswords = [
      'short1',
      'abcdefgh',
      '12345678',
      'has space1',
      'A1'
    ];

    weakPasswords.forEach((password) => {
      const result = validatePassword(password);
      expect(result.valid).toBe(false);
      expect(result.message).toBeTruthy();
    });

    expect(validatePassword('CoveChat2026').valid).toBe(true);
    expect(getPasswordStrength('abc').score).toBeLessThanOrEqual(1);
    expect(getPasswordStrength('CoveChat2026').score).toBeGreaterThanOrEqual(3);
  });

  test('phone validation supports Indian and international numbers', () => {
    expect(parsePhone('98765 43210', 'IN').e164).toBe('+919876543210');
    expect(parsePhone('+91 98765 43210', 'US').e164).toBe('+919876543210');
    expect(parsePhone('+1 416 555 0134', 'IN').valid).toBe(true);
    expect(parsePhone('+44 7911 123456', 'IN').valid).toBe(true);
    expect(parsePhone('07911 123456', 'GB').e164).toBe('+447911123456');
    expect(parsePhone('00 91 98765 43210', 'IN').e164).toBe('+919876543210');
    expect(parsePhone('+91 98765 4321', 'IN').valid).toBe(false);
  });
});

describe('login identifier validation', () => {
  test('5. accepts a valid email or phone and rejects invalid identifiers', () => {
    const validEmails = [
      ['aarav@example.com', 'email'],
      ['AARAV@EXAMPLE.COM', 'email'],
      ['aarav+chat@example.co.in', 'email']
    ];

    validEmails.forEach(([identifier, type]) => {
      const result = validateLoginIdentifier(identifier);
      expect(result.valid).toBe(true);
      expect(result.type).toBe(type);
    });

    const validPhones = [
      '+91 98765 43210',
      '98765 43210',
      '+1 416 555 0134',
      '+44 7911 123456'
    ];

    validPhones.forEach((identifier) => {
      const result = validateLoginIdentifier(identifier);
      expect(result.valid).toBe(true);
      expect(result.type).toBe('phone');
    });

    const invalidIdentifiers = [
      '',
      'plainaddress',
      'aarav@',
      'aarav@example',
      '+91 12345 67890',
      '12345',
      'not a phone 123'
    ];

    invalidIdentifiers.forEach((identifier) => {
      expect(validateLoginIdentifier(identifier).valid).toBe(false);
    });
  });

  test('accepts a valid login payload and rejects incomplete credentials', () => {
    const valid = validateLogin({
      identifier: 'aarav@example.com',
      password: 'CoveChat2026'
    });

    expect(valid.valid).toBe(true);
    expect(valid.values.identifierType).toBe('email');
    expect(valid.values).not.toHaveProperty('password');

    expect(
      validateLogin({ identifier: '', password: 'CoveChat2026' }).valid
    ).toBe(false);
    expect(
      validateLogin({ identifier: 'aarav@example.com', password: '' }).valid
    ).toBe(false);
    expect(
      validateLogin({ identifier: 'aarav@example.com', password: 'short' }).valid
    ).toBe(false);
  });
});
