// Demo controller + read-only guard for the public demo workspace (Task 15).
import { CallHandler, Controller, ExecutionContext, ForbiddenException, HttpCode, Injectable, InternalServerErrorException, Logger, NestInterceptor, Post, UseGuards } from '@nestjs/common';
import { from, switchMap } from 'rxjs';
import { DemoService } from './demo.service';
import { DigestService } from '../alerts/digest.service';
import { EgpAutoImportService } from '../egp/egp-auto-import.service';
import { BackupService } from '../backup/backup.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';

/** Anyone in the demo workspace may look around but not change anything (signing out still works). */
@Injectable()
export class DemoReadOnlyInterceptor implements NestInterceptor {
  constructor(private demo: DemoService) {}
  intercept(ctx: ExecutionContext, next: CallHandler) {
    const req = ctx.switchToHttp().getRequest();
    const method = String(req?.method ?? '').toUpperCase();
    if (!req?.user?.tenantId || ['GET', 'HEAD', 'OPTIONS'].includes(method) || /^\/auth\/logout/.test(req.originalUrl ?? req.url ?? '')) return next.handle();
    return from(this.demo.tenantId()).pipe(switchMap((id) => {
      if (id && id === req.user.tenantId) throw new ForbiddenException('This is the demo — changes are switched off. Create your free account to enter your own data.');
      return next.handle();
    }));
  }
}

@Controller()
export class DemoController {
  private log = new Logger('DemoController');
  constructor(private demo: DemoService, private digest: DigestService, private egpSync: EgpAutoImportService, private backup: BackupService) {}

  /** Public: a read-only session in the sample workspace ("Try the demo" on the home page). */
  @Post('demo/session') @HttpCode(200)
  session() { return this.demo.session(); }

  @Post('admin/demo/reset') @HttpCode(200) @UseGuards(JwtAuthGuard)
  async reset(@CurrentUser() u: any) {
    if (u.role !== 'SUPER_ADMIN') throw new ForbiddenException('Super Admin only');
    return this.demo.reset();
  }

  /** Super Admin: send today's morning alerts now (normally 7:00 AM Nepal Time). */
  @Post('admin/digest/run') @HttpCode(200) @UseGuards(JwtAuthGuard)
  async runDigest(@CurrentUser() u: any) {
    if (u.role !== 'SUPER_ADMIN') throw new ForbiddenException('Super Admin only');
    return this.digest.run();
  }

  /** Super Admin: run the e-GP auto-import now (normally 00:00 / 06:00 / 12:00 / 18:00 Nepal Time). */
  @Post('admin/egp-sync/run') @HttpCode(200) @UseGuards(JwtAuthGuard)
  async runEgpSync(@CurrentUser() u: any) {
    if (u.role !== 'SUPER_ADMIN') throw new ForbiddenException('Super Admin only');
    return this.egpSync.run();
  }

  /** Super Admin: run a database backup to Google Drive now (normally driven by cron-job.org
   *  calling POST /backup/run with the shared secret — see backup.controller.ts). This is a
   *  SEPARATE code path from that one (JWT-guarded, used by the Admin Panel button) — it needs
   *  its own try/catch, which it was missing (the earlier hardening only covered the cron-job.org
   *  route), so any failure here (most likely GOOGLE_SERVICE_ACCOUNT_B64 missing/malformed on
   *  Render, the Drive folder not shared with the service account, or BACKUP_DRIVE_FOLDER_ID
   *  wrong) showed up as a bare, opaque 500. */
  @Post('admin/backup/run') @HttpCode(200) @UseGuards(JwtAuthGuard)
  async runBackup(@CurrentUser() u: any) {
    if (u.role !== 'SUPER_ADMIN') throw new ForbiddenException('Super Admin only');
    try {
      return await this.backup.run();
    } catch (err: any) {
      this.log.error(`admin backup run failed: ${err?.message}`, err?.stack);
      throw new InternalServerErrorException(`Backup failed: ${err?.message ?? 'unknown error'}`);
    }
  }
}
