// PPMO Standard Bidding Documents (SBD) reference library — Task 28 follow-up.
// There is no public PPMO/bolpatra feed or API that exposes a checkable version/date for the
// current SBD (confirmed by web research Dec 2026 — PPMO publishes SBD files on its own site and
// via the e-GP system, with no machine-readable version endpoint), so this is the "manual upload
// and review" half the user asked for: Super Admin keeps this list current by hand, whenever PPMO
// issues a new or revised SBD, and every user can read it as a reference while preparing a bid or
// running the qualification check. See the "External References" page for the closest available
// automatic signal (it already watches ppmo.gov.np's own home page for any change).
import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

const SETTING_KEY = 'sbd';

export interface SbdItem {
  id: string;
  category: string; // e.g. "Works — NCB", "Works — ICB", "Goods", "Consulting Services"
  title: string; // e.g. "SBD for Procurement of Works (NCB), With Qualification Requirement"
  version: string; // e.g. "Revised July 2022" or a PPMO circular number
  issuedDate: string | null; // ISO date string
  link: string; // where Super Admin uploaded/linked the actual document
  notes: string;
}

@Injectable()
export class SbdService implements OnModuleInit {
  private readonly log = new Logger(SbdService.name);
  private items: SbdItem[] = [];
  private updatedAt: Date | null = null;
  private updatedBy: string | null = null;

  constructor(private prisma: PrismaService) {}

  async onModuleInit() { await this.refresh(); }

  async refresh(): Promise<void> {
    try {
      const row: any = await (this.prisma as any).platformSetting.findUnique({ where: { key: SETTING_KEY } });
      if (row?.value && typeof row.value === 'object') {
        const items = Array.isArray((row.value as any).items) ? (row.value as any).items : [];
        this.items = items;
        this.updatedAt = row.updatedAt ?? null;
        this.updatedBy = row.updatedBy ?? null;
        return;
      }
    } catch (e: any) {
      this.log.warn(`PlatformSetting not readable, SBD library empty: ${e?.message ?? e}`);
    }
    this.items = [];
  }

  getList() {
    return { updatedAt: this.updatedAt, updatedBy: this.updatedBy, items: this.items };
  }

  async saveList(items: any[], updatedBy: string | null) {
    if (!Array.isArray(items)) throw new BadRequestException('Expected a list of SBD documents');
    const clean: SbdItem[] = items.map((it, i) => {
      const category = String(it?.category ?? '').trim();
      const title = String(it?.title ?? '').trim();
      if (!category || !title) throw new BadRequestException(`Row ${i + 1}: category and title are required`);
      return {
        id: String(it?.id ?? '').trim() || `sbd_${Date.now()}_${i}`,
        category, title,
        version: String(it?.version ?? '').trim(),
        issuedDate: it?.issuedDate ? String(it.issuedDate).slice(0, 10) : null,
        link: String(it?.link ?? '').trim(),
        notes: String(it?.notes ?? '').trim(),
      };
    });
    await (this.prisma as any).platformSetting.upsert({
      where: { key: SETTING_KEY },
      create: { key: SETTING_KEY, value: { items: clean }, updatedBy },
      update: { value: { items: clean }, updatedBy },
    });
    await this.refresh();
    return this.getList();
  }
}
