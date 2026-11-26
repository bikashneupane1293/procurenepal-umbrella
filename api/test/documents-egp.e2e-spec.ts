// Task 18 — tender documents in file storage + e-GP import. Real app, in-memory DB, and one local
// HTTP server that plays both the e-GP site and Cloudflare R2. Nothing real is contacted.
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { createHash } from 'crypto';
import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { FakePrisma } from './fake-prisma';

process.env.JWT_ACCESS_SECRET = 'test-secret-only';

const ID1 = '017caa96-e6f8-4bc5-8e67-030ced12da8a';
const ID2 = 'fc0ca9d6-48dd-42b1-b842-6ef2979a49f5';
const ID3 = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'; // bad checksum
const pdf = (tag: string) => Buffer.from(`%PDF-1.4\n% ${tag}\n%%EOF\n`, 'latin1');
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const FILES: Record<string, Buffer> = {
  [`/api/v1/tenders/${ID1}/revisions/1/bid-document`]: pdf('merged'),
  [`/api/v1/tenders/${ID1}/documents/9020e644-be50-4460-a308-0c4f91fe04e4`]: pdf('sbd'),
  [`/api/v1/tenders/${ID1}/revisions/1/price-schedule`]: pdf('boq'),
  [`/api/v1/tenders/${ID3}/documents/d1`]: pdf('tampered'),
  [`/api/v1/tenders/${ID3}/documents/d2`]: pdf('fine'),
};
const future = new Date(Date.now() + 20 * 864e5).toISOString();
const past = new Date(Date.now() - 2 * 864e5).toISOString();
const brief = (id: string, reference: string, title: string, deadline: string, extra: any = {}) => ({
  id, reference, title, office_name: 'Social Development Division Office, Dang', location: 'Ghorahi-18, Dang', category: 'WORKS',
  category_name: 'Works', method: 'NCB', contract_type_name: 'Unit Rate Contract', status: 'PUBLISHED', deadline,
  opens_at: deadline, publish_at: '2026-11-20T18:15:00Z', ...extra,
});
const DETAIL: Record<string, any> = {
  [ID1]: {
    ...brief(ID1, '3500056025/NCB/WORKS/SDDOD/03/083/084', 'Shree Prathamik Bidhyalaya Ghoddaura ma Adhuro Bhawan Nirman', future),
    office_address: 'Tulsipur-12, Dang', envelope_mode: 'SINGLE', fiscal_year: '2083/084', currency: 'NPR', prebid_at: '2026-12-01T07:15:00Z',
    description: 'School building', amendments: [],
    documents: [
      { id: 'm', kind: 'BIDDING_DOCUMENT', generated: true, title: 'Merged Bidding Document', sha256: '', url: `/api/v1/tenders/${ID1}/revisions/1/bid-document` },
      { id: '9020e644-be50-4460-a308-0c4f91fe04e4', kind: 'BIDDING_DOCUMENT', title: 'SBD Works NCB 3', size: 99, sha256: sha(pdf('sbd')), url: `/api/v1/tenders/${ID1}/documents/9020e644-be50-4460-a308-0c4f91fe04e4` },
      { id: 'm-schedule', kind: 'PRICE_SCHEDULE', generated: true, title: 'BOQ', url: `/api/v1/tenders/${ID1}/revisions/1/price-schedule` },
    ],
  },
  [ID3]: {
    ...brief(ID3, 'IFB/BAD/1', 'Checksum test', future), documents: [
      { id: 'd1', kind: 'BIDDING_DOCUMENT', title: 'Tampered', sha256: 'f'.repeat(64), url: `/api/v1/tenders/${ID3}/documents/d1` },
      { id: 'd2', kind: 'BIDDING_DOCUMENT', title: 'Fine', url: `/api/v1/tenders/${ID3}/documents/d2` },
    ],
  },
};
const LIST = [
  brief(ID1, '3500056025/NCB/WORKS/SDDOD/03/083/084', 'Shree Prathamik Bidhyalaya Ghoddaura ma Adhuro Bhawan Nirman', future),
  brief(ID2, '3370103011/IDOILAM/NCB/W/01/83/84', 'Upgrading of Road from Ilam Chulachuli', future, { office_name: 'Infrastructure Development Office,Ilam', location: 'Ilam' }),
  brief('bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee', 'OLD/1', 'Closed road tender', past),
];

describe('Tender documents + e-GP import (e2e)', () => {
  let app: INestApplication;
  let db: FakePrisma;
  let server: Server;
  let base = '';
  let egpUp = true;
  const stored = new Map<string, Buffer>();
  const egpHits: string[] = [];
  const tok: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tok[who]}` });
  const storageOn = () => Object.assign(process.env, { R2_ENDPOINT: base, R2_BUCKET: 'bkt', R2_ACCESS_KEY_ID: 'AK', R2_SECRET_ACCESS_KEY: 'SK' });
  const storageOff = () => { delete process.env.R2_ENDPOINT; delete process.env.R2_BUCKET; delete process.env.R2_ACCESS_KEY_ID; delete process.env.R2_SECRET_ACCESS_KEY; delete process.env.R2_ACCOUNT_ID; };

  beforeAll(async () => {
    server = createServer((req, res) => {
      const u = new URL(req.url!, 'http://x');
      // ---- fake R2 (path style /bkt/<key>, presigned) ----
      if (u.pathname.startsWith('/bkt/')) {
        if (!u.searchParams.get('X-Amz-Signature') || !u.searchParams.get('X-Amz-Expires')) { res.writeHead(403); return res.end(); }
        const key = decodeURIComponent(u.pathname.slice(5));
        if (req.method === 'PUT') {
          const chunks: Buffer[] = [];
          req.on('data', (c) => chunks.push(c));
          req.on('end', () => { stored.set(key, Buffer.concat(chunks)); res.writeHead(200); res.end(); });
          return;
        }
        const b = stored.get(key);
        if (!b) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'content-length': String(b.length), 'content-type': 'application/pdf' });
        return res.end(req.method === 'HEAD' ? undefined : b);
      }
      // ---- fake e-GP ----
      egpHits.push(u.pathname + u.search);
      if (!egpUp) { req.socket.destroy(); return; }
      if (u.pathname === '/api/v1/tenders') {
        const page = Number(u.searchParams.get('page') ?? 1);
        const rows = page === 1 ? LIST.slice(0, 2) : LIST.slice(2);
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ count: LIST.length, page, page_size: 2, next: page === 1 ? 2 : null, results: rows }));
      }
      const m = u.pathname.match(/^\/api\/v1\/tenders\/([0-9a-f-]{36})$/);
      if (m) {
        if (!DETAIL[m[1]]) { res.writeHead(404); return res.end('{"detail":"Not found."}'); }
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(DETAIL[m[1]]));
      }
      if (FILES[u.pathname]) { res.writeHead(200, { 'content-type': 'application/pdf' }); return res.end(FILES[u.pathname]); }
      res.writeHead(404); res.end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    process.env.EGP_BASE_URL = base;
    storageOn();

    db = new FakePrisma();
    const mod = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(PrismaService).useValue(db).compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
    const jwt = mod.get(JwtService);
    db.db.tenant.push({ id: 'A', name: 'A' }, { id: 'B', name: 'B' });
    db.db.user.push(
      { id: 'ownerA', email: 'o@a.com', fullName: 'O', role: 'OWNER', tenantId: 'A', isActive: true, modules: [], passwordHash: 'x' },
      { id: 'staffA', email: 's@a.com', fullName: 'S', role: 'ESTIMATOR', tenantId: 'A', isActive: true, modules: [], passwordHash: 'x' },
      { id: 'ownerB', email: 'o@b.com', fullName: 'O', role: 'OWNER', tenantId: 'B', isActive: true, modules: [], passwordHash: 'x' },
    );
    db.db.tender.push({ id: 'T1', tenantId: 'A', ifbNumber: 'IFB/1', projectTitle: 'Bridge', reqProjectTypes: [], deadlineDate: new Date(future) });
    for (const id of ['ownerA', 'staffA', 'ownerB']) tok[id] = jwt.sign({ sub: id }, { secret: 'test-secret-only' });
  });
  afterAll(async () => { await app.close(); server.close(); storageOff(); delete process.env.EGP_BASE_URL; });

  it('says whether storage is set up', async () => {
    expect((await http().get('/documents/status').set(as('ownerA')).expect(200)).body).toMatchObject({ storage: true, maxBytes: 104857600 });
  });

  it('uploads a PDF straight to storage, checks it, and opens it with a short-lived link', async () => {
    const file = pdf('my upload');
    const start = (await http().post('/tenders/T1/documents').set(as('staffA'))
      .send({ fileName: 'IFB 1 / bidding doc', sizeBytes: file.length, kind: 'bidding_document', sha256: sha(file) }).expect(201)).body;
    expect(start.document).toMatchObject({ status: 'PENDING', kind: 'BIDDING_DOCUMENT', fileName: 'IFB 1 bidding doc.pdf', stored: false });
    expect(start.document.storageKey).toBeUndefined(); // never sent to the browser
    // completing before the file arrives is refused
    expect((await http().post(`/tenders/T1/documents/${start.document.id}/complete`).set(as('staffA')).send({}).expect(400)).body.message).toMatch(/not reached storage/);
    expect((await fetch(start.uploadUrl, { method: 'PUT', body: new Uint8Array(file) })).status).toBe(200);
    const done = (await http().post(`/tenders/T1/documents/${start.document.id}/complete`).set(as('staffA')).send({ pageCount: 3 }).expect(201)).body;
    expect(done).toMatchObject({ status: 'READY', stored: true, pageCount: 3, sizeBytes: file.length });
    expect([...stored.keys()]).toContain(`t/A/tenders/T1/${done.id}.pdf`);

    const open = (await http().post(`/tenders/T1/documents/${done.id}/open`).set(as('staffA')).send({}).expect(201)).body;
    expect(open.external).toBe(false);
    expect(open.url).toContain('response-content-disposition=inline');
    expect(Buffer.from(await (await fetch(open.url)).arrayBuffer()).equals(file)).toBe(true);
    const dl = (await http().post(`/tenders/T1/documents/${done.id}/open`).set(as('staffA')).send({ download: true }).expect(201)).body;
    expect(dl.url).toContain('response-content-disposition=attachment');
    // opening is written to the Activity Log
    expect(db.db.auditLog.some((a) => a.entityType === '/tenders/T1/documents/:id/open')).toBe(true);

    // the same file twice is refused
    expect((await http().post('/tenders/T1/documents').set(as('staffA')).send({ fileName: 'again.pdf', sizeBytes: file.length, sha256: sha(file) }).expect(409)).body.message).toMatch(/already saved/);
  });

  it('checks the stored size and validates input', async () => {
    const s = (await http().post('/tenders/T1/documents').set(as('ownerA')).send({ fileName: 'x.pdf', sizeBytes: 5 }).expect(201)).body;
    await fetch(s.uploadUrl, { method: 'PUT', body: new Uint8Array(pdf('different size')) });
    expect((await http().post(`/tenders/T1/documents/${s.document.id}/complete`).set(as('ownerA')).send({}).expect(400)).body.message).toMatch(/expected/);
    await http().post('/tenders/T1/documents').set(as('ownerA')).send({ fileName: 'x.pdf', sizeBytes: 200 * 1024 * 1024 }).expect(400);
    await http().post('/tenders/T1/documents').set(as('ownerA')).send({ fileName: 'x.pdf' }).expect(400);
    await http().post('/tenders/T1/documents').set(as('ownerA')).send({ fileName: 'x.pdf', sizeBytes: 9, kind: 'NOPE' }).expect(400);
    await http().post('/tenders/T1/documents').set(as('ownerA')).send({ fileName: 'x.pdf', sizeBytes: 9, sha256: 'abc' }).expect(400);
  });

  it('keeps other workspaces out', async () => {
    await http().get('/tenders/T1/documents').set(as('ownerB')).expect(404);
    const doc = db.db.tenderDocument.find((d) => d.status === 'READY')!;
    await http().post(`/tenders/T1/documents/${doc.id}/open`).set(as('ownerB')).send({}).expect(404);
    await http().delete(`/tenders/T1/documents/${doc.id}`).set(as('ownerB')).expect(404);
  });

  it('"remove" only hides a document; only Owners/Directors bring it back; the file stays', async () => {
    const doc = db.db.tenderDocument.find((d) => d.status === 'READY' && d.tenderId === 'T1')!;
    await http().delete(`/tenders/T1/documents/${doc.id}`).set(as('staffA')).expect(200);
    expect((await http().get('/tenders/T1/documents').set(as('staffA')).expect(200)).body.find((d: any) => d.id === doc.id)).toBeUndefined();
    expect((await http().get('/tenders/T1/documents?removed=1').set(as('staffA')).expect(200)).body.find((d: any) => d.id === doc.id).deletedBy).toBe('staffA');
    expect(stored.has(doc.storageKey)).toBe(true);
    await http().post(`/tenders/T1/documents/${doc.id}/open`).set(as('staffA')).send({}).expect(404);
    await http().post(`/tenders/T1/documents/${doc.id}/restore`).set(as('staffA')).expect(403);
    await http().post(`/tenders/T1/documents/${doc.id}/restore`).set(as('ownerA')).expect(201);
    expect((await http().get('/tenders/T1/documents').set(as('staffA')).expect(200)).body.some((d: any) => d.id === doc.id)).toBe(true);
  });

  it('lists open e-GP tenders across pages, with search, and caches the list', async () => {
    const r = (await http().get('/egp/tenders').set(as('staffA')).expect(200)).body;
    expect(r.totalOnEgp).toBe(3);
    expect(r.results.map((x: any) => x.reference)).toEqual(expect.arrayContaining(['3500056025/NCB/WORKS/SDDOD/03/083/084', '3370103011/IDOILAM/NCB/W/01/83/84']));
    expect(r.results.some((x: any) => x.reference === 'OLD/1')).toBe(false); // closed are hidden by default
    expect((await http().get('/egp/tenders?open=0').set(as('staffA')).expect(200)).body.matched).toBe(3);
    expect((await http().get('/egp/tenders?q=ilam road').set(as('staffA')).expect(200)).body.results.map((x: any) => x.id)).toEqual([ID2]);
    const listCalls = egpHits.filter((h) => h.startsWith('/api/v1/tenders?')).length;
    expect(listCalls).toBe(2); // two pages, once — later calls came from the cache
    await http().get('/egp/tenders').set(as('ownerB')).expect(200);
    expect(egpHits.filter((h) => h.startsWith('/api/v1/tenders?')).length).toBe(2);
  });

  it('imports a tender from an e-GP link with its three PDFs; importing again adds nothing', async () => {
    const r = (await http().post('/egp/import').set(as('staffA')).send({ egp: `https://bolpatra.gov.np/projects/${ID1}` }).expect(201)).body;
    expect(r.created).toBe(true);
    expect(r.errors).toEqual([]);
    expect(r.tender).toMatchObject({ ifbNumber: '3500056025/NCB/WORKS/SDDOD/03/083/084', source: 'egp', egpId: ID1, procuringEntity: 'Social Development Division Office, Dang' });
    expect(r.tender.notes).toMatch(/Imported from e-GP: Method NCB · Unit Rate Contract · single envelope · FY 2083\/084 · Ghorahi-18, Dang · pre-bid 2026-12-01 13:00 NPT/);
    expect(r.documents.map((d: any) => [d.kind, d.title, d.status])).toEqual([
      ['BIDDING_DOCUMENT', 'Merged Bidding Document', 'READY'], ['BIDDING_DOCUMENT', 'SBD Works NCB 3', 'READY'], ['BOQ', 'BOQ', 'READY'],
    ]);
    expect(r.documents[1].sha256).toBe(sha(pdf('sbd')));
    expect(r.documents[0].fileName).toBe('3500056025_NCB_WORKS_SDDOD_03_083_084 - Merged Bidding Document.pdf');
    const again = (await http().post('/egp/import').set(as('staffA')).send({ egp: ID1 }).expect(201)).body;
    expect(again).toMatchObject({ created: false, documents: [], alreadySaved: ['Merged Bidding Document', 'SBD Works NCB 3', 'BOQ'] });
    expect(db.db.tender.filter((t) => t.tenantId === 'A' && t.egpId === ID1)).toHaveLength(1);
  });

  it('finds a tender by IFB number, and never overwrites what the user typed', async () => {
    db.db.tender.push({ id: 'T2', tenantId: 'B', ifbNumber: '3370103011/IDOILAM/NCB/W/01/83/84', projectTitle: 'My own title', procuringEntity: 'Typed by user', notes: 'my notes', reqProjectTypes: [], deadlineDate: new Date(past) });
    DETAIL[ID2] = { ...LIST[1], documents: [] };
    const r = (await http().post('/egp/import').set(as('ownerB')).send({ egp: ' 3370103011/IDOILAM/NCB/W/01/83/84 ' }).expect(201)).body;
    expect(r.created).toBe(false);
    expect(r.tender).toMatchObject({ id: 'T2', projectTitle: 'My own title', procuringEntity: 'Typed by user', notes: 'my notes', egpId: ID2 });
    expect(new Date(r.tender.deadlineDate).toISOString()).toBe(future); // deadline follows e-GP (extensions)
    await http().post('/egp/import').set(as('ownerB')).send({ egp: 'NO/SUCH/IFB' }).expect(404);
    await http().post('/egp/import').set(as('ownerB')).send({ egp: '' }).expect(400);
  });

  it('refuses a file that does not match the checksum e-GP publishes, and still saves the rest', async () => {
    const r = (await http().post('/egp/import').set(as('ownerA')).send({ egp: ID3 }).expect(201)).body;
    expect(r.errors).toEqual(['Tampered: the file does not match the checksum published on e-GP']);
    expect(r.documents.map((d: any) => d.title)).toEqual(['Fine']);
  });

  it('without storage keeps e-GP links, and upgrades them to stored files once storage is set up', async () => {
    storageOff();
    expect((await http().get('/documents/status').set(as('ownerB')).expect(200)).body.storage).toBe(false);
    await http().post('/tenders/T2/documents').set(as('ownerB')).send({ fileName: 'x.pdf', sizeBytes: 9 }).expect(503);
    const r = (await http().post('/egp/import').set(as('ownerB')).send({ egp: ID1 }).expect(201)).body;
    expect(r.storage).toBe(false);
    expect(r.documents.map((d: any) => [d.status, d.stored])).toEqual([['LINK', false], ['LINK', false], ['LINK', false]]);
    const open = (await http().post(`/tenders/${r.tender.id}/documents/${r.documents[0].id}/open`).set(as('ownerB')).send({}).expect(201)).body;
    expect(open).toMatchObject({ external: true, url: `${base}/api/v1/tenders/${ID1}/revisions/1/bid-document` });

    storageOn();
    const up = (await http().post('/egp/import').set(as('ownerB')).send({ egp: ID1 }).expect(201)).body;
    expect(up.documents.map((d: any) => [d.id, d.status])).toEqual(r.documents.map((d: any) => [d.id, 'READY']));
    expect((await http().get(`/tenders/${r.tender.id}/documents`).set(as('ownerB')).expect(200)).body).toHaveLength(3);
  });

  it('says plainly when e-GP cannot be reached', async () => {
    egpUp = false;
    try {
      expect((await http().post('/egp/import').set(as('ownerA')).send({ egp: 'ffffffff-1111-2222-3333-444444444444' }).expect(502)).body.message).toMatch(/could not be reached/);
    } finally { egpUp = true; }
  });

  it('deleting a tender keeps its documents and files', async () => {
    const t = db.db.tender.find((x) => x.tenantId === 'A' && x.egpId === ID1)!;
    const ids = db.db.tenderDocument.filter((d) => d.tenderId === t.id).map((d) => d.id);
    const r = (await http().delete(`/tenders/${t.id}`).set(as('ownerA')).expect(200)).body;
    expect(r.documentsKept).toBe(3);
    const rows = db.db.tenderDocument.filter((d) => ids.includes(d.id));
    expect(rows.every((d) => d.tenderId === null && d.ifbNumber === t.ifbNumber && stored.has(d.storageKey))).toBe(true);
  });
});
