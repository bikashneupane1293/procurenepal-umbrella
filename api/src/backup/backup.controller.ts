// © Cuidado Technology Pvt. Ltd.
import { Controller, Post, HttpCode, Headers, UnauthorizedException } from '@nestjs/common';
import { BackupService } from './backup.service';

// Public route, secret-header protected — this is what cron-job.org calls on its schedule. There's
// no logged-in user making the request, so it can't go through JwtAuthGuard; BACKUP_SECRET (a long
// random string, already set on Render) stands in for that. A Super Admin can also trigger a run
// from inside the app itself — see demo.ts's JWT-guarded `admin/backup/run`.
@Controller('backup')
export class BackupController {
  constructor(private readonly backup: BackupService) {}

  @Post('run')
  @HttpCode(200)
  async run(@Headers('x-backup-secret') secret: string) {
    const expected = process.env.BACKUP_SECRET;
    if (!expected || secret !== expected) throw new UnauthorizedException('Invalid or missing backup secret');
    return this.backup.run();
  }
}
