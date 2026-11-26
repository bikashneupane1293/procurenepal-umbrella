import { encodeKeyPath, presignUrl, uriEncode } from './sigv4';

describe('SigV4 presigned URL', () => {
  // Example from the AWS S3 docs ("Authenticating Requests: Using Query Parameters").
  it('matches the AWS documentation example', () => {
    const url = presignUrl({
      method: 'GET', host: 'examplebucket.s3.amazonaws.com', path: '/test.txt', region: 'us-east-1',
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      expiresSeconds: 86400, date: new Date('2013-05-24T00:00:00Z'),
    });
    expect(url).toContain('X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request');
    expect(url).toMatch(/X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404$/);
  });

  it('encodes keys like S3 does and keeps "/"', () => {
    expect(encodeKeyPath('t/a b/(1)*.pdf')).toBe('t/a%20b/%281%29%2A.pdf');
    expect(uriEncode("it's")).toBe('it%27s');
  });

  it('signs extra query params (download name) and clamps the expiry', () => {
    const base = { method: 'GET' as const, host: 'h', path: '/b/k.pdf', region: 'auto', accessKeyId: 'A', secretAccessKey: 'S', date: new Date('2026-11-21T00:00:00Z') };
    const a = presignUrl({ ...base, expiresSeconds: 600, query: { 'response-content-disposition': 'attachment; filename="x.pdf"' } });
    const b = presignUrl({ ...base, expiresSeconds: 600, query: { 'response-content-disposition': 'attachment; filename="y.pdf"' } });
    expect(a).toContain('response-content-disposition=attachment%3B%20filename%3D%22x.pdf%22');
    expect(a.split('X-Amz-Signature=')[1]).not.toBe(b.split('X-Amz-Signature=')[1]);
    expect(presignUrl({ ...base, expiresSeconds: 10 ** 9 })).toContain('X-Amz-Expires=604800');
  });
});
