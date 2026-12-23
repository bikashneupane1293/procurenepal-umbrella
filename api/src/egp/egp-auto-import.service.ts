// Scheduled e-GP auto-import (Nov 27 follow-up): runs inside the API, same pattern as
// alerts/digest.service.ts — a check every 10 minutes (the existing cron-job.org keep-awake ping
// drives it), firing once per target hour-slot per day. Requested slots: 6:00, 12:00, 18:00 and
// 00:00 Nepal Time ("morning 6 and every 6 hours later"). Each run calls EgpService.syncOpenTenders()
// per eligible tenant — metadata only, no document downloads (see that method's own comment) —
// so it's cheap and safe to run unattended. Only tenants with the Tenders module switched on are
// synced, and the public demo workspace is always skipped.
// © Cuidado Technology Pvt. Ltd.
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AccessService } from '../access/access.service';
import { EgpService } from './egp.service';
import { EgpReaderService } from './egp-reader.service';
import { EgpDailyService } from './egp-daily.service';
import { nptToday, NPT_OFFSET_MINUTES } from '../common/nepal-time';

const SLOT_HOURS = [0, 6, 12, 18];
const SETTING_PREFIX = 'egp-sync:';

const nptHour = (now = new Date()) => new Date(now.getTime() + NPT_OFFSET_MINUTES * 60000).getUTCHours();
/** The slot this hour belongs to (18, 19, 20, 21, 22, 23 all count as the 18:00 run, etc). */
const slotFor = (h: number) => [...SLOT_HOURS].reverse().find((s) => h >= s) ?? 0;

@Injectable()
export class EgpAutoImportService implements OnModuleInit, OnModuleDestroy {
  private log = new Logger('EgpAutoImport');
  private timer: any = null;

  constructor(private prisma: PrismaService, private access: AccessService, private egp: EgpService, private reader: EgpReaderService, private daily: EgpDailyService) {}

  onModuleInit() {
    if (process.env.JEST_WORKER_ID || process.env.EGP_AUTOIMPORT_DISABLED === 'true') return;
    this.timer = setInterval(() => this.tick().catch((e) => this.log.warn(`tick failed: ${e?.message}`)), 10 * 60 * 1000);
    setTimeout(() => this.tick().catch(() => {}), 90 * 1000); // let the app finish booting first
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  async tick(now = new Date()) {
    // Task 43: the 3:30 AM daily run (tenders + estimates + retry failed + health) — once per Nepal date
    const daily = await this.daily.tick(now, () => this.run()).catch((e) => { this.log.warn(`daily check failed: ${e?.message}`); return null; });
    if (daily) return;
    this.reader.kick(); // Task 36: keep reading between sync slots (no-op while running or paused)
    const slot = slotFor(nptHour(now));
    const key = `${SETTING_PREFIX}${nptToday(now)}:${slot}`;
    const existing = await this.prisma.platformSetting.findUnique({ where: { key } });
    if (existing) return; // this slot already ran (or is running) today
    try {
      // claim the slot first — `key` is unique, so this throws if another tick (or server
      // instance) claimed it a moment ago, and only one of them proceeds to actually run it.
      await this.prisma.platformSetting.create({ data: { key, value: { startedAt: new Date().toISOString() } as any } });
    } catch {
      return;
    }
    const r = await this.run();
    await this.prisma.platformSetting.update({ where: { key }, data: { value: { ...r, finishedAt: new Date().toISOString() } as any } }).catch(() => null);
    this.log.log(`e-GP auto-import (slot ${slot}:00 NPT): ${r.tenants} workspace(s), ${r.created} new tender(s), ${r.errors} error(s)`);
  }

  /** Task 43: Super Admin → run the daily check now. */
  dailyNow() { return this.daily.runNow(() => this.run()); }

  /** Run now, for every eligible tenant (also used by Super Admin → "Run e-GP sync now"). */
  async run() {
    const demoSetting: any = await this.prisma.platformSetting.findUnique({ where: { key: 'demo' } });
    const demoId = demoSetting?.value?.tenantId ?? null;
    const tenants = ((await this.prisma.tenant.findMany({})) as any[]).filter((t) => t.isActive !== false && t.id !== demoId);
    let synced = 0, created = 0, errors = 0;
    for (const t of tenants) {
      const tm = await this.access.tenantModules(t.id);
      // tenantModules() keys by the TOP-LEVEL module ('bolpatra'), not an item id like
      // 'bolpatra.tenders' — the old check here always read undefined and skipped every tenant,
      // which is why "Run e-GP sync now" always reported 0 workspaces checked.
      if (!tm['bolpatra']) continue;
      try {
        const r = await this.egp.syncOpenTenders(t.id);
        synced++;
        created += r.created;
        errors += r.errors;
      } catch (e: any) {
        errors++;
        this.log.warn(`auto-import failed for tenant ${t.id}: ${e?.message}`);
      }
    }
    // Task 35: read the new tenders' bidding documents in the background (tracked ones first).
    this.reader.kick();
    return { tenants: synced, created, errors, autoRead: this.reader.enabled() ? 'started' : 'off' };
  }
}
