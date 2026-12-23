import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AccessService } from '../access/access.service';
import { CAN_APPROVE_ERP, CAN_CHECK_ERP, CAN_DELETE_ERP, ENTITIES, EntityDef, entityDef, FieldDef, MENUS, menuDef, moduleOf, NEEDS_APPROVAL_ROLES, REPORT_MODULE, STOCK_ENTITIES } from './erp.registry';
import { nptDate, nptDaysBetween, nptToday } from '../common/nepal-time';
import { checkFills, consumptionUnit, FuelFill } from './fuel-check';

export interface ErpUser { tenantId: string; userId: string; role: string }
export const r2 = (v: number) => Math.round(v * 100) / 100;
export const num = (v: any) => (v === null || v === undefined || v === '' ? 0 : Number(v));
const DAY = 86_400_000;
/** Nepal calendar days from today to `d` (0 = today, negative = past) — not hours ÷ 24 from now. */
export const daysTo = (d: any) => nptDaysBetween(nptToday(), nptDate(d));
/** ErpRecord of fleet.fuel → the shape the fuel checks use */
export const fuelFill = (r: any): FuelFill => ({ id: r.id, date: String(r.data.date ?? ''), meter: r.data.meter == null || r.data.meter === '' ? null : Number(r.data.meter), litres: num(r.data.litres), rate: r.data.rate == null || r.data.rate === '' ? null : Number(r.data.rate), fullTank: r.data.fullTank !== false });
export const fuelVehicle = (v: any) => ({ meterType: v?.meterType, tankCapacity: v?.tankCapacity, expected: v?.expectedFuel, tolerancePct: v?.fuelTolerancePct });
const isDate = (v: any) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) && !isNaN(new Date(v.slice(0, 10)).getTime());

/**
 * ERP engine: every register / document defined in erp.registry.ts is stored in ErpRecord.
 * This service validates against the definition, numbers documents, resolves links to other
 * records (tenant-scoped) and applies the stock and status rules.
 */
@Injectable()
export class ErpService {
  constructor(public prisma: PrismaService, private access: AccessService) {}

  // ---------------------------------------------------------------- access
  private modulesForEntity(key: string) {
    return new Set([moduleOf(key), ...MENUS.filter((m) => m.tabs.some((t) => t.entity === key)).map((m) => moduleOf(m.id))].filter(Boolean) as string[]);
  }
  private modulesForReport(name: string) {
    return new Set([REPORT_MODULE[name], ...MENUS.filter((m) => m.tabs.some((t) => t.report === name)).map((m) => moduleOf(m.id))].filter(Boolean) as string[]);
  }
  private async need(user: ErpUser, modules: Set<string>, what: string) {
    const mine = await this.access.effectiveModules(user.tenantId, user.userId, user.role);
    if (![...modules].some((m) => mine.includes(m))) throw new ForbiddenException(`${what} is in a module that is not active for your account. Ask the workspace Owner (Companies → User Setup).`);
  }
  /** Page limit (a person allowed only some pages, e.g. a driver who only enters fuel). */
  private async needPage(user: ErpUser, ok: (menuIds: string[]) => boolean, what: string) {
    const items = await this.access.userItems(user.tenantId, user.userId, user.role);
    if (items && !ok(items)) throw new ForbiddenException(`${what} is not one of the pages you are allowed to use. Ask the workspace Owner (Companies → User Setup).`);
  }
  // ---------------------------------------------------------------- limited view (Task 16)
  /** page-limited staff (≤ 3 pages): no reports, no money fields, no calculated analysis */
  limited(user: ErpUser) { return this.access.limitedView(user.tenantId, user.userId, user.role); }
  static hidden(f: FieldDef) { return f.type === 'money' || !!f.calc; }
  /** the definition without money / calculated fields */
  static plainDef(def: EntityDef): EntityDef {
    return { ...def, fields: def.fields.filter((f) => !ErpService.hidden(f)), lines: def.lines ? { ...def.lines, cols: def.lines.cols.filter((f) => !ErpService.hidden(f)) } : undefined };
  }
  /** rows without money / calculated values */
  static plainRows(def: EntityDef, rows: any[]) {
    const head = def.fields.filter(ErpService.hidden).map((f) => f.k);
    const line = (def.lines?.cols ?? []).filter(ErpService.hidden).map((f) => f.k);
    return rows.map((r) => ({
      ...r, total: null,
      data: Object.fromEntries(Object.entries(r.data ?? {}).filter(([k]) => !head.includes(k))),
      lines: r.lines ? r.lines.map((l: any) => Object.fromEntries(Object.entries(l).filter(([k]) => !line.includes(k)))) : r.lines,
    }));
  }
  private async view(user: ErpUser, def: EntityDef, rows: any[]) { return (await this.limited(user)) ? ErpService.plainRows(def, rows) : rows; }

  async def(user: ErpUser, key: string): Promise<EntityDef> {
    const d = entityDef(key);
    if (!d) throw new NotFoundException(`Unknown register "${key}"`);
    await this.need(user, this.modulesForEntity(key), d.title);
    await this.needPage(user, (ids) => MENUS.some((m) => ids.includes(m.id) && m.tabs.some((t) => t.entity === key)), d.title);
    // Task 43b: open only when one of its menus is live for users (Super Admin always)
    if (user.role !== 'SUPER_ADMIN' && !(await this.anyLive(MENUS.filter((m) => m.tabs.some((t) => t.entity === key))))) {
      throw new ForbiddenException(`${d.title} is not open yet — the platform Super Admin is still testing it.`);
    }
    return d;
  }
  async needReport(user: ErpUser, name: string) {
    if (!REPORT_MODULE[name]) throw new NotFoundException(`Unknown report "${name}"`);
    await this.need(user, this.modulesForReport(name), 'This report');
    if (await this.limited(user)) throw new ForbiddenException('Reports are not part of your pages. Ask the workspace Owner if you need them.');
    await this.needPage(user, (ids) => MENUS.some((m) => ids.includes(m.id) && m.tabs.some((t) => t.report === name)), 'This report');
    if (user.role !== 'SUPER_ADMIN' && !(await this.anyLive(MENUS.filter((m) => m.tabs.some((t) => t.report === name))))) {
      throw new ForbiddenException('This report is not open yet — the platform Super Admin is still testing it.');
    }
  }
  /** Task 43b: a menu is live unless the Super Admin closed it; testing / super-admin-only menus start closed. */
  private async anyLive(menus: { id: string; superAdminOnly?: boolean; testing?: boolean }[]) {
    if (!menus.length) return true;
    for (const m of menus) if (await this.access.isLive(m.id, !(m.superAdminOnly || m.testing))) return true;
    return false;
  }
  async menu(user: ErpUser, id: string) {
    const m = menuDef(id);
    if (!m) throw new NotFoundException('Unknown menu item');
    if (user.role !== 'SUPER_ADMIN' && !(await this.anyLive([m]))) throw new ForbiddenException(`${m.title} is not open yet — the platform Super Admin is still testing it.`);
    await this.need(user, new Set([moduleOf(id)!]), m.title);
    await this.needPage(user, (ids) => ids.includes(id), m.title);
    // Task 5 follow-up: the sidebar hides a switched-off item, and this closes the same
    // gap on a direct link / API call — not just a UI-only check any more.
    if (!(await this.access.itemEnabled(user.tenantId, id))) {
      throw new ForbiddenException(`${m.title} has been switched off for your workspace. Ask the workspace Owner (Companies → User Setup System).`);
    }
    const lim = await this.limited(user);
    const tabs = m.tabs.filter((t) => !lim || t.kind === 'entity');
    return { ...m, tabs: tabs.map((t) => (t.entity ? { ...t, def: lim ? ErpService.plainDef(entityDef(t.entity)!) : entityDef(t.entity) } : t)), canDelete: CAN_DELETE_ERP.includes(user.role), limitedView: lim };
  }

  // ---------------------------------------------------------------- labels of linked records
  label(def: EntityDef, r: any): string {
    const base = r.data?.[def.labelField ?? 'name'];
    return def.series ? [r.number, base].filter(Boolean).join(' — ') : String(base || r.number || '(no name)');
  }
  /** id → label for one kind of link (company, project, tender, bank, boq or an ERP entity) */
  async labels(tenantId: string, ref: string, ids: string[]): Promise<Map<string, { label: string; extra?: any }>> {
    const out = new Map<string, { label: string; extra?: any }>();
    const uniq = [...new Set(ids.filter(Boolean))];
    if (!uniq.length) return out;
    const where = { tenantId, id: { in: uniq } };
    if (ref === 'company') for (const c of await this.prisma.company.findMany({ where })) out.set(c.id, { label: c.name });
    else if (ref === 'project') for (const p of (await this.prisma.project.findMany({ where })) as any[]) out.set(p.id, { label: `${p.code} — ${p.name}`, extra: { companyId: p.companyId } });
    else if (ref === 'tender') for (const t of (await this.prisma.tender.findMany({ where })) as any[]) out.set(t.id, { label: `${t.ifbNumber} — ${t.projectTitle}` });
    else if (ref === 'bank') for (const b of (await this.prisma.bank.findMany({ where })) as any[]) out.set(b.id, { label: b.name + (b.branch ? ` (${b.branch})` : ''), extra: { companyId: b.companyId } });
    else if (ref === 'boq') {
      for (const b of (await this.prisma.boqItem.findMany({ where })) as any[]) {
        out.set(b.id, { label: `${b.itemNo ?? ''} ${String(b.description).slice(0, 70)}`.trim(), extra: { unit: b.unit, rate: num(b.rate), quantity: num(b.quantity), projectId: b.projectId, isHeading: b.isHeading } });
      }
    } else {
      const d = entityDef(ref);
      if (d) for (const r of (await this.prisma.erpRecord.findMany({ where: { ...where, entity: ref } })) as any[]) out.set(r.id, { label: this.label(d, r), extra: r.data });
    }
    return out;
  }

  /** choices for a link field */
  async options(user: ErpUser, ref: string, q: { projectId?: string } = {}) {
    const t = user.tenantId;
    if (ref === 'company') return (await this.prisma.company.findMany({ where: { tenantId: t } })).map((c) => ({ id: c.id, label: c.name }));
    if (ref === 'project') return ((await this.prisma.project.findMany({ where: { tenantId: t } })) as any[]).map((p) => ({ id: p.id, label: `${p.code} — ${p.name}` }));
    if (ref === 'tender') return ((await this.prisma.tender.findMany({ where: { tenantId: t } })) as any[]).map((x) => ({ id: x.id, label: `${x.ifbNumber} — ${x.projectTitle}` }));
    if (ref === 'bank') return ((await this.prisma.bank.findMany({ where: { tenantId: t } })) as any[]).map((b) => ({ id: b.id, label: b.name + (b.branch ? ` (${b.branch})` : ''), extra: { companyId: b.companyId } }));
    if (ref === 'boq') {
      if (!q.projectId) return [];
      return ((await this.prisma.boqItem.findMany({ where: { tenantId: t, projectId: q.projectId } })) as any[])
        .filter((b) => !b.isHeading).sort((a, b) => a.sortOrder - b.sortOrder)
        .map((b) => ({ id: b.id, label: `${b.itemNo ?? ''} ${String(b.description).slice(0, 70)}`.trim(), extra: { unit: b.unit, rate: num(b.rate), quantity: num(b.quantity) } }));
    }
    const d = entityDef(ref);
    if (!d) throw new NotFoundException(`Unknown list "${ref}"`);
    const hide = (await this.limited(user)) ? d.fields.filter(ErpService.hidden).map((f) => f.k) : [];
    return ((await this.prisma.erpRecord.findMany({ where: { tenantId: t, entity: ref } })) as any[])
      .filter((r) => !['LEFT', 'SOLD', 'CANCELLED'].includes(r.status))
      .map((r) => ({ id: r.id, label: this.label(d, r), extra: { ...Object.fromEntries(Object.entries(r.data ?? {}).filter(([k]) => !hide.includes(k))), status: r.status } }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }

  private refFields(def: EntityDef) {
    return { head: def.fields.filter((f) => f.type === 'ref' || f.type === 'multiref'), line: (def.lines?.cols ?? []).filter((f) => f.type === 'ref') };
  }

  /** adds labels of linked records and a plain-language alert */
  async decorate(tenantId: string, def: EntityDef, rows: any[]) {
    const { head, line } = this.refFields(def);
    const want = new Map<string, string[]>();
    const push = (ref: string, v: any) => { if (v) want.set(ref, [...(want.get(ref) ?? []), ...(Array.isArray(v) ? v : [v])]); };
    for (const r of rows) {
      for (const f of head) push(f.ref!, r.data?.[f.k]);
      for (const l of r.lines ?? []) for (const f of line) push(f.ref!, l[f.k]);
    }
    const maps = new Map<string, Map<string, { label: string; extra?: any }>>();
    for (const [ref, ids] of want) maps.set(ref, await this.labels(tenantId, ref, ids));
    const lab = (ref: string, id: any) => (Array.isArray(id) ? id.map((x) => maps.get(ref)?.get(x)?.label ?? '(deleted)').join(', ') : id ? maps.get(ref)?.get(id)?.label ?? '(deleted)' : '');
    return rows.map((r) => ({
      ...r,
      total: r.total != null ? num(r.total) : null,
      labels: Object.fromEntries(head.map((f) => [f.k, lab(f.ref!, r.data?.[f.k])])),
      lineLabels: (r.lines ?? []).map((l: any) => Object.fromEntries(line.map((f) => [f.k, lab(f.ref!, l[f.k])]))),
      alert: this.alert(def.key, r),
    }));
  }

  private alert(entity: string, r: any): string | null {
    const d = r.data ?? {};
    const soon = (date: any, what: string, open = true) => {
      if (!date || !open) return null;
      const left = daysTo(date);
      return left < 0 ? `${what} ${-left} day(s) ago` : left <= 30 ? `${what} in ${left} day(s)` : null;
    };
    if (entity === 'fleet.tax') return soon(d.expiry, 'Expires', r.status === 'ACTIVE')?.replace('Expires ', 'Expired ').replace('Expired in', 'Expires in') ?? null;
    if (entity === 'fleet.maintenance') return soon(d.nextDueDate, 'Next service due');
    if (entity === 'project.milestone') return r.status !== 'ACHIEVED' && d.targetDate && daysTo(d.targetDate) < 0 ? `Target date passed ${-daysTo(d.targetDate)} day(s) ago` : null;
    if (entity === 'bank.lc') return soon(d.dueDate ?? d.expiryDate, d.dueDate ? 'Payment due' : 'Expires', !['SETTLED', 'CANCELLED'].includes(r.status));
    if (entity === 'project.document') return soon(d.expiry, 'Expires');
    if (entity === 'project.insurance') return soon(d.expiryDate, 'Expires', r.status === 'ACTIVE')?.replace('Expires ', 'Expired ').replace('Expired in', 'Expires in') ?? null;
    if (entity === 'proc.requisition') return ['SUBMITTED', 'APPROVED'].includes(r.status) && d.neededBy && daysTo(d.neededBy) < 0 ? 'Needed-by date has passed' : null;
    return null;
  }

  // ---------------------------------------------------------------- read
  async list(user: ErpUser, key: string, f: { status?: string; projectId?: string; companyId?: string } = {}) {
    const def = await this.def(user, key);
    const where: any = { tenantId: user.tenantId, entity: key };
    if (f.status) where.status = f.status;
    if (f.projectId) where.projectId = f.projectId;
    if (f.companyId) where.companyId = f.companyId;
    const rows = ((await this.prisma.erpRecord.findMany({ where })) as any[]).sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));
    return this.view(user, def, await this.decorate(user.tenantId, def, rows));
  }
  async raw(tenantId: string, key: string, where: any = {}): Promise<any[]> {
    return (await this.prisma.erpRecord.findMany({ where: { tenantId, entity: key, ...where } })) as any[];
  }
  async get(user: ErpUser, key: string, id: string) {
    const def = await this.def(user, key);
    const r = await this.prisma.erpRecord.findFirst({ where: { id, tenantId: user.tenantId, entity: key } });
    if (!r) throw new NotFoundException(`${def.one} not found or access denied`);
    return (await this.view(user, def, await this.decorate(user.tenantId, def, [r])))[0];
  }

  // ---------------------------------------------------------------- validate
  private coerce(f: FieldDef, v: any, where: string): any {
    if (v === undefined) return undefined;
    if (v === null || v === '') return null;
    const bad = (m: string) => { throw new BadRequestException(`${where}${f.label}: ${m}`); };
    switch (f.type) {
      case 'number': case 'money': {
        const n = Number(v);
        if (!isFinite(n) || (n < 0 && !f.neg)) bad('must be a number, 0 or more');
        if (f.max !== undefined && n > f.max) bad(`cannot be more than ${f.max}`);
        return n;
      }
      case 'date': if (!isDate(v)) bad('is not a valid date'); return String(v).slice(0, 10);
      case 'select': if (!f.options!.includes(String(v))) bad(`must be one of ${f.options!.join(', ')}`); return String(v);
      case 'bool': return v === true || v === 'true' || v === 1 || v === 'Yes';
      case 'multiref': if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) bad('must be a list'); return v.length ? [...new Set(v as string[])] : null;
      case 'ref': if (typeof v !== 'string') bad('is not valid'); return v;
      case 'email': { const s = String(v).trim(); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s)) bad('is not a valid email'); return s; }
      default: { const s = String(v).trim(); if (s.length > (f.type === 'textarea' ? 4000 : 500)) bad('is too long'); return s || null; }
    }
  }

  private async validate(tenantId: string, def: EntityDef, body: any, cur: any | null) {
    const data: any = { ...(cur?.data ?? {}) };
    for (const f of def.fields) {
      if (f.calc) continue;
      const v = this.coerce(f, body?.data?.[f.k], '');
      if (v !== undefined) data[f.k] = v;
      else if (!cur && f.def !== undefined && data[f.k] === undefined) data[f.k] = f.def;
    }
    for (const f of def.fields) if (f.req && !f.calc && (data[f.k] === null || data[f.k] === undefined)) throw new BadRequestException(`${f.label} is required`);
    let lines: any[] | undefined = cur?.lines ?? undefined;
    if (def.lines && body?.lines !== undefined) {
      if (!Array.isArray(body.lines) || body.lines.length > 1000) throw new BadRequestException('Lines must be a list of at most 1000 rows');
      lines = [];
      body.lines.forEach((row: any, i: number) => {
        const out: any = {};
        for (const c of def.lines!.cols) {
          if (c.calc) continue;
          const v = this.coerce(c, row?.[c.k], `Line ${i + 1} — `);
          if (v !== undefined && v !== null) out[c.k] = v;
          else if (c.def !== undefined) out[c.k] = c.def;
        }
        if (!Object.keys(out).filter((k) => def.lines!.cols.find((c) => c.k === k)?.def === undefined).length) return; // empty row
        for (const c of def.lines!.cols) if (c.req && !c.calc && (out[c.k] === undefined)) throw new BadRequestException(`Line ${i + 1} — ${c.label} is required`);
        lines!.push(out);
      });
    }
    if (def.lines?.required && !(lines ?? []).length) throw new BadRequestException(`Add at least one line under "${def.lines.title}"`);
    let status: string | null = cur?.status ?? def.statuses?.[0] ?? null;
    if (body?.status !== undefined && def.statuses) {
      if (!def.statuses.includes(body.status)) throw new BadRequestException(`Status must be one of ${def.statuses.join(', ')}`);
      status = body.status;
    }
    // links must exist in this workspace
    const { head, line } = this.refFields(def);
    const maps = new Map<string, Map<string, { label: string; extra?: any }>>();
    const refs = new Map<string, string[]>();
    const add = (ref: string, v: any) => { if (v) refs.set(ref, [...(refs.get(ref) ?? []), ...(Array.isArray(v) ? v : [v])]); };
    for (const f of head) add(f.ref!, data[f.k]);
    for (const l of lines ?? []) for (const c of line) add(c.ref!, l[c.k]);
    for (const [ref, ids] of refs) maps.set(ref, await this.labels(tenantId, ref, ids));
    const check = (f: FieldDef, v: any, where: string) => {
      for (const id of Array.isArray(v) ? v : v ? [v] : []) if (!maps.get(f.ref!)?.has(id)) throw new NotFoundException(`${where}${f.label} not found or access denied`);
    };
    for (const f of head) check(f, data[f.k], '');
    (lines ?? []).forEach((l, i) => { for (const c of line) check(c, l[c.k], `Line ${i + 1} — `); });
    // copy unit of the product / BOQ item into the line
    for (const l of lines ?? []) {
      const p = l.product ? maps.get('proc.product')?.get(l.product)?.extra : l.boqItem ? maps.get('boq')?.get(l.boqItem)?.extra : null;
      if (p && def.lines!.cols.some((c) => c.k === 'unit' && c.calc)) l.unit = p.unit ?? null;
    }
    return { data, lines, status, maps };
  }

  /** line amounts and document totals */
  private totals(def: EntityDef, data: any, lines: any[] | undefined): number | null {
    const cols = def.lines?.cols ?? [];
    if (cols.some((c) => c.k === 'amount' && c.calc)) {
      let sub = 0;
      for (const l of lines ?? []) {
        // a provisional-sum line (Task 19 follow-up): the amount was entered directly and must not
        // be overwritten by qty × rate here — see the project.progress validate() block above.
        if (l.isPS) { l.amount = r2(num(l.amount)); sub += l.amount; continue; }
        l.amount = l.rate != null && l.qty != null ? r2(Math.round(l.qty * 1000) * Math.round(l.rate * 100) / 100000) : null; sub += num(l.amount);
      }
      data.subTotal = r2(sub);
      if (def.fields.some((f) => f.k === 'vatPct')) { data.vat = r2(sub * num(data.vatPct) / 100); return r2(sub + data.vat); }
      return r2(sub);
    }
    for (const k of ['amount', 'principal', 'cost']) if (def.fields.some((f) => f.k === k) && data[k] != null) return num(data[k]);
    return null;
  }

  // ---------------------------------------------------------------- stock
  /** "warehouse|product" → quantity, from POSTED stock documents */
  async stock(tenantId: string, exceptId?: string): Promise<Map<string, number>> {
    const docs = ((await this.prisma.erpRecord.findMany({ where: { tenantId, entity: { in: STOCK_ENTITIES }, status: 'POSTED' } })) as any[]).filter((d) => d.id !== exceptId);
    const m = new Map<string, number>();
    for (const d of docs) for (const [wh, sign] of this.moves(d.entity, d.data)) for (const l of d.lines ?? []) {
      const k = `${wh}|${l.product}`;
      m.set(k, r2((m.get(k) ?? 0) + sign * num(l.qty)));
    }
    return m;
  }
  /** which warehouse a stock document adds to (+1) or takes from (−1) */
  moves(entity: string, d: any): [string, number][] {
    if (entity === 'proc.grn') return [[d.warehouse, 1]];
    if (entity === 'proc.transfer') return [[d.fromWarehouse, -1], [d.toWarehouse, 1]];
    if (entity === 'proc.return') return [[d.warehouse, d.type === 'TO_VENDOR' ? -1 : 1]];
    return [[d.warehouse, -1]]; // dispatch, petty-contractor issue
  }

  // ---------------------------------------------------------------- rules per document
  private async before(tenantId: string, def: EntityDef, m: { data: any; lines?: any[]; status: string | null; maps: Map<string, Map<string, any>> }, cur: any | null) {
    const d = m.data;
    const key = def.key;
    const ex = (ref: string, id: string) => m.maps.get(ref)?.get(id)?.extra;
    if (key === 'proc.transfer' && d.fromWarehouse === d.toWarehouse) throw new BadRequestException('From and To warehouse are the same');
    if (key === 'proc.return' && d.type === 'TO_VENDOR' && !d.vendor) throw new BadRequestException('Choose the vendor for a return to vendor');
    if (key === 'proc.series') {
      const twin = (await this.raw(tenantId, key)).find((r) => r.data.docType === d.docType && r.id !== cur?.id);
      if (twin) throw new ConflictException('This document already has a number series — edit that one');
    }
    if (key === 'proc.quotation') {
      const twin = (await this.raw(tenantId, key)).find((r) => r.data.rfq === d.rfq && r.data.vendor === d.vendor && r.id !== cur?.id);
      if (twin) throw new ConflictException(`This vendor already has quotation ${twin.number} for this RFQ — edit that one`);
    }
    if ((key === 'proc.grn' || key === 'proc.proforma') && d.po) {
      const po = await this.prisma.erpRecord.findFirst({ where: { id: d.po, tenantId, entity: 'proc.po' } }) as any;
      if (po.status === 'DRAFT' || po.status === 'CANCELLED') throw new BadRequestException(`Purchase order ${po.number} is ${po.status} — issue it first`);
      if (!d.vendor) d.vendor = po.data.vendor;
      if (key === 'proc.grn' && m.status === 'POSTED') {
        const got = new Map<string, number>();
        for (const g of (await this.raw(tenantId, 'proc.grn', { status: 'POSTED' })).filter((g) => g.data.po === d.po && g.id !== cur?.id)) for (const l of g.lines ?? []) got.set(l.product, (got.get(l.product) ?? 0) + num(l.qty));
        for (const l of m.lines ?? []) {
          const ordered = (po.lines ?? []).filter((x: any) => x.product === l.product).reduce((s: number, x: any) => s + num(x.qty), 0);
          const name = m.maps.get('proc.product')?.get(l.product)?.label;
          if (!ordered) throw new BadRequestException(`${name} is not on purchase order ${po.number}`);
          if ((got.get(l.product) ?? 0) + num(l.qty) > ordered + 1e-9) throw new BadRequestException(`${name}: receiving ${l.qty} would exceed the ordered quantity ${ordered} (already received ${got.get(l.product) ?? 0})`);
        }
      }
    }
    if (STOCK_ENTITIES.includes(key) && m.status === 'POSTED') {
      const out = this.moves(key, d).filter(([, s]) => s < 0);
      if (out.length) {
        const have = await this.stock(tenantId, cur?.id);
        const need = new Map<string, number>();
        for (const l of m.lines ?? []) need.set(l.product, (need.get(l.product) ?? 0) + num(l.qty));
        for (const [wh] of out) for (const [p, q] of need) {
          const avail = have.get(`${wh}|${p}`) ?? 0;
          if (q > avail + 1e-9) throw new BadRequestException(`Not enough stock of ${m.maps.get('proc.product')?.get(p)?.label}: ${avail} available in ${m.maps.get('proc.warehouse')?.get(wh)?.label}, ${q} needed`);
        }
      }
    }
    if (STOCK_ENTITIES.includes(key) && cur?.status === 'POSTED' && m.status !== 'POSTED') {
      const have = await this.stock(tenantId, cur.id);
      for (const [wh, s] of this.moves(key, cur.data)) if (s > 0) for (const l of cur.lines ?? []) {
        if ((have.get(`${wh}|${l.product}`) ?? 0) < -1e-9) throw new BadRequestException('This document cannot go back to DRAFT: stock it brought in has already been issued or transferred');
      }
    }
    if (key === 'fleet.maintenance') d.cost = r2(num(d.partsCost) + num(d.labourCost));
    if (key === 'fleet.log') {
      if (d.km == null && d.startMeter != null && d.endMeter != null) {
        if (d.endMeter < d.startMeter) throw new BadRequestException('End meter is less than start meter');
        d.km = r2(d.endMeter - d.startMeter);
      }
      if (d.earning == null) { const v = ex('fleet.vehicle', d.vehicle) ?? {}; const e = r2(num(d.hours) * num(v.hourlyRate) + num(d.km) * num(v.kmRate)); if (e) d.earning = e; }
    }
    if (key === 'fleet.allowance' && d.amount == null) d.amount = r2(num(d.qty) * num(d.rate));
    if (key === 'fleet.fuel') {
      if (!(num(d.litres) > 0)) throw new BadRequestException('Litres must be more than 0');
      const allFills = (await this.raw(tenantId, 'fleet.fuel')).filter((r) => r.id !== cur?.id);
      if (d.rate == null) {
        // blank rate (e.g. a driver who doesn't see rates) = the last known rate, this vehicle first
        const byDate = (l: any[]) => l.filter((r) => r.data.rate != null && r.data.rate !== '').sort((a, b) => String(b.data.date).localeCompare(String(a.data.date)));
        const last = byDate(allFills.filter((r) => r.data.vehicle === d.vehicle))[0] ?? byDate(allFills)[0];
        if (last) d.rate = Number(last.data.rate);
      }
      if (d.amount == null && d.rate != null) d.amount = r2(num(d.litres) * num(d.rate));
      if (d.fullTank == null) d.fullTank = true;
      const v = ex('fleet.vehicle', d.vehicle) ?? {};
      const others: FuelFill[] = allFills.filter((r) => r.data.vehicle === d.vehicle).map(fuelFill);
      const me = '__this__';
      const res = checkFills(fuelVehicle(v), [...others, fuelFill({ id: me, data: d })]).get(me)!;
      d.check = res.flags.length ? res.flags.join(' · ') : 'OK';
      d.consumption = res.consumption != null ? `${res.consumption} ${consumptionUnit(fuelVehicle(v))}` : '';
    }
    if (key === 'project.dailyReport' && d.totalManpower == null) {
      d.totalManpower = num(d.mason) + num(d.labour) + num(d.welder) + num(d.driver) + num(d.supervisor);
    }
    if (key === 'fleet.movement' && d.to && d.to < d.from) throw new BadRequestException('"To" is before "From"');
    if (key === 'project.activity' && d.plannedEnd < d.plannedStart) throw new BadRequestException('Planned finish is before planned start');
    if (key === 'project.progress') {
      // running bill: one line per BOQ item, rate always the BOQ rate (never typed).
      // A provisional-sum item (paid at actual cost) is entered by amount instead: the value typed
      // into the quantity box is taken as the amount, qty/rate are zeroed, and totals() (below)
      // keeps the typed amount instead of recomputing qty × rate.
      const seen = new Set<string>();
      const entered = new Map<any, number>(); // line -> the value the user actually typed, before PS reinterpretation
      for (const l of m.lines ?? []) {
        const b = ex('boq', l.boqItem);
        const name = m.maps.get('boq')?.get(l.boqItem)?.label ?? 'A BOQ item';
        if (b.projectId !== d.project) throw new BadRequestException('A BOQ item of another project was chosen');
        if (b.isHeading) throw new BadRequestException(`${name} is a heading, not a work item`);
        if (seen.has(l.boqItem)) throw new BadRequestException(`${name} appears twice in this bill — enter it once`);
        seen.add(l.boqItem);
        entered.set(l, num(l.qty));
        if (b.isProvisionalSum) { l.isPS = true; l.amount = r2(num(l.qty)); l.qty = 0; l.rate = null; }
        else { l.rate = b.rate; }
      }
      if (m.lines) m.lines.splice(0, m.lines.length, ...m.lines.filter((l) => (entered.get(l) ?? num(l.qty)) !== 0 || l.remarks));
      if (!(m.lines ?? []).length) throw new BadRequestException('Enter a quantity (or, for a provisional-sum item, an amount) for at least one BOQ item');
      if (d.ipcNo == null) {
        const n = (await this.raw(tenantId, key)).filter((r) => r.data.project === d.project && r.id !== cur?.id).length + 1;
        d.ipcNo = `IPC-${String(n).padStart(2, '0')}`;
      }
    }
    if (key === 'project.insurance' && d.expiryDate < d.startDate) throw new BadRequestException('Cover "to" date is before the "from" date');
    if (key === 'project.pettybill') {
      const gross = (m.lines ?? []).reduce((s, l) => s + r2(num(l.qty) * num(l.rate)), 0);
      d.payable = r2(gross - gross * num(d.retentionPct) / 100 - gross * num(d.tdsPct) / 100 - num(d.materialRecovery));
    }
    if (key === 'hr.payroll') {
      if (d.toDate < d.fromDate) throw new BadRequestException('Period "to" is before "from"');
      // Task 37: pro-rata for days paid (SBD GCC — daily-wage workers' SSF pro-rata for the days worked);
      // 30 days (the default) = the full month, exactly as before. Minimum remuneration check per line.
      const minBasic = d.minBasic == null ? 12170 : num(d.minBasic), minTotal = d.minTotal == null ? 19550 : num(d.minTotal);
      for (const l of m.lines ?? []) {
        const days = l.days == null || l.days === '' ? 30 : Math.max(0, num(l.days));
        const f = days >= 30 ? 1 : days / 30;
        l.earnedBasic = r2(num(l.basic) * f);
        l.ssfEmployee = r2(l.earnedBasic * num(d.ssfEmployeePct) / 100);
        l.ssfEmployer = r2(l.earnedBasic * num(d.ssfEmployerPct) / 100);
        l.net = r2(l.earnedBasic + num(l.allowance) * f + num(l.otherAllowance) - l.ssfEmployee - num(l.tax) - num(l.deduction));
        const short: string[] = [];
        if (minBasic > 0 && num(l.basic) < minBasic) short.push(`basic below Rs ${minBasic.toLocaleString('en-IN')}`);
        if (minTotal > 0 && num(l.basic) + num(l.allowance) < minTotal) short.push(`basic + allowance below Rs ${minTotal.toLocaleString('en-IN')}`);
        l.wageCheck = short.length ? '⚠ ' + short.join('; ') + ' (monthly rate)' : 'OK';
      }
      d.totalNet = r2((m.lines ?? []).reduce((s, l) => s + l.net, 0));
      d.totalSsf = r2((m.lines ?? []).reduce((s, l) => s + l.ssfEmployee + l.ssfEmployer, 0));
    }
    if (key === 'bank.loan') d.outstanding = r2(num(d.principal) - (m.lines ?? []).reduce((s, l) => s + num(l.principalPaid), 0));
    if (key === 'bank.lc') {
      if (d.expiryDate < d.openDate) throw new BadRequestException('Expiry date is before the opening date');
      if (d.marginAmount == null && d.marginPct != null) d.marginAmount = r2(num(d.amount) * d.marginPct / 100);
      if (d.dueDate == null && d.lcType !== 'SIGHT' && d.shipmentDate && d.usanceDays != null) d.dueDate = new Date(new Date(d.shipmentDate).getTime() + d.usanceDays * DAY).toISOString().slice(0, 10);
    }
    for (const f of def.fields) {
      if (f.ref === 'bank' && d[f.k] && d.company && ex('bank', d[f.k])?.companyId !== d.company) throw new BadRequestException(`${f.label}: this bank is in another company's bank list`);
    }
  }

  private async after(tenantId: string, key: string, r: any) {
    const d = r.data;
    if (key === 'proc.grn' && d.po) {
      const po = await this.prisma.erpRecord.findFirst({ where: { id: d.po, tenantId, entity: 'proc.po' } }) as any;
      if (po && ['ISSUED', 'PARTIAL', 'RECEIVED'].includes(po.status)) {
        const got = new Map<string, number>();
        for (const g of (await this.raw(tenantId, 'proc.grn', { status: 'POSTED' })).filter((g) => g.data.po === d.po)) for (const l of g.lines ?? []) got.set(l.product, (got.get(l.product) ?? 0) + num(l.qty));
        const ordered = new Map<string, number>();
        for (const l of po.lines ?? []) ordered.set(l.product, (ordered.get(l.product) ?? 0) + num(l.qty));
        const all = [...ordered].every(([p, q]) => (got.get(p) ?? 0) >= q - 1e-9);
        const status = all ? 'RECEIVED' : got.size ? 'PARTIAL' : 'ISSUED';
        if (status !== po.status) await this.prisma.erpRecord.update({ where: { id: po.id }, data: { status } });
      }
    }
    if (key === 'project.eot' && r.status === 'APPROVED' && d.newCompletionDate) {
      await this.prisma.project.updateMany({ where: { id: d.project, tenantId }, data: { revisedCompletionDate: new Date(d.newCompletionDate) } });
    }
    if (key === 'hr.payroll' && r.status === 'PAID') {
      const emp = new Set((r.lines ?? []).filter((l: any) => num(l.otherAllowance) > 0).map((l: any) => l.employee));
      for (const a of await this.raw(tenantId, 'fleet.allowance')) {
        if (!a.data.paid && emp.has(a.data.employee) && a.data.date >= d.fromDate && a.data.date <= d.toDate) await this.prisma.erpRecord.update({ where: { id: a.id }, data: { data: { ...a.data, paid: true } } });
      }
    }
  }

  // ---------------------------------------------------------------- write
  private async nextNumber(tenantId: string, def: EntityDef): Promise<string> {
    const series: any = (await this.raw(tenantId, 'proc.series')).find((s) => s.data.docType === def.key);
    const prefix = series?.data.prefix ?? def.series!;
    const pad = Math.min(10, Math.max(1, num(series?.data.padding) || 4));
    const used = new Set((await this.raw(tenantId, def.key)).map((r) => r.number));
    let n = series ? Math.max(1, num(series.data.nextNumber)) : used.size + 1;
    while (used.has(`${prefix}-${String(n).padStart(pad, '0')}`)) n++;
    if (series) await this.prisma.erpRecord.update({ where: { id: series.id }, data: { data: { ...series.data, nextNumber: n + 1 } } });
    return `${prefix}-${String(n).padStart(pad, '0')}`;
  }

  private columns(data: any, total: number | null) {
    const d = data.date ?? data.startDate ?? data.openDate ?? data.appliedDate ?? data.fromDate ?? null;
    return { companyId: data.company ?? null, projectId: data.project ?? null, date: d ? new Date(d) : null, total };
  }

  async create(user: ErpUser, key: string, body: any) {
    const def = await this.def(user, key);
    return (await this.view(user, def, [await this.createRaw(user, def, body)]))[0];
  }
  /** used by create() and by the automatic steps (RFQ from requisition, PO from quotation …) */
  async createRaw(user: ErpUser, def: EntityDef, body: any) {
    const m = await this.validate(user.tenantId, def, body, null);
    await this.before(user.tenantId, def, m, null);
    const total = this.totals(def, m.data, m.lines);
    // Task 26: a Data Entry user's record starts "pending" — a department/module director must
    // check it, then the Owner (or Super Admin) gives the final approval, before it's final.
    // Stored inside `data` itself (no schema change) so every entity gets this for free.
    if (NEEDS_APPROVAL_ROLES.includes(user.role)) {
      m.data = { ...m.data, __approval: { state: 'pending', createdBy: user.userId, createdAt: new Date().toISOString() } };
    }
    const r = await this.prisma.erpRecord.create({
      data: { tenantId: user.tenantId, entity: def.key, number: def.series ? await this.nextNumber(user.tenantId, def) : null, status: m.status, data: m.data, lines: m.lines ?? undefined, createdBy: user.userId, ...this.columns(m.data, total) },
    });
    await this.after(user.tenantId, def.key, r);
    return (await this.decorate(user.tenantId, def, [r]))[0];
  }

  /** Task 26: director "check" or Owner/Super-Admin "approve"/"reject" on a Data-Entry-posted
   *  record. Reject can happen at either stage and sends it back to `rejected` with a note so the
   *  Data Entry user knows what to fix (nothing is deleted — they edit and it goes to Check again
   *  automatically, see the re-check rule below). */
  async review(user: ErpUser, key: string, id: string, action: 'check' | 'approve' | 'reject', note?: string) {
    const def = await this.def(user, key);
    const cur: any = await this.prisma.erpRecord.findFirst({ where: { id, tenantId: user.tenantId, entity: key } });
    if (!cur) throw new NotFoundException(`${def.one} not found or access denied`);
    const approval = (cur.data as any)?.__approval;
    if (!approval) throw new BadRequestException('This record was not posted by a Data Entry user — there is nothing to review');
    if (action === 'check') {
      if (!CAN_CHECK_ERP.includes(user.role)) throw new ForbiddenException('Only a Director or the Owner can check a Data Entry record');
      if (approval.state !== 'pending') throw new BadRequestException(`Already ${approval.state}`);
      approval.state = 'checked'; approval.checkedBy = user.userId; approval.checkedAt = new Date().toISOString();
    } else if (action === 'approve') {
      if (!CAN_APPROVE_ERP.includes(user.role)) throw new ForbiddenException('Only the workspace Owner or Super Admin can give final approval');
      if (!['pending', 'checked'].includes(approval.state)) throw new BadRequestException(`Already ${approval.state}`);
      approval.state = 'approved'; approval.approvedBy = user.userId; approval.approvedAt = new Date().toISOString();
    } else if (action === 'reject') {
      if (!CAN_CHECK_ERP.includes(user.role)) throw new ForbiddenException('Only a Director or the Owner can reject a Data Entry record');
      if (!['pending', 'checked'].includes(approval.state)) throw new BadRequestException(`Already ${approval.state}`);
      approval.state = 'rejected'; approval.rejectedBy = user.userId; approval.rejectedAt = new Date().toISOString(); approval.note = note || null;
    } else {
      throw new BadRequestException('Unknown review action');
    }
    const data = { ...(cur.data as any), __approval: approval };
    const r = await this.prisma.erpRecord.update({ where: { id }, data: { data } });
    return (await this.decorate(user.tenantId, def, [r]))[0];
  }

  async update(user: ErpUser, key: string, id: string, body: any) {
    const def = await this.def(user, key);
    const cur: any = await this.prisma.erpRecord.findFirst({ where: { id, tenantId: user.tenantId, entity: key } });
    if (!cur) throw new NotFoundException(`${def.one} not found or access denied`);
    if (STOCK_ENTITIES.includes(key) && cur.status === 'POSTED' && body?.status !== 'DRAFT' && (body?.lines !== undefined || body?.data !== undefined)) {
      const changed = JSON.stringify(body.lines ?? cur.lines) !== JSON.stringify(cur.lines) || this.moves(key, { ...cur.data, ...(body.data ?? {}) }).join() !== this.moves(key, cur.data).join();
      if (changed) throw new BadRequestException('This document is POSTED. Set the status back to DRAFT to change items or warehouses.');
    }
    if (Array.isArray(body?.lines) && Array.isArray(cur.lines) && def.lines && (await this.limited(user))) {
      // limited view never saw the rates — keep the ones already on each line
      const keep = def.lines.cols.filter(ErpService.hidden).map((f) => f.k);
      body = { ...body, lines: body.lines.map((l: any, i: number) => ({ ...Object.fromEntries(keep.map((k) => [k, cur.lines[i]?.[k]])), ...l })) };
    }
    const m = await this.validate(user.tenantId, def, body, cur);
    // Task 26: editing a rejected (or pending) Data-Entry record resends it for review instead of
    // silently keeping the old reviewer's decision attached to new content.
    const priorApproval = (cur.data as any)?.__approval;
    if (priorApproval && body?.data !== undefined) {
      m.data = { ...m.data, __approval: { state: 'pending', createdBy: priorApproval.createdBy, createdAt: priorApproval.createdAt, editedAt: new Date().toISOString() } };
    }
    await this.before(user.tenantId, def, m, cur);
    const total = this.totals(def, m.data, m.lines);
    const r = await this.prisma.erpRecord.update({ where: { id }, data: { status: m.status, data: m.data, lines: m.lines ?? undefined, ...this.columns(m.data, total) } });
    await this.after(user.tenantId, key, r);
    return (await this.view(user, def, await this.decorate(user.tenantId, def, [r])))[0];
  }

  async remove(user: ErpUser, key: string, id: string) {
    const def = await this.def(user, key);
    if (!CAN_DELETE_ERP.includes(user.role)) throw new ForbiddenException('Only the Owner or a Director can delete');
    const cur: any = await this.prisma.erpRecord.findFirst({ where: { id, tenantId: user.tenantId, entity: key } });
    if (!cur) throw new NotFoundException(`${def.one} not found or access denied`);
    if (STOCK_ENTITIES.includes(key) && cur.status === 'POSTED') throw new ConflictException('A POSTED stock document cannot be deleted — set it back to DRAFT first');
    // is it used by another record?
    for (const other of ENTITIES) {
      const { head, line } = this.refFields(other);
      const hf = head.filter((f) => f.ref === key);
      const lf = line.filter((f) => f.ref === key);
      if (!hf.length && !lf.length) continue;
      const used = (await this.raw(user.tenantId, other.key)).find((r) => r.id !== id && (hf.some((f) => [r.data[f.k]].flat().includes(id)) || (r.lines ?? []).some((l: any) => lf.some((f) => l[f.k] === id))));
      if (used) throw new ConflictException(`This ${def.one} is used by ${other.one} ${used.number ?? this.label(other, used)} — it cannot be deleted`);
    }
    await this.prisma.erpRecord.delete({ where: { id } });
    return { deleted: true, id };
  }
}
