import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, map, firstValueFrom, timeout } from 'rxjs';
import { API_URL } from './config';
import { cacheGet, cacheSet } from './local-cache';

// Accepts either a plain list or a list wrapped as { data: [...] } / { items: [...] }
function toList(res: any): any[] {
  if (Array.isArray(res)) return res;
  return res?.data ?? res?.items ?? res?.results ?? [];
}

@Injectable({ providedIn: 'root' })
export class DataService {
  private http = inject(HttpClient);

  // ---------- External References (Task 5) ----------
  listReferences(): Promise<any[]> { return firstValueFrom(this.http.get<any[]>(`${API_URL}/references`)); }
  checkReferences(): Promise<any[]> { return firstValueFrom(this.http.post<any[]>(`${API_URL}/references/check`, {})); }

  // ---------- Admin panel (Task 5c, Super Admin only) ----------
  adminTenants(): Promise<any[]> { return firstValueFrom(this.http.get<any[]>(`${API_URL}/admin/tenants`)); }
  adminTenant(id: string): Promise<any> { return firstValueFrom(this.http.get<any>(`${API_URL}/admin/tenants/${id}`)); }
  adminExportTenantData(id: string): Promise<{ tenantName: string; data: Record<string, any[]>; tables: number; rows: number }> { return firstValueFrom(this.http.get<any>(`${API_URL}/admin/tenants/${id}/export`)); }
  adminCreateTenant(body: any): Promise<any> { return firstValueFrom(this.http.post<any>(`${API_URL}/admin/tenants`, body)); }
  adminPlans(): Promise<any> { return firstValueFrom(this.http.get<any>(`${API_URL}/admin/plans`)); }
  // ---------- Sign-in config, Google, Org ID sign-up (Task 12) ----------
  authConfig(): Promise<{ googleClientId: string | null; emailEnabled: boolean }> { return firstValueFrom(this.http.get<any>(`${API_URL}/auth/config`)); }
  googleLogin(credential: string, orgCode?: string): Promise<any> { return firstValueFrom(this.http.post<any>(`${API_URL}/auth/google`, { credential, ...(orgCode ? { orgCode } : {}) })); }
  joinSignup(body: { orgCode: string; fullName: string; email: string; password: string; phone?: string }): Promise<any> { return firstValueFrom(this.http.post<any>(`${API_URL}/auth/join`, body)); }
  // ---------- Staff: Org ID, invites, join requests, remove (Task 12) ----------
  staffOrg(): Promise<any> { return firstValueFrom(this.http.get<any>(`${API_URL}/staff/org`)); }
  staffRegenerateOrg(): Promise<any> { return firstValueFrom(this.http.post<any>(`${API_URL}/staff/org/regenerate`, {})); }
  staffMe(): Promise<any> { return firstValueFrom(this.http.get<any>(`${API_URL}/staff/me`)); }
  staffInvite(body: { target: string; role?: string; modules?: string[]; customTitle?: string }): Promise<any> { return firstValueFrom(this.http.post<any>(`${API_URL}/staff/invites`, body)); }
  staffInvites(): Promise<any[]> { return firstValueFrom(this.http.get<any[]>(`${API_URL}/staff/invites`)); }
  staffCancel(id: string): Promise<any> { return firstValueFrom(this.http.delete<any>(`${API_URL}/staff/invites/${id}`)); }
  staffApprove(id: string, body: { role?: string; modules?: string[] }): Promise<any> { return firstValueFrom(this.http.post<any>(`${API_URL}/staff/requests/${id}/approve`, body)); }
  staffAccept(id: string): Promise<any> { return firstValueFrom(this.http.post<any>(`${API_URL}/staff/invites/${id}/accept`, {})); }
  staffDecline(id: string): Promise<any> { return firstValueFrom(this.http.post<any>(`${API_URL}/staff/invites/${id}/decline`, {})); }
  staffJoin(orgCode: string): Promise<any> { return firstValueFrom(this.http.post<any>(`${API_URL}/staff/join`, { orgCode })); }
  staffRemove(userId: string): Promise<any> { return firstValueFrom(this.http.post<any>(`${API_URL}/staff/remove/${userId}`, {})); }
  // ---------- Tender requirements (Task 13) ----------
  tenderRequirements(tenderId: string): Promise<any[]> { return firstValueFrom(this.http.get<any[]>(`${API_URL}/tenders/${tenderId}/requirements`)); }
  /** Task 37: share OCR-read requirement rows of an e-GP tender with every workspace (Super Admin only; others are ignored). */
  egpShareOcr(tenderId: string, body: any): Promise<any> { return firstValueFrom(this.http.post<any>(`${API_URL}/egp/read/${tenderId}/ocr`, body)); }
  saveTenderRequirements(tenderId: string, rows: any[]): Promise<any[]> { return firstValueFrom(this.http.put<any[]>(`${API_URL}/tenders/${tenderId}/requirements`, { rows })); }
  updateTenderRequirement(tenderId: string, id: string, body: any): Promise<any> { return firstValueFrom(this.http.patch<any>(`${API_URL}/tenders/${tenderId}/requirements/${id}`, body)); }
  deleteTenderRequirement(tenderId: string, id: string): Promise<any> { return firstValueFrom(this.http.delete<any>(`${API_URL}/tenders/${tenderId}/requirements/${id}`)); }

  // ---------- Tender documents in file storage + e-GP import (Task 18) ----------
  documentStatus(): Promise<{ storage: boolean; maxBytes: number; kinds: string[] }> { return firstValueFrom(this.http.get<any>(`${API_URL}/documents/status`)); }
  tenderDocuments(tenderId: string, removed = false): Promise<any[]> { return firstValueFrom(this.http.get<any[]>(`${API_URL}/tenders/${tenderId}/documents${removed ? '?removed=1' : ''}`)); }
  startDocumentUpload(tenderId: string, body: { fileName: string; sizeBytes: number; kind: string; sha256?: string; title?: string }): Promise<{ document: any; uploadUrl: string; headers: Record<string, string> }> { return firstValueFrom(this.http.post<any>(`${API_URL}/tenders/${tenderId}/documents`, body)); }
  completeDocument(tenderId: string, id: string, body: { pageCount?: number; sha256?: string } = {}): Promise<any> { return firstValueFrom(this.http.post<any>(`${API_URL}/tenders/${tenderId}/documents/${id}/complete`, body)); }
  openDocument(tenderId: string, id: string, download = false): Promise<{ url: string; external: boolean; fileName: string }> { return firstValueFrom(this.http.post<any>(`${API_URL}/tenders/${tenderId}/documents/${id}/open`, { download })); }
  updateDocument(tenderId: string, id: string, body: any): Promise<any> { return firstValueFrom(this.http.patch<any>(`${API_URL}/tenders/${tenderId}/documents/${id}`, body)); }
  removeDocument(tenderId: string, id: string): Promise<any> { return firstValueFrom(this.http.delete<any>(`${API_URL}/tenders/${tenderId}/documents/${id}`)); }
  restoreDocument(tenderId: string, id: string): Promise<any> { return firstValueFrom(this.http.post<any>(`${API_URL}/tenders/${tenderId}/documents/${id}/restore`, {})); }
  egpTenders(q: { q?: string; page?: number; open?: '0' | '1'; category?: string; refresh?: '1' } = {}): Promise<any> {
    const qs = Object.entries(q).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join('&');
    return firstValueFrom(this.http.get<any>(`${API_URL}/egp/tenders${qs ? '?' + qs : ''}`));
  }
  egpTender(id: string): Promise<any> { return firstValueFrom(this.http.get<any>(`${API_URL}/egp/tenders/${encodeURIComponent(id)}`)); }
  egpImport(egp: string): Promise<any> { return firstValueFrom(this.http.post<any>(`${API_URL}/egp/import`, { egp })); }

  // ---------- Pricing & promotions (Task 10) ----------
  adminPricing(): Promise<any> { return firstValueFrom(this.http.get<any>(`${API_URL}/admin/pricing`)); }
  adminSavePricing(catalog: any): Promise<any> { return firstValueFrom(this.http.put<any>(`${API_URL}/admin/pricing`, { catalog })); }
  adminQuote(body: { plan: string; period: string; code?: string }): Promise<any> { return firstValueFrom(this.http.post<any>(`${API_URL}/admin/pricing/quote`, body)); }
  publicPricing(): Promise<any> { return firstValueFrom(this.http.get<any>(`${API_URL}/pricing`)); }
  // ---------- WPI (Wholesale Price Index) table — Super Admin only ----------
  adminWpi(): Promise<any> { return firstValueFrom(this.http.get<any>(`${API_URL}/admin/wpi`)); }
  adminSaveWpi(values: Record<string, number>): Promise<any> { return firstValueFrom(this.http.put<any>(`${API_URL}/admin/wpi`, { values })); }

  // ---------- PPMO Standard Bidding Documents (SBD) reference library ----------
  // Readable by any signed-in user; only adminSaveSbd() is Super Admin only (enforced server-side).
  // Task 41: resource library (live items for everyone; everything for Super Admin)
  getResources(): Promise<any> { return firstValueFrom(this.http.get<any>(`${API_URL}/resources`)); }
  saveResources(items: any[]): Promise<any> { return firstValueFrom(this.http.put<any>(`${API_URL}/resources`, { items })); }
  getSbdList(): Promise<any> { return firstValueFrom(this.http.get<any>(`${API_URL}/sbd`)); }
  adminSaveSbd(items: any[]): Promise<any> { return firstValueFrom(this.http.put<any>(`${API_URL}/sbd`, { items })); }
  adminSetModules(id: string, body: { modules?: string[]; usePlanDefault?: boolean }): Promise<any> { return firstValueFrom(this.http.put<any>(`${API_URL}/admin/tenants/${id}/modules`, body)); }
  adminSetPlan(id: string, body: any): Promise<any> { return firstValueFrom(this.http.post<any>(`${API_URL}/admin/tenants/${id}/plan`, body)); }
  adminDeleteTenant(id: string): Promise<any> { return firstValueFrom(this.http.post<any>(`${API_URL}/admin/tenants/${id}/delete`, {})); }
  adminRestoreTenant(id: string): Promise<any> { return firstValueFrom(this.http.post<any>(`${API_URL}/admin/tenants/${id}/restore`, {})); }
  adminToggleActive(id: string, isActive: boolean): Promise<any> { return firstValueFrom(this.http.patch<any>(`${API_URL}/admin/tenants/${id}/active`, { isActive })); }
  adminStats(): Promise<any> { return firstValueFrom(this.http.get<any>(`${API_URL}/admin/stats`)); }
  egpReaderAdmin(): Promise<any> { return firstValueFrom(this.http.get<any>(`${API_URL}/egp/reader-admin`)); }
  egpReaderAdminRun(retryFailed: boolean): Promise<any> { return firstValueFrom(this.http.post<any>(`${API_URL}/egp/reader-admin/run`, { retryFailed })); }
  // Task 43: the 3:30 AM daily check
  dailyCheck(): Promise<any> { return firstValueFrom(this.http.get<any>(`${API_URL}/egp/daily-check`)); }
  dailyCheckRun(): Promise<any> { return firstValueFrom(this.http.post<any>(`${API_URL}/egp/daily-check/run`, {})); }
  adminBilling(): Promise<any> { return firstValueFrom(this.http.get<any>(`${API_URL}/admin/billing`)); }

  // ---------- Companies ----------
  // Task 28 follow-up — pass 'GENERAL' from any picker outside the Bolpatra module so
  // Tenders-only (JV) companies never show up mixed in with the main group's own records.
  getCompanies(scope?: 'GENERAL' | 'TENDER_ONLY'): Observable<any[]> {
    const qs = scope ? `?scope=${scope}` : '';
    return this.http.get(`${API_URL}/companies${qs}`).pipe(map(toList));
  }
  createCompany(body: any): Observable<any> {
    return this.http.post(`${API_URL}/companies`, body);
  }
  updateCompany(id: string, body: any): Observable<any> {
    return this.http.patch(`${API_URL}/companies/${id}`, body);
  }
  deleteCompany(id: string): Observable<any> {
    return this.http.delete(`${API_URL}/companies/${id}`);
  }

  // ---------- Certificate file upload (Task 28 follow-up — PDF only, via Cloudflare R2) ----------
  startCertificateUpload(certId: string, body: { fileName: string; sizeBytes: number }): Promise<any> {
    return firstValueFrom(this.http.post<any>(`${API_URL}/certificates/${certId}/upload`, body));
  }
  completeCertificateUpload(certId: string, body: { ocrText?: string }): Promise<any> {
    return firstValueFrom(this.http.post<any>(`${API_URL}/certificates/${certId}/upload/complete`, body));
  }
  openCertificateFile(certId: string, download = false): Promise<any> {
    return firstValueFrom(this.http.post<any>(`${API_URL}/certificates/${certId}/open`, { download }));
  }

  // ---------- Audited annual turnover ----------
  getTurnovers(companyId: string): Observable<any[]> {
    return this.http.get(`${API_URL}/companies/${companyId}/turnovers`).pipe(map(toList));
  }
  saveTurnovers(companyId: string, items: { fiscalYear: string; amount: number }[]): Observable<any[]> {
    return this.http.put(`${API_URL}/companies/${companyId}/turnovers`, { items }).pipe(map(toList));
  }

  // ---------- Certificates ----------
  getCertificates(companyId?: string): Observable<any[]> {
    const url = companyId
      ? `${API_URL}/companies/${companyId}/certificates`
      : `${API_URL}/certificates`;
    return this.http.get(url).pipe(map(toList));
  }
  createCertificate(companyId: string, body: any): Observable<any> {
    return this.http.post(`${API_URL}/companies/${companyId}/certificates`, body);
  }
  updateCertificate(id: string, body: any): Observable<any> {
    return this.http.patch(`${API_URL}/certificates/${id}`, body);
  }
  deleteCertificate(id: string): Observable<any> {
    return this.http.delete(`${API_URL}/certificates/${id}`);
  }

  // ---------- Tenders ----------
  // Task 35: stale-while-revalidate. The last list this browser saw is shown at once (from memory,
  // or from IndexedDB after a reload), then the fresh list replaces it when it arrives — so a page
  // never sits on "Loading…" while the free-tier API wakes up. Any change made through this service
  // (create / update / delete) skips the cached copy on the next load, so nobody sees stale rows
  // right after editing. Every subscriber therefore may get two lists: cached first, then fresh.
  private tendersMem: { key: string; at: number; list: any[] } | null = null;
  private tendersDirty = false;
  private tendersKey() {
    try { const u = JSON.parse(localStorage.getItem('user') || 'null'); return `tenders:${u?.tenantId ?? ''}:${u?.id ?? u?.userId ?? ''}`; } catch { return 'tenders:'; }
  }
  /** When the shown list was last loaded fresh from the server (null = nothing cached yet). */
  tendersLoadedAt(): number | null { return this.tendersMem?.key === this.tendersKey() ? this.tendersMem.at : null; }
  getTenders(): Observable<any[]> {
    return new Observable<any[]>((sub) => {
      const key = this.tendersKey();
      const skipCache = this.tendersDirty;
      this.tendersDirty = false;
      let fresh = false;
      if (!skipCache) {
        if (this.tendersMem?.key === key) sub.next(this.tendersMem.list);
        else cacheGet<{ at: number; list: any[] }>(key).then((c) => {
          if (c?.list && !fresh && !sub.closed) { this.tendersMem = { key, at: c.at, list: c.list }; sub.next(c.list); }
        });
      }
      const req = this.http.get(`${API_URL}/tenders`).pipe(map(toList)).subscribe({
        next: (list) => {
          fresh = true;
          const at = Date.now();
          this.tendersMem = { key, at, list };
          cacheSet(key, { at, list });
          sub.next(list);
          sub.complete();
        },
        error: (e) => sub.error(e),
      });
      return () => req.unsubscribe();
    });
  }
  /** A tender row from the cached list, shown instantly on the tender page while it loads. */
  async cachedTender(id: string): Promise<any | null> {
    const key = this.tendersKey();
    const list = this.tendersMem?.key === key ? this.tendersMem.list : (await cacheGet<{ list: any[] }>(key))?.list;
    return list?.find((t: any) => t.id === id) ?? null;
  }
  // Task 35: automatic reading of an e-GP tender's bidding document (server side)
  egpReadStatus(tenderId: string): Observable<any> { return this.http.get(`${API_URL}/egp/read/${tenderId}`); }
  egpReadNow(tenderId: string): Observable<any> { return this.http.post(`${API_URL}/egp/read/${tenderId}`, {}); }
  // Task 33 (Dec 16): the Render free-tier API can cold-start for well over the minute the old
  // loading message promised, with nothing telling the person whether it's still working or truly
  // stuck. A 90s client-side ceiling turns "stuck forever" into a real, catchable error so
  // tender-detail.ts can show an elapsed-time message and a Retry button instead of a static one.
  getTender(id: string): Observable<any> {
    return this.http.get(`${API_URL}/tenders/${id}`).pipe(timeout(90_000));
  }
  createTender(body: any): Observable<any> {
    this.tendersDirty = true;
    return this.http.post(`${API_URL}/tenders`, body);
  }
  updateTender(id: string, body: any): Observable<any> {
    this.tendersDirty = true;
    return this.http.patch(`${API_URL}/tenders/${id}`, body);
  }
  deleteTender(id: string): Observable<any> {
    this.tendersDirty = true;
    return this.http.delete(`${API_URL}/tenders/${id}`);
  }

  // ---------- Qualification ----------
  evaluateCompany(tenderId: string, companyId: string): Observable<any> {
    return this.http.post(`${API_URL}/tenders/${tenderId}/evaluate/${companyId}`, {});
  }
  evaluateAll(tenderId: string): Observable<any> {
    return this.http.post(`${API_URL}/tenders/${tenderId}/evaluate-all`, {});
  }
  evaluateJv(tenderId: string, partners: { companyId: string; share: number; isLead?: boolean }[]): Observable<any> {
    return this.http.post(`${API_URL}/tenders/${tenderId}/evaluate-jv`, { partners });
  }
  jvPartners(tenderId: string, companyId: string): Observable<any> {
    return this.http.get(`${API_URL}/tenders/${tenderId}/jv-partners/${companyId}`);
  }
  getQualifications(tenderId: string): Observable<any[]> {
    return this.http.get(`${API_URL}/tenders/${tenderId}/qualifications`).pipe(map(toList));
  }
  quickCheck(body: any): Observable<any> {
    return this.http.post(`${API_URL}/qualification/evaluate`, body);
  }
  getRules(): Observable<any> {
    return this.http.get(`${API_URL}/qualification/rules`);
  }

  // ---------- Bid Information ----------
  getBids(filter: { tenderId?: string; status?: string; companyId?: string } = {}): Observable<any[]> {
    const q = Object.entries(filter).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v!)}`).join('&');
    return this.http.get(`${API_URL}/bids${q ? '?' + q : ''}`).pipe(map(toList));
  }
  getBid(id: string): Observable<any> {
    return this.http.get(`${API_URL}/bids/${id}`);
  }
  createBid(body: any): Observable<any> {
    return this.http.post(`${API_URL}/bids`, body);
  }
  updateBid(id: string, body: any): Observable<any> {
    return this.http.patch(`${API_URL}/bids/${id}`, body);
  }
  deleteBid(id: string): Observable<any> {
    return this.http.delete(`${API_URL}/bids/${id}`);
  }

  // ---------- Bank System: banks + guarantees ----------
  getBanks(companyId?: string): Observable<any[]> {
    return this.http.get(`${API_URL}/banks${companyId ? '?companyId=' + encodeURIComponent(companyId) : ''}`).pipe(map(toList));
  }
  createBank(body: any): Observable<any> {
    return this.http.post(`${API_URL}/banks`, body);
  }
  updateBank(id: string, body: any): Observable<any> {
    return this.http.patch(`${API_URL}/banks/${id}`, body);
  }
  deleteBank(id: string): Observable<any> {
    return this.http.delete(`${API_URL}/banks/${id}`);
  }
  getGuarantees(filter: Record<string, string | undefined> = {}): Observable<any[]> {
    const q = Object.entries(filter).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v!)}`).join('&');
    return this.http.get(`${API_URL}/bank-guarantees${q ? '?' + q : ''}`).pipe(map(toList));
  }
  getGuarantee(id: string): Observable<any> {
    return this.http.get(`${API_URL}/bank-guarantees/${id}`);
  }
  createGuarantee(body: any): Observable<any> {
    return this.http.post(`${API_URL}/bank-guarantees`, body);
  }
  updateGuarantee(id: string, body: any): Observable<any> {
    return this.http.patch(`${API_URL}/bank-guarantees/${id}`, body);
  }
  deleteGuarantee(id: string): Observable<any> {
    return this.http.delete(`${API_URL}/bank-guarantees/${id}`);
  }
  getGuaranteeSummary(days = 30): Observable<any> {
    return this.http.get(`${API_URL}/bank-guarantees/summary?days=${days}`);
  }
  syncGuaranteesFromBids(): Observable<any> {
    return this.http.post(`${API_URL}/bank-guarantees/sync-from-bids`, {});
  }

  // ---------- Project Management: projects + BOQ ----------
  getProjects(filter: { status?: string; companyId?: string } = {}): Observable<any[]> {
    const q = Object.entries(filter).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v!)}`).join('&');
    return this.http.get(`${API_URL}/projects${q ? '?' + q : ''}`).pipe(map(toList));
  }
  getProject(id: string): Observable<any> {
    return this.http.get(`${API_URL}/projects/${id}`);
  }
  getWonBids(): Observable<any[]> {
    return this.http.get(`${API_URL}/projects/won-bids`).pipe(map(toList));
  }
  createProject(body: any): Observable<any> {
    return this.http.post(`${API_URL}/projects`, body);
  }
  createProjectFromBid(bidId: string): Observable<any> {
    return this.http.post(`${API_URL}/projects/from-bid/${bidId}`, {});
  }
  updateProject(id: string, body: any): Observable<any> {
    return this.http.patch(`${API_URL}/projects/${id}`, body);
  }
  deleteProject(id: string): Observable<any> {
    return this.http.delete(`${API_URL}/projects/${id}`);
  }
  getBoq(projectId: string): Observable<any> {
    return this.http.get(`${API_URL}/projects/${projectId}/boq`);
  }
  saveBoq(projectId: string, items: any[], mode: 'replace' | 'append' = 'replace'): Observable<any> {
    return this.http.put(`${API_URL}/projects/${projectId}/boq`, { items, mode });
  }

  // ---------- ERP engine (Procurement, Fleet, HR, Project registers, Bank loans / LC / assets) ----------
  /** Task 15 — Today alerts for the Dashboard */
  alerts(): Promise<any[]> { return firstValueFrom(this.http.get<any[]>(`${API_URL}/alerts`)); }
  myPreferences(): Promise<any> { return firstValueFrom(this.http.get<any>(`${API_URL}/me/preferences`)); }
  saveMyPreferences(p: any): Promise<any> { return firstValueFrom(this.http.put<any>(`${API_URL}/me/preferences`, p)); }
  activity(limit = 300): Promise<any[]> { return firstValueFrom(this.http.get<any[]>(`${API_URL}/activity?limit=${limit}`)); }
  demoSession(): Promise<any> { return firstValueFrom(this.http.post<any>(`${API_URL}/demo/session`, {})); }
  adminRunDigest(): Promise<any> { return firstValueFrom(this.http.post<any>(`${API_URL}/admin/digest/run`, {})); }
  adminResetDemo(): Promise<any> { return firstValueFrom(this.http.post<any>(`${API_URL}/admin/demo/reset`, {})); }
  adminRunEgpSync(): Promise<any> { return firstValueFrom(this.http.post<any>(`${API_URL}/admin/egp-sync/run`, {})); }
  adminRunBackup(): Promise<any> { return firstValueFrom(this.http.post<any>(`${API_URL}/admin/backup/run`, {})); }
  erpMenu(id: string): Observable<any> { return this.http.get(`${API_URL}/erp/menu/${id}`); }
  erpOptions(ref: string, projectId?: string): Observable<any[]> {
    return this.http.get(`${API_URL}/erp/options/${ref}${projectId ? '?projectId=' + encodeURIComponent(projectId) : ''}`).pipe(map(toList));
  }
  /** whole BOQ of a project with quantities already billed (running bill / IPC page) */
  erpBoqSheet(projectId: string, exclude?: string | null): Observable<any> {
    return this.http.get(`${API_URL}/erp/boq-sheet?projectId=${encodeURIComponent(projectId)}${exclude ? '&exclude=' + encodeURIComponent(exclude) : ''}`);
  }
  erpList(entity: string, projectId?: string): Observable<any[]> { return this.http.get(`${API_URL}/erp/records/${entity}${projectId ? '?projectId=' + encodeURIComponent(projectId) : ''}`).pipe(map(toList)); }
  erpGet(entity: string, id: string): Observable<any> { return this.http.get(`${API_URL}/erp/records/${entity}/${id}`); }
  erpCreate(entity: string, body: any): Observable<any> { return this.http.post(`${API_URL}/erp/records/${entity}`, body); }
  erpUpdate(entity: string, id: string, body: any): Observable<any> { return this.http.patch(`${API_URL}/erp/records/${entity}/${id}`, body); }
  erpDelete(entity: string, id: string): Observable<any> { return this.http.delete(`${API_URL}/erp/records/${entity}/${id}`); }
  erpAction(name: string, body: any): Observable<any> { return this.http.post(`${API_URL}/erp/actions/${name}`, body); }
  erpReview(entity: string, id: string, action: 'check' | 'approve' | 'reject', note?: string): Observable<any> { return this.http.post(`${API_URL}/erp/records/${entity}/${id}/review`, { action, note }); }
  erpReport(name: string, params: Record<string, string> = {}): Observable<any> {
    const q = Object.entries(params).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    return this.http.get(`${API_URL}/erp/reports/${name}${q ? '?' + q : ''}`);
  }
  erpDatasets(): Observable<any[]> { return this.http.get(`${API_URL}/erp/csv`).pipe(map(toList)); }
  erpDataset(key: string): Observable<any> { return this.http.get(`${API_URL}/erp/csv/${key}`); }

  // ---------- Bolpatra Reports ----------
  getReport(days = 30): Observable<any> {
    return this.http.get(`${API_URL}/bolpatra/reports?days=${days}`);
  }
}

// Turns any backend error into one readable sentence
export function errorText(err: any): string {
  const m = err?.error?.message;
  if (Array.isArray(m)) return m.join(', ');
  if (typeof m === 'string') return m;
  if (err?.name === 'TimeoutError') return "The server is taking much longer than usual to wake up. It's likely still starting — wait a bit and try again.";
  if (err?.status === 0) return 'Cannot reach the server. Please wait a minute and try again.';
  return err?.message || 'Something went wrong';
}
