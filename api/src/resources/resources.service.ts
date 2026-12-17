// Task 41: Engineering & procurement resource library (norms, rate analysis, district rates, codes,
// standards, calculators) — links to official / public sources, curated by Super Admin.
// Each item starts as "testing" (seen by Super Admin only); one click makes it live for every user.
// Stored as one JSON row in PlatformSetting ('resources'), same pattern as the SBD library.
// © Cuidado Technology Pvt. Ltd.
import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

const SETTING_KEY = 'resources';

export interface ResourceItem {
  id: string;
  category: string; // e.g. "Norms & rate analysis", "District rates", "Codes & standards", "Tools & calculators", "Procurement law"
  title: string;
  link: string;
  source: string; // e.g. "MoEWRI", "DUDBC", "nepalengineeringtoolbox.com"
  notes: string;
  live: boolean; // false = Super Admin only (testing); true = every signed-in user
}

@Injectable()
export class ResourcesService implements OnModuleInit {
  private readonly log = new Logger(ResourcesService.name);
  private items: ResourceItem[] = [];
  private updatedAt: Date | null = null;
  private updatedBy: string | null = null;

  constructor(private prisma: PrismaService) {}

  async onModuleInit() { await this.refresh(); }

  async refresh(): Promise<void> {
    try {
      const row: any = await (this.prisma as any).platformSetting.findUnique({ where: { key: SETTING_KEY } });
      this.items = Array.isArray(row?.value?.items) ? row.value.items : [];
      this.updatedAt = row?.updatedAt ?? null;
      this.updatedBy = row?.updatedBy ?? null;
    } catch (e: any) {
      this.log.warn(`PlatformSetting not readable, resource library empty: ${e?.message ?? e}`);
      this.items = [];
    }
  }

  /** Super Admin sees everything; everyone else only the items made live. */
  getList(isSuperAdmin: boolean) {
    return {
      updatedAt: this.updatedAt, updatedBy: this.updatedBy, canEdit: isSuperAdmin,
      items: isSuperAdmin ? this.items : this.items.filter((i) => i.live),
    };
  }

  async saveList(items: any[], updatedBy: string | null) {
    if (!Array.isArray(items)) throw new BadRequestException('Expected a list of resources');
    const clean: ResourceItem[] = items.map((it, i) => {
      const title = String(it?.title ?? '').trim();
      const link = String(it?.link ?? '').trim();
      if (!title) throw new BadRequestException(`Row ${i + 1}: title is required`);
      if (link && !/^https?:\/\//i.test(link) && !link.startsWith('/assets/norms/')) throw new BadRequestException(`Row ${i + 1}: the link must start with http:// or https://`);
      return {
        id: String(it?.id ?? '').trim() || `res_${Date.now()}_${i}`,
        category: String(it?.category ?? '').trim() || 'Other',
        title: title.slice(0, 300), link: link.slice(0, 1000),
        source: String(it?.source ?? '').trim().slice(0, 120),
        notes: String(it?.notes ?? '').trim().slice(0, 1000),
        live: !!it?.live,
      };
    });
    await (this.prisma as any).platformSetting.upsert({
      where: { key: SETTING_KEY },
      create: { key: SETTING_KEY, value: { items: clean }, updatedBy },
      update: { value: { items: clean }, updatedBy },
    });
    await this.refresh();
    return this.getList(true);
  }
}
