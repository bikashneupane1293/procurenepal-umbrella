// Tender documents (Task 18): the PDFs kept for a tender — bidding document, BOQ, addenda…
// Flow for an upload from the browser:
//   1. POST   /tenders/:id/documents            → row PENDING + presigned PUT URL (15 min)
//   2. browser PUTs the file straight to R2
//   3. POST   /tenders/:id/documents/:doc/complete → server checks the stored size → READY
//   4. POST   /tenders/:id/documents/:doc/open     → presigned GET URL (10 min) for the viewer
// Retention (live customer data): nothing here erases a file. "Remove" only hides the row; Owners
// and Directors can bring it back. © Cuidado Technology Pvt. Ltd.
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { READ_URL_SECONDS, StorageService, UPLOAD_URL_SECONDS } from '../storage/storage.service';

export const DOCUMENT_KINDS = ['NOTICE', 'BIDDING_DOCUMENT', 'BOQ', 'ADDENDUM', 'RESULT', 'OTHER'] as const;
export const MAX_DOCUMENT_BYTES = 100 * 1024 * 1024; // 100 MB
const RESTORE_ROLES = ['OWNER', 'SUPER_ADMIN', 'DIRECTOR'];
const MAX_PER_TENDER = 50;

/** "t/<tenant>/tenders/<tender>/<doc>.pdf" — unique, immutable, never built from the user's file name. */
export const storageKeyFor = (tenantId: string, tenderId: string, docId: string) => `t/${tenantId}/tenders/${tenderId}/${docId}.pdf`;

export function cleanFileName(name: unknown): string {
  const s = String(name ?? '').replace(/[\\/\r\n\t"<>|?*:]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!s) return 'document.pdf';
  return /\.pdf$/i.test(s) ? s : `${s}.pdf`;
}

const pub = (d: any) => {
  if (!d) return d;
  const { storageKey, ...rest } = d;
  return { ...rest, stored: !!storageKey && d.status === 'READY' };
};

@Injectable()
export class TenderDocumentsService {
  constructor(private prisma: PrismaService, private storage: StorageService) {}

  private async tender(tenantId: string, tenderId: string) {
    const t = await this.prisma.tender.findFirst({ where: { id: tenderId, tenantId } });
    if (!t) throw new NotFoundException('Tender not found or access denied');
    return t;
  }

  private async doc(tenantId: string, tenderId: string, id: string) {
    const d = await this.prisma.tenderDocument.findFirst({ where: { id, tenantId, tenderId } });
    if (!d) throw new NotFoundException('Document not found');
    return d;
  }

  status() {
    return { storage: this.storage.enabled(), maxBytes: MAX_DOCUMENT_BYTES, kinds: DOCUMENT_KINDS };
  }

  async list(tenantId: string, tenderId: string, includeRemoved = false) {
    await this.tender(tenantId, tenderId);
    const rows = await this.prisma.tenderDocument.findMany({ where: { tenantId, tenderId } });
    return rows
      .filter((d: any) => includeRemoved || !d.deletedAt)
      .sort((a: any, b: any) => +new Date(a.createdAt) - +new Date(b.createdAt))
      .map(pub);
  }

  private kind(k: unknown) {
    const kind = String(k ?? 'OTHER').toUpperCase();
    if (!(DOCUMENT_KINDS as readonly string[]).includes(kind)) throw new BadRequestException(`Unknown document type "${k}"`);
    return kind;
  }

  private sha(v: unknown): string | null {
    if (v == null || v === '') return null;
    const s = String(v).toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(s)) throw new BadRequestException('sha256 must be 64 hex characters');
    return s;
  }

  async startUpload(tenantId: string, userId: string, tenderId: string, body: any) {
    const t = await this.tender(tenantId, tenderId);
    if (!this.storage.enabled()) this.storage.signedUrl('PUT', 'x', 1); // throws the plain "not set up" message
    const size = Number(body?.sizeBytes);
    if (!Number.isInteger(size) || size <= 0) throw new BadRequestException('sizeBytes is required');
    if (size > MAX_DOCUMENT_BYTES) throw new BadRequestException(`The file is larger than ${MAX_DOCUMENT_BYTES / 1024 / 1024} MB.`);
    const fileName = cleanFileName(body?.fileName);
    const kind = this.kind(body?.kind);
    const sha256 = this.sha(body?.sha256);
    const live = (await this.prisma.tenderDocument.findMany({ where: { tenantId, tenderId } })).filter((d: any) => !d.deletedAt);
    if (live.length >= MAX_PER_TENDER) throw new BadRequestException(`A tender can keep up to ${MAX_PER_TENDER} documents.`);
    if (sha256) {
      const same = live.find((d: any) => d.sha256 === sha256 && d.status === 'READY');
      if (same) throw new ConflictException(`This exact file is already saved for this tender ("${same.title}").`);
    }
    const id = randomUUID();
    const key = storageKeyFor(tenantId, tenderId, id);
    const title = String(body?.title ?? '').trim().slice(0, 200) || fileName.replace(/\.pdf$/i, '');
    const doc = await this.prisma.tenderDocument.create({ data: {
      id, tenantId, tenderId, ifbNumber: t.ifbNumber, kind, title, fileName, sizeBytes: size, sha256,
      storageKey: key, status: 'PENDING', source: 'UPLOAD', uploadedBy: userId,
    } });
    return { document: pub(doc), uploadUrl: this.storage.signedUrl('PUT', key, UPLOAD_URL_SECONDS), headers: { 'content-type': 'application/pdf' } };
  }

  async complete(tenantId: string, tenderId: string, id: string, body: any) {
    const d: any = await this.doc(tenantId, tenderId, id);
    if (d.status === 'READY') return pub(d);
    if (d.status !== 'PENDING' || !d.storageKey) throw new BadRequestException('This document has no upload waiting.');
    const head = await this.storage.head(d.storageKey);
    if (!head) throw new BadRequestException('The file has not reached storage yet — please upload it again.');
    if (d.sizeBytes && head.size !== d.sizeBytes) throw new BadRequestException(`The stored file is ${head.size} bytes but ${d.sizeBytes} were expected — please upload it again.`);
    const pageCount = body?.pageCount == null ? null : Number(body.pageCount);
    const data: any = { status: 'READY', sizeBytes: head.size };
    if (pageCount != null && Number.isInteger(pageCount) && pageCount > 0 && pageCount < 100000) data.pageCount = pageCount;
    const sha = this.sha(body?.sha256);
    if (sha) data.sha256 = sha;
    return pub(await this.prisma.tenderDocument.update({ where: { id: d.id }, data }));
  }

  /** A link for the viewer (inline) or for saving (download). Also used for e-GP link-only rows. */
  async open(tenantId: string, tenderId: string, id: string, download = false) {
    const d: any = await this.doc(tenantId, tenderId, id);
    if (d.deletedAt) throw new NotFoundException('This document was removed.');
    if (d.status === 'LINK') return { url: d.sourceUrl, external: true, fileName: d.fileName };
    if (d.status !== 'READY' || !d.storageKey) throw new BadRequestException('This document is still uploading.');
    const opt = download ? { downloadAs: d.fileName } : { inlineAs: d.fileName };
    return { url: this.storage.signedUrl('GET', d.storageKey, READ_URL_SECONDS, opt), external: false, fileName: d.fileName, expiresInSeconds: READ_URL_SECONDS };
  }

  async update(tenantId: string, tenderId: string, id: string, body: any) {
    const d: any = await this.doc(tenantId, tenderId, id);
    const data: any = {};
    if (body?.kind !== undefined) data.kind = this.kind(body.kind);
    if (body?.title !== undefined) {
      const title = String(body.title ?? '').trim().slice(0, 200);
      if (!title) throw new BadRequestException('title cannot be empty');
      data.title = title;
    }
    if (body?.pageCount !== undefined) {
      const n = Number(body.pageCount);
      if (!Number.isInteger(n) || n <= 0 || n >= 100000) throw new BadRequestException('pageCount must be a whole number');
      data.pageCount = n;
    }
    if (body?.sha256 !== undefined && !d.sha256) data.sha256 = this.sha(body.sha256);
    return pub(await this.prisma.tenderDocument.update({ where: { id: d.id }, data }));
  }

  /** Hide from the list. The file itself is kept. */
  async remove(tenantId: string, userId: string, tenderId: string, id: string) {
    const d: any = await this.doc(tenantId, tenderId, id);
    if (d.deletedAt) return pub(d);
    return pub(await this.prisma.tenderDocument.update({ where: { id: d.id }, data: { deletedAt: new Date(), deletedBy: userId } }));
  }

  async restore(tenantId: string, role: string, tenderId: string, id: string) {
    if (!RESTORE_ROLES.includes(role)) throw new ForbiddenException('Only an Owner or Director can bring back a removed document.');
    const d: any = await this.doc(tenantId, tenderId, id);
    return pub(await this.prisma.tenderDocument.update({ where: { id: d.id }, data: { deletedAt: null, deletedBy: null } }));
  }

  /** Used by the e-GP import: the server already has the bytes. */
  async saveBytes(tenantId: string, userId: string, tender: { id: string; ifbNumber: string }, f: {
    kind: string; title: string; fileName: string; bytes: Buffer; sha256: string; sourceUrl: string;
  }) {
    const id = randomUUID();
    const key = storageKeyFor(tenantId, tender.id, id);
    await this.storage.put(key, f.bytes);
    return pub(await this.prisma.tenderDocument.create({ data: {
      id, tenantId, tenderId: tender.id, ifbNumber: tender.ifbNumber, kind: this.kind(f.kind), title: f.title.slice(0, 200),
      fileName: cleanFileName(f.fileName), sizeBytes: f.bytes.length, sha256: f.sha256, storageKey: key,
      status: 'READY', source: 'EGP', sourceUrl: f.sourceUrl, uploadedBy: userId,
    } }));
  }

  /** Used by the e-GP import when storage is not set up: keep the official link only. */
  async saveLink(tenantId: string, userId: string, tender: { id: string; ifbNumber: string }, f: {
    kind: string; title: string; fileName: string; sizeBytes?: number | null; sha256?: string | null; sourceUrl: string;
  }) {
    return pub(await this.prisma.tenderDocument.create({ data: {
      tenantId, tenderId: tender.id, ifbNumber: tender.ifbNumber, kind: this.kind(f.kind), title: f.title.slice(0, 200),
      fileName: cleanFileName(f.fileName), sizeBytes: f.sizeBytes ?? null, sha256: f.sha256 ?? null, storageKey: null,
      status: 'LINK', source: 'EGP', sourceUrl: f.sourceUrl, uploadedBy: userId,
    } }));
  }

  async existing(tenantId: string, tenderId: string) {
    return (await this.prisma.tenderDocument.findMany({ where: { tenantId, tenderId } })).filter((d: any) => !d.deletedAt);
  }

  async upgradeLink(id: string, bytes: Buffer, sha256: string, key: string) {
    await this.storage.put(key, bytes);
    return pub(await this.prisma.tenderDocument.update({ where: { id }, data: { storageKey: key, status: 'READY', sizeBytes: bytes.length, sha256 } }));
  }
}
