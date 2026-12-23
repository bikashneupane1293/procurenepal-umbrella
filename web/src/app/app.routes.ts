import { Routes } from '@angular/router';
import { LoginPage } from './pages/login/login';
import { ShellLayout } from './layout/shell';
import { DashboardPage } from './pages/dashboard/dashboard';
import { CompaniesPage } from './pages/companies/companies';
import { authGuard } from './core/auth.guard';
import { moduleGuard } from './core/module.guard';

export const routes: Routes = [
  { path: 'login', component: LoginPage },
  { path: 'activate', loadComponent: () => import('./pages/activate/activate').then((m) => m.ActivatePage) },
  // Task 12 — join a company with its Org ID, or create a free account (public)
  { path: 'handoff', loadComponent: () => import('./pages/handoff/handoff').then((m) => m.HandoffPage) },
  { path: 'join', loadComponent: () => import('./pages/join/join').then((m) => m.JoinPage) },
  {
    path: '',
    component: ShellLayout,
    canActivate: [authGuard],
    children: [
      { path: 'dashboard', canActivate: [moduleGuard], component: DashboardPage },
      { path: 'companies', canActivate: [moduleGuard], component: CompaniesPage },
      { path: 'users', canActivate: [moduleGuard], loadComponent: () => import('./pages/users/users').then((m) => m.UsersPage) },
      { path: 'bolpatra', canActivate: [moduleGuard], loadComponent: () => import('./pages/bolpatra/bolpatra').then((m) => m.BolpatraPage) },
      { path: 'certificates', canActivate: [moduleGuard], loadComponent: () => import('./pages/certificates/certificates').then((m) => m.CertificatesPage) },
      // Tender + qualification screens load on demand (smaller first download)
      { path: 'tenders', canActivate: [moduleGuard], loadComponent: () => import('./pages/tenders/tenders').then((m) => m.TendersPage) },
      { path: 'tenders/:id', canActivate: [moduleGuard], loadComponent: () => import('./pages/tenders/tender-detail').then((m) => m.TenderDetailPage) },
      // Phase 2: PDF viewer + dynamic text extractor (same access as Tenders)
      { path: 'pdf-reader', canActivate: [moduleGuard], loadComponent: () => import('./pages/pdf-reader/pdf-reader').then((m) => m.PdfReaderPage) },
      { path: 'qualification', canActivate: [moduleGuard], loadComponent: () => import('./pages/qualification/qualification').then((m) => m.QualificationPage) },
      { path: 'bids', canActivate: [moduleGuard], loadComponent: () => import('./pages/bids/bids').then((m) => m.BidsPage) },
      { path: 'reports', canActivate: [moduleGuard], loadComponent: () => import('./pages/reports/reports').then((m) => m.ReportsPage) },
      { path: 'banks', canActivate: [moduleGuard], loadComponent: () => import('./pages/banks/banks').then((m) => m.BanksPage) },
      { path: 'bank-guarantees', canActivate: [moduleGuard], loadComponent: () => import('./pages/bank-guarantees/bank-guarantees').then((m) => m.BankGuaranteesPage) },
      { path: 'resources', loadComponent: () => import('./pages/resources/resources').then((m) => m.ResourcesPage) },
      { path: 'references', canActivate: [moduleGuard], loadComponent: () => import('./pages/references/references').then((m) => m.ReferencesPage) },
      { path: 'projects', canActivate: [moduleGuard], loadComponent: () => import('./pages/projects/projects').then((m) => m.ProjectsPage) },
      { path: 'projects/:id', canActivate: [moduleGuard], loadComponent: () => import('./pages/projects/project-detail').then((m) => m.ProjectDetailPage) },
      { path: 'boq', canActivate: [moduleGuard], data: { boq: true }, loadComponent: () => import('./pages/projects/projects').then((m) => m.ProjectsPage) },
      { path: 'rate-analysis', canActivate: [moduleGuard], loadComponent: () => import('./pages/rate-analysis/rate-analysis').then((m) => m.RateAnalysisPage) },
      { path: 'm/:menuId', canActivate: [moduleGuard], loadComponent: () => import('./pages/erp/erp-page').then((m) => m.ErpPage) },
      { path: 'fuel-entry', canActivate: [moduleGuard], loadComponent: () => import('./pages/fuel-entry/fuel-entry').then((m) => m.FuelEntryPage) },
      { path: 'bid-calendar', canActivate: [moduleGuard], loadComponent: () => import('./pages/bid-calendar/bid-calendar').then((m) => m.BidCalendarPage) },
      { path: 'activity', canActivate: [moduleGuard], loadComponent: () => import('./pages/activity/activity').then((m) => m.ActivityPage) },
      { path: 'account', loadComponent: () => import('./pages/account/account').then((m) => m.AccountPage) },
      { path: 'admin', loadComponent: () => import('./pages/admin/admin').then((m) => m.AdminPage) },
      { path: 'soon/:id', loadComponent: () => import('./pages/soon/soon').then((m) => m.SoonPage) },
      { path: '', pathMatch: 'full', redirectTo: 'dashboard' },
    ],
  },
  { path: '**', redirectTo: 'dashboard' },
];
