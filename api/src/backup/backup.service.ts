// Task 1/8 (Nov 27 follow-up): nightly/on-demand database backup → Google Drive.
// No new npm dependency: the Google Drive upload is done by hand (a service-account JWT signed
// with Node's own `crypto`, then a plain multipart POST to the Drive v3 upload endpoint), and the
// DB dump reads every table generically via `pg_tables`, so no Prisma model list needs maintaining
// as the schema grows. Triggered by an external cron-job.org ping (see BackupController), or by a
// Super Admin from inside the app (see demo.ts's `admin/backup/run`).
// © Cuidado Technology Pvt. Ltd.
import { Injectable, Logger } from '@nestjs/common';
import * as zlib from 'zlib';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class BackupService {
  private log = new Logger('Backup');

  constructor(private prisma: PrismaService) {}

  async run(): Promise<{ ok: true; tables: number; rows: number; jsonBytes: number; gzipBytes: number; driveFileId: string; fileName: string }> {
    const dump = await this.dumpDatabase();
    const json = JSON.stringify(dump.data);
    const gz = zlib.gzipSync(Buffer.from(json, 'utf8'));
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-'); // e.g. 2026-11-27-14-05-00
    const fileName = `procurenepal-backup-${stamp}.json.gz`;
    const driveFileId = await this.uploadToDrive(fileName, gz);
    this.log.log(`backup OK: ${dump.tables} tables, ${dump.rows} rows, ${gz.length}B gzipped -> Drive file ${driveFileId}`);
    return { ok: true, tables: dump.tables, rows: dump.rows, jsonBytes: json.length, gzipBytes: gz.length, driveFileId, fileName };
  }

  /** Reads every ordinary table in the public schema generically — nothing to update here when
   *  new tables/columns are added later. Read-only: a single SELECT * per table. */
  private async dumpDatabase(): Promise<{ data: Record<string, any[]>; tables: number; rows: number }> {
    const tableRows: { tablename: string }[] = await this.prisma.$queryRawUnsafe(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename NOT LIKE '\\_prisma%' ORDER BY tablename`,
    );
    const data: Record<string, any[]> = {};
    let rows = 0;
    for (const { tablename } of tableRows) {
      const quoted = `"${tablename.replace(/"/g, '""')}"`;
      const r: any[] = await this.prisma.$queryRawUnsafe(`SELECT * FROM ${quoted}`);
      data[tablename] = r;
      rows += r.length;
    }
    return { data, tables: tableRows.length, rows };
  }

  // --- Google Drive upload, hand-rolled (no googleapis package) ---

  private async uploadToDrive(fileName: string, bytes: Buffer): Promise<string> {
    const token = await this.getAccessToken();
    const folderId = process.env.BACKUP_DRIVE_FOLDER_ID;
    const metadata: any = { name: fileName };
    if (folderId) metadata.parents = [folderId];
    const boundary = `procurenepal-${crypto.randomBytes(8).toString('hex')}`;
    const pre = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: application/gzip\r\n\r\n`;
    const post = `\r\n--${boundary}--`;
    const body = Buffer.concat([Buffer.from(pre, 'utf8'), bytes, Buffer.from(post, 'utf8')]);
    const res = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    });
    if (!res.ok) throw new Error(`Google Drive upload failed: ${res.status} ${await res.text()}`);
    const json: any = await res.json();
    return json.id;
  }

  /** Task 26 — root cause of the real 500 found: a bare service account has NO Drive storage
   *  quota of its own (Google's error: "Service Accounts do not have storage quota. Leverage
   *  shared drives, or use OAuth delegation instead.") — sharing a folder as Editor only lets it
   *  read/write files there, it still has nowhere to charge the bytes against unless the folder
   *  lives on a Shared Drive (Google Workspace only). Fixed by uploading as a real Google account
   *  via OAuth (consumes that account's own ordinary Drive quota) instead, when it's configured
   *  (GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET / GOOGLE_OAUTH_REFRESH_TOKEN — see the
   *  session reply for how Bikash gets a refresh token once via Google's OAuth Playground, a
   *  standard technique, no new npm dependency). Falls back to the original service-account JWT
   *  path if those three aren't set (works out of the box only when the shared folder is on a
   *  Shared Drive). */
  private async getAccessToken(): Promise<string> {
    const { GOOGLE_OAUTH_CLIENT_ID: id, GOOGLE_OAUTH_CLIENT_SECRET: secret, GOOGLE_OAUTH_REFRESH_TOKEN: refresh } = process.env;
    if (id && secret && refresh) {
      const res = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh, client_id: id, client_secret: secret }),
      });
      if (!res.ok) throw new Error(`Google OAuth token refresh failed: ${res.status} ${await res.text()}`);
      const json: any = await res.json();
      return json.access_token;
    }
    const b64 = process.env.GOOGLE_SERVICE_ACCOUNT_B64;
    if (!b64) throw new Error('Neither GOOGLE_OAUTH_REFRESH_TOKEN nor GOOGLE_SERVICE_ACCOUNT_B64 is set');
    const sa = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
    const now = Math.floor(Date.now() / 1000);
    const header = { alg: 'RS256', typ: 'JWT' };
    const claims = {
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/drive.file',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    };
    const b64url = (o: any) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const unsigned = `${b64url(header)}.${b64url(claims)}`;
    const signature = crypto.createSign('RSA-SHA256').update(unsigned).sign(sa.private_key).toString('base64url');
    const jwt = `${unsigned}.${signature}`;
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }),
    });
    if (!res.ok) throw new Error(`Google token exchange failed: ${res.status} ${await res.text()}`);
    const json: any = await res.json();
    return json.access_token;
  }
}
