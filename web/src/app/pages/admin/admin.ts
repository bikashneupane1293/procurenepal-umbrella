// Platform admin panel — Super Admin only. Lists every workspace on the platform (not just the
// signed-in person's own one), lets Super Admin record a plan / payment manually, pause a
// workspace, and shows honest platform-wide numbers. Billing is a labelled placeholder until
// eSewa / Khalti merchant credentials exist. © Cuidado Technology Pvt. Ltd.
import { Component, computed, inject, signal } from '@angular/core';
import { DatePipe, DecimalPipe, LowerCasePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AuthService } from '../../core/auth.service';
import { DataService, errorText } from '../../core/data.service';
import { UI_STYLES } from '../../core/ui-styles';
import { PricingAdmin } from './pricing-admin';
import { WpiAdmin } from './wpi-admin';
import { SbdAdmin } from './sbd-admin';
import { nptToday } from '../../core/nepal-time';
import { AccessService } from '../../core/access.service';
import { MENU } from '../../core/modules';

@Component({
  selector: 'app-admin',
  standalone: true,
  imports: [FormsModule, DatePipe, DecimalPipe, LowerCasePipe, PricingAdmin, WpiAdmin, SbdAdmin],
  template: `
    <h1>🛡️ Admin Panel</h1>
    <p class="sub">Platform-wide — every workspace on ProcureNepal, not just your own.</p>

    @if (!isSuperAdmin()) {
      <div class="msg error">This page is for platform Super Admins only. If you believe you should have access, ask whoever manages the ProcureNepal platform account.</div>
    } @else {
      @if (error()) { <div class="msg error">{{ error() }}</div> }

      <div class="panel">
        <h2>Daily jobs</h2>
        <p class="help">Morning alerts go out by themselves at 7:00 AM Nepal Time to each workspace's Owners and Directors (needs Brevo). The public demo rebuilds itself every day at 3:00 AM.</p>
        <div class="tools">
          <button class="btn light" (click)="runDigest()" [disabled]="jobBusy()">📧 Send morning alerts now</button>
          <button class="btn light" (click)="resetDemo()" [disabled]="jobBusy()">🔄 Rebuild the demo workspace</button>
          <button class="btn light" (click)="runEgpSync()" [disabled]="jobBusy()">⬇ Sync e-GP tenders now</button>
          <button class="btn light" (click)="runBackup()" [disabled]="jobBusy()">💾 Run backup now</button>
        </div>
        <p class="help">e-GP sync normally runs itself at 00:00 / 06:00 / 12:00 / 18:00 Nepal Time (metadata only, no documents); backup normally runs on whatever schedule is set up in cron-job.org.</p>
        @if (jobMsg()) { <div class="msg info" style="margin-top:10px">{{ jobMsg() }}</div> }
      </div>

      <div class="panel">
        <h2>Platform at a glance</h2>
        @if (stats(); as s) {
          <div class="grid">
            <div class="stat"><span>Workspaces</span><strong>{{ s.totalTenants }}</strong></div>
            <div class="stat"><span>Active workspaces</span><strong>{{ s.activeTenants }}</strong></div>
            <div class="stat"><span>Total users</span><strong>{{ s.totalUsers }}</strong></div>
            <div class="stat"><span>New workspaces (30 days)</span><strong>{{ s.newTenants30d }}</strong></div>
          </div>
          <div class="plan-counts">
            @for (k of planKeys(s.planCounts); track k) {
              <span class="tag gold">{{ k }}: {{ s.planCounts[k] }}</span>
            }
            @if (s.expiry) {
              @if (s.expiry.expiringSoon) { <span class="tag st-soon">Expiring within 14 days: {{ s.expiry.expiringSoon }}</span> }
              @if (s.expiry.inGrace) { <span class="tag st-grace">In 7-day grace: {{ s.expiry.inGrace }}</span> }
              @if (s.expiry.expired) { <span class="tag st-exp">Expired → FREE modules: {{ s.expiry.expired }}</span> }
            }
          </div>
        } @else {
          <p class="help">Loading…</p>
        }
      </div>

      @if (createdLink()) {
        <div class="panel link-panel">
          <h2>🔗 New organization created — {{ createdTenantName() }}</h2>
          <p class="help">
            @if (createdEmailed()) { ✅ The activation link was emailed to the new owner. It's also below, in case it doesn't arrive. }
            @else { Email sending isn't set up yet, so send this link to the new owner yourself (WhatsApp, SMS, email) so they can set their own password. }
            The link works for 7 days.
          </p>
          <div class="linkbox">
            <code>{{ fullLink(createdLink()!) }}</code>
            <button class="btn light small" (click)="copyLink(createdLink()!)">{{ copied() ? '✅ Copied' : '📋 Copy' }}</button>
          </div>
        </div>
      }

      <div class="panel">
        <h2>Create a new organization</h2>
        <p class="help">Set up a brand-new workspace directly, with its owner and starting plan — instead of waiting for them to self-register. The owner is created pending activation, same as inviting a teammate inside a workspace.</p>
        <div class="grid">
          <div>
            <label>Organization / company name</label>
            <input [(ngModel)]="createForm.tenantName" placeholder="e.g. Himalaya Builders Pvt. Ltd." />
          </div>
          <div>
            <label>Owner's full name</label>
            <input [(ngModel)]="createForm.ownerName" placeholder="e.g. Bikash Shrestha" />
          </div>
          <div>
            <label>Owner's email</label>
            <input type="email" [(ngModel)]="createForm.ownerEmail" placeholder="owner@example.com" />
          </div>
          <div>
            <label>Owner's phone (optional)</label>
            <input [(ngModel)]="createForm.ownerPhone" placeholder="98XXXXXXXX" />
          </div>
          <div>
            <label>Starting plan</label>
            <select [ngModel]="createForm.plan" (ngModelChange)="createForm.plan = $event; createMods = presetMap($event)">
              @for (p of planNames; track p) { <option [value]="p">{{ p }}</option> }
            </select>
          </div>
        </div>
        <label style="margin-top:12px">Modules this organization gets</label>
        <p class="help" style="margin-top:2px">Ticked from the plan's defaults — change any of them for this organization. Companies is always on.</p>
        <div class="mods">
          @for (m of grantable(); track m.key) {
            <label class="mod" [class.off]="!createMods[m.key]"><input type="checkbox" [checked]="createMods[m.key]" (change)="createMods[m.key] = !createMods[m.key]" /> {{ m.name }}</label>
          }
        </div>
        @if (createError()) { <div class="msg error">{{ createError() }}</div> }
        <div class="actions">
          <button class="btn gold" (click)="createOrg()" [disabled]="creating()">{{ creating() ? 'Creating…' : 'Create organization' }}</button>
        </div>
      </div>

      <app-pricing-admin (saved)="refresh()" />
      <app-wpi-admin (saved)="refresh()" />
      <app-sbd-admin (saved)="refresh()" />

      <!-- Task 39: automatic reading of e-GP bidding documents -->
      <div class="panel">
        <h2>📄 e-GP bidding documents — automatic reading</h2>
        @if (reader(); as rd) {
          <p class="help">Every {{ rd.everyMinutes }} minutes the server reads up to {{ rd.perRun }} new e-GP bidding documents (open tenders, tracked ones first), keeps a copy for 90 days and saves the requirements and estimate to every workspace. Old tenders are read once. Scanned documents are read with OCR when someone opens them (your OCR is shared with all workspaces).</p>
          <div class="table-wrap"><table>
            <thead><tr><th>Open e-GP tenders</th><th class="num">Read</th><th class="num">Waiting</th><th class="num">Scanned (OCR)</th><th class="num">No document</th><th class="num">Failed</th><th class="num">Copies kept</th><th>Now</th></tr></thead>
            <tbody><tr>
              <td>{{ rd.open }}</td><td class="num">{{ rd.counts.ok }}@if (rd.counts.ocr) { <span class="muted"> ({{ rd.counts.ocr }} by OCR)</span> }</td><td class="num">{{ rd.waiting }}</td>
              <td class="num">{{ rd.counts.scanned }}</td><td class="num">{{ rd.counts.nodoc }}</td><td class="num">{{ (rd.counts.failed ?? 0) + (rd.counts.unavailable ?? 0) }}</td><td class="num">{{ rd.stored }}</td>
              <td>{{ !rd.enabled ? 'Switched off (EGP_AUTOREAD_DISABLED)' : rd.paused ? 'Paused — e-GP not answering' : rd.running ? 'Reading…' + (rd.lastRun ? ' (' + rd.lastRun.read + ' of ' + rd.lastRun.planned + ')' : '') : 'Idle — next run within 10 min' }}</td>
            </tr></tbody>
          </table></div>
          <div class="actions">
            <button class="btn light" [disabled]="readerBusy()" (click)="readerRun(false)">▶ Read the next batch now</button>
            <button class="btn light" [disabled]="readerBusy()" (click)="readerRun(true)">↻ Retry failed documents</button>
            <button class="btn light" [disabled]="readerBusy()" (click)="loadReader()">Refresh</button>
          </div>
          @if (readerMsg()) { <div class="msg info">{{ readerMsg() }}</div> }
        } @else { <p class="help">Loading…</p> }
      </div>

      <!-- Task 43b: platform-wide live switches for modules and menus -->
      <div class="panel">
        <h2>🔓 Modules and menus for users</h2>
        <p class="help">● Live = every user can see it (each workspace Owner can still switch it off for their own workspace). ○ Testing = only you see it. New menus start as testing. The same ●/○ switches are beside every module and menu in the sidebar.</p>
        <div class="filters"><input [ngModel]="liveQ()" (ngModelChange)="liveQ.set($event)" placeholder="Filter — e.g. rate, norms, fuel" />
          <label class="only"><input type="checkbox" [ngModel]="liveOnlyTesting()" (ngModelChange)="liveOnlyTesting.set($event)" /> only testing</label></div>
        <div class="table-wrap"><table>
          <thead><tr><th>Module / menu</th><th>For users</th><th></th></tr></thead>
          <tbody>
            @for (m of liveRows(); track m.key) {
              <tr class="modrow"><td><strong>{{ m.icon }} {{ m.label }}</strong>@if (m.core) { <span class="muted"> (always on)</span> }</td>
                <td>@if (!m.core) { <span class="tag" [class.green]="m.live" [class.amber]="!m.live">{{ m.live ? '● Live' : '○ Testing' }}</span> }</td>
                <td>@if (!m.core) { <button class="btn tiny light" [disabled]="liveBusy()" (click)="setLive('module:' + m.key, !m.live)">{{ m.live ? 'Make testing' : 'Make live' }}</button> }</td></tr>
              @for (i of m.items; track i.id) {
                <tr><td style="padding-left:28px">{{ i.label }}@if (i.status !== 'built') { <span class="muted"> (soon)</span> }</td>
                  <td><span class="tag" [class.green]="i.live" [class.amber]="!i.live">{{ i.live ? '● Live' : '○ Testing' }}</span></td>
                  <td><button class="btn tiny light" [disabled]="liveBusy()" (click)="setLive(i.id, !i.live)">{{ i.live ? 'Make testing' : 'Make live' }}</button></td></tr>
              }
            }
          </tbody>
        </table></div>
        @if (liveMsg()) { <div class="msg info">{{ liveMsg() }}</div> }
      </div>
      <!-- Task 43: the 3:30 AM daily run -->
      <div class="panel">
        <h2>🌙 Daily check — 3:30 AM Nepal Time</h2>
        <p class="help">Every night at 3:30 the server fetches the latest e-GP tenders into every workspace, reads the stated estimate of up to 40 already-read documents, gives every failed document of an open tender a new try, and tests the database (Supabase), file storage (Cloudflare R2), e-GP, this server (Render) and the web app. GitHub also checks the result at 4:15 and emails you if something is wrong.</p>
        @if (dailyCheck(); as dc) {
          @if (dc.last; as l) {
            <div class="msg" [class.ok]="l.ok" [class.err]="l.ok === false">{{ l.ok ? '✅ All OK' : '⚠ Needs attention' }} — last run {{ l.finishedAt ? (l.finishedAt | date:'d MMM y, h:mm a') : 'still running…' }} ({{ l.trigger === 'manual' ? 'run by hand' : 'scheduled' }})</div>
            <div class="table-wrap"><table>
              <thead><tr><th>Part</th><th>Result</th><th class="num">Time</th></tr></thead>
              <tbody>
                <tr><td>Latest e-GP tenders</td><td>{{ l.tenders ? l.tenders.created + ' new tender(s) in ' + l.tenders.workspaces + ' workspace(s)' + (l.tenders.errors ? ' · ' + l.tenders.errors + ' error(s)' : '') : '—' }}</td><td></td></tr>
                <tr><td>Failed documents retried</td><td>{{ l.retry ? l.retry.reset + ' given a new try (reading continues in the background)' : '—' }}</td><td></td></tr>
                <tr><td>Stated estimates read again</td><td>{{ l.estimates ? l.estimates.checked + ' checked · ' + l.estimates.found + ' found · ' + l.estimates.added + ' row(s) added to check' : '—' }}</td><td></td></tr>
                @for (p of healthParts(l); track p.k) {
                  <tr><td>{{ p.label }}</td><td [class.bad]="!p.v.ok">{{ p.v.ok ? '✅' : '❌' }} {{ p.v.detail }}</td><td class="num">{{ p.v.ms != null ? p.v.ms + ' ms' : '' }}</td></tr>
                }
                @if (l.error) { <tr><td>Error</td><td class="bad">{{ l.error }}</td><td></td></tr> }
              </tbody>
            </table></div>
          } @else { <p class="help">Not run yet — it runs on the first check after 3:30 AM, or press the button below.</p> }
          @if (dc.recent?.length) {
            <p class="help">Last days: @for (r of dc.recent; track r.date) { <span class="tag" [class.green]="r.ok" [class.red]="r.ok === false">{{ r.date }} {{ r.ok ? 'OK' : r.ok === false ? 'check' : '…' }}</span> }</p>
          }
          <div class="actions">
            <button class="btn light" [disabled]="dailyBusy() || dc.running" (click)="dailyRun()">▶ Run the daily check now</button>
            <button class="btn light" (click)="loadDaily()">Refresh</button>
          </div>
          @if (dailyMsg()) { <div class="msg info">{{ dailyMsg() }}</div> }
        } @else { <p class="help">Loading…</p> }
      </div>

      <div class="panel">
        <h2>Billing</h2>
        @if (billing(); as b) {
          <div class="msg info">{{ b.message }}</div>
        }
      </div>

      <div class="panel">
        <h2>Workspaces</h2>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Workspace</th><th>Owner</th><th>Users</th><th>Plan</th><th>Expiry</th><th>Status</th><th>Created</th><th></th></tr></thead>
            <tbody>
              @for (t of liveTenants(); track t.id) {
                <tr>
                  <td><strong>{{ t.name }}</strong><div class="muted">{{ t.slug }}</div></td>
                  <td>{{ t.ownerEmail ?? '—' }}</td>
                  <td>{{ t.userCount }}</td>
                  <td><span class="tag gold">{{ t.plan }}</span></td>
                  <td>
                    @switch (t.planState?.state) {
                      @case ('EXPIRING_SOON') { <span class="tag st-soon">{{ t.planState.daysLeft === 0 ? 'Expires today' : 'In ' + t.planState.daysLeft + ' day(s)' }}</span> }
                      @case ('GRACE') { <span class="tag st-grace">Grace until {{ t.planState.graceEndsOn }}</span> }
                      @case ('EXPIRED') { <span class="tag st-exp">Expired → FREE</span> }
                      @case ('ACTIVE') { <span class="muted">{{ t.planState.expiresOn ?? 'No end date' }}</span> }
                      @default { <span class="muted">No plan — all open</span> }
                    }
                  </td>
                  <td>
                    <span class="tag" [class.green]="t.isActive" [class.red]="!t.isActive">{{ t.isActive ? 'Active' : 'Paused' }}</span>
                  </td>
                  <td>{{ t.createdAt | date: 'yyyy-MM-dd' }}</td>
                  <td class="row-actions">
                    <button class="btn light small" (click)="openTenant(t.id)">{{ selectedId() === t.id ? 'Close' : 'Manage' }}</button>
                  </td>
                </tr>
              }
              @if (!liveTenants().length) { <tr><td colspan="8" class="empty">No workspaces yet.</td></tr> }
            </tbody>
          </table>
        </div>
        @if (deletedTenants().length) {
          <h3 style="margin-top:18px">🗑 Deleted workspaces ({{ deletedTenants().length }}) — recoverable</h3>
          <p class="help">Nothing in these workspaces was erased. Their users can't sign in until you restore them.</p>
          <div class="table-wrap"><table>
            <thead><tr><th>Workspace</th><th>Owner</th><th>Users</th><th>Deleted</th><th>By</th><th></th></tr></thead>
            <tbody>
              @for (t of deletedTenants(); track t.id) {
                <tr>
                  <td><strong>{{ t.name }}</strong><div class="muted">{{ t.slug }}</div></td>
                  <td>{{ t.ownerEmail ?? '—' }}</td><td>{{ t.userCount }}</td>
                  <td>{{ t.deletedAt | date: 'yyyy-MM-dd HH:mm' }}</td><td>{{ t.deletedBy ?? '—' }}</td>
                  <td class="row-actions"><button class="btn gold small" (click)="restoreTenant(t)">↩ Restore</button></td>
                </tr>
              }
            </tbody>
          </table></div>
        }
        @if (wsMsg()) { <div class="msg info">{{ wsMsg() }}</div> }
      </div>

      @if (selected(); as d) {
        <div class="panel">
          <h2>{{ d.tenant.name }}</h2>
          <div class="actions" style="margin-top:0">
            <button class="btn light" (click)="toggleActive(d.tenant)">{{ d.tenant.isActive ? 'Pause this workspace' : 'Reactivate this workspace' }}</button>
            <button class="btn light" [disabled]="exportBusy()" (click)="exportTenant(d.tenant)">{{ exportBusy() ? 'Preparing…' : '⬇ Download all their data (Excel)' }}</button>
            <button class="btn light" style="color:#b42318" (click)="deleteTenant(d.tenant)" title="Recoverable — moves it to Deleted workspaces; Restore brings it back">🗑 Delete workspace</button>
          </div>
          @if (exportMsg()) { <p class="help">{{ exportMsg() }}</p> }

          <h3 style="margin-top:18px">Users</h3>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Email</th><th>Name</th><th>Role</th><th>Status</th></tr></thead>
              <tbody>
                @for (u of d.users; track u.id) {
                  <tr><td>{{ u.email }}</td><td>{{ u.fullName }}</td><td>{{ u.role }}</td><td>{{ u.status }}</td></tr>
                }
              </tbody>
            </table>
          </div>

          <h3 style="margin-top:18px">Modules for this workspace</h3>
          <p class="help">
            @if (d.modules?.custom) { <strong>Chosen by Super Admin</strong> (overrides the {{ d.modules?.plan ?? 'plan' }} defaults). }
            @else if (d.modules?.plan) { Using the <strong>{{ d.modules.plan }}</strong> plan's default modules. }
            @else { No plan recorded yet — <strong>every module is open</strong>, as before plans existed. }
            The workspace Owner can switch these off for their team, but can never switch on a module that isn't ticked here.
          </p>
          <div class="mods">
            @for (m of grantable(); track m.key) {
              <label class="mod" [class.off]="!wsMods[m.key]"><input type="checkbox" [checked]="wsMods[m.key]" (change)="wsMods[m.key] = !wsMods[m.key]" /> {{ m.name }}</label>
            }
          </div>
          <div class="actions">
            <button class="btn gold" (click)="saveModules(d.tenant.id)" [disabled]="savingMods()">{{ savingMods() ? 'Saving…' : 'Save modules for this workspace' }}</button>
            <button class="btn light" (click)="resetModules(d.tenant.id)" [disabled]="savingMods() || !d.modules?.custom">Reset to plan default</button>
          </div>
          @if (modsMsg()) { <div class="msg info" style="margin-top:8px">{{ modsMsg() }}</div> }

          <h3 style="margin-top:18px">Plan history</h3>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Plan</th><th>Status</th><th>Since</th><th>Expires</th><th>Billing</th><th>Promo</th><th>Payment</th><th class="num">Amount (NPR)</th></tr></thead>
              <tbody>
                @for (s of d.subscriptions; track s.id) {
                  <tr>
                    <td>{{ s.plan }}</td><td>{{ s.status }}</td><td>{{ s.createdAt | date: 'yyyy-MM-dd' }}</td>
                    <td>{{ s.expiresAt ? (s.expiresAt | date: 'yyyy-MM-dd') : '—' }}</td>
                    <td>{{ s.billingPeriod ? (s.billingPeriod | lowercase) : '—' }}</td>
                    <td>@if (s.promoCode) { <span class="tag gold">{{ s.promoCode }}</span> <span class="muted">−{{ +s.discountNPR | number: '1.0-0' }} of {{ +s.listPriceNPR | number: '1.0-0' }}</span> } @else { — }</td>
                    <td>{{ s.paymentMethod ?? '—' }} <span class="muted">{{ s.paymentRef }}</span></td>
                    <td class="num">{{ s.amountNPR != null ? (+s.amountNPR | number: '1.0-0') : '—' }}</td>
                  </tr>
                }
                @if (!d.subscriptions.length) { <tr><td colspan="8" class="empty">No plan recorded yet — every module is open until you set one.</td></tr> }
              </tbody>
            </table>
          </div>

          <h3 style="margin-top:18px">Set plan</h3>
          <p class="help">Records the plan (and, if applicable, a manually confirmed payment — nothing is collected here). Choosing a plan ticks its default modules below; adjust them if this customer's deal is different.</p>
          <div class="grid">
            <div>
              <label>Plan</label>
              <select [ngModel]="planForm.plan" (ngModelChange)="planForm.plan = $event; planMods = presetMap($event)">
                @for (p of planNames; track p) { <option [value]="p">{{ p }}</option> }
              </select>
            </div>
            <div>
              <label>Status</label>
              <select [(ngModel)]="planForm.status">
                <option value="ACTIVE">ACTIVE</option>
                <option value="TRIALING">TRIALING</option>
                <option value="PAST_DUE">PAST_DUE</option>
                <option value="CANCELED">CANCELED</option>
                <option value="EXPIRED">EXPIRED</option>
              </select>
            </div>
            <div>
              <label>Expires on <span class="muted">(Nepal date)</span></label>
              <input type="date" [(ngModel)]="planForm.expiresAt" />
              <div class="muted" style="font-size:12px;margin-top:4px">Valid through 23:59 that day, then a 7-day grace period before it drops to FREE modules. Empty = no end date.</div>
            </div>
            <div>
              <label>Billing period</label>
              <select [(ngModel)]="planForm.billingPeriod" (ngModelChange)="quote.set(null); suggestExpiry($event)">
                <option value="">— don't price automatically —</option>
                <option value="MONTHLY">Monthly</option>
                <option value="YEARLY">Yearly</option>
              </select>
            </div>
            <div>
              <label>Promo code (optional)</label>
              <input [(ngModel)]="planForm.promoCode" (ngModelChange)="quote.set(null)" placeholder="e.g. FESTIVAL20" style="text-transform:uppercase" />
            </div>
            <div>
              <label>Amount paid (NPR)</label>
              <div style="display:flex;gap:6px">
                <input type="number" [(ngModel)]="planForm.amountNPR" />
                <button class="btn light small" (click)="calcPrice()" [disabled]="!planForm.billingPeriod">Calculate</button>
              </div>
            </div>
            <div>
              <label>Payment method</label>
              <input [(ngModel)]="planForm.paymentMethod" placeholder="e.g. Bank transfer, Cheque" />
            </div>
            <div>
              <label>Payment reference</label>
              <input [(ngModel)]="planForm.paymentRef" placeholder="e.g. transaction / cheque no." />
            </div>
          </div>
          <label style="margin-top:12px" class="inline"><input type="checkbox" [(ngModel)]="planApplyMods" /> Also set this workspace's modules to:</label>
          @if (planApplyMods) {
            <div class="mods">
              @for (m of grantable(); track m.key) {
                <label class="mod" [class.off]="!planMods[m.key]"><input type="checkbox" [checked]="planMods[m.key]" (change)="planMods[m.key] = !planMods[m.key]" /> {{ m.name }}</label>
              }
            </div>
          } @else {
            <p class="help">Modules stay as they are now (see "Modules for this workspace" above).</p>
          }
          <div class="actions">
            <button class="btn gold" (click)="savePlan(d.tenant.id)" [disabled]="savingPlan()">{{ savingPlan() ? 'Saving…' : 'Save plan' }}</button>
          </div>
          @if (quote(); as q) {
            <div class="msg" [class.error]="q.promoError" [class.info]="!q.promoError" style="margin-top:8px">
              List NPR {{ lakh(q.listPriceNPR) }}
              @if (q.promo) { − {{ q.promo.code }} ({{ q.promo.label }}) NPR {{ lakh(q.discountNPR) }} }
              = <strong>NPR {{ lakh(q.finalNPR) }}</strong>
              @if (q.promoError) { — {{ q.promoError }} }
            </div>
          }
          @if (planMsg()) { <div class="msg info" style="margin-top:8px">{{ planMsg() }}</div> }
        </div>
      }
    }
  `,
  styles: [UI_STYLES, `
    .msg.ok { background: #ecfdf5; color: #065f46; } .msg.err { background: #fef2f2; color: #991b1b; } td.bad { color: #b91c1c; }
    .tag.green { background: #dcfce7; color: #166534; } .tag.amber { background: #fef3c7; color: #92400e; } tr.modrow td { background: #f8fafc; } .filters { display: flex; gap: 8px; margin: 8px 0; } .filters input { flex: 1; } .btn.tiny { padding: 2px 8px; font-size: 12px; } .tag.red { background: #fee2e2; color: #991b1b; }
    .stat { background: #f8f9fa; border-radius: 8px; padding: 12px 14px; }
    .stat span { display: block; font-size: 11px; color: #6b7280; text-transform: uppercase; letter-spacing: .03em; }
    .stat strong { font-size: 22px; color: #0a1f3d; }
    .tag.st-soon { background: #fef3c7; color: #92400e; }
    .tag.st-grace { background: #ffedd5; color: #9a3412; }
    .tag.st-exp { background: #fee2e2; color: #991b1b; }
    .plan-counts { margin-top: 12px; display: flex; gap: 8px; flex-wrap: wrap; }
    .muted { color: #9ca3af; font-size: 12px; }
    .tag.green { background: #dcfce7; color: #15803d; }
    .tag.red { background: #fee2e2; color: #b91c1c; }
    .btn.small { padding: 6px 12px; font-size: 13px; }
    .row-actions { white-space: nowrap; }
    .link-panel { border-left: 4px solid #d4a017; }
    .linkbox { display: flex; align-items: center; gap: 10px; background: #f8f9fa; border-radius: 8px; padding: 10px 14px; flex-wrap: wrap; }
    .linkbox code { word-break: break-all; font-size: 13px; }
    .mods { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 8px; margin: 8px 0; }
    .mod { display: flex; gap: 8px; align-items: center; border: 1px solid #e1e3e6; border-radius: 8px; padding: 10px 12px; font-weight: 600; color: #0a1f3d; margin: 0; cursor: pointer; }
    .mod input { width: auto; }
    .mod.off { background: #f9fafb; color: #9ca3af; }
    label.inline { display: inline-flex; gap: 6px; align-items: center; font-weight: 600; }
    label.inline input { width: auto; }
  `],
})
export class AdminPage {
  private auth = inject(AuthService);
  private data = inject(DataService);
  jobBusy = signal(false);
  jobMsg = signal('');
  async runDigest() {
    this.jobBusy.set(true); this.jobMsg.set('');
    try {
      const r = await this.data.adminRunDigest();
      this.jobMsg.set(r.emailEnabled ? `✅ Sent ${r.emails} email(s) to ${r.workspaces} workspace(s) (${r.alerts} alert(s)).` : `Email isn't switched on yet (BREVO_API_KEY / domain). ${r.workspaces} workspace(s) have alerts today.`);
    } catch (e) { this.jobMsg.set(errorText(e)); }
    this.jobBusy.set(false);
  }
  async resetDemo() {
    this.jobBusy.set(true); this.jobMsg.set('');
    try { await this.data.adminResetDemo(); this.jobMsg.set('✅ Demo workspace rebuilt with fresh sample data.'); } catch (e) { this.jobMsg.set(errorText(e)); }
    this.jobBusy.set(false);
  }
  async runEgpSync() {
    this.jobBusy.set(true); this.jobMsg.set('');
    try {
      const r = await this.data.adminRunEgpSync();
      this.jobMsg.set(`✅ e-GP sync done: ${r.tenants} workspace(s) checked, ${r.created} new tender(s) found, ${r.errors} error(s).`);
    } catch (e) { this.jobMsg.set(errorText(e)); }
    this.jobBusy.set(false);
  }
  async runBackup() {
    this.jobBusy.set(true); this.jobMsg.set('');
    try {
      const r = await this.data.adminRunBackup();
      this.jobMsg.set(`✅ Backup done: ${r.tables} table(s), ${r.rows} row(s), ${(r.gzipBytes / 1024 / 1024).toFixed(1)} MB gzipped → Google Drive file ${r.fileName}.`);
    } catch (e) { this.jobMsg.set(errorText(e)); }
    this.jobBusy.set(false);
  }

  isSuperAdmin = signal(this.auth.getUser()?.role === 'SUPER_ADMIN');
  error = signal('');
  tenants = signal<any[]>([]);
  stats = signal<any | null>(null);
  billing = signal<any | null>(null);
  selectedId = signal<string | null>(null);
  selected = signal<any | null>(null);
  planForm = { plan: 'FREE', status: 'ACTIVE', expiresAt: '', amountNPR: null as number | null, paymentMethod: '', paymentRef: '', billingPeriod: '', promoCode: '' };
  quote = signal<any | null>(null);
  lakh(n: number) { return Number(n ?? 0).toLocaleString('en-IN'); }
  /** Picking Monthly / Yearly fills the expiry (today + 1 month / 1 year, Nepal Time) if it's empty. */
  suggestExpiry(period: string) {
    if (this.planForm.expiresAt || !period) return;
    const d = new Date(nptToday() + 'T00:00:00Z');
    if (period === 'YEARLY') d.setUTCFullYear(d.getUTCFullYear() + 1); else d.setUTCMonth(d.getUTCMonth() + 1);
    this.planForm.expiresAt = d.toISOString().slice(0, 10);
  }

  creating = signal(false);
  createError = signal('');
  createdLink = signal<string | null>(null);
  createdEmailed = signal(false);
  createdTenantName = signal('');
  copied = signal(false);
  createForm = { tenantName: '', ownerName: '', ownerEmail: '', ownerPhone: '', plan: 'FREE' };

  // ---- module choice (Super Admin picks the exact modules per workspace) ----
  readonly planNames = ['FREE', 'STARTER', 'PROFESSIONAL', 'ENTERPRISE'];
  /** { modules: [{key,name,core}], presets: { FREE: [...], ... } } from GET /admin/plans */
  planInfo = signal<{ modules: { key: string; name: string; core: boolean }[]; presets: Record<string, string[]> } | null>(null);
  grantable = computed(() => (this.planInfo()?.modules ?? []).filter((m) => !m.core));
  createMods: Record<string, boolean> = {};
  wsMods: Record<string, boolean> = {};
  planMods: Record<string, boolean> = {};
  planApplyMods = true;
  savingMods = signal(false);
  savingPlan = signal(false);
  modsMsg = signal('');
  planMsg = signal('');

  /** { bolpatra: true, fleet: false, … } with a plan's default modules ticked. */
  presetMap(plan: string): Record<string, boolean> {
    const preset = this.planInfo()?.presets?.[plan] ?? [];
    return Object.fromEntries(this.grantable().map((m) => [m.key, preset.includes(m.key)]));
  }
  private ticked(map: Record<string, boolean>): string[] {
    return this.grantable().filter((m) => map[m.key]).map((m) => m.key);
  }

  planKeys(m: Record<string, number>): string[] { return Object.keys(m ?? {}); }

  constructor() {
    if (!this.isSuperAdmin()) return;
    this.refresh();
  }

  async refresh() {
    this.loadReader();
    this.loadDaily();
    try {
      const [tenants, stats, billing, plans] = await Promise.all([
        this.data.adminTenants(), this.data.adminStats(), this.data.adminBilling(), this.data.adminPlans(),
      ]);
      this.tenants.set(tenants);
      this.stats.set(stats);
      this.billing.set(billing);
      const first = !this.planInfo();
      this.planInfo.set(plans);
      if (first) this.createMods = this.presetMap(this.createForm.plan);
    } catch (e: any) {
      this.error.set('Could not load the admin panel: ' + (e?.error?.message ?? e?.message ?? 'unknown error'));
    }
  }

  /** Toggles the detail panel open/closed for a row in the table. */
  async openTenant(id: string) {
    if (this.selectedId() === id) { this.selectedId.set(null); this.selected.set(null); return; }
    this.selectedId.set(id);
    await this.loadTenant(id);
  }

  /** Re-fetches one workspace's detail without toggling it closed — used after an action on it. */
  private async loadTenant(id: string) {
    try {
      const d = await this.data.adminTenant(id);
      this.selected.set(d);
      const current = d.modules?.plan ?? 'FREE';
      this.planForm = { plan: current, status: 'ACTIVE', expiresAt: '', amountNPR: null, paymentMethod: '', paymentRef: '', billingPeriod: '', promoCode: '' };
      this.quote.set(null);
      const unlocked: string[] | null = d.modules?.unlockedModules ?? null; // null = no plan yet, everything open
      this.wsMods = Object.fromEntries(this.grantable().map((m) => [m.key, unlocked === null || unlocked.includes(m.key)]));
      this.planMods = this.presetMap(current);
      this.planApplyMods = true;
    } catch (e: any) {
      this.error.set('Could not open this workspace: ' + (e?.error?.message ?? e?.message ?? 'unknown error'));
    }
  }

  async createOrg() {
    this.createError.set('');
    const f = this.createForm;
    if (!f.tenantName.trim() || !f.ownerName.trim() || !f.ownerEmail.trim()) {
      this.createError.set('Organization name, owner name and owner email are all required.');
      return;
    }
    this.creating.set(true);
    try {
      const body: any = { tenantName: f.tenantName.trim(), ownerName: f.ownerName.trim(), ownerEmail: f.ownerEmail.trim(), plan: f.plan };
      if (f.ownerPhone.trim()) body.ownerPhone = f.ownerPhone.trim();
      if (this.grantable().length) body.modules = this.ticked(this.createMods);
      const res = await this.data.adminCreateTenant(body);
      this.createdLink.set(res.ownerActivationLink);
      this.createdEmailed.set(!!res.emailed);
      this.createdTenantName.set(res.tenant?.name ?? f.tenantName);
      this.createForm = { tenantName: '', ownerName: '', ownerEmail: '', ownerPhone: '', plan: 'FREE' };
      this.createMods = this.presetMap('FREE');
      await this.refresh();
    } catch (e: any) {
      this.createError.set('Could not create the organization: ' + (e?.error?.message ?? e?.message ?? 'unknown error'));
    }
    this.creating.set(false);
  }

  fullLink(path: string) { return `${location.origin}${path}`; }
  async copyLink(path: string) {
    try { await navigator.clipboard.writeText(this.fullLink(path)); this.copied.set(true); setTimeout(() => this.copied.set(false), 2500); } catch { /* clipboard blocked */ }
  }

  // Task 36: recoverable workspace delete
  liveTenants = computed(() => this.tenants().filter((t) => !t.deletedAt));
  deletedTenants = computed(() => this.tenants().filter((t) => !!t.deletedAt));
  wsMsg = signal('');
  async deleteTenant(tenant: any) {
    if (!confirm(`Delete workspace "${tenant.name}"?\n\nThis is recoverable: nothing is erased. The workspace is paused, its users can't sign in, and it moves to "Deleted workspaces" where Restore brings everything back.`)) return;
    try {
      const r = await this.data.adminDeleteTenant(tenant.id);
      this.wsMsg.set(`"${tenant.name}" moved to Deleted workspaces (${r?.usersSignedOut ?? 0} user(s) can't sign in until restored).`);
      this.selectedId.set(null);
      await this.refresh();
    } catch (e: any) { this.wsMsg.set('Could not delete: ' + (e?.error?.message ?? e?.message ?? 'unknown error')); }
  }
  async restoreTenant(tenant: any) {
    try {
      const r = await this.data.adminRestoreTenant(tenant.id);
      this.wsMsg.set(`"${tenant.name}" restored — ${r?.usersRestored ?? 0} user(s) can sign in again.`);
      await this.refresh();
    } catch (e: any) { this.wsMsg.set('Could not restore: ' + (e?.error?.message ?? e?.message ?? 'unknown error')); }
  }

  // Task 39: e-GP automatic reading card
  reader = signal<any>(null);
  readerBusy = signal(false);
  readerMsg = signal('');
  async loadReader() { try { const r = await this.data.egpReaderAdmin(); this.reader.set(r?.allowed ? r : null); } catch { this.reader.set(null); } }
  async readerRun(retry: boolean) {
    this.readerBusy.set(true);
    try {
      const r = await this.data.egpReaderAdminRun(retry);
      this.readerMsg.set(r?.started ? (retry ? `${r.reset} failed document(s) will be tried again — ` : '') + 'reading started in the background.' : 'Could not start.');
      setTimeout(() => this.loadReader(), 4000);
    } catch (e: any) { this.readerMsg.set('Could not start: ' + (e?.error?.message ?? e?.message ?? 'unknown error')); }
    this.readerBusy.set(false);
  }

  // Task 43b: modules and menus live for users
  access = inject(AccessService);
  liveQ = signal('');
  liveOnlyTesting = signal(false);
  liveBusy = signal(false);
  liveMsg = signal('');
  liveRows = computed(() => {
    this.access.info();
    const q = this.liveQ().toLowerCase().trim();
    return MENU.map((m) => ({ key: m.key, icon: m.icon, label: m.label, core: !!m.core, live: this.access.isLive('module:' + m.key),
      items: m.items.map((i) => ({ id: i.id, label: i.label, status: i.status, live: this.access.isLive(i.id) }))
        .filter((i) => (!q || (m.label + ' ' + i.label).toLowerCase().includes(q)) && (!this.liveOnlyTesting() || !i.live)) }))
      .filter((m) => m.items.length || ((!q || m.label.toLowerCase().includes(q)) && (!this.liveOnlyTesting() || !m.live)));
  });
  async setLive(id: string, on: boolean) {
    this.liveBusy.set(true);
    try { await this.access.setLive({ [id]: on }); this.liveMsg.set(on ? '✅ Live for users now.' : 'Now testing — only you see it.'); }
    catch (e: any) { this.liveMsg.set('Could not change it: ' + (e?.error?.message ?? e?.message ?? 'error')); }
    this.liveBusy.set(false);
  }
  // Task 43: daily 3:30 AM check card
  dailyCheck = signal<any>(null);
  dailyBusy = signal(false);
  dailyMsg = signal('');
  private static HEALTH_LABEL: Record<string, string> = { database: 'Database (Supabase)', storage: 'File storage (Cloudflare R2)', egp: 'e-GP (bolpatra.gov.np)', server: 'API server (Render)', web: 'Web app (cPanel)' };
  healthParts(l: any) { return Object.entries(l?.health ?? {}).map(([k, v]) => ({ k, v: v as any, label: AdminPage.HEALTH_LABEL[k] ?? k })); }
  async loadDaily() { try { const r = await this.data.dailyCheck(); this.dailyCheck.set(r?.allowed ? r : null); } catch { this.dailyCheck.set(null); } }
  async dailyRun() {
    this.dailyBusy.set(true);
    try {
      const r = await this.data.dailyCheckRun();
      this.dailyMsg.set(r?.started ? 'Started — it takes a few minutes (tender sync, up to 40 documents, health tests). Press Refresh later.' : r?.running ? 'Already running.' : 'Could not start.');
      setTimeout(() => this.loadDaily(), 8000);
    } catch (e: any) { this.dailyMsg.set('Could not start: ' + (e?.error?.message ?? e?.message ?? 'unknown error')); }
    this.dailyBusy.set(false);
  }

  async toggleActive(tenant: any) {
    await this.data.adminToggleActive(tenant.id, !tenant.isActive);
    await this.refresh();
    if (this.selectedId()) await this.loadTenant(this.selectedId()!);
  }

  // Task 26: "a company is leaving, give them all their data in one Excel file" — Super Admin only.
  exportBusy = signal(false);
  exportMsg = signal('');
  async exportTenant(tenant: any) {
    this.exportBusy.set(true);
    this.exportMsg.set('');
    try {
      const { exportTenantDump } = await import('../../core/sheets');
      const r = await this.data.adminExportTenantData(tenant.id);
      exportTenantDump(r.tenantName, r.data);
      this.exportMsg.set(`✅ Downloaded: ${r.tables} table(s), ${r.rows} row(s).`);
    } catch (e) {
      this.exportMsg.set(errorText(e));
    }
    this.exportBusy.set(false);
  }

  async savePlan(tenantId: string) {
    const body: any = { ...this.planForm };
    if (!body.expiresAt) delete body.expiresAt;
    if (body.amountNPR === null || body.amountNPR === '') delete body.amountNPR;
    if (!body.paymentMethod) delete body.paymentMethod;
    if (!body.paymentRef) delete body.paymentRef;
    if (!body.billingPeriod) delete body.billingPeriod;
    body.promoCode = (body.promoCode || '').trim().toUpperCase();
    if (!body.promoCode) delete body.promoCode;
    if (this.planApplyMods && this.grantable().length) body.modules = this.ticked(this.planMods);
    this.savingPlan.set(true); this.planMsg.set(''); this.error.set('');
    try {
      await this.data.adminSetPlan(tenantId, body);
      await this.refresh();
      await this.loadTenant(tenantId);
      this.planMsg.set(`✅ Plan ${body.plan} saved${body.modules ? ' with the ticked modules' : ''}.`);
    } catch (e: any) {
      this.error.set('Could not save the plan: ' + (e?.error?.message ?? e?.message ?? 'unknown error'));
    }
    this.savingPlan.set(false);
  }

  /** Price for the chosen plan + period (+ promo) from the pricing catalog; fills "Amount paid". */
  async calcPrice() {
    const f = this.planForm;
    if (!f.billingPeriod) return;
    try {
      const q = await this.data.adminQuote({ plan: f.plan, period: f.billingPeriod, code: (f.promoCode || '').trim() || undefined });
      this.quote.set(q);
      if (!q.promoError) f.amountNPR = q.finalNPR;
    } catch (e: any) {
      this.error.set('Could not calculate the price: ' + (e?.error?.message ?? e?.message ?? 'unknown error'));
    }
  }

  /** Super Admin's exact module choice for one workspace (overrides its plan's defaults). */
  async saveModules(tenantId: string) {
    this.savingMods.set(true); this.modsMsg.set(''); this.error.set('');
    try {
      await this.data.adminSetModules(tenantId, { modules: this.ticked(this.wsMods) });
      await this.loadTenant(tenantId);
      this.modsMsg.set("✅ Saved. The workspace's users see the change after they refresh the page (no sign-out needed).");
    } catch (e: any) {
      this.error.set('Could not save modules: ' + (e?.error?.message ?? e?.message ?? 'unknown error'));
    }
    this.savingMods.set(false);
  }

  async resetModules(tenantId: string) {
    this.savingMods.set(true); this.modsMsg.set(''); this.error.set('');
    try {
      await this.data.adminSetModules(tenantId, { usePlanDefault: true });
      await this.loadTenant(tenantId);
      this.modsMsg.set("✅ Back to the plan's default modules.");
    } catch (e: any) {
      this.error.set('Could not reset modules: ' + (e?.error?.message ?? e?.message ?? 'unknown error'));
    }
    this.savingMods.set(false);
  }
}
