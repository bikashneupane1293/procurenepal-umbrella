// Task 43 — the daily 3:30 AM (Nepal Time) run. Bikash (Dec 23): "auto check for latest tenders everyday
// at 3.30 am Nepal time and also retry every failed tenders … auto run and test Render, Supabase,
// Cloudflare, tenders everyday at 3.30 am". It rides on the same 10-minute tick as the e-GP auto-import
// (kept awake by the cron-job.org ping), claims one PlatformSetting key per Nepal date so it runs once a
// day even with two server instances, and does, in order:
//   1. e-GP: fetch the latest open tenders into every workspace that has the Tenders module (no documents);
//   2. Estimates: read the stated "estimated amount for the works" of up to 40 already-read documents
//      (single-envelope works first) and ADD it as a row to check — nothing is changed or removed;
//   3. Retry: every failed / unavailable bidding document of an open tender gets fresh attempts, and
//      the reader starts on them right away (tracked tenders first, polite gaps as always);
//   4. Health: Supabase database (answer time, size against the free 500 MB), Cloudflare R2 (write +
//      read one tiny file under health/ — NOT under egp-docs/, so the 90-day rule never touches it),
//      e-GP (public tender list answers), this Render server (uptime, memory, commit), the web app
//      (app.procurenepal.com answers).
// The result is kept as PlatformSetting `daily-check:<date>` and `daily-check:last` (Admin Panel card;
// public GET /health/daily gives only ok/not-ok per part, for the GitHub check).
// © Cuidado Technology Pvt. Ltd.
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { EgpService } from './egp.service';
import { EgpReaderService } from './egp-reader.service';
import { NPT_OFFSET_MINUTES, nptToday } from '../common/nepal-time';

export const DAILY_AT_MINUTES = 3 * 60 + 30; // 03:30 Nepal Time
const KEY = 'daily-check:';
const DB_FREE_MB = 500;

type Part = { ok: boolean; ms?: number; detail: string };
export type DailyResult = {
  date: string; startedAt: string; finishedAt?: string; ok?: boolean; trigger: 'schedule' | 'manual';
  tenders?: { workspaces: number; created: number; errors: number };
  estimates?: { checked: number; found: number; added: number };
  retry?: { reset: number };
  health?: Record<'database' | 'storage' | 'egp' | 'server' | 'web', Part>;
  error?: string;
};

const nptMinutes = (now = new Date()) => { const d = new Date(now.getTime() + NPT_OFFSET_MINUTES * 60000); return d.getUTCHours() * 60 + d.getUTCMinutes(); };

@Injectable()
export class EgpDailyService {
  private log = new Logger('DailyCheck');
  private running: Promise<DailyResult> | null = null;

  constructor(private prisma: PrismaService, private storage: StorageService, private egp: EgpService, private reader: EgpReaderService) {}

  /** Called by the 10-minute tick: runs once per Nepal date, on the first tick at or after 03:30. */
  async tick(now = new Date(), runTenders: () => Promise<{ tenants: number; created: number; errors: number }>) {
    if (process.env.DAILY_CHECK_DISABLED === 'true' || nptMinutes(now) < DAILY_AT_MINUTES) return null;
    const key = KEY + nptToday(now);
    if (await this.prisma.platformSetting.findUnique({ where: { key } })) return null;
    try { await this.prisma.platformSetting.create({ data: { key, value: { startedAt: new Date().toISOString() } as any } }); }
    catch { return null; } // another tick / instance claimed it
    return this.run('schedule', runTenders, key);
  }

  /** Super Admin → "Run the daily check now" (does not use up today's scheduled run). */
  runNow(runTenders: () => Promise<{ tenants: number; created: number; errors: number }>) {
    if (this.running) return { started: false, running: true };
    void this.run('manual', runTenders, KEY + 'manual:' + Date.now()).catch(() => null);
    return { started: true };
  }

  private async run(trigger: DailyResult['trigger'], runTenders: () => Promise<{ tenants: number; created: number; errors: number }>, key: string): Promise<DailyResult> {
    if (this.running) return this.running;
    const job = (async () => {
      const r: DailyResult = { date: nptToday(), startedAt: new Date().toISOString(), trigger };
      try {
        const t = await runTenders().catch((e) => { throw new Error('tender sync: ' + e?.message); });
        r.tenders = { workspaces: t.tenants, created: t.created, errors: t.errors };
      } catch (e: any) { r.error = e?.message; }
      try { r.estimates = await this.reader.backfillEstimates(Number(process.env.EGP_BACKFILL_PER_RUN) || 40); } catch (e: any) { r.error = [r.error, 'estimates: ' + e?.message].filter(Boolean).join('; '); }
      try { r.retry = { reset: await this.reader.resetFailed() }; this.reader.kick(); } catch (e: any) { r.error = [r.error, 'retry: ' + e?.message].filter(Boolean).join('; '); }
      r.health = await this.health();
      r.finishedAt = new Date().toISOString();
      r.ok = !r.error && Object.values(r.health).every((p) => p.ok) && (r.tenders?.errors ?? 0) === 0;
      const value = r as any;
      if (!key.includes('manual:')) await this.prisma.platformSetting.update({ where: { key }, data: { value } }).catch(() => null);
      await this.prisma.platformSetting.upsert({ where: { key: KEY + 'last' }, create: { key: KEY + 'last', value }, update: { value } });
      this.log.log(`daily check (${trigger}): ${r.ok ? 'all OK' : 'needs attention'} — ${r.tenders?.created ?? 0} new tender(s), ${r.retry?.reset ?? 0} retried, ${r.estimates?.found ?? 0} estimate(s) found`);
      return r;
    })();
    this.running = job;
    try { return await job; } finally { this.running = null; }
  }

  private async timed(fn: () => Promise<string>): Promise<Part> {
    const t0 = Date.now();
    try { const detail = await fn(); return { ok: true, ms: Date.now() - t0, detail }; }
    catch (e: any) { return { ok: false, ms: Date.now() - t0, detail: String(e?.message ?? e).slice(0, 200) }; }
  }

  async health(): Promise<NonNullable<DailyResult['health']>> {
    const database = await this.timed(async () => {
      const [{ mb }]: any = await this.prisma.$queryRawUnsafe(`select round(pg_database_size(current_database()) / 1048576.0) as mb`);
      const open = await this.prisma.tender.count({ where: { deadlineDate: { gt: new Date() } } });
      const used = Number(mb);
      if (used > DB_FREE_MB * 0.9) throw new Error(`database is ${used} MB of the free ${DB_FREE_MB} MB — clean up or upgrade soon`);
      return `${used} MB of ${DB_FREE_MB} MB used · ${open.toLocaleString('en-IN')} open tenders`;
    });
    const storage = await this.timed(async () => {
      if (!this.storage.enabled()) throw new Error('Cloudflare R2 keys are not set on the server');
      const key = 'health/daily-check.txt';
      await this.storage.put(key, Buffer.from(`ProcureNepal daily check ${new Date().toISOString()}\n`), 'text/plain');
      const h = await this.storage.head(key);
      if (!h) throw new Error('wrote a test file but could not read it back');
      return 'write + read OK (bucket answers)';
    });
    const egp = await this.timed(async () => {
      const l: any = await this.egp.list({ page: 1, pageSize: 5 });
      const total = Number(l?.matched ?? 0);
      if (!total) throw new Error('e-GP answered but listed no open tenders');
      return `${total.toLocaleString('en-IN')} open tenders listed (of ${Number(l?.totalOnEgp ?? 0).toLocaleString('en-IN')} published)`;
    });
    const server = await this.timed(async () => {
      const mb = Math.round(process.memoryUsage().rss / 1048576);
      const up = Math.round(process.uptime() / 3600);
      const commit = (process.env.RENDER_GIT_COMMIT ?? '').slice(0, 7);
      if (mb > 480) throw new Error(`memory ${mb} MB — close to the free 512 MB limit`);
      return `up ${up} h · memory ${mb} MB · Node ${process.version}${commit ? ' · commit ' + commit : ''}`;
    });
    const web = await this.timed(async () => {
      const url = process.env.WEB_URL || 'https://app.procurenepal.com/';
      const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
      const html = await r.text();
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      if (!/<app-root/i.test(html)) throw new Error('the page loaded but is not the ProcureNepal app');
      return `${url} answers`;
    });
    return { database, storage, egp, server, web };
  }

  /** Super Admin: today's and recent results. */
  async status(user: any) {
    if (user?.role !== 'SUPER_ADMIN') return { allowed: false };
    const last = ((await this.prisma.platformSetting.findUnique({ where: { key: KEY + 'last' } })) as any)?.value ?? null;
    const recent = (await this.prisma.platformSetting.findMany({ where: { key: { startsWith: KEY + '2' } }, orderBy: { key: 'desc' }, take: 7, select: { key: true, value: true } }))
      .map((s: any) => ({ date: s.key.slice(KEY.length), ok: s.value?.ok ?? null, finishedAt: s.value?.finishedAt ?? null, created: s.value?.tenders?.created ?? null, retried: s.value?.retry?.reset ?? null }));
    return { allowed: true, at: '03:30 Nepal Time daily', running: !!this.running, last, recent };
  }

  /** Public (no sign-in, nothing private): ok / not ok per part of the last run, for the GitHub check. */
  async publicSummary() {
    const v: any = ((await this.prisma.platformSetting.findUnique({ where: { key: KEY + 'last' } })) as any)?.value ?? null;
    if (!v) return { ran: false };
    const hours = v.finishedAt ? Math.round((Date.now() - +new Date(v.finishedAt)) / 3600000) : null;
    return { ran: true, date: v.date, finishedAt: v.finishedAt ?? null, hoursAgo: hours, ok: !!v.ok,
      parts: Object.fromEntries(Object.entries(v.health ?? {}).map(([k, p]: any) => [k, !!p?.ok])), tendersOk: (v.tenders?.errors ?? 1) === 0 };
  }
}
