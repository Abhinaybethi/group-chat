const path = require('path');
describe('S3 storage config (Phase 20C)', () => {
  const svcPath = path.join(__dirname, '..', 'src', 'services', 's3.service.js');
  const saved = { ...process.env };

  afterEach(() => {
    process.env = { ...saved };
    jest.resetModules();
  });

  test('uses S3 with bucket and no static credentials (IAM role / default chain)', () => {
    process.env.AWS_S3_BUCKET = 'test-bucket';
    process.env.AWS_REGION = 'ap-southeast-2';
    delete process.env.AWS_ACCESS_KEY_ID;
    delete process.env.AWS_SECRET_ACCESS_KEY;
    delete process.env.MEDIA_STORAGE_MODE;
    process.env.NODE_ENV = 'production';
    let svc;
    jest.isolateModules(() => { svc = require(svcPath); });
    expect(svc.isS3Enabled).toBe(true);
    expect(svc.storageMode).toBe('s3');
  });

  test('refuses implicit local fallback in production', () => {
    delete process.env.AWS_S3_BUCKET;
    delete process.env.AWS_ACCESS_KEY_ID;
    delete process.env.AWS_SECRET_ACCESS_KEY;
    delete process.env.MEDIA_STORAGE_MODE;
    process.env.NODE_ENV = 'production';
    expect(() => {
      jest.isolateModules(() => { require(svcPath); });
    }).toThrow(/Refusing implicit local media storage/);
  });

  test('allows explicit local mode in production', () => {
    delete process.env.AWS_S3_BUCKET;
    process.env.MEDIA_STORAGE_MODE = 'local';
    process.env.NODE_ENV = 'production';
    let svc;
    jest.isolateModules(() => { svc = require(svcPath); });
    expect(svc.isS3Enabled).toBe(false);
    expect(svc.storageMode).toBe('local');
  });
});
