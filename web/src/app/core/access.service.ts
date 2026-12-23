import { Injectable, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { API_URL } from './config';
import { ALL_ITEMS, MENU, itemById } from './modules';

export interface AccessInfo {
  role: string;
  canManage: boolean;
  canViewLogins?: boolean;
  modules: string[];
  workspaceModules: Record<string, boolean>;
  itemFlags?: Record<string, boolean>;
  /** Task 43b: platform-wide live switches set by the Super Admin ('module:<key>' and menu ids) */
  liveFlags?: Record<string, boolean>;
  /** Only these pages for this person (e.g. ['fleet.fuel'] = fuel entry only); null = no page limit */
  userItems?: string[] | null;
  /** Task 16 — few-pages staff: no reports, rates or amounts (Site Engineers and BOQ users excepted) */
  limitedView?: boolean;
  /** The workspace's plan and the module keys it may use (Task 8/9). Both are null when no plan
   *  has ever been recorded — meaning unrestricted, not "no modules". planCustom = true when
   *  Super Admin chose this workspace's modules explicitly (overriding the plan's defaults). */
  plan?: string | null;
  planModules?: string[] | null;
  planCustom?: boolean;
  /** Task 11 — where the plan stands, in Nepal dates */
  planState?: { plan: string | null; effectivePlan: string | null; state: 'NONE' | 'ACTIVE' | 'EXPIRING_SOON' | 'GRACE' | 'EXPIRED'; expiresOn: string | null; graceEndsOn: string | null; daysLeft: number | null };
}

/** Which ERP modules the signed-in user may open (loaded once per session). */
@Injectable({ providedIn: 'root' })
export class AccessService {
  private http = inject(HttpClient);
  info = signal<AccessInfo | null>(null);
  private loading: Promise<AccessInfo> | null = null;

  load(force = false): Promise<AccessInfo> {
    if (this.info() && !force) return Promise.resolve(this.info()!);
    if (this.loading && !force) return this.loading;
    const fetching = firstValueFrom(this.http.get<AccessInfo>(`${API_URL}/access/me`))
      .then((i) => { this.remember(i); return i; })
      .catch(() => this.saved() ?? ({
        // older backend or network problem: show everything, the server still checks each request
        role: '', canManage: false, modules: MENU.map((m) => m.key), workspaceModules: {},
      } as AccessInfo))
      .then((i) => { this.info.set(i); this.loading = null; return i; });
    // Task 35: while the free-tier server wakes up, don't hold every page on this request — use
    // this user's last-known access (menus only; the server still checks each request) and let
    // the fresh answer replace it in the background.
    const saved = !force ? this.saved() : null;
    if (saved) { this.info.set(saved); this.loading = null; fetching.catch(() => null); return Promise.resolve(saved); }
    this.loading = fetching;
    return this.loading;
  }
  private savedKey() {
    try { const u = JSON.parse(localStorage.getItem('user') || 'null'); return u ? `pn.access:${u.tenantId ?? ''}:${u.id ?? u.userId ?? ''}` : null; } catch { return null; }
  }
  private saved(): AccessInfo | null {
    try { const k = this.savedKey(); return k ? JSON.parse(localStorage.getItem(k) || 'null') : null; } catch { return null; }
  }
  private remember(i: AccessInfo) {
    try {
      const k = this.savedKey();
      if (!k) return;
      for (let n = localStorage.length - 1; n >= 0; n--) { const key = localStorage.key(n); if (key?.startsWith('pn.access:') && key !== k) localStorage.removeItem(key); }
      localStorage.setItem(k, JSON.stringify(i));
    } catch { /* storage blocked */ }
  }

  can(moduleKey: string): boolean {
    const i = this.info();
    if (!i) return true;
    if (!this.isSuper() && i.liveFlags?.['module:' + moduleKey] === false && !MENU.find((m) => m.key === moduleKey)?.core) return false;
    return i.modules.includes(moduleKey);
  }

  /** A single sidebar item switched off for the workspace (default: on), or not yet live on the platform. */
  canItem(itemId: string): boolean {
    const id = itemById(itemId)?.sameAccessAs ?? itemId; // e.g. phone fuel entry = Daily Fuel Log
    const i = this.info();
    if (!this.isSuper() && (!this.isLive(itemId) || !this.isLive(id))) return false;
    if (i?.userItems && !i.userItems.includes(id)) return false;
    return i?.itemFlags?.[id] !== false;
  }

  // ---------- Task 43b: platform "live" switches (Super Admin) ----------
  isSuper() { return (this.info()?.role ?? '') === 'SUPER_ADMIN'; }
  /** live for users? (missing = the menu's default: live, except testing / super-admin-only menus) */
  isLive(id: string): boolean {
    const f = this.info()?.liveFlags ?? {};
    if (typeof f[id] === 'boolean') return f[id];
    if (id.startsWith('module:')) return true;
    const it = itemById(id);
    return !(it?.testing || it?.superAdminOnly);
  }
  async setLive(changes: Record<string, boolean>) {
    // pages that share their data go live together (Rate Analysis ↔ District Rate Books, phone fuel entry ↔ fuel log)
    for (const [id, on] of Object.entries({ ...changes })) {
      const it = itemById(id);
      if (it?.sameAccessAs) changes[it.sameAccessAs] = on;
      for (const o of ALL_ITEMS) if (o.sameAccessAs === id) changes[o.id] = on;
    }
    const r = await firstValueFrom(this.http.put<{ flags: Record<string, boolean> }>(`${API_URL}/access/menu-live`, { flags: changes }));
    const i = this.info();
    if (i) { const next = { ...i, liveFlags: r.flags }; this.info.set(next); this.remember(next); }
    return r.flags;
  }

  /** For a person limited to some pages: the routes they may open (else null). */
  limitedRoutes(): string[] | null {
    const u = this.info()?.userItems;
    if (!u) return null;
    // the pages themselves first (in the order given), then their second screens (phone fuel entry …)
    const main = u.map((id) => itemById(id)?.route);
    const extra = ALL_ITEMS.filter((i) => i.sameAccessAs && u.includes(i.sameAccessAs)).map((i) => i.route);
    return [...main, ...extra].filter((r): r is string => !!r);
  }

  clear() { this.info.set(null); }

  // ---------- User Setup API ----------
  users() { return firstValueFrom(this.http.get<any[]>(`${API_URL}/users`)); }
  createUser(body: any) { return firstValueFrom(this.http.post<any>(`${API_URL}/users`, body)); }
  updateUser(id: string, body: any) { return firstValueFrom(this.http.patch<any>(`${API_URL}/users/${id}`, body)); }
  setWorkspaceModules(modules: Record<string, boolean>) {
    return firstValueFrom(this.http.put<Record<string, boolean>>(`${API_URL}/access/workspace-modules`, { modules }));
  }
  setWorkspaceItems(items: Record<string, boolean>) {
    return firstValueFrom(this.http.put<Record<string, boolean>>(`${API_URL}/access/workspace-items`, { items }));
  }
  activationLink(userId: string) { return firstValueFrom(this.http.post<any>(`${API_URL}/users/${userId}/activation-link`, {})); }
  loginSessions(userId?: string) {
    return firstValueFrom(this.http.get<any[]>(`${API_URL}/users/login-sessions`, { params: userId ? { userId } : {} }));
  }
}
