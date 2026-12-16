// e-GP connector (Task 18). Reads PUBLIC tender data from the government e-GP site
// (bolpatra.gov.np/api/v1 — the same JSON its own public pages use, no sign-in) and imports a tender
// with its bidding documents into a workspace. Read-only: it never signs in, never stores e-GP
// credentials and never submits anything (CLAUDE.md rule 7). Requests are spaced out and the open
// tender list is cached for 15 minutes, fetched only when someone asks.
// © Cuidado Technology Pvt. Ltd.
import { BadGatewayException, BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { createHash } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { MAX_DOCUMENT_BYTES, TenderDocumentsService, storageKeyFor } from '../tender/tender-documents.service';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const LIST_TTL_MS = 15 * 60 * 1000;
const MIN_GAP_MS = 300;
const MAX_LIST_PAGES = 40;

export interface EgpDoc { id: string; kind: string; egpKind: string; title: string; sizeBytes: number | null; sha256: string | null; url: string; }
export interface EgpBrief {
  id: string; reference: string; title: string; office: string; location: string; category: string;
  method: string; contractType: string; status: string; publishAt: string | null; deadline: string | null; opensAt: string | null;
  envelope: string; fiscalYear: string;
}
export interface EgpTender extends EgpBrief {
  officeAddress: string; currency: string; description: string;
  prebidAt: string | null; amendments: number; documents: EgpDoc[]; egpUrl: string;
}

const s = (v: any) => (v == null ? '' : String(v)).trim();
const d = (v: any) => (v ? new Date(v).toISOString() : null);

export function kindFromEgp(k: string): string {
  const u = k.toUpperCase();
  if (u.includes('PRICE') || u.includes('BOQ') || u.includes('SCHEDULE')) return 'BOQ';
  if (u.includes('AMEND') || u.includes('ADDEND')) return 'ADDENDUM';
  if (u.includes('BIDDING') || u.includes('BID_DOC')) return 'BIDDING_DOCUMENT';
  if (u.includes('NOTICE')) return 'NOTICE';
  if (u.includes('RESULT') || u.includes('AWARD')) return 'RESULT';
  return 'OTHER';
}

export function briefFromEgp(r: any): EgpBrief {
  return {
    id: s(r.id), reference: s(r.reference), title: s(r.title), office: s(r.office_name), location: s(r.location),
    category: s(r.category_name || r.category), method: s(r.method), contractType: s(r.contract_type_name || r.contract_type),
    status: s(r.status), publishAt: d(r.publish_at), deadline: d(r.deadline), opensAt: d(r.opens_at),
    envelope: s(r.envelope_mode), fiscalYear: s(r.fiscal_year),
  };
}

export function tenderFromEgp(r: any, base: string): EgpTender {
  const abs = (u: string) => (/^https?:\/\//.test(u) ? u : base + (u.startsWith('/') ? u : '/' + u));
  const docs: EgpDoc[] = [];
  const add = (x: any, fallbackKind: string) => {
    if (!x?.url) return;
    const egpKind = s(x.kind || fallbackKind);
    docs.push({ id: s(x.id) || s(x.url), kind: kindFromEgp(egpKind), egpKind, title: s(x.title) || egpKind || 'Document',
      sizeBytes: Number.isFinite(Number(x.size)) && Number(x.size) > 0 ? Number(x.size) : null,
      sha256: /^[0-9a-f]{64}$/i.test(s(x.sha256)) ? s(x.sha256).toLowerCase() : null, url: abs(s(x.url)) });
  };
  for (const x of Array.isArray(r.documents) ? r.documents : []) add(x, 'BIDDING_DOCUMENT');
  // Amendment shape is not published; take any document links found inside them.
  for (const a of Array.isArray(r.amendments) ? r.amendments : []) {
    if (a?.url) add({ ...a, kind: a.kind || 'AMENDMENT', title: a.title || 'Amendment' }, 'AMENDMENT');
    for (const x of Array.isArray(a?.documents) ? a.documents : []) add({ ...x, kind: x.kind || 'AMENDMENT' }, 'AMENDMENT');
  }
  return {
    ...briefFromEgp(r), officeAddress: s(r.office_address),
    currency: s(r.currency) || 'NPR', description: s(r.description), prebidAt: d(r.prebid_at),
    amendments: Array.isArray(r.amendments) ? r.amendments.length : 0, documents: docs, egpUrl: `${base}/projects/${s(r.id)}`,
  };
}

const NPT = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() + 345 * 60000).toISOString().slice(0, 16).replace('T', ' ') : '');

/** The one-line summary written into the tender's notes on first import. */
export function egpNotes(t: EgpTender): string {
  const bits = [
    t.method && `Method ${t.method}`, t.contractType, t.envelope && `${t.envelope.toLowerCase()} envelope`, t.fiscalYear && `FY ${t.fiscalYear}`,
    t.location, t.prebidAt && `pre-bid ${NPT(t.prebidAt)} NPT`, t.opensAt && `opening ${NPT(t.opensAt)} NPT`,
  ].filter(Boolean);
  return `Imported from e-GP: ${bits.join(' · ')}\n${t.egpUrl}`;
}

@Injectable()
export class EgpService {
  private log = new Logger('EGP');
  private last = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private listCache: { at: number; rows: EgpBrief[]; total: number } | null = null;
  private listLoading: Promise<{ at: number; rows: EgpBrief[]; total: number }> | null = null;

  constructor(private prisma: PrismaService, private storage: StorageService, private docs: TenderDocumentsService) {}

  base() { return (process.env.EGP_BASE_URL || 'https://bolpatra.gov.np').replace(/\/+$/, ''); }

  /** One request at a time, at least MIN_GAP_MS apart — polite to the government server. */
  private polite<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const wait = this.last + MIN_GAP_MS - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      try { return await fn(); } finally { this.last = Date.now(); }
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async get(path: string, timeoutMs = 20000): Promise<Response> {
    const url = /^https?:\/\//.test(path) ? path : this.base() + path;
    try {
      return await this.polite(() => fetch(url, {
        headers: { accept: 'application/json, application/pdf;q=0.9', 'user-agent': 'ProcureNepal/1.0 (+https://procurenepal.com)' },
        signal: AbortSignal.timeout(timeoutMs),
      }));
    } catch (e: any) {
      this.log.warn(`GET ${url} failed: ${e?.message}`);
      throw new BadGatewayException('The e-GP site (bolpatra.gov.np) could not be reached just now. Please try again in a minute, or download the PDF from e-GP and upload it here.');
    }
  }

  private async json(path: string) {
    const r = await this.get(path);
    if (r.status === 404) throw new NotFoundException('That tender was not found on e-GP.');
    if (!r.ok) throw new BadGatewayException(`The e-GP site answered with an error (HTTP ${r.status}). Please try again later.`);
    return r.json();
  }

  private async loadList() {
    const rows: EgpBrief[] = [];
    let page = 1, total = 0;
    for (let i = 0; i < MAX_LIST_PAGES; i++) {
      const j: any = await this.json(`/api/v1/tenders?page=${page}&page_size=100`);
      total = Number(j?.count ?? 0);
      for (const r of Array.isArray(j?.results) ? j.results : []) rows.push(briefFromEgp(r));
      if (!j?.next) break;
      page = Number(j.next) || page + 1;
    }
    return { at: Date.now(), rows, total };
  }

  /** The published e-GP tenders, searchable. Cached for 15 minutes. */
  async list(q: { q?: string; page?: string | number; pageSize?: string | number; open?: string; category?: string; refresh?: string }) {
    if (!this.listCache || Date.now() - this.listCache.at > LIST_TTL_MS || q.refresh === '1') {
      this.listLoading ??= this.loadList().finally(() => { this.listLoading = null; });
      this.listCache = await this.listLoading;
    }
    const words = s(q.q).toLowerCase().split(/\s+/).filter(Boolean);
    const now = Date.now();
    let rows = this.listCache.rows.filter((r) => {
      if (q.open !== '0' && r.deadline && +new Date(r.deadline) < now) return false;
      if (q.category && r.category.toLowerCase() !== s(q.category).toLowerCase()) return false;
      const hay = `${r.reference} ${r.title} ${r.office} ${r.location} ${r.method} ${r.category}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
    rows = rows.sort((a, b) => +new Date(b.publishAt ?? 0) - +new Date(a.publishAt ?? 0));
    const pageSize = Math.min(100, Math.max(5, Number(q.pageSize) || 25));
    const page = Math.max(1, Number(q.page) || 1);
    return {
      fetchedAt: new Date(this.listCache.at).toISOString(), totalOnEgp: this.listCache.total, matched: rows.length,
      page, pageSize, results: rows.slice((page - 1) * pageSize, page * pageSize),
      categories: [...new Set(this.listCache.rows.map((r) => r.category).filter(Boolean))].sort(),
    };
  }

  /** Accepts an e-GP project link, its id, or an IFB number (looked up in the published list). */
  async resolveId(input: string): Promise<string> {
    const raw = s(input);
    if (!raw) throw new BadRequestException('Paste an e-GP project link, its id, or the IFB number.');
    const m = raw.match(UUID);
    if (m) return m[0].toLowerCase();
    const ref = raw.toLowerCase().replace(/\s+/g, '');
    await this.list({ open: '0' }); // makes sure the cached list is loaded
    const hit = (this.listCache?.rows ?? []).find((r) => r.reference.toLowerCase().replace(/\s+/g, '') === ref);
    if (!hit) throw new NotFoundException('No published e-GP tender has that IFB number. Paste the project link from bolpatra.gov.np instead.');
    return hit.id;
  }

  async detail(input: string): Promise<EgpTender> {
    const id = await this.resolveId(input);
    return tenderFromEgp(await this.json(`/api/v1/tenders/${id}`), this.base());
  }

  /** Public document download (also used by the Task 35 auto-reader, with a smaller limit). */
  async downloadDoc(doc: EgpDoc, maxBytes: number = MAX_DOCUMENT_BYTES): Promise<{ bytes: Buffer; sha256: string }> {
    const r = await this.get(doc.url, 90000);
    if (!r.ok) throw new Error(`e-GP answered HTTP ${r.status}`);
    const len = Number(r.headers.get('content-length') ?? 0);
    if (len > maxBytes) throw new Error(`file is larger than ${Math.round(maxBytes / 1024 / 1024)} MB`);
    const bytes = Buffer.from(await r.arrayBuffer());
    if (bytes.length > maxBytes) throw new Error(`file is larger than ${Math.round(maxBytes / 1024 / 1024)} MB`);
    if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error('the download is not a PDF');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (doc.sha256 && doc.sha256 !== sha256) throw new Error('the file does not match the checksum published on e-GP');
    return { bytes, sha256 };
  }

  /**
   * Creates the tender (or refreshes the one with the same IFB number) and keeps its documents.
   * Existing values the user typed are never overwritten — only the e-GP id, dates and empty fields.
   */
  /** Create-or-refresh the Tender row only — no document handling. Shared by import() (below,
   *  which also fetches documents) and syncOpenTenders() (the scheduled job, metadata only —
   *  see that method for why documents are deliberately left for the user to fetch on demand).
   *  Caller must have already checked e.reference/e.title/e.deadline are non-empty. */
  private async upsertTenderRow(tenantId: string, e: EgpTender, trackingOnCreate = false): Promise<{ tender: any; created: boolean }> {
    let tender: any = await this.prisma.tender.findUnique({ where: { tenantId_ifbNumber: { tenantId, ifbNumber: e.reference } } });
    const created = !tender;
    if (created) {
      tender = await this.prisma.tender.create({ data: {
        tenantId, ifbNumber: e.reference, projectTitle: e.title, procuringEntity: e.office || null,
        publicationDate: e.publishAt ? new Date(e.publishAt) : null, deadlineDate: new Date(e.deadline!),
        source: 'egp', status: 'active', egpId: e.id, notes: egpNotes(e),
        procurementCategory: e.category || null, contractType: e.contractType || null, procurementMethod: e.method || null,
        envelopeProcedure: e.envelope || null, fiscalYear: e.fiscalYear || null, bidCurrency: e.currency || null,
        projectLocation: e.location || null,
        // A tender someone explicitly imported (paste a link/IFB) is something they chose to work
        // on, so it starts tracked ("To Participate"); one picked up by the background e-GP sync
        // starts untracked, just sitting in the raw "eGP Tenders" feed until the user picks it up.
        tracking: trackingOnCreate,
      } as any });
    } else {
      const data: any = { egpId: e.id, deadlineDate: new Date(e.deadline!) }; // a deadline extension on e-GP wins
      if (!tender.procuringEntity && e.office) data.procuringEntity = e.office;
      if (!tender.publicationDate && e.publishAt) data.publicationDate = new Date(e.publishAt);
      if (!tender.notes) data.notes = egpNotes(e);
      // Informational metadata only — safe to backfill whenever e-GP has it and our own record doesn't.
      if (!tender.procurementCategory && e.category) data.procurementCategory = e.category;
      if (!tender.contractType && e.contractType) data.contractType = e.contractType;
      if (!tender.procurementMethod && e.method) data.procurementMethod = e.method;
      if (!tender.envelopeProcedure && e.envelope) data.envelopeProcedure = e.envelope;
      if (!tender.fiscalYear && e.fiscalYear) data.fiscalYear = e.fiscalYear;
      if (!tender.bidCurrency && e.currency) data.bidCurrency = e.currency;
      if (!tender.projectLocation && e.location) data.projectLocation = e.location;
      tender = await this.prisma.tender.update({ where: { id: tender.id }, data });
    }
    return { tender, created };
  }

  async import(tenantId: string, userId: string, input: string) {
    const e = await this.detail(input);
    if (!e.reference || !e.title || !e.deadline) throw new BadGatewayException('e-GP returned this tender without an IFB number, title or deadline.');
    const { tender: created0, created } = await this.upsertTenderRow(tenantId, e, true);
    let tender = created0;

    const storage = this.storage.enabled();
    const have = await this.docs.existing(tenantId, tender.id);
    const saved: any[] = [], kept: string[] = [], errors: string[] = [];
    const ref = e.reference.replace(/[\\/]+/g, '_');
    for (const doc of e.documents) {
      const fileName = `${ref} - ${doc.title}.pdf`;
      const same = have.find((h: any) => h.sourceUrl === doc.url || (doc.sha256 && h.sha256 === doc.sha256));
      if (same && (same.status === 'READY' || !storage)) { kept.push(doc.title); continue; }
      if (!storage) {
        saved.push(await this.docs.saveLink(tenantId, userId, tender, { kind: doc.kind, title: doc.title, fileName, sizeBytes: doc.sizeBytes, sha256: doc.sha256, sourceUrl: doc.url }));
        continue;
      }
      try {
        const { bytes, sha256 } = await this.downloadDoc(doc);
        if (same) {
          saved.push(await this.docs.upgradeLink(same.id, bytes, sha256, storageKeyFor(tenantId, tender.id, same.id)));
        } else {
          const dup = have.find((h: any) => h.sha256 === sha256 && h.status === 'READY');
          if (dup) { kept.push(doc.title); continue; }
          saved.push(await this.docs.saveBytes(tenantId, userId, tender, { kind: doc.kind, title: doc.title, fileName, bytes, sha256, sourceUrl: doc.url }));
        }
      } catch (err: any) {
        errors.push(`${doc.title}: ${err?.message ?? 'could not be saved'}`);
      }
    }
    return { tender, created, storage, documents: saved, alreadySaved: kept, errors, egp: e };
  }

  /**
   * Scheduled auto-import (Nov 27 follow-up): brings in tenders newly published on e-GP since the
   * last run, metadata only — no document download, so it's cheap enough to run several times a
   * day and never touches R2/storage. A tender's actual bidding documents are still fetched only
   * when someone opens it and uses "🔄 Refresh from e-GP" (or imports it by hand), same as before.
   * Only ever adds rows for OPEN (deadline not yet passed) e-GP tenders this tenant doesn't have yet
   * — never re-touches one already in the workspace, so nothing a user typed is ever overwritten.
   */
  async syncOpenTenders(tenantId: string, maxNew = 150): Promise<{ openOnEgp: number; alreadyHave: number; newFound: number; created: number; errors: number }> {
    await this.list({ open: '1', pageSize: 100 }); // ensures this.listCache is loaded/fresh (15-min cache)
    const now = Date.now();
    const open = (this.listCache?.rows ?? []).filter((r) => !r.deadline || +new Date(r.deadline) >= now);
    const have = new Set(
      (await this.prisma.tender.findMany({ where: { tenantId, source: 'egp' }, select: { ifbNumber: true } })).map((t: any) => t.ifbNumber),
    );
    const fresh = open.filter((r) => !have.has(r.reference)).slice(0, maxNew);
    let created = 0, errors = 0;
    for (const brief of fresh) {
      try {
        const e = await this.detail(brief.id);
        if (!e.reference || !e.title || !e.deadline) { errors++; continue; }
        const r = await this.upsertTenderRow(tenantId, e);
        if (r.created) created++;
      } catch (err: any) {
        errors++;
        this.log.warn(`auto-import of ${brief.reference} for tenant ${tenantId} failed: ${err?.message}`);
      }
    }
    return { openOnEgp: open.length, alreadyHave: have.size, newFound: fresh.length, created, errors };
  }
}
