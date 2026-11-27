// © Cuidado Technology Pvt. Ltd.
import { Controller, Post, HttpCode, Headers, UnauthorizedException, InternalServerErrorException, Logger } from '@nestjs/common';
import { BackupService } from './backup.service';

// Public route, secret-header protected — this is what cron-job.org calls on its schedule. There's
// no logged-in user making the request, so it can't go through JwtAuthGuard; BACKUP_SECRET (a long
// random string, already set on Render) stands in for that. A Super Admin can also trigger a run
// from inside the app itself — see demo.ts's JWT-guarded `admin/backup/run`.
@Controller('backup')
export class BackupController {
  private log = new Logger('BackupController');
  constructor(private readonly backup: BackupService) {}

  @Post('run')
  @HttpCode(200)
  async run(@Headers('x-backup-secret') secret: string) {
    const expected = process.env.BACKUP_SECRET;
    if (!expected || secret !== expected) throw new UnauthorizedException('Invalid or missing backup secret');
    try {
      return await this.backup.run();
    } catch (err: any) {
      // Surface the real cause (in Render's own logs AND in the response body) instead of a bare
      // generic 500 — this route has no browser-facing user to protect from a stack trace, and
      // cron-job.org / a Super Admin checking it by hand both need to see exactly what broke.
      this.log.error(`backup run failed: ${err?.message}`, err?.stack);
      throw new InternalServerErrorException(`Backup failed: ${err?.message ?? 'unknown error'}`);
    }
  }
}
