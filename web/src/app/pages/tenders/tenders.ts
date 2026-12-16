import { Component, computed, inject, signal } from '@angular/core';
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
import { estimateTenderCost } from '../../core/tender-estimate';
import type { SheetRow } from '../../core/sheets';
import { firstValueFrom } from 'rxjs';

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

    @if (loading()) {
      <div class="msg info">Loading tenders… (the first load can take up to a minute while the server wakes up)</div>
    } @else if (loadError()) {
      <div class="msg error">{{ loadError() }} <a class="link" (click)="load()">Try again</a></div>
    } @else {
      <!-- Nov 27 redesign: "To Participate" (your own working pipeline) and "eGP Tenders" (the
           auto-synced government feed) as the two main sections, with Participated Tenders split
           out below once you've committed to one, and anything else (submitted/won/lost/etc.)
           tucked away so nothing from before this redesign goes missing. -->
      <!-- Task 33 (Dec 16): a top-line rollup of what's realistically counted toward your active
           pipeline's value. boqAmount (the real, confirmed figure) counts at full confidence;
           anything only ESTIMATED from Bid Security is shown separately and labelled, never mixed
           silently into the counted total. -->
      <div class="panel estimate-summary">
        <h2>Total Estimated Amount (Excluding VAT)</h2>
        @if (estimateSummary().countedTotal > 0) {
          <div class="big-amount">NRs {{ num(estimateSummary().countedTotal) | number: '1.0-0' }}</div>
        } @else {
          <div class="big-amount muted">No verified amounts</div>
        }
        <p class="help">
          {{ estimateSummary().countedCount }} of {{ estimateSummary().total }} active tenders counted
          @if (estimateSummary().notVerifiedCount) { · {{ estimateSummary().notVerifiedCount }} not verified (not counted) }
        </p>
        @if (estimateSummary().assumedCount) {
          <p class="help">
            ESTIMATED / ASSUMED from tender requirements, not counted: NRs {{ num(estimateSummary().assumedTotal) | number: '1.0-0' }}
            from {{ estimateSummary().assumedCount }} {{ estimateSummary().assumedCount === 1 ? 'tender' : 'tenders' }}
          </p>
        }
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
                  <td>{{ t.projectTitle }}<div class="help">{{ t.procuringEntity || '' }} @if (t.projectType) { · {{ t.projectType }} }</div></td>
                  <td>{{ both(t.deadlineDate) }}</td>
                  <td class="num">
                    @if (t.boqAmount != null) {
                      {{ num(t.boqAmount) | number: '1.0-0' }}
                    } @else if (estimateDisplay(t); as est) {
                      <span [title]="est.note">{{ num(est.amount) | number: '1.0-0' }}</span>
                      <span class="tag estimated" [class.high]="est.confidence === 'high'">ESTIMATED</span>
                    } @else { — }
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

      <div class="panel">
        <div class="bar tight">
          <h2>⬇ eGP Tenders ({{ egpFeed().length }})</h2>
          <button class="btn light" (click)="showEgp.set(!showEgp())">➕ Import one directly</button>
        </div>
        <p class="help">Synced automatically from the government e-GP site, morning and every 6 hours — no need to click Import. Pick one up into "To Participate" when you decide to bid.</p>
        <!-- Task 33 (Dec 16): filters modelled on bolpatra.gov.np's own "Published projects"
             search (category / contract type / envelope / method / district), adapted to filter
             this already-loaded feed client-side rather than re-querying e-GP. Options are built
             from whatever values the real feed actually contains, so they never go stale. -->
        <div class="filters">
          <select [ngModel]="egpFilter().category" (ngModelChange)="setEgpFilter('category', $event)">
            <option value="">All categories</option>
            @for (o of egpFilterOptions().categories; track o) { <option [value]="o">{{ o }}</option> }
          </select>
          <select [ngModel]="egpFilter().contractType" (ngModelChange)="setEgpFilter('contractType', $event)">
            <option value="">All contract types</option>
            @for (o of egpFilterOptions().contractTypes; track o) { <option [value]="o">{{ o }}</option> }
          </select>
          <select [ngModel]="egpFilter().envelope" (ngModelChange)="setEgpFilter('envelope', $event)">
            <option value="">Single + Double envelope</option>
            <option value="Single">Single envelope</option>
            <option value="Double">Double envelope</option>
          </select>
          <select [ngModel]="egpFilter().method" (ngModelChange)="setEgpFilter('method', $event)">
            <option value="">All procurement methods</option>
            @for (o of egpFilterOptions().methods; track o) { <option [value]="o">{{ o }}</option> }
          </select>
          <input [ngModel]="egpFilter().district" (ngModelChange)="setEgpFilter('district', $event)" placeholder="District / location contains…" />
          <input [ngModel]="egpFilter().q" (ngModelChange)="setEgpFilter('q', $event)" placeholder="Search IFB no. or project title…" />
          @if (egpFilterActive()) { <button class="btn light small" (click)="clearEgpFilter()">Clear filters</button> }
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th class="sortable" (click)="sortToggle('egp','ifb')">IFB No. <span class="sarr">{{ sortArrow('egp','ifb') }}</span></th><th class="sortable" (click)="sortToggle('egp','project')">Project <span class="sarr">{{ sortArrow('egp','project') }}</span></th><th class="sortable" (click)="sortToggle('egp','envelope')">Envelope <span class="sarr">{{ sortArrow('egp','envelope') }}</span></th><th class="sortable" (click)="sortToggle('egp','deadline')">Deadline <span class="sarr">{{ sortArrow('egp','deadline') }}</span></th><th class="num">Est. (excl. VAT)</th><th></th></tr></thead>
            <tbody>
              @for (t of egpFiltered(); track t.id) {
                <tr>
                  <td><strong>{{ t.ifbNumber }}</strong></td>
                  <td>{{ t.projectTitle }}<div class="help">{{ t.procuringEntity || '' }} @if (t.procurementCategory) { · {{ t.procurementCategory }} }</div></td>
                  <td>{{ envelopeLabel(t.envelopeProcedure) }}</td>
                  <td>{{ both(t.deadlineDate) }}</td>
                  <td class="num">
                    @if (t.boqAmount != null) {
                      {{ num(t.boqAmount) | number: '1.0-0' }}
                    } @else if (estimateDisplay(t); as est) {
                      <span [title]="est.note">{{ num(est.amount) | number: '1.0-0' }}</span>
                      <span class="tag estimated" [class.high]="est.confidence === 'high'">ESTIMATED</span>
                    } @else { <span class="help">not yet read</span> }
                  </td>
                  <td class="row-actions">
                    <a class="btn small" [routerLink]="['/tenders', t.id]">View →</a>
                    <button class="btn gold small" (click)="trackTender(t)">+ Track to participate</button>
                    @if (canDelete) { <button class="btn danger" (click)="confirmDel.set(t)">Delete</button> }
                  </td>
                </tr>
              } @empty {
                <tr><td colspan="6" class="empty">{{ egpFilterActive() ? 'No e-GP tenders match these filters.' : 'Nothing open on e-GP yet — the next sync runs at 00:00 / 06:00 / 12:00 / 18:00 Nepal Time.' }}</td></tr>
              }
            </tbody>
          </table>
        </div>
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
    /* Task 33 (Dec 16) */
    .estimate-summary { text-align: left; }
    .estimate-summary h2 { margin: 0 0 6px; font-size: 14px; color: #555; text-transform: uppercase; letter-spacing: .03em; }
    .estimate-summary .big-amount { font-size: 28px; font-weight: 700; color: #1e5bb8; }
    .estimate-summary .big-amount.muted { color: #999; font-size: 18px; font-weight: 500; }
    .estimate-summary .help { margin: 4px 0 0; }
    .tag.estimated { background: #fff4e0; color: #9a6400; border: 1px solid #f0d9a6; font-size: 10px; padding: 1px 5px; border-radius: 3px; margin-left: 6px; white-space: nowrap; }
    .tag.estimated.high { background: #e8f4ea; color: #1c7a34; border-color: #bfe3c6; }
    .filters { display: flex; flex-wrap: wrap; gap: 8px; margin: 8px 0 12px; }
    .filters select, .filters input { font-size: 13px; padding: 5px 8px; border: 1px solid #d7dbe0; border-radius: 5px; background: #fff; }
    .filters input { min-width: 180px; }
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
    .row-actions { white-space: nowrap; }
    .row-actions .btn { margin-left: 6px; text-decoration: none; display: inline-block; }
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
    tp: { ifb: (t) => t.ifbNumber, project: (t) => t.projectTitle, deadline: (t) => t.deadlineDate, estimate: (t) => t.boqAmount ?? -Infinity },
    egp: { ifb: (t) => t.ifbNumber, project: (t) => t.projectTitle, envelope: (t) => this.envelopeLabel(t.envelopeProcedure), deadline: (t) => t.deadlineDate },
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

  // Task 33 (Dec 16): estimate helper wired into both the "To Participate" and "eGP Tenders"
  // tables (estimateDisplay), plus a top-line rollup over the active pipeline (estimateSummary)
  // and a bolpatra-style filter set scoped to the eGP Tenders feed (egpFilter / egpFiltered).
  // See web/src/app/core/tender-estimate.ts for the formula and its sourcing.
  estimateDisplay(t: any): { amount: number; confidence: 'high' | 'medium'; note: string } | null {
    const est = estimateTenderCost(t);
    if (!est) return null;
    return { amount: est.amountExclVatNPR, confidence: est.confidence, note: est.note };
  }

  estimateSummary = computed(() => {
    const rows = this.toParticipate();
    let countedTotal = 0, countedCount = 0, assumedTotal = 0, assumedCount = 0, notVerifiedCount = 0;
    for (const t of rows) {
      if (t.boqAmount != null) {
        countedTotal += Number(t.boqAmount);
        countedCount++;
      } else {
        const est = estimateTenderCost(t);
        if (est) { assumedTotal += est.amountExclVatNPR; assumedCount++; }
        else notVerifiedCount++;
      }
    }
    return { total: rows.length, countedTotal, countedCount, assumedTotal, assumedCount, notVerifiedCount };
  });

  egpFilter = signal<{ category: string; contractType: string; envelope: string; method: string; district: string; q: string }>(
    { category: '', contractType: '', envelope: '', method: '', district: '', q: '' },
  );
  setEgpFilter(key: 'category' | 'contractType' | 'envelope' | 'method' | 'district' | 'q', value: string) {
    this.egpFilter.set({ ...this.egpFilter(), [key]: value });
  }
  clearEgpFilter() {
    this.egpFilter.set({ category: '', contractType: '', envelope: '', method: '', district: '', q: '' });
  }
  egpFilterActive = computed(() => Object.values(this.egpFilter()).some((v) => v !== ''));
  egpFilterOptions = computed(() => {
    const rows = this.egpFeed();
    const uniq = (pick: (t: any) => string | null | undefined) =>
      [...new Set(rows.map(pick).filter((v): v is string => !!v))].sort();
    return {
      categories: uniq((t) => t.procurementCategory),
      contractTypes: uniq((t) => t.contractType),
      methods: uniq((t) => t.procurementMethod),
    };
  });
  egpFiltered = computed(() => {
    const f = this.egpFilter();
    return this.egpFeed().filter((t) => {
      if (f.category && t.procurementCategory !== f.category) return false;
      if (f.contractType && t.contractType !== f.contractType) return false;
      if (f.method && t.procurementMethod !== f.method) return false;
      if (f.envelope && this.envelopeLabel(t.envelopeProcedure) !== f.envelope) return false;
      if (f.district && !(t.projectLocation ?? '').toLowerCase().includes(f.district.toLowerCase())) return false;
      if (f.q) {
        const q = f.q.toLowerCase();
        if (!(t.ifbNumber ?? '').toLowerCase().includes(q) && !(t.projectTitle ?? '').toLowerCase().includes(q)) return false;
      }
      return true;
    });
  });

  trackTender(t: any) {
    this.data.updateTender(t.id, { tracking: true }).subscribe({ next: () => this.load(), error: (e) => this.loadError.set(errorText(e)) });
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
    this.loadError.set('');
    this.data.getTenders().subscribe({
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
      error: (err) => { this.loadError.set(errorText(err)); this.loading.set(false); },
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
