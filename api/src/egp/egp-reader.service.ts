// Automatic reading of e-GP bidding documents (Task 35). After each scheduled e-GP sync — and right
// away when someone clicks "+ Track" — the API downloads the tender's PUBLIC bidding document from
// bolpatra.gov.np (the same public document link Task 18's import already uses, no sign-in), reads
// its text on the server and runs the Bid Document Reader's requirement extractor on it. The result
// is saved as unconfirmed TenderRequirement rows ("to check"), which is what drives the ESTIMATED /
// ASSUMED amount on the Tenders page — so estimates now appear without anyone opening a PDF.
//
// Polite and bounded by design (government server, free-tier API):
//   • one document at a time, at least READ_GAP_MS apart, through EgpService's own request queue;
//   • at most EGP_AUTOREAD_PER_RUN documents per run (default 30), tracked tenders first;
//   • each e-GP tender is read ONCE for all workspaces — the result is cached in PlatformSetting
//     under `egp-read:<egp id>` and copied to every workspace that has that tender;
//   • never overwrites anything: rows are only added to a tender that has no requirement rows yet;
//   • documents over MAX_READ_BYTES are skipped; scanned/image PDFs are marked and not retried;
//   • switch it off with EGP_AUTOREAD_DISABLED=true on Render.
// © Cuidado Technology Pvt. Ltd.
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { EgpService, EgpDoc } from './egp.service';
import { StorageService, READ_URL_SECONDS } from '../storage/storage.service';
import { REQUIREMENT_KINDS } from '../tender/tender-requirements.service';
import { pdfBytesToText } from './reader/pdf-text';
import { extractRequirements } from './reader/pdf-requirements';

const KEY = 'egp-read:';
/** Task 37: every bidding document read is also kept in Cloudflare R2, one folder per e-GP tender:
 *  egp-docs/<egp id>/<file>.pdf. ONLY this prefix gets the 90-day auto-delete lifecycle rule in the
 *  R2 dashboard — customers' own uploads live under other prefixes and are never touched. */
export const DOC_PREFIX = 'egp-docs/';
const KEEP_DAYS = 90;
const READ_GAP_MS = 6000;
const PAUSE_MS = 30 * 60_000; // Task 36: e-GP down (maintenance / 5xx) → wait, then try again
const MAX_READ_BYTES = 25 * 1024 * 1024;
const RETRY_AFTER_MS = 2 * 86_400_000;
const MAX_ATTEMPTS = 3;

type Cached = { status: 'ok' | 'scanned' | 'nodoc' | 'failed' | 'unavailable'; at: string; attempts: number; doc?: string; pages?: number; rows?: any[]; error?: string;
  stored?: string; storedAt?: string; bytes?: number; estChecked?: string; ocr?: boolean };

/** e-GP file title → a safe object name. */
export const docKey = (egpId: string, title: string) =>
  DOC_PREFIX + egpId + '/' + (String(title || 'bidding-document').replace(/\.pdf$/i, '').replace(/[^A-Za-z0-9 _.-]+/g, '-').replace(/\s+/g, '_').replace(/-+/g, '-').slice(0, 90) || 'bidding-document') + '.pdf';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** e-GP itself not answering (maintenance page, 5xx, network) — not a problem with the document. */
export const egpDown = (msg: string) => /HTTP 5\d\d|could not be reached|maintenance|timed? ?out|ECONNRESET|ETIMEDOUT/i.test(msg ?? '');

/** The bidding document to read: a real bid document first, e-GP's generated merged one after. */
export function pickBiddingDoc(docs: EgpDoc[]): EgpDoc | null {
  const bid = docs.filter((d) => d.kind === 'BIDDING_DOCUMENT');
  const plain = bid.find((d) => !/merged/i.test(d.title));
  return plain ?? bid[0] ?? docs.find((d) => d.kind === 'NOTICE') ?? null;
}

@Injectable()
export class EgpReaderService {
  private log = new Logger('EgpReader');
  private running: Promise<any> | null = null;
  private pausedUntil = 0;
  private lastRun: { at: string; planned: number; read: number } | null = null;

  constructor(private prisma: PrismaService, private egp: EgpService, private storage: StorageService) {}

  /** The stored copy, if we have one younger than 90 days (the lifecycle rule removes older ones). */
  private storedFresh(c?: Cached | null) {
    return !!(c?.stored && c.storedAt && Date.now() - +new Date(c.storedAt) < (KEEP_DAYS - 1) * 86_400_000 && this.storage.enabled());
  }

  /** Bytes of the stored copy (no e-GP call), or null. */
  private async fromStore(c: Cached): Promise<Buffer | null> {
    try {
      const r = await fetch(this.storage.signedUrl('GET', c.stored!, 120));
      if (!r.ok) return null;
      const b = Buffer.from(await r.arrayBuffer());
      return b.subarray(0, 5).toString('latin1') === '%PDF-' ? b : null;
    } catch { return null; }
  }

  enabled() { return process.env.EGP_AUTOREAD_DISABLED !== 'true' && !process.env.JEST_WORKER_ID; }
  perRun() { const n = Number(process.env.EGP_AUTOREAD_PER_RUN); return Number.isFinite(n) && n >= 0 ? Math.min(n, 200) : 20; }
  paused() { return Date.now() < this.pausedUntil; }

  /** Start a background batch (no-op if one is already running). Never throws. */
  kick(priorityEgpIds: string[] = []) {
    if (!this.enabled() || this.paused()) return;
    if (this.running) { for (const id of priorityEgpIds) if (!this.pending.includes(id)) this.pending.push(id); return; }
    this.running = this.batch(priorityEgpIds)
      .catch((e) => this.log.warn(`auto-read batch failed: ${e?.message}`))
      .finally(() => {
        this.running = null;
        if (this.pending.length) { const next = this.pending.splice(0); this.kick(next); }
      });
  }
  private pending: string[] = [];

  /** Read up to perRun() not-yet-read open e-GP tenders, the given ones first; then copy results out. */
  async batch(priority: string[] = []) {
    await this.applyCached();
    const queue = await this.queue(priority);
    let read = 0;
    // Task 39: a tender someone opens or tracks while a batch is running jumps the queue (it used to
    // wait for the whole batch — several minutes — so the tender page looked stuck on "Reading…").
    const list = queue.slice(0, Math.max(priority.length, this.perRun()));
    let i = 0;
    this.lastRun = { at: new Date().toISOString(), planned: list.length, read: 0 };
    while (i < list.length || this.pending.length) {
      const asked = this.pending.length > 0;
      const egpId = asked ? this.pending.shift()! : list[i++];
      if (asked) {
        const c = await this.status(egpId);
        if (c.status === 'ok' || c.status === 'scanned' || c.status === 'nodoc') { await this.applyCached([egpId]); continue; }
      }
      const r = await this.readOne(egpId);
      if (r.status === 'unavailable') break; // e-GP is down — stop and try again later
      read++;
      this.lastRun.read = read;
      await this.applyCached([egpId]);
      await sleep(READ_GAP_MS);
    }
    if (read) this.log.log(`auto-read ${read} e-GP bidding document(s); ${Math.max(0, queue.length - read)} still waiting`);
    return { read, waiting: Math.max(0, queue.length - read) };
  }

  /** Open e-GP tenders (any workspace except the demo) whose document hasn't been read yet, best first. */
  private async queue(priority: string[]) {
    const now = new Date();
    const demoId = ((await this.prisma.platformSetting.findUnique({ where: { key: 'demo' } })) as any)?.value?.tenantId ?? null;
    const rows: any[] = await this.prisma.tender.findMany({
      where: { egpId: { not: null }, deadlineDate: { gt: now }, ...(demoId ? { tenantId: { not: demoId } } : {}) },
      select: { egpId: true, tracking: true, procurementCategory: true, publicationDate: true },
    });
    const done = new Map<string, Cached>();
    for (const s of await this.prisma.platformSetting.findMany({ where: { key: { startsWith: KEY } }, select: { key: true, value: true } })) {
      done.set(s.key.slice(KEY.length), s.value as any);
    }
    const best = new Map<string, { tracked: boolean; works: boolean; pub: number }>();
    for (const r of rows) {
      const cur = best.get(r.egpId) ?? { tracked: false, works: false, pub: 0 };
      cur.tracked ||= !!r.tracking;
      cur.works ||= /works/i.test(r.procurementCategory ?? '');
      cur.pub = Math.max(cur.pub, r.publicationDate ? +new Date(r.publicationDate) : 0);
      best.set(r.egpId, cur);
    }
    const due = (id: string) => {
      const c = done.get(id);
      if (!c) return true;
      if (c.status === 'scanned' && !c.stored && !(c as any).ocr && this.storage.enabled()) return true; // Task 37: keep a copy for OCR
      const age = Date.now() - +new Date(c.at);
      if (c.status === 'unavailable' || (c.status === 'failed' && egpDown(c.error ?? ''))) return age > PAUSE_MS;
      return c.status === 'failed' && c.attempts < MAX_ATTEMPTS && age > RETRY_AFTER_MS;
    };
    const rest = [...best.entries()]
      .filter(([id]) => due(id) && !priority.includes(id))
      .sort(([, a], [, b]) => Number(b.tracked) - Number(a.tracked) || Number(b.works) - Number(a.works) || b.pub - a.pub)
      .map(([id]) => id);
    // asked for by a person: always (re)read unless it already read cleanly
    const asked = priority.filter((id) => { const c = done.get(id); return !c || c.status === 'failed' || c.status === 'unavailable'; });
    return [...new Set(asked), ...rest];
  }

  /** Download + read one e-GP tender's bidding document and cache the result. */
  async readOne(egpId: string): Promise<Cached> {
    const prev = ((await this.prisma.platformSetting.findUnique({ where: { key: KEY + egpId } })) as any)?.value as Cached | undefined;
    const attempts = (prev?.attempts ?? 0) + 1;
    let result: Cached;
    try {
      const e = await this.egp.detail(egpId);
      const doc = pickBiddingDoc(e.documents);
      if (!doc) {
        result = { status: 'nodoc', at: new Date().toISOString(), attempts };
      } else if (doc.sizeBytes && doc.sizeBytes > MAX_READ_BYTES) {
        result = { status: 'failed', at: new Date().toISOString(), attempts: MAX_ATTEMPTS, doc: doc.title, error: 'document too large to read automatically' };
      } else {
        // Task 37: read from our own stored copy when we have one; otherwise download from e-GP once and keep it
        let bytes: Buffer | null = this.storedFresh(prev) ? await this.fromStore(prev!) : null;
        let stored: Pick<Cached, 'stored' | 'storedAt' | 'bytes'> = bytes ? { stored: prev!.stored, storedAt: prev!.storedAt, bytes: bytes.length } : {};
        if (!bytes) {
          bytes = (await this.egp.downloadDoc(doc, MAX_READ_BYTES)).bytes;
          if (this.storage.enabled()) {
            const key = docKey(egpId, doc.title);
            try { await this.storage.put(key, bytes); stored = { stored: key, storedAt: new Date().toISOString(), bytes: bytes.length }; }
            catch (e: any) { this.log.warn(`could not keep ${key} in storage: ${e?.message}`); }
          }
        }
        const pdf = await pdfBytesToText(new Uint8Array(bytes), 300);
        if (pdf.scanned) {
          result = { status: 'scanned', at: new Date().toISOString(), attempts, doc: doc.title, pages: pdf.pages, ...stored };
        } else {
          const rows = extractRequirements(pdf.text).map((r: any) => ({
            kind: r.kind, label: String(r.label).slice(0, 300), data: r.data,
            sourceText: r.sourceText ? String(r.sourceText).slice(0, 1000) : null,
            confidence: Math.max(0, Math.min(1, Number(r.confidence) || 0)),
          }));
          result = { status: 'ok', at: new Date().toISOString(), attempts, doc: doc.title, pages: pdf.pages, rows, ...stored };
        }
      }
    } catch (err: any) {
      const msg = String(err?.message ?? err).slice(0, 300);
      if (egpDown(msg)) {
        // not this document's fault: don't use up its attempts, pause everything for a while
        result = { status: 'unavailable', at: new Date().toISOString(), attempts: prev?.attempts ?? 0, error: msg };
        this.pausedUntil = Date.now() + PAUSE_MS;
        this.log.warn(`e-GP is not answering (${msg}) — auto-read paused for 30 minutes`);
      } else {
        result = { status: 'failed', at: new Date().toISOString(), attempts, error: msg };
        this.log.warn(`auto-read of e-GP ${egpId} failed (attempt ${attempts}): ${msg}`);
      }
    }
    await this.prisma.platformSetting.upsert({
      where: { key: KEY + egpId },
      create: { key: KEY + egpId, value: result as any },
      update: { value: result as any },
    });
    return result;
  }

  /** Copy cached reads into every workspace's tender that has that e-GP id and no requirement rows yet. */
  async applyCached(onlyEgpIds?: string[]) {
    const tenders: any[] = await this.prisma.tender.findMany({
      where: { egpId: onlyEgpIds ? { in: onlyEgpIds } : { not: null }, requirements: { none: {} } },
      select: { id: true, tenantId: true, egpId: true },
    });
    if (!tenders.length) return 0;
    const ids = [...new Set(tenders.map((t) => t.egpId))];
    const cache = new Map<string, Cached>();
    for (let i = 0; i < ids.length; i += 500) {
      const part = ids.slice(i, i + 500).map((id) => KEY + id);
      for (const s of await this.prisma.platformSetting.findMany({ where: { key: { in: part } }, select: { key: true, value: true } })) {
        cache.set(s.key.slice(KEY.length), s.value as any);
      }
    }
    let applied = 0;
    for (const t of tenders) {
      const c = cache.get(t.egpId);
      if (c?.status !== 'ok' || !c.rows?.length) continue;
      await this.prisma.tenderRequirement.createMany({
        data: c.rows.map((r: any, i: number) => ({
          tenantId: t.tenantId, tenderId: t.id, kind: r.kind, label: r.label, data: r.data, sourceText: r.sourceText,
          confidence: r.confidence, sortOrder: i, needsVerification: true,
        })),
      });
      applied++;
    }
    return applied;
  }

  /** For the web app: one tender of this workspace — optionally start reading it now. */
  async forTender(tenantId: string, tenderId: string, start: boolean) {
    const t: any = await this.prisma.tender.findFirst({ where: { id: tenderId, tenantId }, select: { egpId: true } });
    if (!t?.egpId) return { status: 'not-egp' };
    const s: any = await this.status(t.egpId);
    if (s.status === 'failed' && egpDown(s.error ?? '')) s.status = 'unavailable';
    if (start && this.enabled() && (s.status === 'waiting' || s.status === 'failed' || s.status === 'unavailable')) {
      if (this.paused()) return { ...s, status: 'unavailable', retryAt: new Date(this.pausedUntil).toISOString() };
      this.kick([t.egpId]);
      return { ...s, status: 'reading' };
    }
    if (s.status === 'ok') await this.applyCached([t.egpId]); // a workspace that picked it up after the read
    return s;
  }

  /** Task 37: requirement rows read with OCR in a Super Admin's browser — shared with every workspace that
   *  has this e-GP tender (only tenders with no rows yet; rows stay "to check"). Others: saved only to their
   *  own tender by the web app. */
  async shareOcr(user: any, tenderId: string, body: any) {
    if (user?.role !== 'SUPER_ADMIN') return { shared: false };
    const t: any = await this.prisma.tender.findFirst({ where: { id: tenderId, tenantId: user.tenantId }, select: { egpId: true } });
    if (!t?.egpId) return { shared: false };
    const kinds = new Set(REQUIREMENT_KINDS as readonly string[]);
    const rows = (Array.isArray(body?.rows) ? body.rows : []).slice(0, 60)
      .filter((r: any) => kinds.has(String(r?.kind)))
      .map((r: any) => ({ kind: String(r.kind), label: String(r.label ?? '').slice(0, 300), data: r.data ?? {},
        sourceText: r.sourceText ? String(r.sourceText).slice(0, 1000) : null, confidence: Math.max(0, Math.min(0.6, Number(r.confidence) || 0)) }));
    if (!rows.length) return { shared: false };
    const prev = ((await this.prisma.platformSetting.findUnique({ where: { key: KEY + t.egpId } })) as any)?.value ?? {};
    const value = { ...prev, status: 'ok', at: new Date().toISOString(), attempts: prev.attempts ?? 1, rows, ocr: true,
      pages: Number(body?.pages) || prev.pages || null, ocrPagesRead: Number(body?.pagesRead) || null, ocrConfidence: Number(body?.confidence) || null };
    await this.prisma.platformSetting.upsert({ where: { key: KEY + t.egpId }, create: { key: KEY + t.egpId, value }, update: { value } });
    const applied = await this.applyCached([t.egpId]);
    return { shared: true, applied };
  }

  /** Task 39: Super Admin overview of the automatic reading (Admin Panel card). */
  async adminStatus(user: any) {
    if (user?.role !== 'SUPER_ADMIN') return { allowed: false };
    const now = new Date();
    const open: any[] = await this.prisma.tender.findMany({ where: { egpId: { not: null }, deadlineDate: { gt: now } }, select: { egpId: true }, distinct: ['egpId'] as any });
    const ids = new Set(open.map((o) => o.egpId));
    const counts: Record<string, number> = { ok: 0, scanned: 0, nodoc: 0, failed: 0, unavailable: 0, ocr: 0 };
    let stored = 0, seen = 0;
    for (const s of await this.prisma.platformSetting.findMany({ where: { key: { startsWith: KEY } }, select: { key: true, value: true } })) {
      const id = s.key.slice(KEY.length); if (!ids.has(id)) continue;
      const v: any = s.value; seen++;
      counts[v?.status] = (counts[v?.status] ?? 0) + 1;
      if (v?.ocr) counts.ocr++;
      if (v?.stored) stored++;
    }
    return { allowed: true, enabled: this.enabled(), running: !!this.running, paused: this.paused(), pausedUntil: this.paused() ? new Date(this.pausedUntil).toISOString() : null,
      perRun: this.perRun(), everyMinutes: 10, open: ids.size, waiting: ids.size - seen, counts, stored, lastRun: this.lastRun };
  }

  /** Task 39: Super Admin "read now" — optionally give failed documents another chance first. */
  async adminRun(user: any, retryFailed: boolean) {
    if (user?.role !== 'SUPER_ADMIN') return { started: false };
    const reset = retryFailed ? await this.resetFailed() : 0;
    this.pausedUntil = 0;
    this.kick();
    return { started: true, reset };
  }

  /** Task 43: give every failed / unavailable document of an OPEN tender a fresh set of attempts
   *  (used by the daily 3:30 AM run and by "Retry failed"). Documents of closed tenders are left alone. */
  async resetFailed(): Promise<number> {
    const open = new Set((await this.prisma.tender.findMany({ where: { egpId: { not: null }, deadlineDate: { gt: new Date() } }, select: { egpId: true } }) as any[]).map((t) => t.egpId));
    let reset = 0;
    for (const s of await this.prisma.platformSetting.findMany({ where: { key: { startsWith: KEY } }, select: { key: true, value: true } })) {
      const v: any = s.value;
      if (v?.status !== 'failed' && v?.status !== 'unavailable') continue;
      if (!open.has(s.key.slice(KEY.length))) continue;
      if (/too large/i.test(v?.error ?? '')) continue; // retrying won't change the size
      await this.prisma.platformSetting.update({ where: { key: s.key }, data: { value: { ...v, attempts: 0, at: new Date(0).toISOString() } } });
      reset++;
    }
    return reset;
  }

  /** Task 43: documents read before the Reader knew the stated estimate ("The estimated amount for the
   *  works is NRs …") — read their first pages again, from our stored copy when we have one, and ADD a
   *  COST_ESTIMATE row (to check) to each workspace's tender that doesn't have one. Nothing is removed or
   *  overwritten. Open tenders only; single-envelope works first; at most `limit` documents per call. */
  async backfillEstimates(limit = 40): Promise<{ checked: number; found: number; added: number }> {
    if (!this.enabled() || this.paused()) return { checked: 0, found: 0, added: 0 };
    const open: any[] = await this.prisma.tender.findMany({
      where: { egpId: { not: null }, deadlineDate: { gt: new Date() } },
      select: { egpId: true, envelopeProcedure: true, procurementCategory: true },
    });
    const rank = new Map<string, number>();
    for (const t of open) rank.set(t.egpId, Math.max(rank.get(t.egpId) ?? 0, (/single/i.test(t.envelopeProcedure ?? '') ? 2 : 0) + (/works/i.test(t.procurementCategory ?? '') ? 1 : 0)));
    const todo: { egpId: string; c: Cached }[] = [];
    for (const s of await this.prisma.platformSetting.findMany({ where: { key: { in: [...rank.keys()].map((id) => KEY + id) } }, select: { key: true, value: true } })) {
      const c: any = s.value;
      if (c?.status !== 'ok' || c.estChecked || c.ocr) continue;
      if ((c.rows ?? []).some((r: any) => r.kind === 'COST_ESTIMATE')) continue;
      todo.push({ egpId: s.key.slice(KEY.length), c });
    }
    todo.sort((a, b) => (rank.get(b.egpId)! - rank.get(a.egpId)!) || Number(this.storedFresh(b.c)) - Number(this.storedFresh(a.c)));
    let checked = 0, found = 0, added = 0;
    for (const { egpId, c } of todo.slice(0, limit)) {
      if (this.paused()) break;
      let bytes: Buffer | null = this.storedFresh(c) ? await this.fromStore(c) : null;
      try {
        if (!bytes) {
          const e = await this.egp.detail(egpId);
          const doc = pickBiddingDoc(e.documents);
          if (!doc || (doc.sizeBytes && doc.sizeBytes > MAX_READ_BYTES)) { await this.markEst(egpId, c, null); checked++; continue; }
          bytes = (await this.egp.downloadDoc(doc, MAX_READ_BYTES)).bytes;
          await sleep(READ_GAP_MS);
        }
        const pdf = await pdfBytesToText(new Uint8Array(bytes), 25);
        const row = pdf.scanned ? null : extractRequirements(pdf.text).find((r: any) => r.kind === 'COST_ESTIMATE') ?? null;
        const saved = row ? { kind: row.kind, label: String(row.label).slice(0, 300), data: row.data, sourceText: row.sourceText ? String(row.sourceText).slice(0, 1000) : null, confidence: Math.max(0, Math.min(1, Number(row.confidence) || 0)) } : null;
        await this.markEst(egpId, c, saved);
        checked++;
        if (saved) { found++; added += await this.addRow(egpId, saved); }
      } catch (err: any) {
        const msg = String(err?.message ?? err);
        if (egpDown(msg)) { this.pausedUntil = Date.now() + PAUSE_MS; break; }
        await this.markEst(egpId, c, null);
        checked++;
      }
    }
    if (checked) this.log.log(`estimate backfill: ${checked} document(s) checked, ${found} stated estimate(s) found, ${added} row(s) added`);
    return { checked, found, added };
  }

  private async markEst(egpId: string, c: Cached, row: any | null) {
    const value: any = { ...c, estChecked: new Date().toISOString(), rows: row ? [...(c.rows ?? []), row] : c.rows };
    await this.prisma.platformSetting.update({ where: { key: KEY + egpId }, data: { value } });
  }

  /** Add one requirement row to every workspace tender with this e-GP id that doesn't have that kind yet. */
  private async addRow(egpId: string, row: any): Promise<number> {
    const tenders: any[] = await this.prisma.tender.findMany({ where: { egpId }, select: { id: true, tenantId: true, requirements: { select: { kind: true } } } as any });
    let n = 0;
    for (const t of tenders) {
      if ((t.requirements ?? []).some((r: any) => r.kind === row.kind)) continue;
      await this.prisma.tenderRequirement.create({ data: { tenantId: t.tenantId, tenderId: t.id, kind: row.kind, label: row.label, data: row.data,
        sourceText: row.sourceText, confidence: row.confidence, sortOrder: 99, needsVerification: true } });
      n++;
    }
    return n;
  }

  /** Status for one tender (for the "+ Track" / tender page): read, waiting, scanned, … */
  async status(egpId: string) {
    const c = ((await this.prisma.platformSetting.findUnique({ where: { key: KEY + egpId } })) as any)?.value as Cached | undefined;
    if (!c) return { status: 'waiting' };
    let docUrl: string | null = null;
    if (this.storedFresh(c)) {
      try { docUrl = this.storage.signedUrl('GET', c.stored!, READ_URL_SECONDS, { inlineAs: (c.doc || 'bidding-document').replace(/\.pdf$/i, '') + '.pdf' }); } catch { /* storage off */ }
    }
    return { status: c.status, at: c.at, doc: c.doc ?? null, pages: c.pages ?? null, error: c.error ?? null, found: c.rows?.length ?? 0,
      docUrl, storedAt: c.storedAt ?? null, keepUntil: c.storedAt ? new Date(+new Date(c.storedAt) + KEEP_DAYS * 86_400_000).toISOString().slice(0, 10) : null };
  }
}
