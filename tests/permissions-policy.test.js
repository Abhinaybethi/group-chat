'use strict';
/**
 * Phase 25H — Permissions-Policy regression tests.
 * 
 * Verifies that the Permissions-Policy HTTP header is configured correctly:
 * - Authenticated chat page gets microphone=(self) for same-origin access
 * - All other pages retain microphone=() to disable microphone access
 * - Camera and geolocation restrictions are preserved on all routes
 */

const securityHeaders = require('../src/middleware/security');

describe('Permissions-Policy configuration', () => {
  test('securityHeaders sets microphone=(self) for /chat path', () => {
    const req = { path: '/chat' };
    const resCalls = [];
    const res = {
      setHeader: function (name, value) { resCalls.push({ name, value }); }
    };
    const next = () => {};
    securityHeaders(req, res, next);
    const ppCall = resCalls.find(c => c.name === 'Permissions-Policy');
    expect(ppCall).toBeTruthy();
    expect(ppCall.value).toContain('microphone=(self)');
    expect(ppCall.value).toContain('camera=()');
    expect(ppCall.value).toContain('geolocation=()');
  });

  test('securityHeaders sets microphone=() for non-chat paths', () => {
    const req = { path: '/signup' };
    const resCalls = [];
    const res = {
      setHeader: function (name, value) { resCalls.push({ name, value }); }
    };
    const next = () => {};
    securityHeaders(req, res, next);
    const ppCall = resCalls.find(c => c.name === 'Permissions-Policy');
    expect(ppCall).toBeTruthy();
    expect(ppCall.value).toContain('microphone=()');
    expect(ppCall.value).toContain('camera=()');
    expect(ppCall.value).toContain('geolocation=()');
  });

  test('securityHeaders sets microphone=() for root path', () => {
    const req = { path: '/' };
    const resCalls = [];
    const res = {
      setHeader: function (name, value) { resCalls.push({ name, value }); }
    };
    const next = () => {};
    securityHeaders(req, res, next);
    const ppCall = resCalls.find(c => c.name === 'Permissions-Policy');
    expect(ppCall).toBeTruthy();
    expect(ppCall.value).toContain('microphone=()');
    expect(ppCall.value).toContain('camera=()');
    expect(ppCall.value).toContain('geolocation=()');
  });

  test('securityHeaders sets microphone=() for login path', () => {
    const req = { path: '/login' };
    const resCalls = [];
    const res = {
      setHeader: function (name, value) { resCalls.push({ name, value }); }
    };
    const next = () => {};
    securityHeaders(req, res, next);
    const ppCall = resCalls.find(c => c.name === 'Permissions-Policy');
    expect(ppCall).toBeTruthy();
    expect(ppCall.value).toContain('microphone=()');
    expect(ppCall.value).toContain('camera=()');
    expect(ppCall.value).toContain('geolocation=()');
  });

  test('securityHeaders sets microphone=() for account path', () => {
    const req = { path: '/account' };
    const resCalls = [];
    const res = {
      setHeader: function (name, value) { resCalls.push({ name, value }); }
    };
    const next = () => {};
    securityHeaders(req, res, next);
    const ppCall = resCalls.find(c => c.name === 'Permissions-Policy');
    expect(ppCall).toBeTruthy();
    expect(ppCall.value).toContain('microphone=()');
    expect(ppCall.value).toContain('camera=()');
    expect(ppCall.value).toContain('geolocation=()');
  });

  test('securityHeaders sets microphone=() for settings path', () => {
    const req = { path: '/settings' };
    const resCalls = [];
    const res = {
      setHeader: function (name, value) { resCalls.push({ name, value }); }
    };
    const next = () => {};
    securityHeaders(req, res, next);
    const ppCall = resCalls.find(c => c.name === 'Permissions-Policy');
    expect(ppCall).toBeTruthy();
    expect(ppCall.value).toContain('microphone=()');
    expect(ppCall.value).toContain('camera=()');
    expect(ppCall.value).toContain('geolocation=()');
  });
});