import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

const SETTING_KEY = 'wpi';
const FY_RE = /^\d{4}\/\d{2}$/;

/** Default table (as previously hardcoded) — used until Super Admin saves real values, or if the
 *  PlatformSetting table isn't reachable yet. Kept as a safety net, never edited directly anymore. */
const DEFAULT_WPI: Record<string, number> = {
  '2081/82': 156.80,
  '2080/81': 150.70,
  '2079/80': 145.10,
  '2078/79': 133.70,
  '2077/78': 122.20,
  '2076/77': 113.50,
  '2075/76': 106.20,
  '2074/75': 100.00,
  '2073/74': 98.30,
};

/** Wholesale Price Index table used to inflation-adjust historical contract values for turnover /
 *  bid-capacity checks (Task 2x). Super Admin edits this in the Admin Panel ("WPI" card); every
 *  user's qualification checks read the same saved table. Stored as one JSON row in PlatformSetting
 *  (same pattern as pricing — see pricing.service.ts), cached in memory so the many synchronous
 *  calls inside the qualification engine never need to become async. © Cuidado Technology Pvt. Ltd. */
@Injectable()
export class WpiService implements OnModuleInit {
  private readonly log = new Logger(WpiService.name);
  private wpiData: Record<string, number> = { ...DEFAULT_WPI };
  private stored = false;
  private updatedAt: Date | null = null;
  private updatedBy: string | null = null;

  constructor(private prisma: PrismaService) {}

  async onModuleInit() {
    await this.refresh();
  }

  /** Re-reads the saved table from the database into the in-memory cache. Falls back to defaults
   *  (and logs a warning once) if PlatformSetting isn't reachable yet — e.g. db push not run. */
  async refresh(): Promise<void> {
    try {
      const row: any = await (this.prisma as any).platformSetting.findUnique({ where: { key: SETTING_KEY } });
      if (row?.value && typeof row.value === 'object') {
        const values = (row.value as any).values ?? row.value; // tolerate either shape
        const clean: Record<string, number> = {};
        for (const [fy, v] of Object.entries(values)) {
          const n = Number(v);
          if (FY_RE.test(fy) && Number.isFinite(n) && n > 0) clean[fy] = n;
        }
        if (Object.keys(clean).length) {
          this.wpiData = clean;
          this.stored = true;
          this.updatedAt = row.updatedAt ?? null;
          this.updatedBy = row.updatedBy ?? null;
          return;
        }
      }
    } catch (e: any) {
      this.log.warn(`PlatformSetting not readable, using built-in WPI table: ${e?.message ?? e}`);
    }
    this.wpiData = { ...DEFAULT_WPI };
    this.stored = false;
  }

  /** The table as currently in effect, newest fiscal year first, plus whether it's Super-Admin-saved
   *  (vs. still on the built-in defaults) — shown on the Admin Panel's WPI card. */
  getTable() {
    const years = Object.keys(this.wpiData).sort().reverse();
    return {
      stored: this.stored,
      updatedAt: this.updatedAt,
      updatedBy: this.updatedBy,
      currentFiscalYear: years[0] ?? null,
      values: Object.fromEntries(years.map((y) => [y, this.wpiData[y]])),
    };
  }

  /** Validates and saves a whole new table (Super Admin only, via PUT /admin/wpi). */
  async saveTable(input: any, updatedBy: string | null) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new BadRequestException('Send the WPI table as { "2082/83": 162.4, "2081/82": 156.8, ... }');
    }
    const clean: Record<string, number> = {};
    for (const [fy, raw] of Object.entries(input)) {
      if (!FY_RE.test(fy)) throw new BadRequestException(`"${fy}" is not a valid fiscal year (expected e.g. 2081/82)`);
      const n = Number(raw);
      if (!Number.isFinite(n) || n <= 0) throw new BadRequestException(`${fy}: WPI value must be a positive number`);
      clean[fy] = Math.round(n * 100) / 100;
    }
    if (!Object.keys(clean).length) throw new BadRequestException('Give at least one fiscal year');
    try {
      await (this.prisma as any).platformSetting.upsert({
        where: { key: SETTING_KEY },
        create: { key: SETTING_KEY, value: { values: clean }, updatedBy },
        update: { value: { values: clean }, updatedBy },
      });
    } catch (e: any) {
      throw new BadRequestException(
        'Could not save the WPI table — the PlatformSetting table may not exist yet. Run `npx prisma db push --config prisma7.config.ts` from api/ first. (' + (e?.message ?? e) + ')',
      );
    }
    await this.refresh();
    return this.getTable();
  }

  /** The multiplier for the newest fiscal year in the table (i.e. "today's prices"). */
  getCurrentWpi(): number {
    const years = Object.keys(this.wpiData).sort().reverse();
    return years.length ? this.wpiData[years[0]] : 0;
  }

  getWpiForYear(fiscalYear: string): number {
    return this.wpiData[fiscalYear] || 0;
  }

  calculateAdjustment(historicalAmount: number, historicalYear: string): number {
    const histWpi = this.getWpiForYear(historicalYear);
    if (histWpi === 0) return 0;
    const currentWpi = this.getCurrentWpi();
    const multiplier = currentWpi / histWpi;
    return historicalAmount * multiplier;
  }
}
