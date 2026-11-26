// AWS Signature Version 4 query-string presigning (Task 18). Cloudflare R2 speaks the S3 API, so a
// presigned URL lets the browser upload / read one file directly, for a few minutes, without our
// keys ever leaving the server — and without the heavy AWS SDK. Pure function, tested against the
// example in the AWS S3 documentation. © Cuidado Technology Pvt. Ltd.
import { createHash, createHmac } from 'crypto';

export interface PresignInput {
  method: 'GET' | 'PUT' | 'HEAD' | 'DELETE';
  host: string;           // e.g. "<account>.r2.cloudflarestorage.com"
  path: string;           // already-encoded path, e.g. "/bucket/t/abc/file.pdf"
  region: string;         // "auto" for R2
  accessKeyId: string;
  secretAccessKey: string;
  expiresSeconds: number; // 1 … 604800
  date?: Date;            // for tests
  query?: Record<string, string>; // extra signed query params (e.g. response-content-disposition)
  scheme?: 'https' | 'http';      // http only for the local test server
}

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
const hmac = (key: Buffer | string, s: string) => createHmac('sha256', key).update(s, 'utf8').digest();

/** RFC 3986 encoding as S3 expects (encodeURIComponent leaves !'()* alone). */
export const uriEncode = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

/** Encode an object key for the URL path, keeping "/" separators. */
export const encodeKeyPath = (key: string) => key.split('/').map(uriEncode).join('/');

export function amzDate(d: Date) {
  const iso = d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  return { stamp: iso, day: iso.slice(0, 8) }; // 20130524T000000Z, 20130524
}

export function presignUrl(p: PresignInput): string {
  const { stamp, day } = amzDate(p.date ?? new Date());
  const scope = `${day}/${p.region}/s3/aws4_request`;
  const q: Record<string, string> = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${p.accessKeyId}/${scope}`,
    'X-Amz-Date': stamp,
    'X-Amz-Expires': String(Math.max(1, Math.min(604800, Math.floor(p.expiresSeconds)))),
    'X-Amz-SignedHeaders': 'host',
    ...(p.query ?? {}),
  };
  const canonicalQuery = Object.keys(q).sort().map((k) => `${uriEncode(k)}=${uriEncode(q[k])}`).join('&');
  const canonicalRequest = [p.method, p.path, canonicalQuery, `host:${p.host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', stamp, scope, sha256(canonicalRequest)].join('\n');
  const kDate = hmac('AWS4' + p.secretAccessKey, day);
  const kSigning = hmac(hmac(hmac(kDate, p.region), 's3'), 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(toSign, 'utf8').digest('hex');
  return `${p.scheme ?? 'https'}://${p.host}${p.path}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}
