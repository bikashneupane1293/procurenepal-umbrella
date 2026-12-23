import { Component, DestroyRef, computed, effect, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { DataService, errorText } from '../../core/data.service';
import { UI_STYLES } from '../../core/ui-styles';
import { AuthService } from '../../core/auth.service';
import { DateField } from '../../shared/date-field';
import { showBoth } from '../../core/nepali-date';
import { ImportPanel } from '../../shared/import-panel';
import { PdfFill, PdfApply } from '../../shared/pdf-fill';
import { EgpImport } from '../../shared/egp-import';
import { completionText, confidenceLabel, countdown, lakh, nptTime } from '../../core/tender-estimate';
import type { SheetRow } from '../../core/sheets';
import { firstValueFrom } from 'rxjs';
import { DISTRICTS, PROVINCES, tenderDistrict } from '../../core/nepal-places';

const loadSheets = () => import('../../core/sheets');

interface KaRow { name: string; unit: string; quantity: number | null; }

// Criteria the user may override (blank = PPMO default from the rule set)
const CRITERIA_FIELDS: { key: string; label: string; help: string; kind: 'num' | 'bool' | 'sel'; options?: string[] }[] = [
  { key: 'turnoverMultiplier', label: 'Turnover multiplier', help: 'Default 1.5 × annualised estimate', kind: 'num' },
  { key: 'turnoverDivisor', label: 'Turnover average divisor', help: 'Default: years available (max 3)', kind: 'sel', options: ['AVAILABLE_YEARS', 'FIXED'] },
  { key: 'lookbackYears', label: 'Look-back (years)', help: 'Default 10', kind: 'num' },
  { key: 'similarContractPercent', label: 'Similar contract % of estimate', help: 'Default 40', kind: 'num' },
  { key: 'bidCapacityMultiplier', label: 'Bid capacity multiplier (M)', help: 'Default 5 — check the ELI/FIN form', kind: 'num' },
  { key: 'bidCapacityPercent', label: 'Required bid capacity % of estimate', help: 'Default 100 (IFBs say 80–100)', kind: 'num' },
  { key: 'maxRunningContracts', label: 'Running contract limit', help: 'Default 5 (bidder must hold fewer)', kind: 'num' },
  { key: 'jvMinEachPercent', label: 'JV: each partner % of turnover', help: 'Default 25', kind: 'num' },
  { key: 'jvMinLeadPercent', label: 'JV: one partner % of turnover', help: 'Default 40', kind: 'num' },
  { key: 'jvSimilarRule', label: 'JV: similar contract rule', help: 'Default ONE_PARTNER', kind: 'sel', options: ['ONE_PARTNER', 'EACH_AND_ONE'] },
  { key: 'jvKeyActivityRule', label: 'JV: key activity rule', help: 'Default COMBINED', kind: 'sel', options: ['COMBINED', 'ONE_PARTNER'] },
  { key: 'countUnverified', label: 'Count unchecked certificates', help: 'Default Yes (they are flagged)', kind: 'bool' },
  { key: 'applyJvShareToSimilar', label: 'Apply JV share to similar contract', help: 'Default No', kind: 'bool' },
];

@Component({
  selector: 'app-tenders',
  standalone: true,
  imports: [FormsModule, DecimalPipe, RouterLink, DateField, ImportPanel, PdfFill, EgpImport],
  template: `
    <div class="bar">
      <div>
        <h1>Tenders</h1>
        <p class="sub">Tenders you are considering, with their qualification requirements</p>
      </div>
      <div class="tools">
        @if (tenders().length) { <button class="btn light" (click)="exportExcel()">⬇ Export Excel</button> }
        <button class="btn light" (click)="template()">📄 Excel Template</button>
        <button class="btn light" (click)="fileInput.click()">⬆ Import Excel</button>
        <button class="btn light" (click)="showEgp.set(!showEgp())">⬇ Import from e-GP</button>
        <input #fileInput type="file" accept=".xlsx,.xls" hidden (change)="onFile($event)" />
        @if (!showForm()) { <button class="btn gold" (click)="openNew()">+ Add Tender</button> }
      </div>
    </div>

    @if (impRows().length || impError()) {
      <app-import-panel [rows]="impRows()" [headers]="['IFB No.', 'Project', 'Deadline', 'Key activities']" [fileName]="impFile()"
        [error]="impError()" [busy]="importing()" (run)="runImport()" (closed)="impRows.set([]); impError.set('')" />
    }

    @if (showEgp()) { <app-egp-import (imported)="onEgpImported($event)" (closed)="showEgp.set(false)" /> }
    @if (egpDone(); as e) { <div class="msg ok">✅ {{ e.created ? 'Added' : 'Updated' }} {{ e.ifb }} from e-GP.@if (e.autoRead) { Reading the bidding document and posting its checklist now — } <a class="link" [routerLink]="['/tenders', e.id]" [queryParams]="e.autoRead ? { autoRead: 1 } : {}">Open the tender →</a></div> }

    @if (okMsg()) { <div class="msg ok">{{ okMsg() }}</div> }

    @if (showForm()) {
      <form class="panel" (ngSubmit)="save()">
        <h2>{{ editId() ? 'Edit Tender' : 'New Tender' }}</h2>
        @if (formError()) { <div class="msg error">{{ formError() }}</div> }
        <app-pdf-fill kind="tender" (filled)="fromPdf($event)" />
        @if (pdfMsg()) { <div class="msg ok">{{ pdfMsg() }}</div> }

        <h3>1. Tender details</h3>
        <div class="grid">
          <div><label>IFB / Bid No. <span class="req">*</span></label>
            <input name="ifb" [(ngModel)]="f.ifbNumber" placeholder="e.g. DOR/NCB/W/2083-84/07" /></div>
          <div><label>Project Title <span class="req">*</span></label>
            <input name="title" [(ngModel)]="f.projectTitle" placeholder="e.g. Upgrading of Cuidado Feeder Road" /></div>
          <div><label>Procuring Entity</label>
            <input name="pe" [(ngModel)]="f.procuringEntity" placeholder="e.g. Department of Roads" /></div>
          <div><label>Project Type</label>
            <select name="ptype" [(ngModel)]="f.projectType">
              <option value="">— Select —</option>
              @for (t of types; track t) { <option [value]="t">{{ t }}</option> }
            </select></div>
          <app-date-field label="Publication Date" [(value)]="f.publicationDate" />
          <app-date-field label="Bid Deadline" [required]="true" [(value)]="f.deadlineDate" />
          <div><label>Status</label>
            <select name="status" [(ngModel)]="f.status">
              @for (s of statuses; track s) { <option [value]="s">{{ s }}</option> }
            </select></div>
        </div>

        <h3>2. Cost estimate</h3>
        <div class="grid">
          <div><label>Cost Estimate (NPR)</label>
            <input type="number" min="0" name="v" [(ngModel)]="f.boqAmount" placeholder="e.g. 900000000" />
            <div class="help tax">Enter taxable amount only (excluding VAT and contingencies)</div></div>
          <div><label>Contract Period (months)</label>
            <input type="number" min="1" name="t" [(ngModel)]="f.contractPeriodMonths" placeholder="e.g. 24" />
            <div class="help">Used to annualise the estimate (minimum 12)</div></div>
          <div><label>Bid Security (NPR)</label>
            <input type="number" min="0" name="bsa" [(ngModel)]="f.bidSecurityAmount" placeholder="As stated in the IFB" />
            <div class="help">Copied to new bid records (Bid Information). Usually 2–3% of the estimate — use the IFB amount.</div></div>
          <div><label>Bid Validity (days)</label>
            <input type="number" min="1" max="365" name="bvd" [(ngModel)]="f.bidValidityDays" placeholder="e.g. 90" />
            <div class="help">Bid validity expiry = deadline + these days</div></div>
        </div>

        <h3>3. Qualification requirements (from the IFB / Section III)</h3>
        <div class="grid">
          <div><label>Average Annual Turnover required (NPR)</label>
            <input type="number" min="0" name="rt" [(ngModel)]="f.reqTurnover" [placeholder]="preview().turnover ? 'Calculated: ' + (preview().turnover | number: '1.0-0') : 'From the IFB'" />
            <div class="help tax">Enter taxable amount only (excluding VAT). Leave blank to calculate.</div></div>
          <div><label>Bid Capacity required (NPR)</label>
            <input type="number" min="0" name="rb" [(ngModel)]="f.reqBidCapacity" [placeholder]="preview().capacity ? 'Calculated: ' + (preview().capacity | number: '1.0-0') : 'From the IFB'" />
            <div class="help tax">Enter taxable amount only (excluding VAT). Leave blank to calculate.</div></div>
          <div><label>Similar Contract value (NPR)</label>
            <input type="number" min="0" name="rs" [(ngModel)]="f.reqSimilarValue" [placeholder]="preview().similar ? 'Calculated: ' + (preview().similar | number: '1.0-0') : 'From the IFB'" />
            <div class="help tax">Enter taxable amount only (excluding VAT). Leave blank to calculate.</div></div>
          <div><label>Number of similar contracts</label>
            <input type="number" min="1" max="10" name="rsc" [(ngModel)]="f.reqSimilarCount" placeholder="1" /></div>
          <div><label>Similar = these project types</label>
            <div class="checks">
              @for (t of types; track t) {
                <label class="inline"><input type="checkbox" [checked]="f.reqProjectTypes.includes(t)" (change)="toggleType(t)" /> {{ t }}</label>
              }
            </div>
            <div class="help">None ticked = same as the project type</div></div>
          <div><label>Similar contract description</label>
            <input name="sd" [(ngModel)]="f.similarDescription" placeholder="e.g. Road with asphalt concrete surface" /></div>
          <div><label class="inline"><input type="checkbox" name="cx" [(ngModel)]="f.isComplexWork" /> Complex works</label>
            <div class="help">Above Rs 10 crore, complex works use the interim JV rule: each partner needs a similar contract and one partner the full value.</div></div>
        </div>

        <h4>Key activities (minimum quantity in ONE fiscal year)</h4>
        <div class="table-wrap">
          <table class="acts">
            <thead><tr><th style="width:50%">Item Name</th><th style="width:20%">Unit</th><th class="num" style="width:22%">Quantity</th><th></th></tr></thead>
            <tbody>
              @for (row of kaRows; track $index; let i = $index) {
                <tr>
                  <td><input [name]="'kn' + i" [(ngModel)]="row.name" placeholder="e.g. Asphalt concrete" /></td>
                  <td><input [name]="'ku' + i" [(ngModel)]="row.unit" list="tUnits" placeholder="m³" /></td>
                  <td><input type="number" min="0" [name]="'kq' + i" [(ngModel)]="row.quantity" class="right" placeholder="0" /></td>
                  <td><button type="button" class="btn danger" (click)="removeKa(i)">🗑️</button></td>
                </tr>
              }
            </tbody>
          </table>
        </div>
        <datalist id="tUnits">@for (u of units; track u) { <option [value]="u"></option> }</datalist>
        <button type="button" class="btn light" (click)="kaRows.push(emptyKa())">+ Add Row</button>
        <div class="help">Names are matched with the Key Activities table of each certificate (e.g. "Asphalt concrete" matches "Asphalt Concrete (AC)"); units must match (m³ = cum = cu.m).</div>

        <h3>
          <a class="link" (click)="showAdvanced.set(!showAdvanced())">{{ showAdvanced() ? '▾' : '▸' }} 4. Advanced — rule set and overrides</a>
        </h3>
        @if (showAdvanced()) {
          <div class="msg info">Leave a field blank to use the PPMO default. The bid document always takes priority — change a value only when the IFB says something different.</div>
          <div class="grid">
            <div><label>Rule set</label>
              <select name="rs2" [(ngModel)]="f.ruleSetId">
                <option value="">Automatic (by publication date)</option>
                <option value="PPMO-LEGACY">PPMO (before 2083 changes)</option>
                <option value="PPMO-2083-INTERIM">PPMO interim JV notice 2083/01/30</option>
                <option value="PPMO-2083-ACT">Second Amendment Act 2083</option>
              </select></div>
            <div><label>Award method</label>
              <select name="am" [(ngModel)]="f.awardMethod">
                <option value="">Default of the rule set</option>
                <option value="AVERAGE">Closest to average (PPA 2083)</option>
                <option value="LOWEST">Lowest evaluated (World Bank / ADB)</option>
              </select></div>
            @for (c of criteriaFields; track c.key) {
              <div><label>{{ c.label }}</label>
                @if (c.kind === 'num') {
                  <input type="number" min="0" [name]="'cr_' + c.key" [(ngModel)]="crit[c.key]" placeholder="default" />
                } @else if (c.kind === 'bool') {
                  <select [name]="'cr_' + c.key" [(ngModel)]="crit[c.key]">
                    <option value="">default</option><option value="true">Yes</option><option value="false">No</option>
                  </select>
                } @else {
                  <select [name]="'cr_' + c.key" [(ngModel)]="crit[c.key]">
                    <option value="">default</option>
                    @for (o of c.options; track o) { <option [value]="o">{{ o }}</option> }
                  </select>
                }
                <div class="help">{{ c.help }}</div>
              </div>
            }
          </div>
        }

        <h3>5. Notes</h3>
        <textarea name="notes" [(ngModel)]="f.notes" rows="2" placeholder="Anything to remember about this tender"></textarea>

        <div class="actions">
          <button class="btn" type="submit" [disabled]="saving()">{{ saving() ? 'Saving…' : (editId() ? 'Save Changes' : 'Save Tender') }}</button>
          <button class="btn light" type="button" (click)="closeForm()">Cancel</button>
        </div>
      </form>
    }

    @if (confirmDel(); as t) {
      <div class="panel danger-panel">
        <h2>Delete tender "{{ t.ifbNumber }}"?</h2>
        <p>The tender and all its saved qualification results will be deleted. This cannot be undone.</p>
        <div class="actions">
          <button class="btn del" (click)="remove(t)">Delete permanently</button>
          <button class="btn light" (click)="confirmDel.set(null)">Cancel</button>
        </div>
      </div>
    }

    @if (loading() && !tenders().length) {
      <div class="msg info">Loading tenders… (the first load can take up to a minute while the server wakes up)</div>
    } @else if (loadError() && !tenders().length) {
      <div class="msg error">{{ loadError() }} <a class="link" (click)="load()">Try again</a></div>
    } @else {
      <!-- Task 35: the saved copy shows at once; a small line says when it is being refreshed. -->
      <div class="sync-line">
        @if (syncing()) { <span class="spin">↻</span> Updating from the server… }
        @else if (loadError()) { <span class="warn">⚠ Showing the copy saved {{ savedAgo() }} — the server didn't answer ({{ loadError() }}). Retrying automatically.</span> <a class="link" (click)="load()">Retry now</a> }
        @else if (lastSync()) { ✓ Up to date · {{ savedAgo() }} · refreshes automatically <a class="link" (click)="load()">Refresh</a> }
      </div>
      <!-- Nov 27 redesign: "To Participate" (your own working pipeline) and "eGP Tenders" (the
           auto-synced government feed) as the two main sections, with Participated Tenders split
           out below once you've committed to one, and anything else (submitted/won/lost/etc.)
           tucked away so nothing from before this redesign goes missing. -->
      <!-- Task 34 (Dec 16): summary strip — next deadline, the pipeline's total value (confirmed
           cost estimates counted, ESTIMATED / ASSUMED amounts shown separately and never mixed in),
           and one-click counts over the e-GP feed that jump straight to a filtered list. -->
      <div class="summary-strip">
        <div class="sum-card">
          <div class="label">Next deadline</div>
          @if (nextDeadline(); as n) {
            <div class="big">{{ cd(n.deadlineDate).main }} <small>{{ cd(n.deadlineDate).sub }}</small></div>
            <div class="line"><strong>{{ n.procuringEntity || n.ifbNumber }}</strong></div>
            <div class="help">{{ n.ifbNumber }} · {{ both(n.deadlineDate) }} · {{ npt(n.deadlineDate) }}</div>
          } @else {
            <div class="big muted">—</div>
            <div class="help">No upcoming deadline in To Participate.</div>
          }
        </div>
        <div class="sum-card wide">
          <div class="label">Total Estimated Amount (Excluding VAT)</div>
          @if (estimateSummary().countedTotal > 0) {
            <div class="big">NRs {{ lakhFmt(estimateSummary().countedTotal) }}</div>
          } @else {
            <div class="big muted">No verified amounts</div>
          }
          <div class="help">{{ estimateSummary().countedCount }} of {{ estimateSummary().total }} active tenders counted (confirmed cost estimate)@if (estimateSummary().notVerifiedCount) { · {{ estimateSummary().notVerifiedCount }} not verified (not counted)}</div>
          @if (estimateSummary().assumedCount) {
            <div class="assumed">ESTIMATED / ASSUMED from tender requirements, not counted: <strong>NRs {{ lakhFmt(estimateSummary().assumedTotal) }}</strong> from {{ estimateSummary().assumedCount }} {{ estimateSummary().assumedCount === 1 ? 'tender' : 'tenders' }}</div>
          }
        </div>
        <div class="sum-card wide">
          <div class="label">e-GP feed</div>
          <div class="chips">
            <button class="chip" (click)="quickEgp('open')">Open now <b>{{ egpStats().open }}</b></button>
            <button class="chip warn" (click)="quickEgp('soon')">Closing in 7 days <b>{{ egpStats().soon }}</b></button>
            <button class="chip" (click)="quickEgp('fresh')">New in 24 h <b>{{ egpStats().fresh }}</b></button>
            <button class="chip" (click)="quickEgp('estimated')">With estimate <b>{{ egpStats().estimated }}</b></button>
            <span class="chip static" title="Bidding documents of open e-GP tenders already read automatically">📄 Documents read <b>{{ egpStats().read }}</b> / {{ egpStats().open }}</span>
          </div>
          <div class="chips">
            @for (c of egpStats().byCategory; track c.name) {
              <button class="chip light" (click)="quickCategory(c.name)">{{ c.name }} <b>{{ c.count }}</b></button>
            }
          </div>
        </div>
      </div>

      <div class="panel">
        <div class="bar tight"><h2>📝 To Participate ({{ toParticipate().length }})</h2></div>
        <p class="help">Tenders you're actively preparing a bid for — added by hand, or picked up from the eGP Tenders feed below.</p>
        <div class="table-wrap">
          <table>
            <thead><tr><th class="sortable" (click)="sortToggle('tp','ifb')">IFB No. <span class="sarr">{{ sortArrow('tp','ifb') }}</span></th><th class="sortable" (click)="sortToggle('tp','project')">Project <span class="sarr">{{ sortArrow('tp','project') }}</span></th><th class="sortable" (click)="sortToggle('tp','deadline')">Deadline <span class="sarr">{{ sortArrow('tp','deadline') }}</span></th><th class="sortable num" (click)="sortToggle('tp','estimate')">Estimate (NPR) <span class="sarr">{{ sortArrow('tp','estimate') }}</span></th><th></th></tr></thead>
            <tbody>
              @for (t of toParticipate(); track t.id) {
                <tr>
                  <td><strong>{{ t.ifbNumber }}</strong>@if (t.source === 'egp') { <span class="tag">eGP</span> }</td>
                  <td>{{ t.projectTitle }}<div class="help">{{ t.procuringEntity || '' }} @if (t.projectType) { · {{ t.projectType }} }@if (t.reqToCheck) { <span class="tag red">{{ t.reqToCheck }} to check</span> }</div></td>
                  <td>{{ both(t.deadlineDate) }}<div class="help" [class.urgent]="cd(t.deadlineDate).urgent">{{ cd(t.deadlineDate).closed ? 'Closed' : cd(t.deadlineDate).main + ' left' }}</div></td>
                  <td class="num">
                    @if (t.boqAmount != null) {
                      {{ num(t.boqAmount) | number: '1.0-0' }}
                    } @else if (t.estimate; as e) {
                      <span [title]="e.note">{{ num(e.amountExclVatNPR) | number: '1.0-0' }}</span>
                      <div><span class="tag estimated" [class.high]="e.confidence === 'high'" [class.low]="e.confidence === 'low'" [title]="e.note">ESTIMATED · {{ confLabel(e.confidence) }}</span></div>
                    } @else { <span class="help" title="Open the tender and read its bidding document to get an estimate">—</span> }
                  </td>
                  <td class="row-actions">
                    <a class="btn small" [routerLink]="['/tenders', t.id]">Check qualification →</a>
                    <button class="btn gold small" (click)="markParticipated(t)" title="Move to Participated Tenders once you've actually submitted">✅ Participated</button>
                    <button class="btn light small" (click)="openEdit(t)">Edit</button>
                    @if (canDelete) { <button class="btn danger" (click)="confirmDel.set(t)">Delete</button> }
                  </td>
                </tr>
              } @empty {
                <tr><td colspan="5" class="empty">Nothing here yet. Click <strong>+ Add Tender</strong>, or pick one up from eGP Tenders below.</td></tr>
              }
            </tbody>
          </table>
        </div>
      </div>

      <!-- Task 34 (Dec 16): eGP Tenders, hybrid of bolpatra.gov.np's "Published projects" search
           (same filter set: search, category, contract type, envelope, district, status, method,
           sort) and a card view with the ESTIMATED / ASSUMED amount, confidence, completion period
           and a countdown. Filters run on the already-synced feed — no extra calls to e-GP. -->
      <div class="panel" id="egp-panel">
        <div class="bar tight">
          <h2>⬇ eGP Tenders <span class="count">{{ egpFiltered().length }} of {{ egpFeed().length }}</span></h2>
          <div class="tools">
            <div class="seg">
              <button [class.on]="egpView() === 'cards'" (click)="egpView.set('cards')">Cards</button>
              <button [class.on]="egpView() === 'table'" (click)="egpView.set('table')">Table</button>
            </div>
            <button class="btn light" (click)="showEgp.set(!showEgp())">➕ Import one directly</button>
          </div>
        </div>
        <p class="help">Synced automatically from the government e-GP site, morning and every 6 hours — no need to click Import. Pick one up into "To Participate" when you decide to bid. An estimate appears once a tender's bidding document has been read.</p>

        <div class="filter-box">
          <label class="full">Search by project name, IFB No. or public entity
            <input [ngModel]="egpFilter().q" (ngModelChange)="setEgpFilter('q', $event)" placeholder="Project name, IFB No. or public entity" />
          </label>
          <div class="fgrid">
            <label>Procurement category
              <select [ngModel]="egpFilter().category" (ngModelChange)="setEgpFilter('category', $event)">
                <option value="">All</option>
                @for (o of egpFilterOptions().categories; track o) { <option [value]="o">{{ o }}</option> }
              </select>
            </label>
            <label>Contract type
              <select [ngModel]="egpFilter().contractType" (ngModelChange)="setEgpFilter('contractType', $event)">
                <option value="">All</option>
                @for (o of egpFilterOptions().contractTypes; track o) { <option [value]="o">{{ o }}</option> }
              </select>
            </label>
            <label>Envelope procedure
              <select [ngModel]="egpFilter().envelope" (ngModelChange)="setEgpFilter('envelope', $event)">
                <option value="">All</option>
                <option value="Single">Single envelope</option>
                <option value="Double">Double envelope</option>
              </select>
            </label>
            <label>District
              <select [ngModel]="egpFilter().district" (ngModelChange)="setEgpFilter('district', $event)">
                <option value="">All</option>
                @for (o of egpFilterOptions().districts; track o.key) { <option [value]="o.key">{{ o.name }} ({{ o.count }})</option> }
              </select>
            </label>
            <label>Status
              <select [ngModel]="egpFilter().status" (ngModelChange)="setEgpFilter('status', $event)">
                <option value="open">Open projects</option>
                <option value="soon">Closing within 7 days</option>
                <option value="closed">Closed / expired</option>
                <option value="all">All</option>
              </select>
            </label>
            <label>Procurement method
              <select [ngModel]="egpFilter().method" (ngModelChange)="setEgpFilter('method', $event)">
                <option value="">All</option>
                @for (o of egpFilterOptions().methods; track o) { <option [value]="o">{{ o }}</option> }
              </select>
            </label>
          </div>
          <div class="frow">
            <label class="inline"><input type="checkbox" [ngModel]="egpFilter().estimatedOnly" (ngModelChange)="setEgpFilter('estimatedOnly', $event)" /> Only tenders with an estimate</label>
            <label class="inline"><input type="checkbox" [ngModel]="egpFilter().fresh" (ngModelChange)="setEgpFilter('fresh', $event)" /> Published in the last 24 h</label>
            <span class="spacer"></span>
            <label class="sortby">Sort by
              <select [ngModel]="egpSort()" (ngModelChange)="egpSort.set($event)">
                <option value="deadline-asc">Deadline: earliest first</option>
                <option value="deadline-desc">Deadline: latest first</option>
                <option value="published-desc">Newest published</option>
                <option value="estimate-desc">Estimate: highest first</option>
                <option value="estimate-asc">Estimate: lowest first</option>
              </select>
            </label>
            @if (egpFilterActive()) { <button class="btn light small" (click)="clearEgpFilter()">Clear filters</button> }
          </div>
        </div>

        @if (egpView() === 'cards') {
          <div class="tcards">
            @for (t of egpPage(); track t.id) {
              <div class="tcard" [class.closed]="cd(t.deadlineDate).closed">
                <div class="tmain">
                  <div class="ent">{{ t.procuringEntity || '—' }}</div>
                  <div class="ref">{{ t.ifbNumber }} · {{ both(t.deadlineDate) }} · {{ npt(t.deadlineDate) }}</div>
                  <div class="ttl">{{ t.projectTitle }}</div>
                  <div class="est">
                    @if (t.boqAmount != null) {
                      Cost estimate: <strong>NRs {{ lakhFmt(t.boqAmount) }}</strong> <span class="tag green">CONFIRMED</span>
                    } @else if (t.estimate; as e) {
                      Est. (excl. VAT): <strong class="amt">NRs {{ lakhFmt(e.amountExclVatNPR) }}</strong>
                      · @if (e.signals?.[0]?.source === 'STATED') { <span class="tag green" title="Stated in the invitation for bids">STATED IN NOTICE</span> } @else { <span class="assumed-tag">ESTIMATED / ASSUMED</span> }
                      · <span class="conf" [class.high]="e.confidence === 'high'" [class.low]="e.confidence === 'low'" [title]="e.note">{{ confLabel(e.confidence) }}</span>
                    } @else {
                      <span class="help">Estimate: bidding document not read yet — it is read automatically (tracked tenders first)</span>
                    }
                    @if (completion(t); as c) { · Completion: {{ c }} }
                  </div>
                  <div class="chips">
                    @if (t.procurementCategory) { <span class="tag">{{ t.procurementCategory }}</span> }
                    @if (t.contractType && t.contractType.toLowerCase() !== (t.procurementCategory || '').toLowerCase()) { <span class="tag">{{ t.contractType }}</span> }
                    @if (t.envelopeProcedure) { <span class="tag">{{ envelopeLabel(t.envelopeProcedure) }} envelope</span> }
                    @if (t.procurementMethod) { <span class="tag">{{ t.procurementMethod }}</span> }
                    @if (t.projectLocation) { <span class="tag">📍 {{ t.projectLocation }}</span> }
                    @if (t.reqToCheck) { <span class="tag red">{{ t.reqToCheck }} to check</span> }
                  </div>
                </div>
                <div class="tside">
                  <div class="countdown" [class.urgent]="cd(t.deadlineDate).urgent">{{ cd(t.deadlineDate).main }}</div>
                  <div class="help">{{ cd(t.deadlineDate).sub }}</div>
                  <div class="acts">
                    <a class="btn small" [routerLink]="['/tenders', t.id]">View →</a>
                    <button class="btn gold small" (click)="trackTender(t)">+ Track</button>
                    @if (canDelete) { <button class="btn danger small" (click)="confirmDel.set(t)">Delete</button> }
                  </div>
                </div>
              </div>
            } @empty {
              <div class="empty">{{ egpFeed().length ? 'No e-GP tenders match these filters.' : 'Nothing on e-GP yet — the next sync runs at 00:00 / 06:00 / 12:00 / 18:00 Nepal Time.' }}</div>
            }
          </div>
        } @else {
          <div class="table-wrap">
            <table>
              <thead><tr><th class="sortable" (click)="sortToggle('egp','ifb')">IFB No. <span class="sarr">{{ sortArrow('egp','ifb') }}</span></th><th class="sortable" (click)="sortToggle('egp','project')">Project <span class="sarr">{{ sortArrow('egp','project') }}</span></th><th class="sortable" (click)="sortToggle('egp','envelope')">Envelope <span class="sarr">{{ sortArrow('egp','envelope') }}</span></th><th class="sortable" (click)="sortToggle('egp','deadline')">Deadline <span class="sarr">{{ sortArrow('egp','deadline') }}</span></th><th class="sortable num" (click)="sortToggle('egp','estimate')">Est. (excl. VAT) <span class="sarr">{{ sortArrow('egp','estimate') }}</span></th><th></th></tr></thead>
              <tbody>
                @for (t of egpPage(); track t.id) {
                  <tr>
                    <td><strong>{{ t.ifbNumber }}</strong></td>
                    <td>{{ t.projectTitle }}<div class="help">{{ t.procuringEntity || '' }} @if (t.procurementCategory) { · {{ t.procurementCategory }} }@if (t.projectLocation) { · {{ t.projectLocation }} }</div></td>
                    <td>{{ envelopeLabel(t.envelopeProcedure) }}</td>
                    <td>{{ both(t.deadlineDate) }}<div class="help" [class.urgent]="cd(t.deadlineDate).urgent">{{ cd(t.deadlineDate).closed ? 'Closed' : cd(t.deadlineDate).main + ' left' }}</div></td>
                    <td class="num">
                      @if (t.boqAmount != null) {
                        {{ num(t.boqAmount) | number: '1.0-0' }}
                      } @else if (t.estimate; as e) {
                        <span [title]="e.note">{{ num(e.amountExclVatNPR) | number: '1.0-0' }}</span>
                        <div><span class="tag estimated" [class.high]="e.confidence === 'high'" [class.low]="e.confidence === 'low'">ESTIMATED · {{ confLabel(e.confidence) }}</span></div>
                      } @else { <span class="help">not yet read</span> }
                    </td>
                    <td class="row-actions">
                      <a class="btn small" [routerLink]="['/tenders', t.id]">View →</a>
                      <button class="btn gold small" (click)="trackTender(t)">+ Track to participate</button>
                      @if (canDelete) { <button class="btn danger" (click)="confirmDel.set(t)">Delete</button> }
                    </td>
                  </tr>
                } @empty {
                  <tr><td colspan="6" class="empty">{{ egpFeed().length ? 'No e-GP tenders match these filters.' : 'Nothing on e-GP yet — the next sync runs at 00:00 / 06:00 / 12:00 / 18:00 Nepal Time.' }}</td></tr>
                }
              </tbody>
            </table>
          </div>
        }
        @if (egpFiltered().length > egpLimit()) {
          <div class="more"><button class="btn light" (click)="egpLimit.set(egpLimit() + 50)">Show 50 more ({{ egpFiltered().length - egpLimit() }} left)</button></div>
        }
      </div>

      <div class="panel">
        <div class="bar tight"><h2>✅ Participated Tenders ({{ participated().length }})</h2></div>
        <p class="help">Submitted and waiting on the award decision.</p>
        <div class="table-wrap">
          <table>
            <thead><tr><th class="sortable" (click)="sortToggle('part','ifb')">IFB No. <span class="sarr">{{ sortArrow('part','ifb') }}</span></th><th class="sortable" (click)="sortToggle('part','project')">Project <span class="sarr">{{ sortArrow('part','project') }}</span></th><th class="sortable" (click)="sortToggle('part','deadline')">Deadline <span class="sarr">{{ sortArrow('part','deadline') }}</span></th><th></th></tr></thead>
            <tbody>
              @for (t of participated(); track t.id) {
                <tr>
                  <td><strong>{{ t.ifbNumber }}</strong></td>
                  <td>{{ t.projectTitle }}<div class="help">{{ t.procuringEntity || '' }}</div></td>
                  <td>{{ both(t.deadlineDate) }}</td>
                  <td class="row-actions">
                    <a class="btn small" [routerLink]="['/tenders', t.id]">Open →</a>
                    <button class="btn light small" (click)="openEdit(t)">Set result (won / lost)</button>
                  </td>
                </tr>
              } @empty { <tr><td colspan="4" class="empty">None yet.</td></tr> }
            </tbody>
          </table>
        </div>
      </div>

      @if (otherTenders().length) {
        <div class="panel">
          <button class="linkish" (click)="showOther.set(!showOther())">{{ showOther() ? 'Hide' : 'Show' }} other tenders ({{ otherTenders().length }}) — submitted / won / lost / cancelled / archived</button>
          @if (showOther()) {
            <div class="table-wrap" style="margin-top:10px">
              <table>
                <thead><tr><th class="sortable" (click)="sortToggle('other','ifb')">IFB No. <span class="sarr">{{ sortArrow('other','ifb') }}</span></th><th class="sortable" (click)="sortToggle('other','project')">Project <span class="sarr">{{ sortArrow('other','project') }}</span></th><th class="sortable" (click)="sortToggle('other','deadline')">Deadline <span class="sarr">{{ sortArrow('other','deadline') }}</span></th><th class="sortable num" (click)="sortToggle('other','estimate')">Estimate (NPR) <span class="sarr">{{ sortArrow('other','estimate') }}</span></th><th class="sortable" (click)="sortToggle('other','status')">Status <span class="sarr">{{ sortArrow('other','status') }}</span></th><th></th></tr></thead>
                <tbody>
                  @for (t of otherTenders(); track t.id) {
                    <tr>
                      <td><strong>{{ t.ifbNumber }}</strong></td>
                      <td>{{ t.projectTitle }}<div class="help">{{ t.procuringEntity || '' }}</div></td>
                      <td>{{ both(t.deadlineDate) }}</td>
                      <td class="num">{{ t.boqAmount != null ? (num(t.boqAmount) | number: '1.0-0') : '—' }}</td>
                      <td><span class="tag" [class.green]="t.status === 'won'">{{ t.status }}</span></td>
                      <td class="row-actions">
                        <a class="btn small" [routerLink]="['/tenders', t.id]">Open →</a>
                        <button class="btn light small" (click)="openEdit(t)">Edit</button>
                        @if (canDelete) { <button class="btn danger" (click)="confirmDel.set(t)">Delete</button> }
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          }
        </div>
      }
    }
  `,
  styles: [UI_STYLES, `
    /* Task 35 — sync line */
    .sync-line { font-size: 12px; color: #6b7280; margin: -6px 0 12px; min-height: 16px; }
    .sync-line .spin { display: inline-block; animation: pnspin 1s linear infinite; }
    .sync-line .warn { color: #9a6400; }
    @keyframes pnspin { to { transform: rotate(360deg); } }
    .chip.static { cursor: default; background: #f3f6f9; }
    /* Task 34 (Dec 16) — summary strip, hybrid eGP section */
    .summary-strip { display: grid; grid-template-columns: minmax(200px, 1fr) minmax(260px, 1.4fr) minmax(260px, 1.4fr); gap: 14px; margin-bottom: 20px; }
    .sum-card { background: #fff; border: 1px solid #e1e3e6; border-radius: 12px; padding: 14px 16px; }
    .sum-card .label { font-size: 12px; color: #555; text-transform: uppercase; letter-spacing: .03em; font-weight: 600; margin-bottom: 4px; }
    .sum-card .big { font-size: 26px; font-weight: 700; color: #0a1f3d; line-height: 1.2; }
    .sum-card .big small { font-size: 13px; font-weight: 500; color: #6b7280; }
    .sum-card .big.muted { color: #9ca3af; font-size: 18px; font-weight: 600; }
    .sum-card .line { margin-top: 4px; }
    .sum-card .assumed { margin-top: 6px; font-size: 13px; color: #9a6400; }
    .chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
    .chip { border: 1px solid #cdd8e6; background: #eef4fb; color: #0a1f3d; border-radius: 16px; padding: 4px 10px; font-size: 12px; cursor: pointer; }
    .chip b { margin-left: 4px; }
    .chip.warn { background: #fff4e0; border-color: #f0d9a6; color: #8a5a00; }
    .chip.light { background: #fff; }
    .chip:hover { border-color: #1e5bb8; }
    .tag.estimated { background: #fff4e0; color: #9a6400; border: 1px solid #f0d9a6; font-size: 10px; padding: 1px 6px; border-radius: 3px; white-space: nowrap; }
    .tag.estimated.high { background: #e8f4ea; color: #1c7a34; border-color: #bfe3c6; }
    .tag.estimated.low { background: #f3f4f6; color: #6b7280; border-color: #e5e7eb; }
    .tag.red { background: #fee2e2; color: #b91c1c; margin-left: 4px; }
    .help.urgent { color: #b91c1c; font-weight: 600; }
    .count { font-size: 13px; font-weight: 500; color: #6b7280; margin-left: 6px; }
    .seg { display: inline-flex; border: 1px solid #d7dbe0; border-radius: 8px; overflow: hidden; }
    .seg button { border: 0; background: #fff; padding: 6px 12px; font-size: 13px; cursor: pointer; }
    .seg button.on { background: #0a1f3d; color: #fff; }
    .filter-box { border: 1px solid #e1e3e6; border-radius: 10px; padding: 14px; margin: 10px 0 14px; background: #fafbfc; }
    .filter-box label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; font-weight: 600; color: #1f2937; }
    .filter-box label.full { margin-bottom: 10px; }
    .filter-box label.inline { flex-direction: row; align-items: center; font-weight: 500; }
    .filter-box select, .filter-box input:not([type=checkbox]) { font-size: 14px; padding: 8px 10px; border: 1px solid #d1d5db; border-radius: 8px; background: #fff; font-weight: 400; }
    .fgrid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px 14px; }
    .frow { display: flex; flex-wrap: wrap; gap: 14px; align-items: center; margin-top: 12px; padding-top: 10px; border-top: 1px solid #eef0f2; }
    .frow .spacer { flex: 1; }
    .frow .sortby { flex-direction: row; align-items: center; gap: 8px; white-space: nowrap; }
    td:first-child { min-width: 170px; max-width: 240px; }
    td:first-child strong { overflow-wrap: anywhere; }
    td:nth-child(2) { min-width: 220px; }
    .tcards { display: flex; flex-direction: column; gap: 10px; }
    .tcard { display: flex; gap: 16px; border: 1px solid #e1e3e6; border-radius: 10px; padding: 12px 14px; background: #fff; }
    .tcard:hover { border-color: #b9c8dc; }
    .tcard.closed { opacity: .65; }
    .tmain { flex: 1; min-width: 0; }
    .tmain .ent { font-weight: 700; color: #0a1f3d; }
    .tmain .ref { font-size: 12px; color: #6b7280; margin-top: 2px; word-break: break-word; }
    .tmain .ttl { margin-top: 4px; }
    .tmain .est { margin-top: 6px; font-size: 13px; }
    .tmain .est .amt { color: #b45309; }
    .assumed-tag { color: #b45309; font-weight: 700; font-size: 12px; }
    .conf { font-weight: 700; font-size: 12px; color: #b45309; }
    .conf.high { color: #1c7a34; }
    .conf.low { color: #6b7280; }
    .tside { text-align: right; min-width: 150px; display: flex; flex-direction: column; align-items: flex-end; }
    .countdown { font-size: 22px; font-weight: 700; color: #0a1f3d; }
    .countdown.urgent { color: #b91c1c; }
    .tside .acts { margin-top: auto; padding-top: 8px; display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
    .tside .acts .btn { text-decoration: none; }
    .more { text-align: center; margin-top: 12px; }
    @media (max-width: 900px) { .summary-strip { grid-template-columns: 1fr; } .fgrid { grid-template-columns: 1fr 1fr; } }
    @media (max-width: 600px) { .fgrid { grid-template-columns: 1fr; } .tcard { flex-direction: column; } .tside { text-align: left; align-items: flex-start; } }
    th.sortable { cursor: pointer; user-select: none; white-space: nowrap; }
    th.sortable:hover { color: #1e5bb8; }
    th.sortable .sarr { font-size: 11px; opacity: .55; margin-left: 2px; }
    .bar.tight { margin-bottom: 4px; }
    .bar.tight h2 { margin: 0; font-size: 16px; }
    .linkish { background: none; border: 0; color: #1e5bb8; cursor: pointer; font-size: 13px; padding: 0; text-decoration: underline; }
    h3 { font-size: 14px; color: #b8860b; text-transform: uppercase; letter-spacing: .04em; margin: 22px 0 10px; padding-top: 14px; border-top: 1px solid #eef0f2; }
    form h3:first-of-type { border-top: 0; padding-top: 0; margin-top: 4px; }
    h4 { font-size: 13px; color: #1e3a5f; margin: 18px 0 8px; }
    .help.tax { color: #b8860b; }
    .checks { display: flex; flex-wrap: wrap; gap: 10px; }
    label.inline { display: inline-flex; gap: 6px; align-items: center; font-weight: 500; }
    label.inline input { width: auto; }
    table.acts td { padding: 6px; border-bottom: 0; }
    input.right { text-align: right; }
    textarea { width: 100%; box-sizing: border-box; padding: 10px 12px; border: 1px solid #d1d5db; border-radius: 8px; font: inherit; }
    .row-actions { white-space: normal; min-width: 250px; text-align: right; }
    .row-actions .btn { margin: 3px 0 3px 6px; text-decoration: none; display: inline-block; white-space: nowrap; }
    .btn.small { padding: 6px 12px; }
    .tools { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
    .danger-panel { border: 2px solid #fecaca; background: #fffafa; }
    .danger-panel h2 { color: #b91c1c; }
    .btn.del { background: #dc2626; }
  `],
})
export class TendersPage {
  private data = inject(DataService);
  private auth = inject(AuthService);
  private route = inject(ActivatedRoute);
  private router = inject(Router);

  canDelete = ['OWNER', 'SUPER_ADMIN', 'DIRECTOR'].includes(this.auth.getUser()?.role);
  types = ['ROAD', 'BUILDING', 'IRRIGATION', 'BRIDGE'];
  statuses = ['active', 'submitted', 'won', 'lost', 'cancelled', 'archived'];
  units = ['m³', 'm²', 'm', 'km', 'MT', 'kg', 'Nos', 'RM', 'L'];
  criteriaFields = CRITERIA_FIELDS;

  tenders = signal<any[]>([]);
  // Nov 27 redesign: three working sections carved out of the one tenders list, plus a catch-all
  // for anything already in a closed/other state so nothing silently disappears from view.
  showOther = signal(false);
  // Quick-access column sorting (per table) — click a header to sort by it, click again to flip
  // direction, a third click clears it back to the natural (newest-first) order.
  private sortState = signal<Record<string, { key: string; dir: 1 | -1 } | null>>({});
  private sortGetters: Record<string, Record<string, (t: any) => any>> = {
    tp: { ifb: (t) => t.ifbNumber, project: (t) => t.projectTitle, deadline: (t) => t.deadlineDate, estimate: (t) => this.estAmount(t) ?? -Infinity },
    egp: { ifb: (t) => t.ifbNumber, project: (t) => t.projectTitle, envelope: (t) => this.envelopeLabel(t.envelopeProcedure), deadline: (t) => t.deadlineDate, estimate: (t) => this.estAmount(t) ?? -Infinity },
    part: { ifb: (t) => t.ifbNumber, project: (t) => t.projectTitle, deadline: (t) => t.deadlineDate },
    other: { ifb: (t) => t.ifbNumber, project: (t) => t.projectTitle, deadline: (t) => t.deadlineDate, estimate: (t) => t.boqAmount ?? -Infinity, status: (t) => t.status },
  };
  sortToggle(table: string, key: string) {
    const cur = this.sortState()[table];
    const next: { key: string; dir: 1 | -1 } | null =
      !cur || cur.key !== key ? { key, dir: 1 } : cur.dir === 1 ? { key, dir: -1 } : null;
    this.sortState.set({ ...this.sortState(), [table]: next });
  }
  sortArrow(table: string, key: string): string {
    const cur = this.sortState()[table];
    if (!cur || cur.key !== key) return '↕';
    return cur.dir === 1 ? '↑' : '↓';
  }
  private sorted(table: string, rows: any[]): any[] {
    const st = this.sortState()[table];
    if (!st) return rows;
    const get = this.sortGetters[table][st.key];
    return [...rows].sort((a, b) => {
      const av = get(a), bv = get(b);
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      const cmp = typeof av === 'number' && typeof bv === 'number' ? av - bv : String(av).localeCompare(String(bv));
      return cmp * st.dir;
    });
  }
  toParticipate = computed(() => this.sorted('tp', this.tenders().filter((t) => t.tracking && t.status === 'active')));
  egpFeed = computed(() => this.sorted('egp', this.tenders().filter((t) => t.source === 'egp' && !t.tracking)));
  participated = computed(() => this.sorted('part', this.tenders().filter((t) => t.status === 'participated')));
  otherTenders = computed(() => {
    const shown = new Set([...this.tenders().filter((t) => t.tracking && t.status === 'active'), ...this.tenders().filter((t) => t.source === 'egp' && !t.tracking), ...this.tenders().filter((t) => t.status === 'participated')].map((t) => t.id));
    return this.sorted('other', this.tenders().filter((t) => !shown.has(t.id)));
  });

  // Task 34 (Dec 16): the estimate now arrives on each tender from the API (t.estimate — an
  // average of the PPMO-rule estimates from Bid Security, Bid Capacity, Similar contract and AACT,
  // see api/src/tender/tender-estimate.ts). Everything below only displays, summarises and filters.
  lakhFmt = lakh;
  confLabel = confidenceLabel;
  npt = nptTime;
  cd(iso: any) { return countdown(iso); }
  completion(t: any): string { return completionText(t.estimate?.completionMonths ?? t.contractPeriodMonths); }
  private estAmount(t: any): number | null {
    if (t.boqAmount != null) return Number(t.boqAmount);
    return t.estimate?.amountExclVatNPR ?? null;
  }

  estimateSummary = computed(() => {
    const rows = this.toParticipate();
    let countedTotal = 0, countedCount = 0, assumedTotal = 0, assumedCount = 0, notVerifiedCount = 0;
    for (const t of rows) {
      if (t.boqAmount != null) { countedTotal += Number(t.boqAmount); countedCount++; }
      else if (t.estimate) { assumedTotal += Number(t.estimate.amountExclVatNPR); assumedCount++; }
      else notVerifiedCount++;
    }
    return { total: rows.length, countedTotal, countedCount, assumedTotal, assumedCount, notVerifiedCount };
  });

  nextDeadline = computed(() => {
    const now = Date.now();
    const open = this.toParticipate().filter((t) => new Date(t.deadlineDate).getTime() > now);
    open.sort((a, b) => new Date(a.deadlineDate).getTime() - new Date(b.deadlineDate).getTime());
    return open[0] ?? null;
  });

  private isOpen(t: any, now = Date.now()) { return new Date(t.deadlineDate).getTime() > now; }
  private isSoon(t: any, now = Date.now()) { const d = new Date(t.deadlineDate).getTime() - now; return d > 0 && d <= 7 * 86_400_000; }
  private isFresh(t: any, now = Date.now()) { const p = new Date(t.publicationDate ?? t.createdAt).getTime(); return now - p <= 86_400_000; }
  // Task 40: the 77 districts, worked out from the location / procuring entity text (e-GP's location is free text)
  private districtCache = new Map<string, string>();
  districtOfTender(t: any): string {
    const k = t.id ?? `${t.projectLocation}|${t.procuringEntity}`;
    let d = this.districtCache.get(k);
    if (d === undefined) { d = tenderDistrict(t) ?? '—'; this.districtCache.set(k, d); }
    return d;
  }

  egpStats = computed(() => {
    const now = Date.now();
    const open = this.egpFeed().filter((t) => this.isOpen(t, now));
    const cat = new Map<string, number>();
    for (const t of open) if (t.procurementCategory) cat.set(t.procurementCategory, (cat.get(t.procurementCategory) ?? 0) + 1);
    return {
      open: open.length,
      soon: open.filter((t) => this.isSoon(t, now)).length,
      fresh: open.filter((t) => this.isFresh(t, now)).length,
      estimated: open.filter((t) => this.estAmount(t) != null).length,
      read: open.filter((t) => (t.reqCount ?? 0) > 0).length,
      byCategory: [...cat.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
    };
  });

  private emptyEgpFilter() {
    return { category: '', contractType: '', envelope: '', method: '', district: '', status: 'open', q: '', estimatedOnly: false, fresh: false };
  }
  egpFilter = signal<{ category: string; contractType: string; envelope: string; method: string; district: string; status: string; q: string; estimatedOnly: boolean; fresh: boolean }>(this.emptyEgpFilter());
  egpSort = signal('deadline-asc');
  egpView = signal<'cards' | 'table'>((() => { try { return localStorage.getItem('pn.egp.view') === 'table' ? 'table' : 'cards'; } catch { return 'cards'; } })());
  egpLimit = signal(50);
  private egpViewSaver = effect(() => { const v = this.egpView(); try { localStorage.setItem('pn.egp.view', v); } catch { /* storage blocked */ } });

  setEgpFilter(key: string, value: any) {
    this.egpFilter.set({ ...this.egpFilter(), [key]: value });
    this.egpLimit.set(50);
  }
  clearEgpFilter() { this.egpFilter.set(this.emptyEgpFilter()); this.egpLimit.set(50); }
  egpFilterActive = computed(() => {
    const f = this.egpFilter(), d = this.emptyEgpFilter() as any;
    return Object.entries(f).some(([k, v]) => v !== d[k]);
  });
  quickEgp(kind: 'open' | 'soon' | 'fresh' | 'estimated') {
    const f = this.emptyEgpFilter();
    if (kind === 'soon') f.status = 'soon';
    if (kind === 'fresh') f.fresh = true;
    if (kind === 'estimated') f.estimatedOnly = true;
    this.egpFilter.set(f);
    this.egpLimit.set(50);
    if (kind === 'estimated') this.egpSort.set('estimate-desc');
    document.getElementById('egp-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  quickCategory(name: string) {
    this.egpFilter.set({ ...this.emptyEgpFilter(), category: name });
    this.egpLimit.set(50);
    document.getElementById('egp-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  egpFilterOptions = computed(() => {
    const rows = this.egpFeed();
    const uniq = (pick: (t: any) => string | null | undefined) =>
      [...new Set(rows.map(pick).filter((v): v is string => !!v))].sort();
    const count = new Map<string, number>();
    for (const t of rows) { const d = this.districtOfTender(t); count.set(d, (count.get(d) ?? 0) + 1); }
    // the 77 districts in province order (only those with tenders), then "not recognised"
    const districts: { key: string; name: string; count: number }[] = [];
    for (let p = 1; p <= 7; p++) for (const [name, prov] of DISTRICTS) if (prov === p && count.get(name)) districts.push({ key: name, name: `${name} · ${PROVINCES[p]}`, count: count.get(name)! });
    if (count.get('—')) districts.push({ key: '—', name: 'Location not recognised', count: count.get('—')! });
    return {
      categories: uniq((t) => t.procurementCategory),
      contractTypes: uniq((t) => t.contractType),
      methods: uniq((t) => t.procurementMethod),
      districts,
    };
  });

  egpFiltered = computed(() => {
    const f = this.egpFilter();
    const now = Date.now();
    const q = f.q.trim().toLowerCase();
    const rows = this.egpFeed().filter((t) => {
      if (f.status === 'open' && !this.isOpen(t, now)) return false;
      if (f.status === 'soon' && !this.isSoon(t, now)) return false;
      if (f.status === 'closed' && this.isOpen(t, now)) return false;
      if (f.category && t.procurementCategory !== f.category) return false;
      if (f.contractType && t.contractType !== f.contractType) return false;
      if (f.method && t.procurementMethod !== f.method) return false;
      if (f.envelope && this.envelopeLabel(t.envelopeProcedure) !== f.envelope) return false;
      if (f.district && this.districtOfTender(t) !== f.district) return false;
      if (f.estimatedOnly && this.estAmount(t) == null) return false;
      if (f.fresh && !this.isFresh(t, now)) return false;
      if (q) {
        const hay = [t.ifbNumber, t.projectTitle, t.procuringEntity, t.projectLocation].map((v) => String(v ?? '').toLowerCase());
        if (!hay.some((v) => v.includes(q))) return false;
      }
      return true;
    });
    // A clicked column header (table view) wins; otherwise the "Sort by" choice applies.
    if (this.sortState()['egp']) return rows;
    const time = (v: any) => new Date(v).getTime() || 0;
    const est = (t: any) => this.estAmount(t);
    const by: Record<string, (a: any, b: any) => number> = {
      'deadline-asc': (a, b) => time(a.deadlineDate) - time(b.deadlineDate),
      'deadline-desc': (a, b) => time(b.deadlineDate) - time(a.deadlineDate),
      'published-desc': (a, b) => time(b.publicationDate ?? b.createdAt) - time(a.publicationDate ?? a.createdAt),
      'estimate-desc': (a, b) => (est(b) ?? -1) - (est(a) ?? -1),
      'estimate-asc': (a, b) => (est(a) ?? Infinity) - (est(b) ?? Infinity),
    };
    return [...rows].sort(by[this.egpSort()] ?? by['deadline-asc']);
  });
  egpPage = computed(() => this.egpFiltered().slice(0, this.egpLimit()));

  trackTender(t: any) {
    this.data.updateTender(t.id, { tracking: true }).subscribe({
      next: () => {
        // Task 35: read its bidding document now (server side, ahead of the queue)
        if (t.egpId && !(t.reqCount > 0)) this.data.egpReadNow(t.id).subscribe({ next: () => {}, error: () => {} });
        this.okMsg.set(`✅ ${t.ifbNumber} moved to "To Participate".` + (t.egpId && !(t.reqCount > 0) ? ' Its bidding document is being read now — the estimate appears in a minute or two.' : ''));
        this.load();
      },
      error: (e) => this.loadError.set(errorText(e)),
    });
  }

  markParticipated(t: any) {
    if (!confirm(`Mark ${t.ifbNumber} as Participated? It will move out of "To Participate" into "Participated Tenders".`)) return;
    this.data.updateTender(t.id, { status: 'participated' }).subscribe({ next: () => this.load(), error: (e) => this.loadError.set(errorText(e)) });
  }

  // e-GP's raw envelope codes are SINGLE / TWO_ENVELOPE (confirmed live Nov 27) — match "two" as
  // well as "double" so a two-envelope tender is never mislabelled as Single. Same fix as
  // egp-import.ts / tender-detail.ts.
  envelopeLabel(e: string) { return /double|two/i.test(e ?? '') ? 'Double' : /single/i.test(e ?? '') ? 'Single' : e ? e : '—'; }
  loading = signal(true);
  loadError = signal('');
  // Task 35: background refresh — every 5 minutes while the page is open and visible, when you
  // come back to the tab after 2+ minutes, and every 30 s while the server isn't answering.
  syncing = signal(false);
  lastSync = signal<number | null>(null);
  private clock = signal(Date.now());
  savedAgo = computed(() => {
    const at = this.lastSync() ?? this.data.tendersLoadedAt();
    if (!at) return '';
    const m = Math.round((this.clock() - at) / 60000);
    return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
  });
  private destroyRef = inject(DestroyRef);
  private autoTimer = setInterval(() => {
    this.clock.set(Date.now());
    if (document.visibilityState !== 'visible' || this.syncing()) return;
    const last = this.lastSync() ?? 0;
    const every = this.loadError() ? 30_000 : 5 * 60_000;
    if (Date.now() - last > every) this.load();
  }, 15_000);
  private onVisible = () => {
    if (document.visibilityState === 'visible' && !this.syncing() && Date.now() - (this.lastSync() ?? 0) > 2 * 60_000) this.load();
  };
  okMsg = signal('');
  showForm = signal(false);
  showAdvanced = signal(false);
  saving = signal(false);
  formError = signal('');
  editId = signal('');
  confirmDel = signal<any | null>(null);

  f = this.emptyForm();
  kaRows: KaRow[] = [this.emptyKa()];
  crit: Record<string, any> = {};

  // live preview of calculated requirements (plain method: the form is a plain object)
  preview() {
    const V = Number(this.f.boqAmount) || 0;
    const T = Math.max(12, Number(this.f.contractPeriodMonths) || 12);
    const tm = Number(this.crit['turnoverMultiplier']) || 1.5;
    const bp = Number(this.crit['bidCapacityPercent']) || 100;
    const sp = Number(this.crit['similarContractPercent']) || 40;
    return V > 0 ? { turnover: (tm * V * 12) / T, capacity: (bp / 100) * V, similar: (sp / 100) * V } : { turnover: 0, capacity: 0, similar: 0 };
  }

  constructor() {
    this.load();
    document.addEventListener('visibilitychange', this.onVisible);
    this.destroyRef.onDestroy(() => { clearInterval(this.autoTimer); document.removeEventListener('visibilitychange', this.onVisible); });
  }

  emptyForm() {
    return {
      ifbNumber: '', projectTitle: '', procuringEntity: '', projectType: '',
      publicationDate: '', deadlineDate: '', status: 'active',
      boqAmount: null as number | null, contractPeriodMonths: null as number | null,
      reqTurnover: null as number | null, reqBidCapacity: null as number | null,
      reqSimilarValue: null as number | null, reqSimilarCount: null as number | null,
      reqProjectTypes: [] as string[], similarDescription: '', isComplexWork: false,
      ruleSetId: '', awardMethod: '', notes: '',
      bidSecurityAmount: null as number | null, bidValidityDays: null as number | null,
    };
  }
  emptyKa(): KaRow { return { name: '', unit: '', quantity: null }; }

  num(v: any) { return v == null ? 0 : Number(v); }

  // ---------- PDF ----------
  pdfMsg = signal('');
  fromPdf(p: PdfApply) {
    const f: any = this.f;
    for (const [k, v] of Object.entries(p.fields)) if (k in f) f[k] = v;
    if (p.activities.length) {
      const keep = this.kaRows.filter((r) => r.name.trim());
      this.kaRows = [...keep, ...p.activities.map((a) => ({ name: a.name, unit: a.unit, quantity: a.quantity }))];
    }
    this.pdfMsg.set(`📄 ${Object.keys(p.fields).length} field(s) and ${p.activities.length} key activit${p.activities.length === 1 ? 'y' : 'ies'} filled from ${p.fileName}. Please check every value against the PDF before saving.`);
  }

  // ---------- Excel ----------
  impRows = signal<SheetRow[]>([]);
  impError = signal('');
  impFile = signal('');
  importing = signal(false);
  async exportExcel() { (await loadSheets()).exportTenders(this.tenders()); }
  async template() { (await loadSheets()).tendersTemplate(); }
  async onFile(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    this.okMsg.set('');
    this.impError.set('');
    this.impRows.set([]);
    this.impFile.set(file.name);
    try {
      const rows = await (await loadSheets()).readTendersFile(file, this.tenders());
      this.impRows.set(rows);
      if (!rows.length) this.impError.set('No tender rows found in the file.');
    } catch (err: any) {
      this.impError.set(err?.message || 'Could not read this file. Please use the Excel Template.');
    }
  }
  async runImport() {
    this.importing.set(true);
    let saved = 0;
    for (const row of this.impRows().filter((r) => r.status === 'ready')) {
      this.patchRow(row, { status: 'saving' });
      try {
        await firstValueFrom(this.data.createTender(row.body));
        this.patchRow(row, { status: 'saved', message: '' });
        saved++;
      } catch (err) {
        this.patchRow(row, { status: 'failed', message: errorText(err) });
      }
    }
    this.importing.set(false);
    this.okMsg.set(`✅ Import finished: ${saved} tender${saved === 1 ? '' : 's'} added.`);
    this.load();
  }
  private patchRow(row: SheetRow, p: Partial<SheetRow>) {
    this.impRows.update((l) => l.map((r) => (r.rowNo === row.rowNo ? { ...r, ...p } : r)));
  }
  both(d: any) { return showBoth(d); }

  // ---------- Import from e-GP (Task 18) ----------
  showEgp = signal(false);
  egpDone = signal<{ id: string; ifb: string; created: boolean; autoRead: boolean } | null>(null);
  onEgpImported(r: any) {
    // New tender + a bidding document just got saved: offer to jump straight in and have the
    // checklist auto-read, instead of making the user click "📋 Read" + "Save" by hand.
    const autoRead = !!r.created && (r.documents ?? []).some((d: any) => d.kind === 'BIDDING_DOCUMENT');
    this.egpDone.set({ id: r.tender.id, ifb: r.tender.ifbNumber, created: r.created, autoRead });
    this.load();
  }

  load() {
    this.loading.set(true);
    this.syncing.set(true);
    this.data.getTenders().subscribe({
      complete: () => { this.syncing.set(false); this.loadError.set(''); this.lastSync.set(Date.now()); },
      next: (list) => {
        this.tenders.set(list);
        this.loading.set(false);
        const edit = this.route.snapshot.queryParamMap.get('edit');
        if (edit) {
          const t = list.find((x) => x.id === edit);
          if (t) this.openEdit(t);
          this.router.navigate([], { queryParams: {} });
        }
      },
      error: (err) => { this.loadError.set(errorText(err)); this.loading.set(false); this.syncing.set(false); },
    });
  }

  openNew() {
    this.pdfMsg.set('');
    this.editId.set('');
    this.f = this.emptyForm();
    this.kaRows = [this.emptyKa()];
    this.crit = {};
    this.formError.set('');
    this.okMsg.set('');
    this.showForm.set(true);
  }

  openEdit(t: any) {
    this.editId.set(t.id);
    const d = (x: any) => (x ? String(x).slice(0, 10) : '');
    const n = (x: any) => (x == null ? null : Number(x));
    this.f = {
      ifbNumber: t.ifbNumber ?? '', projectTitle: t.projectTitle ?? '', procuringEntity: t.procuringEntity ?? '',
      projectType: t.projectType ?? '', publicationDate: d(t.publicationDate), deadlineDate: d(t.deadlineDate),
      status: t.status ?? 'active', boqAmount: n(t.boqAmount), contractPeriodMonths: n(t.contractPeriodMonths),
      reqTurnover: n(t.reqTurnover), reqBidCapacity: n(t.reqBidCapacity), reqSimilarValue: n(t.reqSimilarValue),
      reqSimilarCount: n(t.reqSimilarCount), reqProjectTypes: [...(t.reqProjectTypes ?? [])],
      similarDescription: t.similarDescription ?? '', isComplexWork: !!t.isComplexWork,
      ruleSetId: t.ruleSetId ?? '', awardMethod: t.awardMethod ?? '', notes: t.notes ?? '',
      bidSecurityAmount: n(t.bidSecurityAmount), bidValidityDays: n(t.bidValidityDays),
    };
    this.kaRows = (Array.isArray(t.keyActivityReqs) && t.keyActivityReqs.length ? t.keyActivityReqs : [this.emptyKa()])
      .map((a: any) => ({ name: a.name ?? '', unit: a.unit ?? '', quantity: a.quantity ?? null }));
    this.crit = {};
    for (const [k, v] of Object.entries(t.criteria ?? {})) this.crit[k] = typeof v === 'boolean' ? String(v) : v;
    this.showAdvanced.set(Object.keys(this.crit).length > 0 || !!t.ruleSetId || !!t.awardMethod);
    this.formError.set('');
    this.okMsg.set('');
    this.showForm.set(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  closeForm() { this.showForm.set(false); this.editId.set(''); }

  toggleType(t: string) {
    const list = this.f.reqProjectTypes;
    this.f.reqProjectTypes = list.includes(t) ? list.filter((x) => x !== t) : [...list, t];
  }
  removeKa(i: number) {
    this.kaRows.splice(i, 1);
    if (!this.kaRows.length) this.kaRows.push(this.emptyKa());
  }

  private has(v: any) { return v !== null && v !== undefined && v !== ''; }

  /** Build the request body. For edits, blank fields are sent as null so they are cleared. */
  buildBody(isEdit: boolean): any | string {
    const f = this.f;
    if (!f.ifbNumber.trim()) return 'Please enter the IFB / bid number.';
    if (!f.projectTitle.trim()) return 'Please enter the project title.';
    if (!f.deadlineDate) return 'Please enter the bid deadline (BS or AD).';
    if (f.publicationDate && f.publicationDate > f.deadlineDate) return 'Publication date cannot be after the deadline.';

    const filled = this.kaRows.filter((r) => r.name.trim() || r.unit.trim() || this.has(r.quantity));
    for (const [i, r] of filled.entries()) {
      if (!r.name.trim() || !r.unit.trim() || !this.has(r.quantity) || Number(r.quantity) <= 0) {
        return `Key activity row ${i + 1}: fill Item Name, Unit and a Quantity above 0 (or delete the row).`;
      }
    }

    const body: any = {
      ifbNumber: f.ifbNumber.trim(),
      projectTitle: f.projectTitle.trim(),
      deadlineDate: f.deadlineDate,
      status: f.status,
      isComplexWork: !!f.isComplexWork,
      reqProjectTypes: f.reqProjectTypes,
      keyActivityReqs: filled.map((r) => ({ name: r.name.trim(), unit: r.unit.trim(), quantity: Number(r.quantity) })),
    };
    const text = { procuringEntity: f.procuringEntity, projectType: f.projectType, similarDescription: f.similarDescription, notes: f.notes, ruleSetId: f.ruleSetId, awardMethod: f.awardMethod };
    for (const [k, v] of Object.entries(text)) {
      if (String(v ?? '').trim()) body[k] = String(v).trim();
      else if (isEdit) body[k] = null;
    }
    if (f.publicationDate) body.publicationDate = f.publicationDate;
    else if (isEdit) body.publicationDate = null;
    const nums = { boqAmount: f.boqAmount, contractPeriodMonths: f.contractPeriodMonths, reqTurnover: f.reqTurnover, reqBidCapacity: f.reqBidCapacity, reqSimilarValue: f.reqSimilarValue, reqSimilarCount: f.reqSimilarCount, bidSecurityAmount: f.bidSecurityAmount, bidValidityDays: f.bidValidityDays };
    for (const [k, v] of Object.entries(nums)) {
      if (this.has(v)) {
        const n = Number(v);
        if (!isFinite(n) || n < 0) return `Please check the number in "${k}".`;
        body[k] = ['contractPeriodMonths', 'reqSimilarCount', 'bidValidityDays'].includes(k) ? Math.round(n) : n;
      } else if (isEdit) body[k] = null;
    }
    const criteria: any = {};
    for (const c of CRITERIA_FIELDS) {
      const v = this.crit[c.key];
      if (!this.has(v)) continue;
      if (c.kind === 'num') {
        const n = Number(v);
        if (!isFinite(n) || n < 0) return `Please check "${c.label}".`;
        criteria[c.key] = ['lookbackYears', 'maxRunningContracts'].includes(c.key) ? Math.round(n) : n;
      } else if (c.kind === 'bool') criteria[c.key] = v === true || v === 'true';
      else criteria[c.key] = v;
    }
    body.criteria = criteria;
    return body;
  }

  save() {
    const isEdit = !!this.editId();
    const body = this.buildBody(isEdit);
    if (typeof body === 'string') { this.formError.set(body); return; }
    this.saving.set(true);
    this.formError.set('');
    const req = isEdit ? this.data.updateTender(this.editId(), body) : this.data.createTender(body);
    req.subscribe({
      next: (t) => {
        this.saving.set(false);
        this.showForm.set(false);
        this.editId.set('');
        this.okMsg.set(isEdit ? `✅ Tender "${body.ifbNumber}" was updated.` : `✅ Tender "${body.ifbNumber}" was added. Click "Check qualification →" to see which companies qualify.`);
        this.load();
      },
      error: (err) => { this.saving.set(false); this.formError.set(errorText(err)); },
    });
  }

  remove(t: any) {
    this.data.deleteTender(t.id).subscribe({
      next: () => { this.confirmDel.set(null); this.okMsg.set(`🗑️ Tender "${t.ifbNumber}" was deleted.`); this.load(); },
      error: (err) => { this.confirmDel.set(null); this.loadError.set(errorText(err)); },
    });
  }
}
