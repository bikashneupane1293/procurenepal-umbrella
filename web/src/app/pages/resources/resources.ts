// Task 41: "📚 Resources & Norms" — norms, rate analysis, district rates, codes, standards and
// calculators from official / public sources, as links. Super Admin adds and tests items (only they
// see "testing" items) and makes each one live for all users with one click. © Cuidado Technology Pvt. Ltd.
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DatePipe } from '@angular/common';
import { DataService, errorText } from '../../core/data.service';
import { AuthService } from '../../core/auth.service';
import { UI_STYLES } from '../../core/ui-styles';
import { NormsLibrary } from './norms-library';

type Res = { id: string; category: string; title: string; link: string; source: string; notes: string; live: boolean };
const CATEGORIES = ['Norms datasets', 'Norms & rate analysis', 'District rates', 'Codes & standards', 'Procurement law & SBD', 'Tools & calculators', 'Other'];

@Component({
  selector: 'app-resources',
  standalone: true,
  imports: [FormsModule, DatePipe, NormsLibrary],
  template: `
    <div class="bar">
      <div>
        <h1>📚 Resources &amp; Norms</h1>
        <p class="sub">Norms, rate analysis, district rates, codes, standards and calculators from official and public sources — opens the source site. Always check the source for the latest version.</p>
      </div>
      @if (canEdit()) {
        <div class="tools">
          <button class="btn light" (click)="add()">+ Add resource</button>
          <button class="btn gold" (click)="save()" [disabled]="busy() || !dirty()">{{ busy() ? 'Saving…' : 'Save changes' }}</button>
        </div>
      }
    </div>
    @if (msg()) { <div class="msg info">{{ msg() }}</div> }
    @if (error()) { <div class="msg error">{{ error() }}</div> }
    @if (canEdit()) {
      <div class="msg info">Super Admin: <strong>{{ testingCount() }}</strong> item(s) are in testing (only you see them), <strong>{{ liveCount() }}</strong> are live for all users.
        Open each link to test it, then click <em>Make live</em>. @if (testingCount()) { <a class="link" (click)="allLive()">Make all {{ testingCount() }} live</a> }
        @if (updatedAt()) { <span class="muted"> · saved {{ updatedAt() | date: 'yyyy-MM-dd HH:mm' }} by {{ updatedBy() }}</span> }</div>
    }
    <!-- Task 42: extracted norms (datasets are resource items in "Norms datasets" pointing at /assets/norms/…) -->
    <app-norms-library [sources]="normSources()" />
    <div class="filters">
      <input [ngModel]="q()" (ngModelChange)="q.set($event)" placeholder="Search: e.g. rate analysis, district rate, Kaski, NBC, bridge…" />
      <select [ngModel]="cat()" (ngModelChange)="cat.set($event)"><option value="">All categories</option>@for (c of categories; track c) { <option [value]="c">{{ c }}</option> }</select>
    </div>
    @if (!items()) { <p class="help">Loading…</p> }
    @for (g of groups(); track g.name) {
      <div class="panel">
        <h2>{{ g.name }} <span class="muted">({{ g.rows.length }})</span></h2>
        <div class="table-wrap"><table>
          <thead><tr><th>Resource</th><th>Source</th>@if (canEdit()) { <th>Status</th><th></th> }</tr></thead>
          <tbody>
            @for (r of g.rows; track r.id) {
              @if (editId() === r.id) {
                <tr><td colspan="4">
                  <div class="grid">
                    <div><label>Title</label><input [(ngModel)]="r.title" (ngModelChange)="dirty.set(true)" /></div>
                    <div><label>Category</label><select [(ngModel)]="r.category" (ngModelChange)="dirty.set(true)">@for (c of categories; track c) { <option [value]="c">{{ c }}</option> }</select></div>
                    <div><label>Source</label><input [(ngModel)]="r.source" (ngModelChange)="dirty.set(true)" placeholder="e.g. DUDBC" /></div>
                  </div>
                  <div><label>Link</label><input [(ngModel)]="r.link" (ngModelChange)="dirty.set(true)" placeholder="https://…" /></div>
                  <div><label>Notes</label><input [(ngModel)]="r.notes" (ngModelChange)="dirty.set(true)" /></div>
                  <div class="actions"><button class="btn light small" (click)="editId.set('')">Done</button><button class="btn light small" (click)="remove(r)">Remove</button></div>
                </td></tr>
              } @else {
                <tr>
                  <td>@if (r.link && !r.link.startsWith('/assets/')) { <a class="link" [href]="r.link" target="_blank" rel="noopener">{{ r.title }} ↗</a> } @else { {{ r.title }}@if (r.link.startsWith('/assets/')) { <span class="muted"> — open it in the Norms library above</span> } }
                    @if (r.notes) { <div class="help">{{ r.notes }}</div> }</td>
                  <td>{{ r.source }}</td>
                  @if (canEdit()) {
                    <td>@if (r.live) { <span class="tag green">Live</span> } @else { <span class="tag">Testing</span> }</td>
                    <td class="row-actions">
                      <button class="btn small" [class.gold]="!r.live" [class.light]="r.live" (click)="toggle(r)">{{ r.live ? 'Hide from users' : 'Make live' }}</button>
                      <button class="btn light small" (click)="editId.set(r.id)">Edit</button>
                    </td>
                  }
                </tr>
              }
            }
          </tbody>
        </table></div>
      </div>
    } @empty {
      @if (items()) { <div class="msg info">{{ canEdit() ? 'No resources yet — click + Add resource.' : 'No resources have been published yet.' }}</div> }
    }
  `,
  styles: [UI_STYLES, `.filters { display: flex; gap: 8px; margin: 10px 0 14px; flex-wrap: wrap; } .filters input { flex: 1; min-width: 220px; } .tools { display: flex; gap: 8px; }`],
})
export class ResourcesPage {
  private data = inject(DataService);
  private auth = inject(AuthService);
  categories = CATEGORIES;
  items = signal<Res[] | null>(null);
  canEdit = signal(false);
  updatedAt = signal<string | null>(null);
  updatedBy = signal<string | null>(null);
  q = signal(''); cat = signal('');
  editId = signal(''); dirty = signal(false); busy = signal(false);
  msg = signal(''); error = signal('');
  normSources = computed(() => (this.items() ?? []).filter((r) => r.category === 'Norms datasets' && r.link.startsWith('/assets/norms/')).map((r) => ({ id: r.id, title: r.title, link: r.link, live: r.live })));
  liveCount = computed(() => (this.items() ?? []).filter((r) => r.live).length);
  testingCount = computed(() => (this.items() ?? []).filter((r) => !r.live).length);
  groups = computed(() => {
    const q = this.q().toLowerCase().trim(), c = this.cat();
    const rows = (this.items() ?? []).filter((r) => (!c || r.category === c) && (!q || `${r.title} ${r.source} ${r.notes} ${r.category}`.toLowerCase().includes(q)));
    return CATEGORIES.map((name) => ({ name, rows: rows.filter((r) => (CATEGORIES.includes(r.category) ? r.category : 'Other') === name) })).filter((g) => g.rows.length);
  });

  constructor() { this.load(); }

  async load() {
    try {
      const r = await this.data.getResources();
      this.items.set((r.items ?? []).map((x: any) => ({ ...x })));
      this.canEdit.set(!!r.canEdit && this.auth.getUser()?.role === 'SUPER_ADMIN');
      this.updatedAt.set(r.updatedAt ?? null); this.updatedBy.set(r.updatedBy ?? null);
      this.dirty.set(false);
    } catch (e) { this.error.set('Could not load the resource library: ' + errorText(e)); this.items.set([]); }
  }
  add() {
    const r: Res = { id: `res_${Date.now()}`, category: this.cat() || 'Norms & rate analysis', title: 'New resource', link: '', source: '', notes: '', live: false };
    this.items.set([r, ...(this.items() ?? [])]); this.editId.set(r.id); this.dirty.set(true);
  }
  remove(r: Res) {
    if (!confirm(`Remove "${r.title}" from the library?`)) return;
    this.items.set((this.items() ?? []).filter((x) => x.id !== r.id)); this.dirty.set(true); this.editId.set('');
  }
  async toggle(r: Res) { r.live = !r.live; this.items.set([...(this.items() ?? [])]); await this.save(`"${r.title}" is now ${r.live ? 'live for all users' : 'hidden from users (testing)'}.`); }
  async allLive() {
    if (!confirm(`Make all ${this.testingCount()} testing items live for every user?`)) return;
    for (const r of this.items() ?? []) r.live = true;
    this.items.set([...(this.items() ?? [])]); await this.save('All resources are now live for all users.');
  }
  async save(done = 'Saved.') {
    this.busy.set(true); this.error.set(''); this.msg.set('');
    try { const r = await this.data.saveResources(this.items() ?? []); this.items.set(r.items.map((x: any) => ({ ...x }))); this.updatedAt.set(r.updatedAt); this.updatedBy.set(r.updatedBy); this.dirty.set(false); this.editId.set(''); this.msg.set(done); }
    catch (e) { this.error.set('Could not save: ' + errorText(e)); }
    this.busy.set(false);
  }
}
