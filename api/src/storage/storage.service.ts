// File storage for tender documents (Task 18) — Cloudflare R2, private bucket.
// The API never streams big uploads through Render: it hands the browser a presigned PUT/GET URL
// valid for a few minutes. Objects are never deleted from code (live customer files are retained).
// Set on Render: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET.
// Until they are set, enabled() is false and the app says so instead of failing.
// © Cuidado Technology Pvt. Ltd.
import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { encodeKeyPath, presignUrl } from './sigv4';

export const UPLOAD_URL_SECONDS = 15 * 60;
export const READ_URL_SECONDS = 10 * 60;

@Injectable()
export class StorageService {
  private log = new Logger('Storage');

  private cfg() {
    const e = process.env;
    // R2_ENDPOINT is only for tests (a local fake S3 server), e.g. "http://127.0.0.1:9000"
    const endpoint = e.R2_ENDPOINT?.trim();
    const host = endpoint ? endpoint.replace(/^https?:\/\//, '').replace(/\/+$/, '') : e.R2_ACCOUNT_ID ? `${e.R2_ACCOUNT_ID.trim()}.r2.cloudflarestorage.com` : '';
    return {
      host,
      scheme: (endpoint?.startsWith('http://') ? 'http' : 'https') as 'http' | 'https',
      bucket: (e.R2_BUCKET ?? '').trim(),
      accessKeyId: (e.R2_ACCESS_KEY_ID ?? '').trim(),
      secretAccessKey: (e.R2_SECRET_ACCESS_KEY ?? '').trim(),
    };
  }

  enabled(): boolean {
    const c = this.cfg();
    return !!(c.host && c.bucket && c.accessKeyId && c.secretAccessKey);
  }

  private need() {
    if (!this.enabled()) throw new ServiceUnavailableException('Document storage is not set up yet (Cloudflare R2 keys are missing on the server). Ask the workspace owner or support.');
    return this.cfg();
  }

  /** A short-lived URL for one object. `download` adds Content-Disposition so the browser saves it. */
  signedUrl(method: 'GET' | 'PUT' | 'HEAD', key: string, seconds: number, opts: { downloadAs?: string; inlineAs?: string } = {}) {
    const c = this.need();
    const query: Record<string, string> = {};
    const name = (opts.downloadAs ?? opts.inlineAs)?.replace(/["\\\r\n]/g, '').slice(0, 150);
    if (name) query['response-content-disposition'] = `${opts.downloadAs ? 'attachment' : 'inline'}; filename="${name}"`;
    if (method === 'GET') query['response-content-type'] = 'application/pdf';
    return presignUrl({
      method, host: c.host, scheme: c.scheme, path: `/${encodeURIComponent(c.bucket)}/${encodeKeyPath(key)}`,
      region: 'auto', accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, expiresSeconds: seconds, query,
    });
  }

  /** Size of a stored object, or null if it is not there. */
  async head(key: string): Promise<{ size: number } | null> {
    const r = await fetch(this.signedUrl('HEAD', key, 60), { method: 'HEAD' });
    if (r.status === 404) return null;
    if (!r.ok) throw new ServiceUnavailableException(`File storage did not answer (HTTP ${r.status}).`);
    return { size: Number(r.headers.get('content-length') ?? 0) };
  }

  /** Server-side upload (used by the e-GP import, where the server already holds the bytes). */
  async put(key: string, body: Buffer, contentType = 'application/pdf'): Promise<void> {
    const r = await fetch(this.signedUrl('PUT', key, 300), { method: 'PUT', body: new Uint8Array(body), headers: { 'content-type': contentType } });
    if (!r.ok) {
      this.log.warn(`put ${key} → HTTP ${r.status}`);
      throw new ServiceUnavailableException(`Could not save the file to storage (HTTP ${r.status}).`);
    }
  }
}
