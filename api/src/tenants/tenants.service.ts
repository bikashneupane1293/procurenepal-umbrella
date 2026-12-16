// Platform-level admin panel: the one place that reads/writes ACROSS every tenant (workspace)
// instead of being scoped to the signed-in user's own one. Every method checks role === SUPER_ADMIN
// itself (same pattern as the ADMIN_ROLES checks elsewhere) because this must never leak into the
// ordinary per-tenant endpoints. © Cuidado Technology Pvt. Ltd.
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AccessService } from '../access/access.service';
import { PricingService } from '../pricing/pricing.service';
import { MailService } from '../mail/mail.service';
import { ENTITLE_PREFIX, GRANTABLE_MODULE_KEYS, MODULES, entitleFlagKeyOf } from '../access/module-registry';
import { CreateTenantDto, SetModulesDto, SetPlanDto } from './dto/admin.dto';

const PLATFORM_ROLE = 'SUPER_ADMIN';
const DELETED_KEY = 'tenant-deleted:'; // Task 36: recoverable workspace delete marker
const ACTIVATION_DAYS = 7;

@Injectable()
export class TenantsService {
  constructor(private prisma: PrismaService, private access: AccessService, private pricing: PricingService, private mail: MailService) {}

  /** Rejects unknown or core module keys (core modules are always on and never "granted"). */
  private checkGrantable(modules: string[]) {
    const bad = modules.filter((m) => !GRANTABLE_MODULE_KEYS.includes(m));
    if (bad.length) throw new BadRequestException(`Unknown or core module(s): ${bad.join(', ')}. Choose from: ${GRANTABLE_MODULE_KEYS.join(', ')}`);
  }

  /** Writes one entitle:<key> row per grantable module (true if chosen, false if not). */
  private async writeEntitlement(db: any, tenantId: string, modules: string[]) {
    for (const key of GRANTABLE_MODULE_KEYS) {
      const enabled = modules.includes(key);
      await db.tenantFeatureFlag.upsert({
        where: { tenantId_flagKey: { tenantId, flagKey: entitleFlagKeyOf(key) } },
        create: { tenantId, flagKey: entitleFlagKeyOf(key), enabled, enabledAt: enabled ? new Date() : null },
        update: { enabled, enabledAt: enabled ? new Date() : null },
      });
    }
  }

  /** Every grantable module (name + key) and each plan's default list, for the Admin Panel UI. */
  async plans(role: string) {
    this.requirePlatform(role);
    const { catalog } = await this.pricing.getCatalog();
    return {
      modules: MODULES.map((m) => ({ key: m.key, name: m.name, core: !!m.core })),
      // editable in Admin Panel → Pricing & promotions (falls back to PLAN_MODULES until saved)
      presets: Object.fromEntries(Object.entries(catalog.plans).map(([k, p]) => [k, p.modules])),
      prices: Object.fromEntries(Object.entries(catalog.plans).map(([k, p]) => [k, { monthlyNPR: p.monthlyNPR, yearlyNPR: p.yearlyNPR }])),
    };
  }

  /** Super Admin chooses exactly which modules a workspace gets — or resets to its plan's default. */
  async setModules(role: string, tenantId: string, dto: SetModulesDto) {
    this.requirePlatform(role);
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) throw new NotFoundException('Workspace not found');
    if (dto.usePlanDefault) {
      await this.prisma.tenantFeatureFlag.deleteMany({ where: { tenantId, flagKey: { startsWith: ENTITLE_PREFIX } } });
    } else {
      if (!dto.modules) throw new BadRequestException('Send "modules" (the list to allow) or "usePlanDefault": true');
      this.checkGrantable(dto.modules);
      await this.writeEntitlement(this.prisma, tenantId, dto.modules);
    }
    return this.access.planModulesFor(tenantId);
  }

  private requirePlatform(role: string) {
    if (role !== PLATFORM_ROLE) throw new ForbiddenException('Platform administration is for Super Admin only');
  }

  /** Every workspace on the platform, with its user count, owner and current plan.
   *  Task 36: users / subscriptions / delete markers loaded in 3 queries instead of 2 per workspace. */
  async listTenants(role: string) {
    this.requirePlatform(role);
    const [tenants, allUsers, allSubs, marks] = await Promise.all([
      this.prisma.tenant.findMany({}),
      this.prisma.user.findMany({ select: { tenantId: true, role: true, email: true } }),
      this.prisma.subscription.findMany({}),
      this.prisma.platformSetting.findMany({ where: { key: { startsWith: DELETED_KEY } } }),
    ]);
    const deleted = new Map(marks.map((m: any) => [m.key.slice(DELETED_KEY.length), m.value as any]));
    const out: any[] = [];
    for (const t of tenants) {
      const users = allUsers.filter((u: any) => u.tenantId === t.id);
      const subs = allSubs.filter((s: any) => s.tenantId === t.id)
        .sort((a: any, b: any) => +new Date(b.createdAt) - +new Date(a.createdAt));
      out.push({
        ...t,
        deletedAt: deleted.get(t.id)?.at ?? null,
        deletedBy: deleted.get(t.id)?.by ?? null,
        planState: await this.access.planState(t.id),
        userCount: users.length,
        ownerEmail: users.find((u: any) => u.role === 'OWNER')?.email ?? null,
        plan: subs[0]?.plan ?? 'FREE',
        subStatus: subs[0]?.status ?? null,
        subExpiresAt: subs[0]?.expiresAt ?? null,
      });
    }
    return out.sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));
  }

  async getTenant(role: string, id: string) {
    this.requirePlatform(role);
    const tenant = await this.prisma.tenant.findUnique({ where: { id } });
    if (!tenant) throw new NotFoundException('Workspace not found');
    const users = await this.prisma.user.findMany({ where: { tenantId: id } });
    const subscriptions = (await this.prisma.subscription.findMany({ where: { tenantId: id } }))
      .sort((a: any, b: any) => +new Date(b.createdAt) - +new Date(a.createdAt));
    return {
      tenant,
      modules: await this.access.planModulesFor(id),
      planState: await this.access.planState(id),
      users: users.map((u: any) => ({
        id: u.id, email: u.email, fullName: u.fullName, role: u.role, status: u.status, isActive: u.isActive, createdAt: u.createdAt,
      })),
      subscriptions,
    };
  }

  /**
   * Task 26 — "a company is leaving, give them all their data in one Excel file." Generic and
   * read-only, same spirit as BackupService.dumpDatabase() but scoped to ONE tenant: finds every
   * ordinary table that actually has a tenantId column (via information_schema, so nothing needs
   * updating here as the schema grows) and reads only that tenant's rows from it. Tables with no
   * tenantId column (platform-wide settings, etc.) are platform data, not this company's, so they
   * are correctly left out. Returns plain data for the frontend to turn into one multi-sheet
   * .xlsx (one sheet per table) with the existing SheetJS tooling already used elsewhere in the
   * app — no new backend dependency needed.
   */
  async exportTenantData(role: string, id: string): Promise<{ tenantName: string; data: Record<string, any[]>; tables: number; rows: number }> {
    this.requirePlatform(role);
    const tenant = await this.prisma.tenant.findUnique({ where: { id } });
    if (!tenant) throw new NotFoundException('Workspace not found');
    const cols: { table_name: string }[] = await this.prisma.$queryRawUnsafe(
      `SELECT DISTINCT table_name FROM information_schema.columns
       WHERE table_schema = 'public' AND column_name = 'tenantId' ORDER BY table_name`,
    );
    const data: Record<string, any[]> = {};
    let rows = 0;
    for (const { table_name } of cols) {
      const quoted = `"${table_name.replace(/"/g, '""')}"`;
      const r: any[] = await this.prisma.$queryRawUnsafe(`SELECT * FROM ${quoted} WHERE "tenantId" = $1`, id);
      if (r.length) { data[table_name] = r; rows += r.length; }
    }
    // the Tenant row itself has no tenantId column (it IS the tenant) — include it explicitly
    data['tenant'] = [tenant];
    rows += 1;
    return { tenantName: tenant.name, data, tables: Object.keys(data).length, rows };
  }

  /**
   * Records a plan for a workspace. This plan now also decides which ERP modules the workspace's
   * Owner can switch on (see PLAN_MODULES in access/module-registry.ts) — but no payment is
   * collected or verified here. Use it to record a plan you've agreed with the customer and (if
   * applicable) a manually-confirmed payment reference, until a real payment gateway is connected.
   */
  async setPlan(role: string, tenantId: string, dto: SetPlanDto) {
    this.requirePlatform(role);
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) throw new NotFoundException('Workspace not found');
    if (dto.modules) this.checkGrantable(dto.modules);
    // Task 10: price from the catalog (+ promo). A typed-in amount still wins, e.g. a negotiated deal.
    let priced: any = {};
    if (dto.billingPeriod || dto.promoCode) {
      const q = await this.pricing.quote(dto.plan, dto.billingPeriod ?? 'MONTHLY', dto.promoCode);
      if (q.promoError) throw new BadRequestException(q.promoError);
      priced = { billingPeriod: q.period, listPriceNPR: q.listPriceNPR, discountNPR: q.discountNPR, promoCode: q.promo?.code ?? null, amountNPR: q.finalNPR };
    }
    const sub = await this.prisma.subscription.create({
      data: {
        tenantId,
        plan: dto.plan as any,
        status: (dto.status ?? 'ACTIVE') as any,
        expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null,
        paymentMethod: dto.paymentMethod ?? 'MANUAL',
        paymentRef: dto.paymentRef ?? null,
        amountNPR: dto.amountNPR ?? priced.amountNPR ?? null,
        ...(priced.billingPeriod ? { billingPeriod: priced.billingPeriod, listPriceNPR: priced.listPriceNPR, discountNPR: priced.discountNPR, promoCode: priced.promoCode } : {}),
      },
    });
    if (dto.modules) await this.writeEntitlement(this.prisma, tenantId, dto.modules);
    return sub;
  }

  /**
   * Super Admin sets up a brand-new organization directly (Task 8) — instead of waiting for the
   * organization to self-register. Creates the Tenant, an OWNER user (PENDING, with a 7-day
   * activation link — same no-email-yet pattern as AccessService.createUser) and, if a plan was
   * given, an initial Subscription row. Everything happens in one transaction so a failure never
   * leaves a half-created workspace behind.
   */
  async createTenant(role: string, dto: CreateTenantDto) {
    this.requirePlatform(role);
    const ownerEmail = dto.ownerEmail.trim().toLowerCase();
    const existingUser = await this.prisma.user.findUnique({ where: { email: ownerEmail } });
    if (existingUser) throw new ConflictException('A user with this email already exists — pick a different owner email or add them to their existing workspace instead.');

    if (dto.modules) this.checkGrantable(dto.modules);
    const slug = await this.uniqueSlug(dto.tenantName);
    const activationToken = randomBytes(32).toString('hex');
    const placeholder = await bcrypt.hash(randomBytes(32).toString('hex'), 10);

    const result = await this.prisma.$transaction(async (tx) => {
      const tenant = await tx.tenant.create({
        data: { name: dto.tenantName.trim(), slug, contactEmail: ownerEmail, contactPhone: dto.ownerPhone?.trim() || null },
      });
      const owner = await tx.user.create({
        data: {
          tenantId: tenant.id,
          email: ownerEmail,
          fullName: dto.ownerName.trim(),
          phone: dto.ownerPhone?.trim() || null,
          role: 'OWNER',
          passwordHash: placeholder,
          isActive: true,
          isVerified: false,
          status: 'PENDING',
          activationToken,
          activationExpires: new Date(Date.now() + ACTIVATION_DAYS * 86400000),
        },
      });
      const subscription = await tx.subscription.create({
        data: { tenantId: tenant.id, plan: (dto.plan ?? 'FREE') as any, status: 'ACTIVE', paymentMethod: 'MANUAL' },
      });
      if (dto.modules) await this.writeEntitlement(tx, tenant.id, dto.modules);
      return { tenant, owner, subscription };
    });

    const emailed = await this.mail.send({
      to: result.owner.email, toName: result.owner.fullName, subject: `Your ProcureNepal workspace for ${result.tenant.name} is ready`,
      lines: [`A ProcureNepal workspace has been set up for ${result.tenant.name}, with you as Owner. Open this link to choose your password (it works for ${ACTIVATION_DAYS} days):`, this.mail.url(`/activate?token=${activationToken}`)],
    });
    return {
      emailed,
      tenant: result.tenant,
      owner: { id: result.owner.id, email: result.owner.email, fullName: result.owner.fullName },
      subscription: result.subscription,
      // No email service yet (same limitation as inviting a teammate) — Super Admin copies this
      // and sends it to the new owner themselves.
      ownerActivationLink: `/activate?token=${activationToken}`,
    };
  }

  /** "Acme Builders Pvt Ltd" → "acme-builders-pvt-ltd", "acme-builders-pvt-ltd-2" if taken, … */
  private async uniqueSlug(name: string): Promise<string> {
    const base = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'workspace';
    let slug = base;
    let n = 1;
    while (await this.prisma.tenant.findUnique({ where: { slug } })) {
      n += 1;
      slug = `${base}-${n}`;
    }
    return slug;
  }

  /** Task 36: recoverable delete. Pauses the workspace and switches off its users' sign-in, remembering
   *  exactly which users were active so Restore turns back on only those. No row is deleted. */
  async softDeleteTenant(role: string, tenantId: string, by: any) {
    this.requirePlatform(role);
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) throw new NotFoundException('Workspace not found');
    if (by?.tenantId === tenantId) throw new BadRequestException('You cannot delete the workspace you are signed in to.');
    const demoId = ((await this.prisma.platformSetting.findUnique({ where: { key: 'demo' } })) as any)?.value?.tenantId ?? null;
    if (demoId === tenantId) throw new BadRequestException('The public demo workspace cannot be deleted — it is reset automatically.');
    const existing = await this.prisma.platformSetting.findUnique({ where: { key: DELETED_KEY + tenantId } });
    if (existing) return { ok: true, alreadyDeleted: true };
    const active = await this.prisma.user.findMany({ where: { tenantId, isActive: true }, select: { id: true } });
    if (active.some((u: any) => u.id === by?.userId)) throw new BadRequestException('You cannot delete a workspace your own account belongs to.');
    await this.prisma.$transaction([
      this.prisma.platformSetting.create({ data: { key: DELETED_KEY + tenantId, value: { at: new Date().toISOString(), by: by?.email ?? null, name: tenant.name, wasActive: tenant.isActive, userIds: active.map((u: any) => u.id) } as any } }),
      this.prisma.tenant.update({ where: { id: tenantId }, data: { isActive: false } }),
      this.prisma.user.updateMany({ where: { id: { in: active.map((u: any) => u.id) } }, data: { isActive: false } }),
    ]);
    return { ok: true, usersSignedOut: active.length };
  }

  async restoreTenant(role: string, tenantId: string) {
    this.requirePlatform(role);
    const mark: any = await this.prisma.platformSetting.findUnique({ where: { key: DELETED_KEY + tenantId } });
    if (!mark) throw new NotFoundException('This workspace is not in Deleted workspaces');
    const v = mark.value ?? {};
    const ids: string[] = Array.isArray(v.userIds) ? v.userIds : [];
    await this.prisma.$transaction([
      this.prisma.user.updateMany({ where: { id: { in: ids }, tenantId }, data: { isActive: true } }),
      this.prisma.tenant.update({ where: { id: tenantId }, data: { isActive: v.wasActive !== false } }),
      this.prisma.platformSetting.delete({ where: { key: DELETED_KEY + tenantId } }),
    ]);
    return { ok: true, usersRestored: ids.length };
  }

  async toggleTenantActive(role: string, tenantId: string, isActive: boolean) {
    this.requirePlatform(role);
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) throw new NotFoundException('Workspace not found');
    return this.prisma.tenant.update({ where: { id: tenantId }, data: { isActive } });
  }

  async stats(role: string) {
    this.requirePlatform(role);
    const tenants = await this.prisma.tenant.findMany({});
    const users = await this.prisma.user.findMany({});
    const since30 = Date.now() - 30 * 86_400_000;
    const planCounts: Record<string, number> = {};
    const expiry = { expiringSoon: 0, inGrace: 0, expired: 0 };
    for (const t of tenants) {
      const st = await this.access.planState((t as any).id);
      if (st.state === 'EXPIRING_SOON') expiry.expiringSoon++;
      else if (st.state === 'GRACE') expiry.inGrace++;
      else if (st.state === 'EXPIRED') expiry.expired++;
      const subs = (await this.prisma.subscription.findMany({ where: { tenantId: t.id } }))
        .sort((a: any, b: any) => +new Date(b.createdAt) - +new Date(a.createdAt));
      const plan = subs[0]?.plan ?? 'FREE';
      planCounts[plan] = (planCounts[plan] ?? 0) + 1;
    }
    return {
      totalTenants: tenants.length,
      activeTenants: tenants.filter((t: any) => t.isActive).length,
      totalUsers: users.length,
      newTenants30d: tenants.filter((t: any) => +new Date(t.createdAt) >= since30).length,
      planCounts,
      expiry,
    };
  }

  /** Honest placeholder — no payment gateway is connected yet (needs eSewa / Khalti merchant credentials). */
  billing(role: string) {
    this.requirePlatform(role);
    return {
      esewa: false,
      khalti: false,
      message:
        'No payment gateway is connected yet. eSewa and Khalti each need a registered merchant account ' +
        '(business registration + bank account) before they issue the merchant code and secret key this ' +
        'would need to go live. Until then, record a plan and payment manually with "Set plan" above ' +
        '(bank transfer reference, cheque number, etc.).',
    };
  }
}
