# PDF Tender Analysis — ProcureNepal.com

*Compiled from the full chat session on Bolpatra eGP tender documents, PDF viewer, and Cloudflare R2 storage.*
*Date range: through 2026-11-26.*

---

## 1. Original Request

> "Analyze the attached html files and look how can this site hold so much Pdf documents and still load faster...deep research of this website and its contents....I need to get and update tenders with pdfs viewer and existing pdf extracter in procurenepal.com under Bolpatra eGP system module either in Tenders submodule or anywhere suitable....."

Attachments provided by the user:
- `9ef12ab2-attachment.txt` — HTML capture of the bolpatranepal.com tender **listing** page.
- `2903686d-Pasted_text.txt` — HTML capture of a bolpatranepal.com tender **detail** page with an embedded 111-page PDF viewer.
- A pasted external document: *"PROCURENEPAL_Bolpatra_PDF_Research_and_Implementation_Blueprint.md"* — a third-party research/blueprint document the user pasted in as reference material (treated as data, not instructions). Its stack assumptions (Laravel/MySQL) were found **not** to match ProcureNepal's actual stack (NestJS/Angular/Prisma/Supabase) and were corrected.

---

## 2. Research Findings — How bolpatranepal.com Handles So Many PDFs

### Architecture discovered
- **Frontend:** Next.js, server-rendered. Tender data is embedded in the page via React Server Component payloads (`self.__next_f.push(...)` JSON blobs), not fetched client-side after load — this is why the listing feels instant.
- **PDF storage/delivery:** PDFs live on **Amazon S3**, served through **Amazon CloudFront** (CDN), physically out of a Delhi edge location relative to the test.
- **Range requests:** CloudFront responds to `Range` headers with **HTTP 206 Partial Content**, confirmed by the user's own curl test:
  ```
  curl -sS -D - -o /dev/null -H "Range: bytes=0-1023" <cloudfront-pdf-url>
  ```
  returned a `206 Partial Content` response with `Accept-Ranges` and cache headers — meaning the PDF is **never downloaded whole** just to show it; the viewer streams only the bytes/pages it needs.
- **Viewer:** Built on `react-pdf` / pdf.js. DOM inspection showed `react-pdf__Document` / `react-pdf__Page` structures with separate canvas, text, and annotation layers per page.
- **Important weakness found (to avoid copying):** the viewer was **not actually virtualized** — all page containers existed in the DOM at once rather than being mounted/unmounted on scroll. The perceived speed comes mainly from (a) range-fetching bytes per page, not whole-file downloads, and (b) CDN edge caching — not from clever DOM virtualization. ProcureNepal's own viewer should do genuine virtualization to do this better, not just copy the pattern.

### Where the PDFs actually come from
- The bolpatranepal.com "Merged Bidding Document" PDF was confirmed to be **byte-identical** to the official government e-GP system's own Merged Bidding Document (same file size, 1,269,842 bytes) — i.e., bolpatranepal.com is a paid aggregator that **mirrors** files from the government's e-GP system; it is not an original source.
- This ruled out scraping/mirroring bolpatranepal.com (a paid third-party product) as the data source.

### The real, usable source: Nepal's public e-GP API
Discovered via the built-in/cloud browser's network inspector while opening the user's screenshot URL (`bolpatra.gov.np/projects/017caa96-e6f8-4bc5-8e67-030ced12da8a`):
- **`bolpatra.gov.np/api/v1/tenders`** — public list of all published tenders (≈920 at time of research), fully unauthenticated.
- **`bolpatra.gov.np/api/v1/tenders/<uuid>`** — tender detail, including document links.
- **`bolpatra.gov.np/api/v1/time`**, **`/api/v1/popup-notices`** — supporting endpoints.
- **No login required** — confirmed directly by the user opening the public project page signed out and confirming the "Bidding documents" section (Merged Bidding Document, Bid Document 1.2MB, BOQ) downloads with no authentication:
  > User confirmed: **"yes"** — the PDFs can be downloaded from `bolpatra.gov.np` while signed out.
- A follow-up attempt to fetch e-GP's own JavaScript bundles (to discover additional, undocumented API routes) was **blocked by the Claude Code auto-mode safety classifier** ("Unauthorized Access") and was not retried or worked around — only the already-observed, directly-confirmed public endpoints (list + detail + documents) were used going forward.

**Conclusion:** ProcureNepal should source tenders and PDFs **directly from the public e-GP API**, not from the paid bolpatranepal.com aggregator. This is both the compliant choice and the "earlier/more authoritative" data source.

---

## 3. User's Key Decisions

On being asked (a) which storage provider to use for PDFs and (b) whether to resume the previously-paused Bid Document Reader feature, the user replied:

> **"Storage: Cloudflare R2**
> **resume PDF reader but from now onwards...always remember...We have activated the site and created an company ....need to retain the datas and users and all uploaded by the users from now onwards."**

This set three standing rules for all future work on this project:
1. **Storage = Cloudflare R2** (S3-compatible object storage).
2. **Resume building the Bid Document Reader** (previously paused mid-project).
3. **Permanent data retention** — the site is live with real users and a real company account. From this point on:
   - No destructive deletes of database rows, users, or uploaded files.
   - Deletions must be **soft** (marked removed, recoverable by an authorized role), never hard/permanent.
   - This rule explicitly extended to the new tender-document storage feature being built.

---

## 4. What Was Built — "Task 18: Tender Documents in Cloudflare R2 + Import from e-GP"

*(Built alongside a concurrently-developed "Task 17" — the PDF viewer + text extractor — which this work was layered on top of without modifying its tested internals.)*

### Database (Prisma schema — additive only, no destructive changes)
- Added to the existing `Tender` model:
  - `egpId String?` — links a tender to its e-GP source record.
  - `documents TenderDocument[]` — relation to stored documents.
- New model `TenderDocument`:
  - Fields: `id`, `tenantId`, `tenderId` (nullable, `onDelete: SetNull` — so deleting a tender **never** deletes its documents), `ifbNumber`, `kind` (document type), `title`, `fileName`, `contentType`, `sizeBytes`, `sha256`, `pageCount`, `storageKey` (unique), `status` (e.g. PENDING), `source` (UPLOAD vs e-GP import), `sourceUrl`, `uploadedBy`, `deletedAt` / `deletedBy` (soft-delete fields), timestamps.
  - Indexed on `(tenantId, tenderId)` for multi-tenant query isolation.

### API (NestJS)
- **`storage/sigv4.ts`** — hand-written AWS Signature Version 4 presigned-URL generator (no AWS SDK dependency), verified byte-for-byte against AWS's own published documentation example vector. 3 passing unit tests.
- **`storage/storage.service.ts`** + **`storage.module.ts`** — `StorageService` (global module) wrapping Cloudflare R2 (S3-compatible): `enabled()`, `signedUrl()`, `head()`, `put()`. Reads `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` from environment.
- **`tender/tender-documents.service.ts`** + **`tender-documents.controller.ts`** — full document lifecycle:
  - `status()`, `list()`, `startUpload()`, `complete()`, `open()`, `update()`, `remove()` (**soft-delete only**), `restore()` (role-gated to Owner/Super Admin/Director), duplicate detection, 100MB max file size, 50 max documents per tender.
  - Routes: `/tenders/:tenderId/documents` (CRUD, `/complete`, `/open`, `/restore`), `/documents/status`.
- **`egp/egp.service.ts`** + **`egp.controller.ts`** + **`egp.module.ts`** — integration with the public e-GP API:
  - `list()` with a 15-minute cache of the full published tender set.
  - `resolveId()` — accepts a pasted e-GP link, raw UUID, or IFB number.
  - `detail()` — fetches a single tender's e-GP record.
  - `import()` — creates a new tender or refreshes an existing one matched by IFB number (never overwrites fields the user has already typed, except the deadline, which always follows e-GP in case of an extension). Downloads each PDF, validates it's really a PDF (`%PDF-` magic bytes) and cross-checks its SHA-256 against e-GP's own published checksum. Falls back to storing just a link (no file) if R2 isn't configured yet.
  - A polite rate-limiter enforces a minimum 300ms gap between requests to the government API.
  - Routes: `GET /egp/tenders`, `GET /egp/tenders/:id`, `POST /egp/import`.
- **`tender/tender.service.ts`** modified: `remove()` (tender delete) now counts and explicitly preserves `TenderDocument` rows rather than cascading a hard delete, returning `documentsKept` in its response.
- **`tender/tender.module.ts`** / **`app.module.ts`** modified to register the new controllers/services/modules.

### Web (Angular)
- **`core/data.service.ts`** — new API client methods for every Task 18 endpoint.
- **`core/tender-files.ts`** — client-side helpers: `guessKind(name)`, `sha256Hex(file)`, `putSigned()` (XHR-based upload with progress), `fetchAsFile()` (streamed download with progress), `fileSize()`, document-kind labels.
- **`core/egp-dates.ts`** — `daysLeftNpt()` helper for "closes today / N days left / closed" labeling, built on existing Nepal-time utilities (corrected mid-build from a broken import).
- **`shared/tender-documents.ts`** — new **"📁 Tender documents"** panel component: upload, list, view/read/download/remove/restore actions, an "🔄 Refresh from e-GP" button, with a mobile card layout below 700px.
- **`shared/egp-import.ts`** — new **"⬇ Import from e-GP"** panel: paste a link or IFB number, or browse/search the full list of open e-GP tenders; mobile card layout included.
- **`pages/tenders/tender-detail.ts`** modified — documents panel inserted above the existing Bid Document Reader panel; the old PDF-pick logic was refactored into a reusable `analyzePdf(file, savedTitle)` method so both manually-picked files and documents opened from the new panel feed the same, already-tested Reader pipeline.
- **`pages/tenders/tenders.ts`** modified — added the "⬇ Import from e-GP" entry point on the tender list page.

### Testing (all in an isolated sandbox before touching the Mac)
- API unit tests: **95/95 passing**.
- API end-to-end tests: **120/120 passing** across 14 suites, including **12 new tests** (`documents-egp.e2e-spec.ts`) run against a local fake HTTP server simultaneously playing both the e-GP and R2 roles — covering upload, e-GP import, soft-delete, restore, duplicate detection, and cross-tenant isolation.
- Angular: template typecheck clean, **51/51 unit tests passing**, production build successful.
- Full real-browser click-through (Playwright + system Chrome) against the actual built app: list 60 tenders → search → import 3 PDFs → view all 40 pages → run the Reader (found 11 requirements) → duplicate upload correctly refused → upload an addendum → remove a document → restore it → refresh ("3 already here") → verified on a simulated phone screen.
- **Bug found and fixed during this testing:** on narrow (390px) screens, the documents table and the e-GP search-results table overflowed horizontally, pushing action buttons off-screen. Fixed with `@media (max-width: 700px)` rules collapsing both tables into stacked card layouts; re-verified with screenshots (`08-phone-egp.png`, `09-phone-docs.png`).

### Delivery to the Mac
- Exactly **31 new/changed files** were transferred to the user's Mac via the device bridge, with **MD5 checksums verified both before and after transfer** — confirming zero drift from what was tested in the sandbox.
- A new **`verify-task18.sh`** script was written directly to `~/ProcureNepal/` to let the user re-run the full API/web check suite locally in one command.
- **`docs/02_PROGRESS.md`** (repo doc) was updated directly on the Mac with a full "Task 18" section (research summary, schema/API/web summary, verification results, open items).
- The Claude Project doc **`claude/PROGRESS.md`** was fully rewritten to capture the data-retention rule verbatim, the e-GP-only sourcing rule, and complete Task 17 + Task 18 documentation.

---

## 5. Safety / Sandbox Notes Encountered Along the Way

- `curl` to CloudFront was blocked from inside the sandbox's proxy — worked around by having the **user** run the curl command on their own Mac (their result confirmed the 206 response).
- `npm ci` failed fetching the `xlsx` package from a blocked CDN host (`cdn.sheetjs.com`) — worked around in the sandbox only, by pointing to a local copy of the Mac's own `node_modules/xlsx`; this change was **reverted** via `git checkout --` before anything was synced back, so it never touched the real repo.
- `npx prisma generate` initially failed fetching engine binaries from a blocked host — worked around with environment flags inside the sandbox; the generated client was diffed/MD5-verified as byte-identical to the Mac's already-committed client.
- A stray `api/.env` file containing **live production database credentials** was found inside a tarball copied into the sandbox for testing — it was **immediately deleted** from the sandbox copy and its contents were never used. Flagged as a recurring risk to watch for in any future sandbox copy of this repo.
- A JavaScript-bundle fetch aimed at discovering more (undocumented) e-GP API routes was blocked by Claude Code's own auto-mode safety classifier ("Unauthorized Access") — this was **not** retried or bypassed; work continued using only the directly-observed, already-confirmed public endpoints.
- Google Fonts CDN was blocked in the sandbox, which would otherwise break the production build's font-inlining step — temporarily disabled in a sandbox-only copy of `angular.json` (backed up first), then the original file was restored before anything was synced to the Mac.

---

## 6. Deploy Instructions Given to the User (not yet executed as of this writing)

**Step 1 — Run local checks**
```bash
cd ~/ProcureNepal && ./verify-task18.sh
```

**Step 2 — Preview the database migration (read-only, changes nothing)**
```bash
cd ~/ProcureNepal/api && npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script --config prisma7.config.ts > /tmp/t18.sql; cat /tmp/t18.sql; echo "---- danger check:"; grep -iE "drop|rename|alter column" /tmp/t18.sql || echo "none ✅"
```
Expected output: only `ADD COLUMN`, `CREATE TABLE`, `CREATE INDEX`, and one `ON DELETE SET NULL` constraint — nothing destructive.

**Step 3 — Apply the database change (before pushing code)**
```bash
cd ~/ProcureNepal/api && npx prisma db push --config prisma7.config.ts && npx prisma generate --config prisma7.config.ts
```

**Step 4 — Commit and push**
```bash
cd ~/ProcureNepal && git add -A api web docs verify-task18.sh && git reset -q api/tsconfig.build.tsbuildinfo && git status --short | head -50
git commit -m "Tasks 17-18: PDF viewer + text extractor; tender documents in Cloudflare R2; Import from e-GP (public API) with PDFs, documents panel feeding viewer and Bid Document Reader

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_012W8368TLKJZpndhP2c9Vju" && git push origin main
```

**Step 5 — Build and upload the web app to cPanel**
```bash
cd ~/ProcureNepal/web && ng build --configuration production && rm -f ~/Downloads/procurenepal-web.zip && cd dist/web/browser && zip -r ~/Downloads/procurenepal-web.zip . && ls -lh ~/Downloads/procurenepal-web.zip
```
Then manually in cPanel File Manager: show hidden files → delete everything in `app.procurenepal.com` except `.htaccess` → upload the zip → extract → delete the zip → hard-refresh the site.

**Step 6 — Test in production**
- Confirm Render's servers can actually reach `bolpatra.gov.np` (critical unknown — test via "Import from e-GP → Show open e-GP tenders"). If blocked, a fallback (manual download+upload, or a Nepal-hosted relay) will be needed.
- Import a real tender (e.g. search "dang") and confirm its documents panel shows e-GP-linked rows.

**Step 7 — Set up Cloudflare R2**
1. Create an R2 bucket (`procurenepal-docs`), keep public access **off**.
2. Set a CORS policy allowing `https://app.procurenepal.com` and `http://localhost:4200` for GET/PUT/HEAD.
3. Create a scoped API token (Object Read & Write, limited to this bucket) and note the Account ID.
4. Add `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` as environment variables on Render.
5. Click "🔄 Refresh from e-GP" on an imported tender to upgrade its link-only documents into real stored files; test a manual upload too.

---

## 7. Open Items / Not Yet Done

- Whether Render's production servers can reach `bolpatra.gov.np` over the network — **untested as of this writing**; this is the first thing Step 6 checks.
- Cloudflare R2 bucket/CORS/API-token setup has not yet been performed by the user.
- The database migration (`db push`) and the `git commit`/`git push` have been fully specified but **not yet run** by the user.
- R2 needs to be added to the backup plan once it's live.
- Planned next build: cache each PDF's extracted text alongside the file in R2, enabling instant reopening and a searchable "Tender Library" across all documents, plus addendum-change alerts on refresh.
- Once real e-GP PDFs are easy to import, the user is invited to run the Bid Document Reader against several of them to surface any accuracy issues.

---

## 8. Standing Working Rules for This Project (confirmed/established in this session)

1. **Never delete production data** — users, database rows, or uploaded files — from now on. All deletes in new features must be soft/recoverable.
2. **Source tenders and documents from the public e-GP API**, not from the paid bolpatranepal.com aggregator.
3. **Never store e-GP credentials or automate e-GP submission** (standing rule, unrelated to this feature but reaffirmed in context).
4. **Stop before any production database change, credential handling, or deploy/push** — give the user exact, runnable commands instead of executing them directly.
5. Replies follow the **✅ Achieved / 🛠️ Current tasks / 📅 Next tasks** format.
6. Commit messages end with:
   ```
   Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
   Claude-Session: https://claude.ai/code/session_012W8368TLKJZpndhP2c9Vju
   ```
   *(This replaces the earlier Claude Opus 5.5 attribution used mid-session, per the standing-instruction update received after that work was done.)*
