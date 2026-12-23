import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { daysTo, ErpService, ErpUser, fuelFill, fuelVehicle, num, r2 } from './erp.service';
import { checkFills, consumptionUnit, isHours } from './fuel-check';
import { ENTITIES, entityDef, MENUS, moduleOf } from './erp.registry';
import { AccessService } from '../access/access.service';
import { nptToday } from '../common/nepal-time';
import { WpiService } from '../wpi/wpi.service';
import { fyStart } from '../qualification/engine/fiscal-year';

type Row = Record<string, any>;
export interface Table { title: string; columns: { k: string; label: string; num?: boolean }[]; rows: Row[]; note?: string }
export interface Report { title: string; cards?: { label: string; value: string | number; hint?: string; tone?: string }[]; tables: Table[]; chart?: any; actions?: { label: string; action: string; body: any }[]; note?: string }
const today = () => nptToday(); // Nepal Time
const c = (k: string, label: string, isNum = false) => ({ k, label, num: isNum });
const OPEN_G = ['REQUESTED', 'ACTIVE'];
const COUNTED = ['SUBMITTED', 'APPROVED'];
const money = (v: number) => 'Rs ' + Math.round(v).toLocaleString('en-IN');

/** The automatic steps between documents ("actions") and the calculated pages ("reports"). */
@Injectable()
export class ErpFlowService {
  constructor(private erp: ErpService, private access: AccessService, private wpi: WpiService) {}

  /** Task 36: same WPI multiplier the qualification engine uses (qualification.service.ts) — a fiscal
   *  year's amount × this = today's prices. Newer years than the table → 1; unknown → null. */
  private wpiFactor(fy: string | null | undefined): number | null {
    if (!fy) return null;
    const hist = this.wpi.getWpiForYear(fy), cur = this.wpi.getCurrentWpi();
    if (hist > 0 && cur > 0) return cur / hist;
    const s = fyStart(fy);
    return s !== null && s >= 2081 ? 1 : null;
  }
  private get db() { return this.erp.prisma; }

  private async rec(user: ErpUser, entity: string, id: string) {
    const r: any = await this.db.erpRecord.findFirst({ where: { id, tenantId: user.tenantId, entity } });
    if (!r) throw new NotFoundException(`${entityDef(entity)!.one} not found or access denied`);
    return r;
  }
  private async names(t: string, ref: string, ids: string[]) {
    const m = await this.erp.labels(t, ref, ids);
    return (id: string) => m.get(id)?.label ?? '';
  }

  // ================================================================ ACTIONS
  async action(user: ErpUser, name: string, body: any): Promise<{ message: string; goto?: { menu: string; entity: string; id: string }; open?: string }> {
    const t = user.tenantId;
    switch (name) {
      case 'make-rfq': {
        const req = await this.rec(user, 'proc.requisition', body.id);
        await this.erp.def(user, 'proc.rfq');
        if (req.status !== 'APPROVED') throw new BadRequestException('Only an APPROVED requisition can become an RFQ');
        const vendors = (await this.erp.raw(t, 'proc.vendor')).map((v) => v.id);
        if (!vendors.length) throw new BadRequestException('Add at least one vendor first (Vendor Management)');
        const rfq = await this.erp.createRaw(user, entityDef('proc.rfq')!, {
          data: { date: today(), subject: req.data.purpose ?? `Materials for ${req.number}`, requisition: req.id, project: req.data.project, vendors },
          lines: (req.lines ?? []).map((l: any) => ({ product: l.product, qty: l.qty, remarks: l.remarks })),
        });
        return { message: `RFQ ${rfq.number} created from ${req.number} with all ${vendors.length} vendor(s) — untick the ones you do not want, then email them.`, goto: { menu: 'proc.rfq', entity: 'proc.rfq', id: rfq.id } };
      }
      case 'email-rfq': {
        const rfq = await this.rec(user, 'proc.rfq', body.id);
        const vs = (await this.erp.raw(t, 'proc.vendor')).filter((v) => (rfq.data.vendors ?? []).includes(v.id));
        const mails = vs.map((v) => v.data.email).filter(Boolean);
        if (!mails.length) throw new BadRequestException('None of the chosen vendors has an email address — add emails in Vendor Management');
        const pn = await this.names(t, 'proc.product', (rfq.lines ?? []).map((l: any) => l.product));
        const text = [
          'Dear Sir/Madam,', '', `Please send your best rates (excluding VAT) for the following items${rfq.data.dueDate ? ' by ' + rfq.data.dueDate : ''}:`, '',
          ...(rfq.lines ?? []).map((l: any, i: number) => `${i + 1}. ${pn(l.product)} — ${l.qty} ${l.unit ?? ''}`), '',
          rfq.data.terms ? `Terms: ${rfq.data.terms}` : '', `Reference: ${rfq.number}`, '', 'Thank you.',
        ].filter((x) => x !== null).join('\n');
        if (rfq.status === 'DRAFT') await this.db.erpRecord.update({ where: { id: rfq.id }, data: { status: 'SENT' } });
        const missing = vs.filter((v) => !v.data.email).map((v) => v.data.name);
        return {
          message: `Your mail program opens with ${mails.length} vendor(s) in BCC — check it and press Send.${missing.length ? ' No email on file for: ' + missing.join(', ') + '.' : ''} The RFQ is marked SENT.`,
          open: `mailto:?bcc=${encodeURIComponent(mails.join(','))}&subject=${encodeURIComponent(`Request for Quotation ${rfq.number}${rfq.data.subject ? ' — ' + rfq.data.subject : ''}`)}&body=${encodeURIComponent(text)}`,
        };
      }
      case 'award': {
        const q = await this.rec(user, 'proc.quotation', body.id);
        await this.erp.def(user, 'proc.po');
        const rfq = await this.rec(user, 'proc.rfq', q.data.rfq);
        if (rfq.status === 'AWARDED') throw new ConflictException(`RFQ ${rfq.number} is already awarded`);
        const req: any = rfq.data.requisition ? await this.db.erpRecord.findFirst({ where: { id: rfq.data.requisition, tenantId: t } }) : null;
        const po = await this.erp.createRaw(user, entityDef('proc.po')!, {
          data: { date: today(), vendor: q.data.vendor, subject: rfq.data.subject, project: rfq.data.project ?? req?.data.project, warehouse: req?.data.warehouse, quotation: q.id, rfq: rfq.id,
            paymentTerms: q.data.paymentTerms, vatPct: q.data.vatPct ?? 13 },
          lines: (q.lines ?? []).filter((l: any) => l.rate != null).map((l: any) => ({ product: l.product, qty: l.qty, rate: l.rate })),
        });
        for (const o of (await this.erp.raw(t, 'proc.quotation')).filter((o) => o.data.rfq === rfq.id)) await this.db.erpRecord.update({ where: { id: o.id }, data: { status: o.id === q.id ? 'AWARDED' : 'REJECTED' } });
        await this.db.erpRecord.update({ where: { id: rfq.id }, data: { status: 'AWARDED' } });
        if (req && ['APPROVED', 'SUBMITTED'].includes(req.status)) await this.db.erpRecord.update({ where: { id: req.id }, data: { status: 'ORDERED' } });
        return { message: `Awarded. Purchase order ${po.number} was created as a DRAFT — check it and set it to ISSUED.`, goto: { menu: 'proc.po', entity: 'proc.po', id: po.id } };
      }
      case 'make-grn': {
        const po = await this.rec(user, 'proc.po', body.id);
        await this.erp.def(user, 'proc.grn');
        if (!po.data.warehouse) throw new BadRequestException('Choose "Deliver to warehouse" on the purchase order first');
        const got = new Map<string, number>();
        for (const g of (await this.erp.raw(t, 'proc.grn', { status: 'POSTED' })).filter((g) => g.data.po === po.id)) for (const l of g.lines ?? []) got.set(l.product, (got.get(l.product) ?? 0) + num(l.qty));
        const lines = (po.lines ?? []).map((l: any) => ({ product: l.product, qty: r2(num(l.qty) - (got.get(l.product) ?? 0)), rate: l.rate })).filter((l: any) => l.qty > 0);
        if (!lines.length) throw new BadRequestException('Everything on this purchase order has been received');
        const grn = await this.erp.createRaw(user, entityDef('proc.grn')!, { data: { date: today(), po: po.id, warehouse: po.data.warehouse }, lines });
        return { message: `GRN ${grn.number} prepared with the quantities still to receive — correct them to what actually arrived, then set the status to POSTED.`, goto: { menu: 'proc.grn', entity: 'proc.grn', id: grn.id } };
      }
      case 'make-proforma': {
        const po = await this.rec(user, 'proc.po', body.id);
        await this.erp.def(user, 'proc.proforma');
        const billed = (await this.erp.raw(t, 'proc.proforma')).filter((p) => p.data.po === po.id && p.status !== 'CANCELLED').reduce((s, p) => s + num(p.data.amount), 0);
        const left = r2(num(po.total) - billed);
        if (left <= 0) throw new BadRequestException('This purchase order is already fully invoiced');
        const pi = await this.erp.createRaw(user, entityDef('proc.proforma')!, { data: { po: po.id, date: today(), amount: left } });
        return { message: `Pro forma ${pi.number} created for the un-invoiced balance ${money(left)} — add the vendor's invoice number and the payment details.`, goto: { menu: 'proc.proforma', entity: 'proc.proforma', id: pi.id } };
      }
      case 'payroll-calc': {
        const p = await this.rec(user, 'hr.payroll', body.id);
        if (p.status !== 'DRAFT') throw new BadRequestException('Only a DRAFT payroll can be recalculated');
        const emps = (await this.erp.raw(t, 'hr.employee', { status: 'ACTIVE' })).filter((e) => !p.data.company || !e.data.company || e.data.company === p.data.company);
        if (!emps.length) throw new BadRequestException('No active employees found (Employee User Setup)');
        const allow = (await this.erp.raw(t, 'fleet.allowance')).filter((a) => !a.data.paid && a.data.date >= p.data.fromDate && a.data.date <= p.data.toDate);
        const old = new Map<string, any>((p.lines ?? []).map((l: any) => [l.employee, l]));
        const lines = emps.sort((a, b) => String(a.data.name).localeCompare(b.data.name)).map((e) => ({
          employee: e.id, days: old.get(e.id)?.days ?? 30, basic: num(e.data.basicSalary), allowance: num(e.data.allowance),
          otherAllowance: r2(allow.filter((a) => a.data.employee === e.id).reduce((s, a) => s + num(a.data.amount), 0)),
          tax: old.get(e.id)?.tax ?? 0, deduction: old.get(e.id)?.deduction ?? 0,
        }));
        const r = await this.erp.update(user, 'hr.payroll', p.id, { lines });
        return { message: `Salary sheet filled for ${lines.length} employee(s). Net pay ${money(num(r.data.totalNet))}. Type income tax (TDS) and deductions, then Save.`, goto: { menu: 'hr.payroll', entity: 'hr.payroll', id: p.id } };
      }
      case 'material-requisition': {
        await this.erp.def(user, 'proc.requisition');
        const plan = await this.materialPlan(user, body.project);
        const lines = plan.tables[0].rows.filter((r) => r.balance > 0).map((r) => ({ product: r._product, qty: r.balance }));
        if (!lines.length) throw new BadRequestException('Nothing to requisition — every material is already issued or in the site warehouse');
        const req = await this.erp.createRaw(user, entityDef('proc.requisition')!, { data: { date: today(), project: body.project, purpose: 'Balance materials from the material plan (BOQ × norms)' }, lines });
        return { message: `Requisition ${req.number} created for ${lines.length} material(s).`, goto: { menu: 'proc.requisition', entity: 'proc.requisition', id: req.id } };
      }
      case 'make-certificate': return this.makeCertificate(user, body.project);
      default: throw new NotFoundException(`Unknown action "${name}"`);
    }
  }

  /** Background link Project → Bolpatra: a completed project becomes an experience certificate. */
  private async makeCertificate(user: ErpUser, projectId: string) {
    const t = user.tenantId;
    const p: any = await this.db.project.findFirst({ where: { id: projectId, tenantId: t } });
    if (!p) throw new NotFoundException('Project not found or access denied');
    if (!['COMPLETED', 'HANDED_OVER', 'CLOSED'].includes(p.status)) throw new BadRequestException('Mark the project Completed first (Project Information)');
    const certId = `PRJ-${p.code}`;
    if (await this.db.certificate.findUnique({ where: { certificateId: certId } })) throw new ConflictException(`Certificate ${certId} already exists for this project`);
    // Nepali fiscal year starts in mid-July (1 Shrawan); the user should check the year on the certificate
    const fy = (d: Date) => { const bs = d.getUTCFullYear() + (d.getUTCMonth() > 6 || (d.getUTCMonth() === 6 && d.getUTCDate() >= 16) ? 57 : 56); return `${bs}/${String((bs + 1) % 100).padStart(2, '0')}`; };
    const done = p.actualCompletionDate ?? new Date();
    const boq = new Map<string, any>(((await this.db.boqItem.findMany({ where: { tenantId: t, projectId } })) as any[]).map((b) => [b.id, b]));
    const acts = new Map<string, { name: string; unit: string; fiscalYear: string; quantity: number }>();
    let value = 0;
    for (const r of (await this.erp.raw(t, 'project.progress')).filter((r) => r.data.project === projectId && COUNTED.includes(r.status))) for (const l of r.lines ?? []) {
      const b = boq.get(l.boqItem); if (!b) continue;
      value += num(l.amount);
      const year = fy(new Date(r.data.date));
      const k = `${b.id}|${year}`;
      acts.set(k, { name: String(b.description).slice(0, 200), unit: b.unit ?? '', fiscalYear: year, quantity: r2((acts.get(k)?.quantity ?? 0) + num(l.qty)) });
    }
    const share = p.bidderType === 'JV' ? num((p.jvPartners as any[] ?? []).find((j) => j.companyId === p.companyId)?.share) || 100 : 100;
    const keyActivities = [...acts.values()].filter((a) => a.unit && a.quantity > 0).slice(0, 200);
    await this.db.certificate.create({
      data: {
        tenantId: t, companyId: p.companyId, certificateId: certId, projectName: p.name, employerName: p.client, contractAmount: p.contractAmount ?? 0,
        finalAmount: value > 0 ? r2(value) : p.contractAmount ?? undefined, fiscalYear: fy(new Date(done)), projectType: p.projectType ?? 'OTHER',
        activities: [...new Set(keyActivities.map((a) => a.name))], keyActivities: keyActivities.length ? keyActivities : undefined,
        verificationStatus: 'unverified', completionStatus: 'completed', jvShare: share, jvName: p.bidderType === 'JV' ? (p.jvPartners as any[] ?? []).map((j) => j.name).join(' – ') : undefined,
        startDate: p.startDate ?? undefined, completionDate: done,
      },
    });
    return { message: `Experience certificate ${certId} was added to Bolpatra → Certificates as "unverified" with ${keyActivities.length} key-activity quantities from the progress reports. Check the fiscal year and amounts against the employer's certificate.` };
  }

  // ================================================================ RUNNING BILL SHEET
  /**
   * The whole BOQ of a project for the progress report / IPC page, with the quantity already
   * billed in earlier SUBMITTED / APPROVED bills ("previous"). `exclude` = the bill being edited;
   * when it is given, only bills dated on or before it (and not created after it on the same day) count.
   */
  async boqSheet(user: ErpUser, projectId: string, exclude?: string) {
    if (!projectId) throw new BadRequestException('Choose the project');
    await this.erp.def(user, 'project.progress');
    const t = user.tenantId;
    const p: any = await this.db.project.findFirst({ where: { id: projectId, tenantId: t } });
    if (!p) throw new NotFoundException('Project not found or access denied');
    const items = ((await this.db.boqItem.findMany({ where: { tenantId: t, projectId } })) as any[]).sort((a, b) => a.sortOrder - b.sortOrder);
    const all = (await this.erp.raw(t, 'project.progress')).filter((r) => r.data.project === projectId);
    const me = exclude ? all.find((r) => r.id === exclude) : null;
    const before = (r: any) => !me || String(r.data.date) < String(me.data.date) || (String(r.data.date) === String(me.data.date) && +new Date(r.createdAt) < +new Date(me.createdAt));
    const earlier = all.filter((r) => r.id !== exclude && COUNTED.includes(r.status) && before(r))
      .sort((a, b) => String(a.data.date).localeCompare(String(b.data.date)));
    const prev = new Map<string, number>();
    const prevAmount = new Map<string, number>(); // provisional-sum items — amount already paid, not a quantity
    const r3 = (x: number) => Math.round(x * 1000) / 1000; // measurement-book quantities have 3 decimals
    for (const r of earlier) for (const l of r.lines ?? []) {
      if (l.isPS) prevAmount.set(l.boqItem, r2((prevAmount.get(l.boqItem) ?? 0) + num(l.amount)));
      else prev.set(l.boqItem, r3((prev.get(l.boqItem) ?? 0) + num(l.qty)));
    }
    const lim = await this.erp.limited(user);
    return {
      project: { id: p.id, code: p.code, name: p.name, client: p.client, contractNo: p.contractNo, location: p.location, contractAmount: lim ? null : num(p.contractAmount) || null,
        contractor: (await this.db.company.findFirst({ where: { id: p.companyId, tenantId: t } }))?.name ?? '' },
      items: items.map((b) => ({
        id: b.id, itemNo: b.itemNo ?? '', section: b.section ?? '', description: b.description, unit: b.unit ?? '', isHeading: !!b.isHeading,
        isProvisionalSum: !!b.isProvisionalSum,
        quantity: b.isHeading ? null : num(b.quantity), rate: b.isHeading || lim ? null : num(b.rate), prevQty: b.isHeading ? null : prev.get(b.id) ?? 0,
        prevAmount: b.isProvisionalSum && !lim ? prevAmount.get(b.id) ?? 0 : null,
      })),
      previousBills: earlier.map((r) => ({ id: r.id, number: r.number, ipcNo: r.data.ipcNo ?? '', date: r.data.date, status: r.status })),
      draftsNotCounted: all.filter((r) => r.id !== exclude && !COUNTED.includes(r.status)).length,
      nextIpcNo: `IPC-${String(all.filter((r) => r.id !== exclude).length + 1).padStart(2, '0')}`,
      limitedView: lim,
    };
  }

  // ================================================================ REPORTS
  async report(user: ErpUser, name: string, q: Row): Promise<Report> {
    await this.erp.needReport(user, name);
    const need = (k: string, what: string) => { if (!q[k]) throw new BadRequestException(`Choose the ${what}`); return q[k]; };
    switch (name) {
      case 'stock': return this.stockReport(user, q.warehouse);
      case 'compare': return this.compare(user, need('rfq', 'RFQ'));
      case 'payables': return this.payables(user);
      case 'fleet-expiry': return this.fleetExpiry(user);
      case 'fleet-where': return this.fleetWhere(user);
      case 'fleet-earnings': return this.fleetEarnings(user, q.from, q.to);
      case 'fleet-fuel': return this.fleetFuel(user, q.from, q.to);
      case 'material-plan': return this.materialPlan(user, need('project', 'project'));
      case 'progress': return this.progress(user, need('project', 'project'));
      case 'scurve': return this.scurve(user, need('project', 'project'));
      case 'portfolio': return this.portfolio(user);
      case 'doc-expiry': return this.docExpiry(user);
      case 'bidder-profile': return this.bidderProfile(user, need('company', 'company'));
      case 'ssf-statement': return this.ssfStatement(user, need('payroll', 'payroll month'));
      case 'ssf-ipc': return this.ssfIpc(user, need('ipc', 'running bill (IPC)'));
      case 'petty-materials': return this.pettyMaterials(user);
      case 'amortization': return this.amortization(user, need('loan', 'loan'));
      case 'finance': return this.finance(user);
      default: return this.bankLoan(user);
    }
  }

  private async stockReport(user: ErpUser, warehouse?: string): Promise<Report> {
    const t = user.tenantId;
    const stock = await this.erp.stock(t);
    const products = new Map((await this.erp.raw(t, 'proc.product')).map((p) => [p.id, p]));
    const whs = new Map((await this.erp.raw(t, 'proc.warehouse')).map((w) => [w.id, w]));
    const rate = new Map<string, number>();
    for (const g of (await this.erp.raw(t, 'proc.grn', { status: 'POSTED' })).sort((a, b) => String(a.data.date).localeCompare(b.data.date))) for (const l of g.lines ?? []) if (l.rate != null) rate.set(l.product, num(l.rate));
    const rows: Row[] = [];
    for (const [k, qty] of stock) {
      const [w, p] = k.split('|');
      if ((warehouse && w !== warehouse) || Math.abs(qty) < 1e-9) continue;
      const pr = products.get(p)?.data ?? {};
      const rt = rate.get(p) ?? num(pr.lastRate);
      const low = pr.reorderLevel != null && qty < num(pr.reorderLevel);
      rows.push({ warehouse: whs.get(w)?.data.name ?? '(deleted)', product: pr.name ?? '(deleted)', unit: pr.unit ?? '', qty, reorder: pr.reorderLevel ?? '', rate: rt, value: r2(qty * rt), note: low ? 'Below re-order level' : '', _tone: low ? 'warn' : '' });
    }
    rows.sort((a, b) => (a.warehouse + a.product).localeCompare(b.warehouse + b.product));
    return {
      title: 'Stock by warehouse',
      cards: [{ label: 'Stock lines', value: rows.length }, { label: 'Stock value', value: money(rows.reduce((s, r) => s + r.value, 0)), hint: 'at the latest received rate' },
        { label: 'Below re-order level', value: rows.filter((r) => r._tone).length, tone: rows.some((r) => r._tone) ? 'warn' : '' }],
      tables: [{ title: 'Stock', columns: [c('warehouse', 'Warehouse'), c('product', 'Product'), c('unit', 'Unit'), c('qty', 'In stock', true), c('reorder', 'Re-order level', true), c('rate', 'Rate', true), c('value', 'Value (NPR)', true), c('note', '')], rows,
        note: 'Stock = POSTED goods receipts + returns from site − dispatches − issues to petty contractors − returns to vendors ± transfers.' }],
    };
  }

  private async compare(user: ErpUser, rfqId: string): Promise<Report> {
    const t = user.tenantId;
    const rfq = await this.rec(user, 'proc.rfq', rfqId);
    const qs = (await this.erp.raw(t, 'proc.quotation')).filter((q) => q.data.rfq === rfqId);
    const vn = await this.names(t, 'proc.vendor', qs.map((q) => q.data.vendor));
    const pn = await this.names(t, 'proc.product', (rfq.lines ?? []).map((l: any) => l.product));
    const rateOf = (q: any, p: string) => (q.lines ?? []).find((l: any) => l.product === p)?.rate ?? null;
    const lowCount = new Map<string, number>();
    const rows = (rfq.lines ?? []).map((l: any) => {
      const rates = qs.map((q) => rateOf(q, l.product)).filter((x) => x != null) as number[];
      const low = rates.length ? Math.min(...rates) : null;
      const row: Row = { product: pn(l.product), unit: l.unit ?? '', qty: l.qty };
      for (const q of qs) {
        const r = rateOf(q, l.product);
        row['q_' + q.id] = r == null ? '—' : num(r).toLocaleString('en-IN', { minimumFractionDigits: 2 }) + (r === low && rates.length > 1 ? ' ✓' : '');
        if (r != null && r === low) lowCount.set(q.id, (lowCount.get(q.id) ?? 0) + 1);
      }
      return row;
    });
    const n = (rfq.lines ?? []).length;
    const totals = qs.map((q) => {
      const quoted = (rfq.lines ?? []).filter((l: any) => rateOf(q, l.product) != null).length;
      const sub = (rfq.lines ?? []).reduce((s: number, l: any) => s + num(l.qty) * num(rateOf(q, l.product)), 0);
      return { vendor: vn(q.data.vendor), quotation: q.number, quoted: `${quoted} of ${n}`, lowest: lowCount.get(q.id) ?? 0, sub: r2(sub), total: r2(sub * (1 + num(q.data.vatPct) / 100)),
        delivery: q.data.deliveryDays ?? '', terms: q.data.paymentTerms ?? '', status: q.status, _complete: quoted === n,
        _action: rfq.status === 'AWARDED' ? null : { label: 'Award → create PO', action: 'award', body: { id: q.id } } };
    }).sort((a, b) => a.sub - b.sub);
    const complete = totals.filter((x) => x._complete);
    if (complete.length) (complete[0] as Row)._tone = 'good';
    return {
      title: `Comparison — ${rfq.number}`,
      cards: [{ label: 'Quotations received', value: `${qs.length} of ${(rfq.data.vendors ?? []).length} vendors` }, { label: 'Lowest complete offer', value: complete.length ? money(complete[0].sub) : '—', hint: complete.length ? complete[0].vendor + ' (excl. VAT)' : 'no vendor quoted every item' },
        { label: 'RFQ status', value: rfq.status }],
      tables: [
        { title: 'Totals for the RFQ quantities (lowest first)', columns: [c('vendor', 'Vendor'), c('quotation', 'Quotation'), c('quoted', 'Items quoted'), c('lowest', 'Lowest on', true), c('sub', 'Total excl. VAT', true), c('total', 'Total incl. VAT', true), c('delivery', 'Delivery (days)', true), c('terms', 'Payment terms'), c('status', 'Status')], rows: totals,
          note: 'Totals use the RFQ quantities so vendors are compared like for like. The lowest total is highlighted only among vendors who quoted every item — price is not the only criterion; you decide the award.' },
        { title: 'Rates per item (✓ = lowest)', columns: [c('product', 'Item'), c('unit', 'Unit'), c('qty', 'Qty', true), ...qs.map((q) => c('q_' + q.id, vn(q.data.vendor)))], rows },
      ],
    };
  }

  private async payables(user: ErpUser): Promise<Report> {
    const t = user.tenantId;
    const pos = (await this.erp.raw(t, 'proc.po')).filter((p) => !['DRAFT', 'CANCELLED'].includes(p.status));
    const pis = (await this.erp.raw(t, 'proc.proforma')).filter((p) => p.status !== 'CANCELLED');
    const vn = await this.names(t, 'proc.vendor', pos.map((p) => p.data.vendor));
    const rows = pos.map((p) => {
      const mine = pis.filter((x) => x.data.po === p.id);
      const invoiced = mine.reduce((s, x) => s + num(x.data.amount), 0), paid = mine.reduce((s, x) => s + num(x.data.paidAmount), 0);
      return { po: p.number, vendor: vn(p.data.vendor), status: p.status, total: num(p.total), invoiced: r2(invoiced), paid: r2(paid), unpaid: r2(invoiced - paid), uninvoiced: r2(num(p.total) - invoiced) };
    });
    return { title: 'Payables', cards: [{ label: 'Invoiced, not yet paid', value: money(rows.reduce((s, r) => s + r.unpaid, 0)) }, { label: 'Ordered, not yet invoiced', value: money(rows.reduce((s, r) => s + Math.max(0, r.uninvoiced), 0)) }],
      tables: [{ title: 'By purchase order', columns: [c('po', 'PO'), c('vendor', 'Vendor'), c('status', 'Status'), c('total', 'PO total', true), c('invoiced', 'Invoiced', true), c('paid', 'Paid', true), c('unpaid', 'Unpaid', true), c('uninvoiced', 'Not invoiced', true)], rows }] };
  }

  private async docExpiry(user: ErpUser): Promise<Report> {
    const t = user.tenantId;
    const docs = await this.erp.raw(t, 'project.document');
    const pn = await this.names(t, 'project', docs.map((d: any) => d.data.project));
    const rows: Row[] = [];
    for (const x of docs) {
      if (!x.data.expiry) continue;
      const days = daysTo(x.data.expiry);
      if (days <= 60) rows.push({ project: pn(x.data.project), title: x.data.title, type: String(x.data.docType ?? '').replace(/_/g, ' ').toLowerCase(), expiry: x.data.expiry, days, _tone: days < 0 ? 'bad' : 'warn' });
    }
    rows.sort((a, b) => a.days - b.days);
    return { title: 'Expiring documents', cards: [
      { label: 'Already expired', value: rows.filter((r) => r.days < 0).length, tone: rows.some((r) => r.days < 0) ? 'bad' : '' },
      { label: 'Due in 60 days', value: rows.filter((r) => r.days >= 0).length }],
      tables: [{ title: 'Documents', columns: [c('project', 'Project'), c('title', 'Title'), c('type', 'Type'), c('expiry', 'Expiry'), c('days', 'Days left', true)], rows,
        note: 'Only documents with an expiry date entered on Document Management are shown here.' }] };
  }

  /** Task 43: for one payroll — SSF due vs deposited, and lines paid to bank accounts (GCC 48.1 / 48.2). */
  private ssfMatch(p: any) {
    const d = p.data ?? {}, lines: any[] = p.lines ?? [];
    const due = r2(lines.reduce((s2, l) => s2 + num(l.ssfEmployee) + num(l.ssfEmployer), 0));
    const deposited = d.ssfDepositedAmount == null || d.ssfDepositedAmount === '' ? 0 : r2(num(d.ssfDepositedAmount));
    const diff = r2(deposited - due);
    const ssfOk = !!deposited && Math.abs(diff) <= 1;
    const unpaid = lines.filter((l) => !l.payDate).length;
    const todo: string[] = [];
    if (!deposited) todo.push(`deposit SSF ${money(due)} and enter the voucher amount on the payroll`);
    else if (!ssfOk) todo.push(diff < 0 ? `SSF short by ${money(-diff)} — deposit the balance` : `SSF voucher is ${money(diff)} more than due — check the voucher`);
    if (unpaid) todo.push(`enter the bank payment date on ${unpaid} payroll line(s)`);
    if (!d.bankStatementRef) todo.push('enter the salary bank statement / transfer voucher reference');
    return {
      due, deposited, diff, ssfOk, unpaid, todo, ready: ssfOk && !unpaid && !!d.bankStatementRef,
      ssfText: !deposited ? `${money(due)} due (31% of basic earned)` : ssfOk ? `matches the ${money(due)} due${d.ssfDepositDate ? ' · deposited ' + d.ssfDepositDate : ''}` : `${money(due)} due — difference ${money(diff)}`,
      bankText: `${lines.length - unpaid} of ${lines.length} paid${d.bankStatementRef ? ' · statement ' + d.bankStatementRef : ''}`,
    };
  }

  /** Task 43: before submitting a running bill — the payrolls of this project for the bill's period, with SSF due
   *  vs deposited and bank payments (SBD GCC 48.1: the Annex-2 statement and the bank statement go with each
   *  monthly statement; GCC 48.2: the PM verifies them; unpaid amounts may be deducted and paid directly). */
  private async ssfIpc(user: ErpUser, ipcId: string): Promise<Report> {
    const t = user.tenantId;
    const ipc = await this.rec(user, 'project.progress', ipcId);
    const d = ipc.data ?? {};
    const to = d.periodTo || d.date || new Date().toISOString().slice(0, 10);
    const from = d.periodFrom || new Date(+new Date(to) - 62 * 86_400_000).toISOString().slice(0, 10);
    const payrolls = (await this.erp.raw(t, 'hr.payroll'))
      .filter((p: any) => p.data?.project === d.project && p.status !== 'CANCELLED')
      .filter((p: any) => (p.data?.toDate ?? '') >= from && (p.data?.fromDate ?? '9999') <= to)
      .sort((a: any, b: any) => String(a.data?.fromDate).localeCompare(String(b.data?.fromDate)));
    const rows = payrolls.map((p: any) => {
      const m = this.ssfMatch(p);
      return { month: p.data?.month ?? '', period: `${p.data?.fromDate ?? ''} → ${p.data?.toDate ?? ''}`, workers: (p.lines ?? []).length,
        net: r2((p.lines ?? []).reduce((s2: number, l: any) => s2 + num(l.net), 0)), due: m.due, deposited: m.deposited || '—',
        voucher: [p.data?.ssfVoucherNo, p.data?.ssfDepositDate].filter(Boolean).join(' · ') || '—',
        bank: m.bankText, status: m.ready ? '✅ Ready' : '⚠ ' + m.todo.join('; '), _tone: m.ready ? '' : 'warn' };
    });
    const ready = rows.length > 0 && rows.every((r: any) => !r._tone);
    const totDue = r2(rows.reduce((s2: number, r: any) => s2 + num(r.due), 0));
    const totDep = r2(rows.reduce((s2: number, r: any) => s2 + num(r.deposited === '—' ? 0 : r.deposited), 0));
    if (rows.length) rows.push({ month: 'Total', period: '', workers: rows.reduce((s2: number, r: any) => s2 + r.workers, 0), net: r2(rows.reduce((s2: number, r: any) => s2 + num(r.net), 0)), due: totDue, deposited: totDep, voucher: '', bank: '', status: '', _total: true } as any);
    return {
      title: `SSF check for running bill ${d.ipcNo ?? ''} (${from} to ${to})`,
      note: 'SBD for Works (Revised December 2026), GCC 48.1: with each monthly statement (running bill) submit the self-certified Annex-2 statement and the bank statement(s) showing remuneration paid and SSF deposited for the preceding period. GCC 48.2: the Project Manager verifies them before certifying. If they are not paid or deposited, the Employer may deduct the amount and pay the worker or the SSF directly. Open Payroll Setup → SSF monthly statement to print Annex-2 for each month below.',
      cards: [
        { label: 'Payroll months in this period', value: rows.filter((r: any) => !r._total).length, tone: rows.length ? '' : 'warn', hint: rows.length ? `${from} to ${to}` : 'no payroll of this project in the bill period — add it in Payroll Setup (Contract / project field)' },
        { label: 'SSF due (31%)', value: money(totDue) },
        { label: 'SSF deposited', value: money(totDep), tone: Math.abs(totDep - totDue) <= 1 ? '' : 'warn', hint: Math.abs(totDep - totDue) <= 1 ? 'matches' : `difference ${money(r2(totDep - totDue))}` },
        { label: 'Ready to submit with the bill?', value: ready ? 'Yes' : 'Not yet', tone: ready ? '' : 'warn' },
      ],
      tables: [{ title: 'Payrolls of this project in the bill period', columns: [c('month', 'Month'), c('period', 'Period'), c('workers', 'Workers', true), c('net', 'Paid to bank (net)', true), c('due', 'SSF due', true), c('deposited', 'SSF deposited', true), c('voucher', 'Voucher / date'), c('bank', 'Bank payments'), c('status', 'Status')], rows,
        note: 'Payrolls are matched by the "Contract / project" field on each payroll.' }],
    };
  }

  /** Task 37: SBD (Revised December 2026) Section IX Annex-2 — "Integrated Monthly Statement of Workers,
   *  Remuneration, and Social Security Contributions" [GCC 9A.4 / 39.1], filled from a payroll, with the
   *  SSF 31% split (ssf.gov.np: employee 10% PF + 1% SST; employer 10% PF + 8.33% gratuity + 1.67%
   *  medical/accident). Print-ready from the report page (🖨 Print). */
  private async ssfStatement(user: ErpUser, payrollId: string): Promise<Report> {
    const t = user.tenantId;
    const p = await this.rec(user, 'hr.payroll', payrollId);
    const d = p.data ?? {};
    const lines: any[] = p.lines ?? [];
    const emps = new Map<string, any>((await this.erp.raw(t, 'hr.employee')).map((e: any) => [e.id, e]));
    const company = d.company ? await this.db.company.findFirst({ where: { id: d.company, tenantId: t } }) : null;
    const project: any = d.project ? await (this.db as any).project.findFirst({ where: { id: d.project, tenantId: t } }) : null;
    const empPct = num(d.ssfEmployeePct ?? 11), erPct = num(d.ssfEmployerPct ?? 20);
    const inPeriod = (x: any) => x && (!d.fromDate || x >= d.fromDate) && (!d.toDate || x <= d.toDate);
    const people = lines.map((l) => ({ l, e: emps.get(l.employee) ?? { data: {} } }));
    const newly = people.filter(({ e }) => inPeriod(e.data.joinDate)).length;
    const left = people.filter(({ e }) => e.status === 'LEFT').length;
    const foreign = people.filter(({ e }) => e.data.foreignWorker);
    const sum = (f: (x: any) => number) => r2(people.reduce((s, x) => s + f(x), 0));
    const ssfOf = (l: any) => r2(num(l.ssfEmployee) + num(l.ssfEmployer));
    const below = lines.filter((l) => String(l.wageCheck ?? '').startsWith('⚠')).length;
    const rateText = (l: any, e: any) => e.data.type === 'DAILY_WAGE'
      ? `Rs ${Math.round((num(l.basic) + num(l.allowance)) / 30).toLocaleString('en-IN')} / day`
      : `Rs ${Math.round(num(l.basic) + num(l.allowance)).toLocaleString('en-IN')} / month`;
    const dash = '…………………………';
    const general = [
      { item: '1. Name of Employer, Contract Identification No., and Site Location', value: project ? [project.client, project.contractNo, project.location].filter(Boolean).join(' · ') || project.name : dash },
      { item: '2. Name of Contractor (with Registration No. and SSF Employer No.)', value: [company?.name, (company as any)?.registrationNo, d.employerSsfNo ? 'SSF Employer No. ' + d.employerSsfNo : 'SSF Employer No. ' + dash].filter(Boolean).join(' · ') },
      { item: '    Labor Supplier / Subcontractor, if any (Listing/License No. and SSF Employer No.)', value: d.supplierInfo || 'None' },
      { item: '3. Reporting Month and Year (Preceding Period)', value: `${d.month ?? ''} (${d.fromDate ?? ''} to ${d.toDate ?? ''})` },
      { item: '4. Workforce Summary', value: `Total Engaged: ${people.length} ; Newly Engaged: ${newly} ; Separated / Left: ${left}` },
      { item: '5. Foreign Workers / Experts (if any)', value: foreign.length ? `Number: ${foreign.length} ; Work Permit No.(s): ${foreign.map(({ e }) => e.data.workPermitNo || '—').join(', ')}` : 'Number: 0' },
      { item: '6. Workplace Incidents and Grievances (during the month)', value: `Accidents: ${num(d.accidents)} ; Insurance Claims: ${num(d.insuranceClaims)} ; Grievances Received: ${num(d.grievances)}` },
    ];
    const details = people.map(({ l, e }, i) => ({
      sn: i + 1,
      ids: [e.data.workerRegNo, e.data.ssfNo ? 'SSF ' + e.data.ssfNo : 'SSF —'].filter(Boolean).join(' / '),
      name: e.data.name ?? '', gender: e.data.gender ?? '',
      category: [e.data.workerCategory ? 'Cat. ' + e.data.workerCategory : '', e.data.designation ?? ''].filter(Boolean).join(' · '),
      supplier: e.data.labourSupplier ?? '', days: l.days ?? 30, rate: rateText(l, e),
      bank: `Rs ${num(l.net).toLocaleString('en-IN')}${l.payDate ? ' · ' + l.payDate : ''}${e.data.bankAccount ? ' · A/c ' + e.data.bankAccount : ''}`,
      ssf: ssfOf(l), _tone: String(l.wageCheck ?? '').startsWith('⚠') ? 'warn' : '',
    }));
    details.push({ sn: 'Total' as any, ids: '', name: `${people.length} worker(s)`, gender: '', category: '', supplier: '', days: sum(({ l }) => num(l.days ?? 30)), rate: '',
      bank: `Rs ${sum(({ l }) => num(l.net)).toLocaleString('en-IN')}`, ssf: sum(({ l }) => ssfOf(l)), _total: true } as any);
    const part = (base: number, pct: number, share: number, of: number) => r2(base * pct / 100 * share / of);
    const split = people.map(({ l, e }) => {
      const b = num(l.earnedBasic ?? l.basic);
      const row: any = { name: e.data.name ?? '', ssfNo: e.data.ssfNo ?? '—', basic: b,
        ePf: part(b, empPct, 10, 11), eSst: part(b, empPct, 1, 11), eTot: num(l.ssfEmployee),
        rPf: part(b, erPct, 10, 20), rGr: part(b, erPct, 8.33, 20), rAdd: part(b, erPct, 1.67, 20), rTot: num(l.ssfEmployer) };
      row.total = r2(row.eTot + row.rTot);
      return row;
    });
    const tot: any = { name: 'Total', ssfNo: '', _total: true };
    for (const k of ['basic', 'ePf', 'eSst', 'eTot', 'rPf', 'rGr', 'rAdd', 'rTot', 'total']) tot[k] = r2(split.reduce((s, r) => s + num(r[k]), 0));
    split.push(tot);
    const eTot = sum(({ l }) => num(l.ssfEmployee)), rTot = sum(({ l }) => num(l.ssfEmployer));
    // Task 43: match what is due with what was paid and deposited (GCC 48.1/48.2 — the PM verifies this before certifying the bill)
    const m = this.ssfMatch(p);
    const ref = /9B\.4|39\.1/.test(String(d.sbdVersion ?? '')) ? { list: 'GCC 9B.4', pay: 'GCC 39.1' } : { list: 'GCC 33A.4', pay: 'GCC 48.1' };
    for (const row of details) if (!(row as any)._total) (row as any).ssf = m.deposited ? (row as any).ssf : `${Number((row as any).ssf).toLocaleString('en-IN')} — due, not deposited yet`;
    return {
      title: `Annex-2: Integrated Monthly Statement of Workers, Remuneration, and Social Security Contributions — ${d.month ?? ''}`,
      note: `[${ref.list} and ${ref.pay} — PPMO SBD for Works, Revised December 2026] Submit with each running bill, with the bank statements and SSF deposit vouchers. Calculated from this payroll; check names, IDs and dates before signing.`,
      cards: [
        { label: 'Workers', value: people.length, hint: `${newly} new · ${left} left` },
        { label: 'Paid to bank accounts', value: money(sum(({ l }) => num(l.net))) },
        { label: `SSF from workers (${empPct}%)`, value: money(eTot) },
        { label: `SSF from employer (${erPct}%)`, value: money(rTot) },
        { label: 'SSF to deposit', value: money(r2(eTot + rTot)), hint: `${r2(empPct + erPct)}% of basic salary earned` },
        { label: 'Below GoN minimum', value: below, tone: below ? 'warn' : '', hint: below ? 'see the Minimum wage check column in the payroll' : 'all lines meet the minimum' },
        { label: 'SSF deposited (voucher)', value: m.deposited ? money(m.deposited) : 'Not entered', tone: m.ssfOk ? '' : 'warn', hint: m.ssfText },
        { label: 'Paid to bank accounts', value: m.unpaid ? `${m.unpaid} line(s) without a payment date` : 'All lines dated', tone: m.unpaid ? 'warn' : '', hint: m.bankText },
        { label: 'Ready for the running bill?', value: m.ready ? 'Yes' : 'Not yet', tone: m.ready ? '' : 'warn', hint: m.ready ? `remuneration paid and SSF deposited — attach the voucher${d.ssfVoucherNo ? ' ' + d.ssfVoucherNo : ''} and bank statement` : m.todo.join('; ') },
      ],
      tables: [
        { title: '(a) General Information', columns: [c('item', 'Item'), c('value', 'Details')], rows: general },
        { title: '(b) Worker and Personnel Details', columns: [c('sn', 'SN.'), c('ids', 'Worker ID No. & SSF ID'), c('name', 'Full Name'), c('gender', 'Gender'), c('category', 'Category (1–7) & Position / Trade'), c('supplier', 'Labor Supplier / Subcontractor (if any)'), c('days', 'Days Worked / Period', true), c('rate', 'Remuneration Rate (Daily / Monthly)'), c('bank', 'Bank Payment Amount (NRs.) & Date'), c('ssf', 'SSF Contribution Deposited (NRs.)', true)], rows: details,
          note: 'Fill Worker ID, gender, category (1–7), supplier, bank account and SSF no. once in Employee User Setup — they are reused every month. Set the bank payment date on each payroll line.' },
        { title: 'SSF contribution breakdown (31% of basic salary earned)', columns: [c('name', 'Name'), c('ssfNo', 'SSF no.'), c('basic', 'Basic earned', true), c('ePf', 'Worker: provident fund 10%', true), c('eSst', 'Worker: social security tax 1%', true), c('eTot', 'Worker total 11%', true), c('rPf', 'Employer: provident fund 10%', true), c('rGr', 'Employer: gratuity 8.33%', true), c('rAdd', 'Employer: medical / accident 1.67%', true), c('rTot', 'Employer total 20%', true), c('total', 'Total to SSF 31%', true)], rows: split,
          note: 'Rates per the Social Security Fund (ssf.gov.np). Worker 11% is deducted from pay; employer 20% is paid on top. Deposit the total to SSF and keep the deposit voucher.' },
        { title: '(c) Self-Declaration', columns: [c('text', '')], rows: [
          { text: 'I/We hereby declare that the information stated above is true, complete, and accurate. All workers, employees, and other personnel engaged in the Works—from daily-wage workers to senior technical and managerial personnel—have been paid remuneration through their respective bank accounts at rates not less than the minimum remuneration determined by the Government of Nepal in accordance with prevailing law (or the higher full rate specified in the approved cost estimate or Contract, where applicable); no amount has been demanded back, recovered in cash, or clawed back from any worker through any informal arrangement or otherwise; and the prescribed Social Security Fund contributions have been duly deposited.' },
          { text: 'Authorized Representative of the Contractor —  Name: ' + dash + '   Designation: ' + dash },
          { text: 'Signature: ' + dash + '   Official Seal / Stamp: ' + dash + '   Date: ' + dash },
        ], note: `Note: Attach copies of the corresponding bank statement(s) / transfer vouchers evidencing payment of remuneration to workers' bank accounts and Social Security Fund contribution deposit receipts/vouchers for the preceding period in accordance with ${ref.pay}.` },
      ],
    };
  }

  private async bidderProfile(user: ErpUser, companyId: string): Promise<Report> {
    const t = user.tenantId;
    const company = await this.db.company.findFirst({ where: { id: companyId, tenantId: t } });
    if (!company) throw new NotFoundException('Company not found or access denied');
    const employees = (await this.erp.raw(t, 'hr.employee')).filter((e: any) => e.data.company === companyId);
    const vehicles = (await this.erp.raw(t, 'fleet.vehicle')).filter((v: any) => v.data.company === companyId);
    const assets = (await this.erp.raw(t, 'bank.asset')).filter((a: any) => a.data.company === companyId);
    const cases = (await this.erp.raw(t, 'bolpatra.litigation')).filter((l: any) => l.data.company === companyId);
    const turnovers = await this.db.annualTurnover.findMany({ where: { tenantId: t, companyId }, orderBy: { fiscalYear: 'desc' } }) as any[];
    const certificates = await this.db.certificate.findMany({ where: { tenantId: t, companyId }, orderBy: { fiscalYear: 'desc' } });
    const assetValue = assets.reduce((s: number, a: any) => s + num(a.data.currentValue ?? a.data.cost), 0);
    const avgTurnover = turnovers.length ? r2(turnovers.reduce((s, x) => s + num(x.amount), 0) / turnovers.length) : 0;
    const certFull = (x: any) => num(x.finalAmount ?? x.contractAmount); // Task 36: full certificate amount
    const adj = (amount: number, fy: string) => { const f = this.wpiFactor(fy); return f === null ? null : r2(amount * f); };
    const avgTurnoverWpi = turnovers.length ? r2(turnovers.reduce((s, x) => s + (adj(num(x.amount), x.fiscalYear) ?? num(x.amount)), 0) / turnovers.length) : 0;
    const openCases = cases.filter((x: any) => x.status === 'ONGOING');
    return { title: `Bidder profile — ${company.name}`,
      cards: [
        { label: 'Employees', value: employees.filter((e: any) => e.status !== 'LEFT').length, hint: `${employees.length} on record` },
        { label: 'Vehicles / equipment', value: vehicles.filter((v: any) => v.status !== 'SOLD').length },
        { label: 'Fixed assets (current value)', value: money(assetValue) },
        { label: 'Average annual turnover', value: money(avgTurnover), hint: `${turnovers.length} year(s) on record · WPI-adjusted ${money(avgTurnoverWpi)}` },
        { label: 'Experience certificates', value: certificates.length, hint: `${certificates.filter((x: any) => x.verificationStatus !== 'verified').length} not document-checked` },
        { label: 'Open litigation', value: openCases.length, tone: openCases.length ? 'warn' : '' },
      ],
      tables: [
        { title: 'Key staff', columns: [c('name', 'Name'), c('designation', 'Designation'), c('type', 'Type'), c('joinDate', 'Joined')],
          rows: employees.filter((e: any) => e.status !== 'LEFT').map((e: any) => ({ name: e.data.name, designation: e.data.designation ?? '', type: e.data.type ?? '', joinDate: e.data.joinDate ?? '' })) },
        { title: 'Vehicles / equipment', columns: [c('name', 'Name'), c('type', 'Type'), c('ownership', 'Ownership'), c('regNo', 'Registration')],
          rows: vehicles.filter((v: any) => v.status !== 'SOLD').map((v: any) => ({ name: v.data.name, type: v.data.type ?? '', ownership: v.data.ownership ?? '', regNo: v.data.regNo ?? '' })) },
        { title: 'Fixed assets', columns: [c('name', 'Asset'), c('assetType', 'Type'), c('currentValue', 'Current value (NPR)', true)],
          rows: assets.map((a: any) => ({ name: a.data.name, assetType: a.data.assetType ?? '', currentValue: num(a.data.currentValue ?? a.data.cost) })) },
        { title: 'Audited annual turnover', columns: [c('fiscalYear', 'Fiscal year'), c('amount', 'Turnover (NPR)', true), c('wpiFactor', 'WPI factor', true), c('wpiAmount', 'WPI-adjusted value (NPR)', true), c('source', 'Source')],
          rows: turnovers.map((x: any) => { const f = this.wpiFactor(x.fiscalYear); return { fiscalYear: x.fiscalYear, amount: num(x.amount), wpiFactor: f === null ? '—' : Math.round(f * 1000) / 1000, wpiAmount: adj(num(x.amount), x.fiscalYear) ?? '—', source: x.source ?? '' }; }),
          note: turnovers.length ? undefined : 'No audited turnover entered yet — add it on the Companies page ("Turnover" button) so the qualification engine does not have to estimate from certificates.' },
        { title: 'Experience certificates', columns: [c('certificateId', 'Certificate'), c('projectName', 'Project'), c('projectType', 'Type'), c('fiscalYear', 'FY'), c('jvShare', 'JV share', true), c('value', 'Certificate amount (NPR)', true), c('wpiAmount', 'WPI-adjusted value (NPR)', true), c('completionStatus', 'Status'), c('verificationStatus', 'Doc. check')],
          rows: certificates.map((x: any) => ({ certificateId: x.certificateId, projectName: x.projectName, projectType: x.projectType, fiscalYear: x.fiscalYear, jvShare: num(x.jvShare), value: r2(certFull(x)), wpiAmount: adj(certFull(x), x.fiscalYear) ?? '—', completionStatus: x.completionStatus, verificationStatus: x.verificationStatus, _tone: x.verificationStatus !== 'verified' ? 'warn' : '' })),
          note: 'Certificate amount = full final amount (or contract amount if not completed), before JV share. WPI-adjusted value = that amount brought to today\'s prices with the Admin Panel WPI table (same factor the Qualification Check uses). Qualification then applies the JV share where the rules require it.' },
        { title: 'Litigation history', columns: [c('caseTitle', 'Case'), c('court', 'Court / forum'), c('status', 'Status'), c('amountInvolved', 'Amount (NPR)', true)],
          rows: cases.map((x: any) => ({ caseTitle: x.data.caseTitle, court: x.data.court ?? '', status: x.status, amountInvolved: num(x.data.amountInvolved) })) },
      ],
      note: 'Pulled from Employee User Setup, Vehicle Information Setup, Fixed Assets, Companies (audited turnover), Certificates and Litigation History — keep those registers up to date for this to be accurate.' };
  }

  private async fleetExpiry(user: ErpUser): Promise<Report> {
    const t = user.tenantId;
    const vn = await this.names(t, 'fleet.vehicle', (await this.erp.raw(t, 'fleet.vehicle')).map((v) => v.id));
    const rows: Row[] = [];
    for (const x of await this.erp.raw(t, 'fleet.tax', { status: 'ACTIVE' })) { const left = daysTo(x.data.expiry); if (left <= 30) rows.push({ vehicle: vn(x.data.vehicle), what: String(x.data.kind).replace(/_/g, ' ').toLowerCase(), date: x.data.expiry, days: left, _tone: left < 0 ? 'bad' : 'warn' }); }
    for (const x of await this.erp.raw(t, 'fleet.maintenance')) { if (!x.data.nextDueDate) continue; const left = daysTo(x.data.nextDueDate); if (left <= 30 && left > -365) rows.push({ vehicle: vn(x.data.vehicle), what: 'next service', date: x.data.nextDueDate, days: left, _tone: left < 0 ? 'bad' : 'warn' }); }
    rows.sort((a, b) => a.days - b.days);
    return { title: 'Expiring and due', cards: [{ label: 'Already expired / overdue', value: rows.filter((r) => r.days < 0).length, tone: rows.some((r) => r.days < 0) ? 'bad' : '' }, { label: 'Due in 30 days', value: rows.filter((r) => r.days >= 0).length }],
      tables: [{ title: 'Renewals and services', columns: [c('vehicle', 'Vehicle'), c('what', 'What'), c('date', 'Date'), c('days', 'Days left', true)], rows, note: 'When you renew, set the old row to RENEWED and add a new row with the new expiry.' }] };
  }

  private async fleetWhere(user: ErpUser): Promise<Report> {
    const t = user.tenantId;
    const vs = (await this.erp.raw(t, 'fleet.vehicle')).filter((v) => v.status !== 'SOLD');
    const mv = (await this.erp.raw(t, 'fleet.movement', { status: 'ASSIGNED' })).sort((a, b) => String(b.data.from).localeCompare(a.data.from));
    const pn = await this.names(t, 'project', mv.map((m) => m.data.project));
    const rows = vs.map((v) => { const m = mv.find((x) => x.data.vehicle === v.id && (!x.data.to || x.data.to >= today())); return { vehicle: v.data.name, regNo: v.data.regNo, status: v.status, project: m ? pn(m.data.project) : '', location: m?.data.location ?? '', since: m?.data.from ?? '', _tone: m ? '' : 'warn', note: m ? '' : 'not assigned' }; });
    return { title: 'Where is each vehicle', cards: [{ label: 'Vehicles', value: vs.length }, { label: 'Not assigned', value: rows.filter((r) => r._tone).length }],
      tables: [{ title: 'Current assignment', columns: [c('vehicle', 'Vehicle'), c('regNo', 'Reg. no.'), c('status', 'Status'), c('project', 'Project'), c('location', 'Location'), c('since', 'Since'), c('note', '')], rows }] };
  }

  private async fleetEarnings(user: ErpUser, from?: string, to?: string): Promise<Report> {
    const t = user.tenantId;
    const inR = (d: any) => (!from || (d && d >= from)) && (!to || (d && d <= to));
    const vs = await this.erp.raw(t, 'fleet.vehicle');
    const [logs, trips, txn, maint, tax, allow, fuelLog] = await Promise.all(['fleet.log', 'fleet.trip', 'fleet.txn', 'fleet.maintenance', 'fleet.tax', 'fleet.allowance', 'fleet.fuel'].map((e) => this.erp.raw(t, e)));
    const sum = (l: any[], v: string, k: string, dk = 'date') => l.filter((x) => x.data.vehicle === v && inR(x.data[dk])).reduce((s, x) => s + num(x.data[k]), 0);
    const rows = vs.map((v) => {
      const id = v.id;
      const income = sum(logs, id, 'earning') + sum(trips, id, 'income') + txn.filter((x) => x.data.vehicle === id && x.data.kind === 'INCOME' && inR(x.data.date)).reduce((s, x) => s + num(x.data.amount), 0);
      const fuel = sum(logs, id, 'fuelCost') + sum(trips, id, 'fuelCost') + sum(fuelLog, id, 'amount');
      const other = sum(trips, id, 'otherCost') + txn.filter((x) => x.data.vehicle === id && x.data.kind === 'EXPENSE' && inR(x.data.date)).reduce((s, x) => s + num(x.data.amount), 0);
      const expense = fuel + sum(maint, id, 'cost') + sum(tax, id, 'amount', 'from') + sum(allow, id, 'amount') + other;
      const km = sum(logs, id, 'km') + sum(trips, id, 'km'), litres = sum(logs, id, 'fuelLitres') + sum(fuelLog, id, 'litres');
      return { vehicle: v.data.name, regNo: v.data.regNo, hours: sum(logs, id, 'hours'), km, litres, kmpl: litres ? r2(sum(logs, id, 'km') / litres) : '', income: r2(income), fuel: r2(fuel), maintenance: r2(sum(maint, id, 'cost')),
        tax: r2(sum(tax, id, 'amount', 'from')), allowance: r2(sum(allow, id, 'amount')), other: r2(other), expense: r2(expense), net: r2(income - expense), _tone: income - expense < 0 ? 'bad' : '' };
    });
    const ti = rows.reduce((s, r) => s + r.income, 0), te = rows.reduce((s, r) => s + r.expense, 0);
    return { title: 'Vehicle-wise earning and expense', cards: [{ label: 'Income', value: money(ti) }, { label: 'Expense', value: money(te) }, { label: 'Net', value: money(ti - te), tone: ti - te < 0 ? 'bad' : 'good' }],
      tables: [{ title: `Per vehicle${from || to ? ` (${from ?? '…'} to ${to ?? '…'})` : ' (all dates)'}`, columns: [c('vehicle', 'Vehicle'), c('regNo', 'Reg. no.'), c('hours', 'Hours', true), c('km', 'Km', true), c('litres', 'Fuel (l)', true), c('kmpl', 'Km / litre', true), c('income', 'Income', true), c('fuel', 'Fuel', true), c('maintenance', 'Maintenance', true), c('tax', 'Tax + insurance', true), c('allowance', 'Allowances', true), c('other', 'Other', true), c('expense', 'Total expense', true), c('net', 'Net', true)], rows,
        note: 'Income = work-log earnings + trip income + other income. Tax and insurance are counted by their "valid from" date. Depreciation and loan interest are not included.' }] };
  }

  private async fleetFuel(user: ErpUser, from?: string, to?: string): Promise<Report> {
    const t = user.tenantId;
    const inR = (d: any) => (!from || (d && d >= from)) && (!to || (d && d <= to));
    const vs = await this.erp.raw(t, 'fleet.vehicle');
    const all = await this.erp.raw(t, 'fleet.fuel');
    const rows: Row[] = [];
    const flagged: Row[] = [];
    let litresAll = 0, costAll = 0, fillsAll = 0;
    for (const v of vs) {
      const mine = all.filter((x) => x.data.vehicle === v.id);
      if (!mine.length) continue;
      const fv = fuelVehicle(v.data);
      // checks run on the whole history (the fill before the range still matters), results shown for the range
      const res = checkFills(fv, mine.map(fuelFill));
      const inRange = mine.filter((x) => inR(x.data.date));
      if (!inRange.length) continue;
      const litres = inRange.reduce((s, x) => s + num(x.data.litres), 0);
      const cost = inRange.reduce((s, x) => s + num(x.data.amount ?? num(x.data.litres) * num(x.data.rate)), 0);
      const segs = inRange.map((x) => res.get(x.id)!).filter((r) => r.used && r.litres);
      const used = segs.reduce((s, r) => s + (r.used ?? 0), 0), segL = segs.reduce((s, r) => s + (r.litres ?? 0), 0);
      const hours = isHours(fv);
      const actual = used && segL ? r2(hours ? segL / used : used / segL) : null;
      const expected = num(fv.expected) || null;
      const variance = actual != null && expected ? Math.round((100 * (hours ? actual - expected : expected - actual)) / expected) : null; // + = worse than expected
      const bad = inRange.filter((x) => res.get(x.id)!.tone === 'bad').length, warn = inRange.filter((x) => res.get(x.id)!.tone === 'warn').length;
      litresAll += litres; costAll += cost; fillsAll += inRange.length;
      rows.push({ vehicle: v.data.name, regNo: v.data.regNo, fills: inRange.length, litres: r2(litres), cost: r2(cost), used: r2(used), unit: consumptionUnit(fv), actual: actual ?? '', expected: expected ?? '',
        variance: variance == null ? '' : `${variance > 0 ? '+' : ''}${variance}%`, flagged: bad + warn,
        _tone: bad || (variance != null && variance > (num(fv.tolerancePct) || 15)) ? 'bad' : warn ? 'warn' : '' });
      for (const x of inRange) {
        const r = res.get(x.id)!;
        if (r.flags.length) flagged.push({ date: x.data.date, vehicle: v.data.name, meter: x.data.meter ?? '', litres: num(x.data.litres), billNo: x.data.billNo ?? '', check: r.flags.join(' · '), _tone: r.tone });
      }
    }
    flagged.sort((a, b) => String(b.date).localeCompare(a.date));
    return { title: 'Fuel discrepancy check',
      cards: [{ label: 'Fuel filled', value: `${r2(litresAll).toLocaleString('en-IN')} l`, hint: `${fillsAll} fill(s)` }, { label: 'Fuel cost', value: money(costAll) },
        { label: 'Fills to check', value: flagged.length, tone: flagged.some((f) => f._tone === 'bad') ? 'bad' : flagged.length ? 'warn' : 'good' }],
      tables: [
        { title: `Per vehicle${from || to ? ` (${from ?? '…'} to ${to ?? '…'})` : ' (all dates)'}`, columns: [c('vehicle', 'Vehicle'), c('regNo', 'Reg. no.'), c('fills', 'Fills', true), c('litres', 'Litres', true), c('cost', 'Cost (NPR)', true), c('used', 'Km / hours measured', true), c('actual', 'Actual use', true), c('expected', 'Expected', true), c('unit', 'Unit'), c('variance', 'Worse than expected'), c('flagged', 'Fills flagged', true)], rows,
          note: 'Fuel use is measured full tank to full tank. Set "Expected fuel use", tank capacity and the allowed difference in Vehicle Information Setup.' },
        { title: 'Fills to check', columns: [c('date', 'Date'), c('vehicle', 'Vehicle'), c('meter', 'Meter', true), c('litres', 'Litres', true), c('billNo', 'Bill no.'), c('check', 'Why')], rows: flagged },
      ] };
  }

  private async issuedToProject(t: string, projectId: string) {
    const m = new Map<string, number>();
    const add = (docs: any[], sign: number) => { for (const d of docs) for (const l of d.lines ?? []) m.set(l.product, (m.get(l.product) ?? 0) + sign * num(l.qty)); };
    add((await this.erp.raw(t, 'proc.dispatch', { status: 'POSTED' })).filter((d) => d.data.project === projectId), 1);
    add((await this.erp.raw(t, 'project.petty-issue', { status: 'POSTED' })).filter((d) => d.data.project === projectId), 1);
    add((await this.erp.raw(t, 'proc.return', { status: 'POSTED' })).filter((d) => d.data.project === projectId && d.data.type === 'SITE_TO_WAREHOUSE'), -1);
    return m;
  }

  private async materialPlan(user: ErpUser, projectId: string): Promise<Report> {
    const t = user.tenantId;
    const p: any = await this.db.project.findFirst({ where: { id: projectId, tenantId: t } });
    if (!p) throw new NotFoundException('Project not found or access denied');
    const boq = ((await this.db.boqItem.findMany({ where: { tenantId: t, projectId } })) as any[]).filter((b) => !b.isHeading).sort((a, b) => a.sortOrder - b.sortOrder);
    const norms = (await this.erp.raw(t, 'project.norm')).sort((a, b) => String(b.data.boqKeyword).length - String(a.data.boqKeyword).length);
    const products = new Map((await this.erp.raw(t, 'proc.product')).map((x) => [x.id, x.data]));
    const need = new Map<string, number>();
    let skilled = 0, unskilled = 0;
    const items = boq.map((b) => {
      const n = norms.find((x) => String(b.description).toLowerCase().includes(String(x.data.boqKeyword).toLowerCase()));
      if (n) {
        for (const l of n.lines ?? []) need.set(l.product, (need.get(l.product) ?? 0) + num(b.quantity) * num(l.qty));
        skilled += num(b.quantity) * num(n.data.skilledLabour); unskilled += num(b.quantity) * num(n.data.unskilledLabour);
      }
      return { item: b.itemNo ?? '', description: String(b.description).slice(0, 90), unit: b.unit ?? '', qty: num(b.quantity), norm: n ? n.data.name : 'no norm linked', _tone: n ? '' : 'warn' };
    });
    const issued = await this.issuedToProject(t, projectId);
    const stock = await this.erp.stock(t);
    const siteWh = (await this.erp.raw(t, 'proc.warehouse')).filter((w) => w.data.project === projectId).map((w) => w.id);
    const rows = [...new Set([...need.keys(), ...issued.keys()])].map((pid) => {
      const required = r2(need.get(pid) ?? 0), out = r2(issued.get(pid) ?? 0), inSite = r2(siteWh.reduce((s, w) => s + (stock.get(`${w}|${pid}`) ?? 0), 0));
      const balance = Math.max(0, r2(required - out - inSite));
      return { _product: pid, product: products.get(pid)?.name ?? '(deleted)', unit: products.get(pid)?.unit ?? '', required, issued: out, inSite, balance, value: r2(balance * num(products.get(pid)?.lastRate)),
        note: out > required && required ? 'issued more than planned' : '', _tone: out > required && required ? 'bad' : '' };
    }).sort((a, b) => a.product.localeCompare(b.product));
    const linked = items.filter((i) => !i._tone).length;
    return {
      title: `Material plan — ${p.code}`,
      cards: [{ label: 'BOQ items with a norm', value: `${linked} of ${items.length}`, tone: linked < items.length ? 'warn' : '' }, { label: 'Still to procure', value: money(rows.reduce((s, r) => s + r.value, 0)), hint: 'at the usual product rates' },
        { label: 'Labour (days)', value: `${Math.round(skilled)} skilled · ${Math.round(unskilled)} unskilled` }],
      tables: [
        { title: 'Materials', columns: [c('product', 'Material'), c('unit', 'Unit'), c('required', 'Required (BOQ × norm)', true), c('issued', 'Issued to site', true), c('inSite', 'In site warehouse', true), c('balance', 'Still needed', true), c('value', 'Value (NPR)', true), c('note', '')], rows,
          note: 'Required = BOQ quantity × the norm you entered in Norms Ratio Management. Wastage is not added unless it is in your norm.' },
        { title: 'BOQ items and their norm', columns: [c('item', 'Item'), c('description', 'Description'), c('unit', 'Unit'), c('qty', 'BOQ qty', true), c('norm', 'Norm')], rows: items },
      ],
      actions: rows.some((r) => r.balance > 0) ? [{ label: 'Create requisition for "Still needed" →', action: 'material-requisition', body: { project: projectId } }] : [],
    };
  }

  private async progressData(t: string, projectId: string) {
    const boq = ((await this.db.boqItem.findMany({ where: { tenantId: t, projectId } })) as any[]).filter((b) => !b.isHeading).sort((a, b) => a.sortOrder - b.sortOrder);
    const reports = (await this.erp.raw(t, 'project.progress')).filter((r) => r.data.project === projectId && COUNTED.includes(r.status));
    const total = boq.reduce((s, b) => s + num(b.amount), 0);
    return { boq, reports, total };
  }

  private async progress(user: ErpUser, projectId: string): Promise<Report> {
    const t = user.tenantId;
    const p: any = await this.db.project.findFirst({ where: { id: projectId, tenantId: t } });
    if (!p) throw new NotFoundException('Project not found or access denied');
    const { boq, reports, total } = await this.progressData(t, projectId);
    const done = new Map<string, number>();
    for (const r of reports) for (const l of r.lines ?? []) done.set(l.boqItem, (done.get(l.boqItem) ?? 0) + num(l.qty));
    const rows = boq.map((b) => {
      const q = Math.round((done.get(b.id) ?? 0) * 1000) / 1000, pct = num(b.quantity) ? r2((100 * q) / num(b.quantity)) : 0;
      return { item: b.itemNo ?? '', description: String(b.description).slice(0, 90), unit: b.unit ?? '', boq: num(b.quantity), done: q, pct, value: r2(q * num(b.rate)), balance: Math.round((num(b.quantity) - q) * 1000) / 1000,
        note: pct > 100 ? 'more than the BOQ quantity — variation order?' : '', _tone: pct > 100 ? 'warn' : pct >= 100 ? 'good' : '' };
    });
    const value = rows.reduce((s, r) => s + r.value, 0);
    const completed = ['COMPLETED', 'HANDED_OVER', 'CLOSED'].includes(p.status);
    return {
      title: `Progress — ${p.code}`,
      cards: [{ label: 'Work done (value)', value: money(value), hint: `${reports.length} submitted report(s)` }, { label: 'Physical progress', value: total ? r2((100 * value) / total) + '%' : '—', hint: 'value done ÷ BOQ total' },
        { label: 'BOQ total', value: money(total) }, { label: 'Project status', value: p.status }],
      tables: [{ title: 'By BOQ item', columns: [c('item', 'Item'), c('description', 'Description'), c('unit', 'Unit'), c('boq', 'BOQ qty', true), c('done', 'Done', true), c('pct', '%', true), c('value', 'Value (NPR)', true), c('balance', 'Balance qty', true), c('note', '')], rows }],
      actions: completed ? [{ label: '📜 Create experience certificate in Bolpatra →', action: 'make-certificate', body: { project: projectId } }] : [],
      note: completed ? '' : 'When the project is marked Completed (Project Information), a button here turns these quantities into an experience certificate.',
    };
  }

  private async scurve(user: ErpUser, projectId: string): Promise<Report> {
    const t = user.tenantId;
    const p: any = await this.db.project.findFirst({ where: { id: projectId, tenantId: t } });
    if (!p) throw new NotFoundException('Project not found or access denied');
    const acts = (await this.erp.raw(t, 'project.activity')).filter((a) => a.data.project === projectId);
    const { reports, total } = await this.progressData(t, projectId);
    const dates = [...acts.flatMap((a) => [a.data.plannedStart, a.data.plannedEnd]), ...reports.map((r) => r.data.date)].filter(Boolean).sort();
    if (!dates.length) return { title: `S-curve — ${p.code}`, tables: [], note: 'Nothing to draw yet. Add activities with weights in Work Schedule, and submit progress reports.' };
    const months: string[] = [];
    for (let d = new Date(dates[0].slice(0, 7) + '-01T00:00:00Z'); d.toISOString().slice(0, 7) <= dates[dates.length - 1].slice(0, 7) && months.length < 240; d.setUTCMonth(d.getUTCMonth() + 1)) months.push(d.toISOString().slice(0, 7));
    const weight = acts.reduce((s, a) => s + num(a.data.weightPct), 0);
    const endOf = (m: string) => { const d = new Date(m + '-01T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + 1); return d.getTime() - 1; };
    const now = today().slice(0, 7);
    const rows = months.map((m) => {
      const e = endOf(m);
      const planned = weight ? acts.reduce((s, a) => {
        const s0 = +new Date(a.data.plannedStart), e0 = +new Date(a.data.plannedEnd) + 86_399_999;
        return s + num(a.data.weightPct) * Math.min(1, Math.max(0, (e - s0) / Math.max(1, e0 - s0)));
      }, 0) * 100 / weight : null;
      const value = reports.filter((r) => String(r.data.date).slice(0, 7) <= m).reduce((s, r) => s + (r.lines ?? []).reduce((x: number, l: any) => x + num(l.amount), 0), 0);
      const actual = total && m <= now ? (100 * value) / total : null;
      return { month: m, planned: planned == null ? '' : r2(planned), actual: actual == null ? '' : r2(actual), variance: planned != null && actual != null ? r2(actual - planned) : '', value: m <= now ? r2(value) : '',
        _tone: planned != null && actual != null && actual - planned < -5 ? 'bad' : '' };
    });
    const cur = [...rows].reverse().find((r) => r.actual !== '');
    return {
      title: `S-curve — ${p.code}`,
      cards: [{ label: 'Planned to date', value: cur && cur.planned !== '' ? cur.planned + '%' : '—' }, { label: 'Actual to date', value: cur ? cur.actual + '%' : '—' },
        { label: 'Variance', value: cur && cur.variance !== '' ? (Number(cur.variance) > 0 ? '+' : '') + cur.variance + ' points' : '—', tone: cur && Number(cur.variance) < -5 ? 'bad' : cur && Number(cur.variance) >= 0 ? 'good' : 'warn' },
        { label: 'Schedule weights', value: r2(weight) + '%', tone: Math.abs(weight - 100) > 0.5 ? 'warn' : '', hint: Math.abs(weight - 100) > 0.5 ? 'should add up to 100' : '' }],
      chart: { labels: months, unit: '%', series: [{ name: 'Planned', values: rows.map((r) => (r.planned === '' ? null : r.planned)) }, { name: 'Actual', values: rows.map((r) => (r.actual === '' ? null : r.actual)) }] },
      tables: [{ title: 'Cumulative progress by month (AD)', columns: [c('month', 'Month'), c('planned', 'Planned %', true), c('actual', 'Actual %', true), c('variance', 'Variance (points)', true), c('value', 'Work done (NPR)', true)], rows,
        note: 'Planned = schedule weights spread evenly over each activity\'s planned dates. Actual = value of work in submitted progress reports ÷ BOQ total.' }],
    };
  }

  private async portfolio(user: ErpUser): Promise<Report> {
    const t = user.tenantId;
    const ps = (await this.db.project.findMany({ where: { tenantId: t } })) as any[];
    const cn = await this.names(t, 'company', ps.map((p) => p.companyId));
    const gs = (await this.db.bankGuarantee.findMany({ where: { tenantId: t, status: { in: OPEN_G } } })) as any[];
    const rows: Row[] = [];
    for (const p of ps) {
      const { reports, total } = await this.progressData(t, p.id);
      const value = reports.reduce((s, r) => s + (r.lines ?? []).reduce((x: number, l: any) => x + num(l.amount), 0), 0);
      const due = p.revisedCompletionDate ?? p.intendedCompletionDate;
      const span = p.startDate && due ? +new Date(due) - +new Date(p.startDate) : 0;
      const time = span > 0 ? Math.max(0, r2((100 * (Date.now() - +new Date(p.startDate))) / span)) : null;
      const prog = total ? r2((100 * value) / total) : null;
      const active = ['PLANNED', 'MOBILIZING', 'ONGOING', 'SUSPENDED'].includes(p.status);
      const behind = active && time != null && prog != null && prog < Math.min(100, time) - 10;
      rows.push({ code: p.code, name: p.name, company: cn(p.companyId), status: p.status, contract: num(p.contractAmount), done: r2(value), progress: prog ?? '', time: time ?? '', due: due ? new Date(due).toISOString().slice(0, 10) : '',
        guarantees: r2(gs.filter((g) => g.projectId === p.id).reduce((s, g) => s + num(g.amount), 0)), note: behind ? 'behind schedule' : active && due && daysTo(due) < 0 ? 'completion date passed' : '', _tone: behind || (active && due && daysTo(due) < 0) ? 'bad' : '', _active: active });
    }
    const act = rows.filter((r) => r._active);
    return { title: 'Portfolio',
      cards: [{ label: 'Active projects', value: act.length, hint: `${rows.length} in total` }, { label: 'Active contract value', value: money(act.reduce((s, r) => s + r.contract, 0)) }, { label: 'Work done (active)', value: money(act.reduce((s, r) => s + r.done, 0)) },
        { label: 'Need attention', value: rows.filter((r) => r._tone).length, tone: rows.some((r) => r._tone) ? 'bad' : '' }],
      tables: [{ title: 'All projects', columns: [c('code', 'Code'), c('name', 'Project'), c('company', 'Company'), c('status', 'Status'), c('contract', 'Contract (NPR)', true), c('done', 'Work done (NPR)', true), c('progress', 'Progress %', true), c('time', 'Time used %', true), c('due', 'Completion'), c('guarantees', 'Open guarantees', true), c('note', '')], rows,
        note: '"Behind schedule" = progress more than 10 points below the time used.' }] };
  }

  private async pettyMaterials(user: ErpUser): Promise<Report> {
    const t = user.tenantId;
    const docs = await this.erp.raw(t, 'project.petty-issue', { status: 'POSTED' });
    const cn = await this.names(t, 'project.petty', docs.map((d) => d.data.pettyContractor));
    const pn = await this.names(t, 'proc.product', docs.flatMap((d) => (d.lines ?? []).map((l: any) => l.product)));
    const prj = await this.names(t, 'project', docs.map((d) => d.data.project));
    const m = new Map<string, Row>();
    for (const d of docs) for (const l of d.lines ?? []) {
      const k = `${d.data.pettyContractor}|${d.data.project}|${l.product}`;
      const r = m.get(k) ?? { contractor: cn(d.data.pettyContractor), project: prj(d.data.project), product: pn(l.product), unit: l.unit ?? '', qty: 0, value: 0 };
      r.qty = r2(r.qty + num(l.qty)); r.value = r2(r.value + num(l.amount)); m.set(k, r);
    }
    const rows = [...m.values()].sort((a, b) => (a.contractor + a.product).localeCompare(b.contractor + b.product));
    return { title: 'Materials issued to petty contractors', cards: [{ label: 'Recovery value', value: money(rows.reduce((s, r) => s + r.value, 0)), hint: 'where a recovery rate was entered' }],
      tables: [{ title: 'Per contractor', columns: [c('contractor', 'Petty contractor'), c('project', 'Project'), c('product', 'Material'), c('unit', 'Unit'), c('qty', 'Issued', true), c('value', 'Recovery value (NPR)', true)], rows,
        note: 'Enter the recovery value as "Material recovery" on the contractor\'s bill.' }] };
  }

  /** monthly reducing-balance schedule */
  schedule(principal: number, ratePct: number, months: number, start: string, mode: string) {
    const i = ratePct / 1200;
    const n = Math.max(1, Math.round(months));
    const emi = mode === 'EMI' ? (i ? (principal * i * Math.pow(1 + i, n)) / (Math.pow(1 + i, n) - 1) : principal / n) : 0;
    const rows: Row[] = [];
    let bal = principal;
    for (let k = 1; k <= n && k <= 600; k++) {
      const d = new Date(start + 'T00:00:00Z'); const day = d.getUTCDate(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + k);
      d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
      const interest = r2(bal * i);
      let pr = mode === 'EMI' ? r2(emi - interest) : mode === 'EQUAL_PRINCIPAL' ? r2(principal / n) : k === n ? bal : 0;
      if (k === n || pr > bal) pr = r2(bal);
      rows.push({ no: k, date: d.toISOString().slice(0, 10), opening: r2(bal), interest, principal: pr, payment: r2(pr + interest), closing: r2(bal - pr) });
      bal = r2(bal - pr);
    }
    return { rows, emi: r2(emi) };
  }

  private async amortization(user: ErpUser, loanId: string): Promise<Report> {
    const l = await this.rec(user, 'bank.loan', loanId);
    const d = l.data;
    const { rows, emi } = this.schedule(num(d.principal), num(d.ratePct), num(d.tenureMonths), d.startDate, d.repayment ?? 'EMI');
    const next = rows.find((r) => r.date >= today());
    return { title: `Amortization — ${l.number}`,
      cards: [{ label: d.repayment === 'EMI' || !d.repayment ? 'Monthly instalment (EMI)' : 'First instalment', value: money(emi || rows[0].payment) }, { label: 'Total interest', value: money(rows.reduce((s, r) => s + r.interest, 0)) },
        { label: 'Outstanding (from repayments)', value: money(num(d.outstanding)) }, { label: 'Next instalment', value: next ? `${next.date} · ${money(next.payment)}` : 'none' }],
      tables: [{ title: 'Schedule (estimate)', columns: [c('no', '#', true), c('date', 'Due date'), c('opening', 'Opening balance', true), c('interest', 'Interest', true), c('principal', 'Principal', true), c('payment', 'Instalment', true), c('closing', 'Closing balance', true)], rows,
        note: 'Estimate only: monthly reducing balance at a fixed rate. Banks change rates and count days differently — your bank\'s schedule is final.' }] };
  }

  private async finance(user: ErpUser): Promise<Report> {
    const t = user.tenantId;
    const gs = (await this.db.bankGuarantee.findMany({ where: { tenantId: t, status: { in: OPEN_G } } })) as any[];
    const loans = await this.erp.raw(t, 'bank.loan', { status: 'ACTIVE' });
    const lcs = (await this.erp.raw(t, 'bank.lc')).filter((x) => !['SETTLED', 'CANCELLED'].includes(x.status));
    const assets = (await this.erp.raw(t, 'bank.asset')).filter((a) => a.status !== 'SOLD');
    const pay = (await this.payables(user)).tables[0].rows;
    const cn = await this.names(t, 'company', (await this.db.company.findMany({ where: { tenantId: t } })).map((x) => x.id));
    const due: Row[] = [];
    for (const g of gs) if (g.expiryDate && daysTo(g.expiryDate) <= 30) due.push({ what: `Guarantee ${g.guaranteeNo ?? ''} (${g.bankName})`, date: new Date(g.expiryDate).toISOString().slice(0, 10), days: daysTo(g.expiryDate), amount: num(g.amount) });
    for (const x of lcs) { const d = x.data.dueDate ?? x.data.expiryDate; if (d && daysTo(d) <= 30) due.push({ what: `LC ${x.data.lcNo ?? x.number} ${x.data.dueDate ? 'payment' : 'expiry'}`, date: d, days: daysTo(d), amount: num(x.data.amount) }); }
    for (const l of loans) { const n = this.schedule(num(l.data.principal), num(l.data.ratePct), num(l.data.tenureMonths), l.data.startDate, l.data.repayment ?? 'EMI').rows.find((r) => r.date >= today()); if (n && daysTo(n.date) <= 30) due.push({ what: `Loan ${l.number} instalment`, date: n.date, days: daysTo(n.date), amount: n.payment }); }
    due.sort((a, b) => a.days - b.days).forEach((r) => (r._tone = r.days < 0 ? 'bad' : r.days <= 7 ? 'warn' : ''));
    const ids = [...new Set([...gs.map((g) => g.companyId), ...loans.map((l) => l.data.company), ...lcs.map((l) => l.data.company), ...assets.map((a) => a.data.company)])];
    const per = ids.map((id) => ({ company: cn(id), guarantees: r2(gs.filter((g) => g.companyId === id).reduce((s, g) => s + num(g.amount), 0)), margin: r2(gs.filter((g) => g.companyId === id).reduce((s, g) => s + num(g.marginAmount), 0)),
      loans: r2(loans.filter((l) => l.data.company === id).reduce((s, l) => s + num(l.data.outstanding), 0)), lc: r2(lcs.filter((l) => l.data.company === id).reduce((s, l) => s + num(l.data.amount), 0)),
      assets: r2(assets.filter((a) => a.data.company === id).reduce((s, a) => s + num(a.data.currentValue ?? a.data.cost), 0)) }));
    const S = (k: string) => per.reduce((s, r: Row) => s + r[k], 0);
    return { title: 'Finance dashboard',
      cards: [{ label: 'Open guarantees', value: money(S('guarantees')), hint: `margin held ${money(S('margin'))}` }, { label: 'Loans outstanding', value: money(S('loans')), hint: `${loans.length} active` }, { label: 'Open LCs', value: money(S('lc')), hint: `${lcs.length} open` },
        { label: 'Vendor invoices unpaid', value: money(pay.reduce((s, r) => s + r.unpaid, 0)) }, { label: 'Fixed assets', value: money(S('assets')), hint: 'current valuation or cost' }, { label: 'Due in 30 days', value: due.length, tone: due.some((d) => d.days < 0) ? 'bad' : due.length ? 'warn' : '' }],
      tables: [{ title: 'Due in the next 30 days', columns: [c('what', 'What'), c('date', 'Date'), c('days', 'Days', true), c('amount', 'Amount (NPR)', true)], rows: due },
        { title: 'By company', columns: [c('company', 'Company'), c('guarantees', 'Open guarantees', true), c('margin', 'Margin held', true), c('loans', 'Loans outstanding', true), c('lc', 'Open LCs', true), c('assets', 'Fixed assets', true)], rows: per }],
      note: 'This page shows bank commitments recorded in ProcureNepal. Cash and bank balances are not tracked yet.' };
  }

  private async bankLoan(user: ErpUser): Promise<Report> {
    const t = user.tenantId;
    const banks = (await this.db.bank.findMany({ where: { tenantId: t } })) as any[];
    const cn = await this.names(t, 'company', banks.map((b) => b.companyId));
    const gs = (await this.db.bankGuarantee.findMany({ where: { tenantId: t, status: { in: OPEN_G } } })) as any[];
    const loans = await this.erp.raw(t, 'bank.loan', { status: 'ACTIVE' });
    const lcs = (await this.erp.raw(t, 'bank.lc')).filter((x) => !['SETTLED', 'CANCELLED'].includes(x.status));
    const rows = banks.map((b) => {
      const g = r2(gs.filter((x) => x.bankId === b.id).reduce((s, x) => s + num(x.amount), 0)), ln = loans.filter((x) => x.data.bank === b.id), lo = r2(ln.reduce((s, x) => s + num(x.data.outstanding), 0)),
        lc = r2(lcs.filter((x) => x.data.bank === b.id).reduce((s, x) => s + num(x.data.amount), 0)), limit = b.bgLimit != null ? num(b.bgLimit) : null;
      return { bank: b.name + (b.branch ? ` (${b.branch})` : ''), company: cn(b.companyId), limit: limit ?? '', guarantees: g, free: limit != null ? r2(limit - g) : '', loans: lo, loanCount: ln.length, lc, exposure: r2(g + lo + lc), _tone: limit != null && g > limit ? 'bad' : '' };
    });
    return { title: 'Facilities per bank', cards: [{ label: 'Banks', value: banks.length }, { label: 'Total exposure', value: money(rows.reduce((s, r) => s + r.exposure, 0)), hint: 'guarantees + loans + LCs' }],
      tables: [{ title: 'Per bank', columns: [c('bank', 'Bank'), c('company', 'Company'), c('limit', 'Guarantee limit', true), c('guarantees', 'Guarantees used', true), c('free', 'Limit free', true), c('loans', 'Loans outstanding', true), c('loanCount', 'Loans', true), c('lc', 'Open LCs', true), c('exposure', 'Total exposure', true)], rows }] };
  }

  // ================================================================ CSV EXPORT
  async datasets(user: ErpUser) {
    if (await this.erp.limited(user)) return []; // limited view: no exports (Task 16)
    const mine = await this.access.effectiveModules(user.tenantId, user.userId, user.role);
    const out = [{ key: 'core.banks', title: 'Banks' }, { key: 'core.guarantees', title: 'Bank guarantees' }];
    if (mine.includes('project')) out.push({ key: 'core.projects', title: 'Projects' });
    for (const e of ENTITIES) if (mine.includes(moduleOf(e.key)!) || MENUS.some((m) => mine.includes(moduleOf(m.id)!) && m.tabs.some((x) => x.entity === e.key))) out.push({ key: e.key, title: `${e.key.split('.')[0].toUpperCase()} — ${e.title}` });
    return out;
  }
  async dataset(user: ErpUser, key: string): Promise<{ title: string; columns: string[]; rows: any[][] }> {
    const t = user.tenantId;
    const d10 = (v: any) => (v ? new Date(v).toISOString().slice(0, 10) : '');
    if (!(await this.datasets(user)).some((x) => x.key === key)) throw new NotFoundException('Unknown list, or it is in a module that is not active for you');
    if (key === 'core.banks') {
      const cn = await this.names(t, 'company', ((await this.db.bank.findMany({ where: { tenantId: t } })) as any[]).map((b) => b.companyId));
      return { title: 'Banks', columns: ['Company', 'Bank', 'Branch', 'Account No', 'Account Type', 'Guarantee Limit'], rows: ((await this.db.bank.findMany({ where: { tenantId: t } })) as any[]).map((b) => [cn(b.companyId), b.name, b.branch ?? '', b.accountNumber ?? '', b.accountType ?? '', b.bgLimit != null ? num(b.bgLimit) : '']) };
    }
    if (key === 'core.guarantees') {
      const gs = (await this.db.bankGuarantee.findMany({ where: { tenantId: t } })) as any[];
      const cn = await this.names(t, 'company', gs.map((g) => g.companyId));
      return { title: 'Bank guarantees', columns: ['Company', 'Bank', 'Type', 'Guarantee No', 'Beneficiary', 'Amount', 'Issue Date', 'Expiry Date', 'Margin', 'Commission', 'Status'],
        rows: gs.map((g) => [cn(g.companyId), g.bankName, g.type, g.guaranteeNo ?? '', g.beneficiary ?? '', num(g.amount), d10(g.issueDate), d10(g.expiryDate), num(g.marginAmount), num(g.commissionAmount), g.status]) };
    }
    if (key === 'core.projects') {
      const ps = (await this.db.project.findMany({ where: { tenantId: t } })) as any[];
      const cn = await this.names(t, 'company', ps.map((p) => p.companyId));
      return { title: 'Projects', columns: ['Code', 'Project', 'Company', 'Client', 'Contract Amount', 'Start', 'Intended Completion', 'Revised Completion', 'Status'],
        rows: ps.map((p) => [p.code, p.name, cn(p.companyId), p.client ?? '', num(p.contractAmount), d10(p.startDate), d10(p.intendedCompletionDate), d10(p.revisedCompletionDate), p.status]) };
    }
    const def = entityDef(key)!;
    const rows = await this.erp.list(user, key);
    const cols = def.fields.filter((f) => f.type !== 'textarea');
    return { title: def.title, columns: [...(def.series ? ['Number'] : []), ...(def.statuses ? ['Status'] : []), ...cols.map((f) => f.label), ...(def.lines ? ['Lines', 'Total'] : [])],
      rows: rows.map((r) => [...(def.series ? [r.number] : []), ...(def.statuses ? [r.status] : []), ...cols.map((f) => (f.type === 'ref' || f.type === 'multiref' ? r.labels[f.k] : r.data[f.k] ?? '')), ...(def.lines ? [(r.lines ?? []).length, r.total ?? ''] : [])]) };
  }
}
