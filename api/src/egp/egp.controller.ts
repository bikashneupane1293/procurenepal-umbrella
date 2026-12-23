import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ModuleGuard, RequireModule } from '../access/module.guard';
import { EgpService } from './egp.service';
import { EgpReaderService } from './egp-reader.service';
import { EgpDailyService } from './egp-daily.service';
import { EgpAutoImportService } from './egp-auto-import.service';

// Task 18 — public e-GP tenders: browse, preview, import into the workspace
@Controller('egp')
@UseGuards(JwtAuthGuard, ModuleGuard)
@RequireModule('bolpatra')
export class EgpController {
  constructor(private readonly egp: EgpService, private readonly reader: EgpReaderService,
    private readonly daily: EgpDailyService, private readonly auto: EgpAutoImportService) {}

  @Get('tenders')
  list(@Query() q: any) {
    return this.egp.list(q ?? {});
  }

  @Get('tenders/:id')
  detail(@Param('id') id: string) {
    return this.egp.detail(id);
  }

  /** Task 35: where the automatic reading of this tender's bidding document stands. */
  @Get('read/:tenderId')
  readStatus(@CurrentUser() u: any, @Param('tenderId') tenderId: string) {
    return this.reader.forTender(u.tenantId, tenderId, false);
  }

  /** Task 35: read this tender's bidding document now (queued ahead of the rest, runs in the background). */
  @Post('read/:tenderId')
  readNow(@CurrentUser() u: any, @Param('tenderId') tenderId: string) {
    return this.reader.forTender(u.tenantId, tenderId, true);
  }

  /** Task 37: requirement rows read with OCR in the browser (Super Admin → shared with all workspaces). */
  @Post('read/:tenderId/ocr')
  shareOcr(@CurrentUser() u: any, @Param('tenderId') tenderId: string, @Body() body: any) {
    return this.reader.shareOcr(u, tenderId, body);
  }

  /** Task 39: Super Admin — automatic reading overview and "read now". */
  @Get('reader-admin')
  readerAdmin(@CurrentUser() u: any) {
    return this.reader.adminStatus(u);
  }

  @Post('reader-admin/run')
  readerAdminRun(@CurrentUser() u: any, @Body() body: any) {
    return this.reader.adminRun(u, !!body?.retryFailed);
  }

  /** Task 43: Super Admin — the 3:30 AM daily check (tenders, estimates, retry failed, health). */
  @Get('daily-check')
  dailyCheck(@CurrentUser() u: any) {
    return this.daily.status(u);
  }

  @Post('daily-check/run')
  dailyCheckRun(@CurrentUser() u: any) {
    if (u?.role !== 'SUPER_ADMIN') return { started: false };
    return this.auto.dailyNow();
  }

  @Post('import')
  import(@CurrentUser() u: any, @Body() body: any) {
    return this.egp.import(u.tenantId, u.userId, String(body?.egp ?? ''));
  }
}
