import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ModuleGuard, RequireModule } from '../access/module.guard';
import { EgpService } from './egp.service';

// Task 18 — public e-GP tenders: browse, preview, import into the workspace
@Controller('egp')
@UseGuards(JwtAuthGuard, ModuleGuard)
@RequireModule('bolpatra')
export class EgpController {
  constructor(private readonly egp: EgpService) {}

  @Get('tenders')
  list(@Query() q: any) {
    return this.egp.list(q ?? {});
  }

  @Get('tenders/:id')
  detail(@Param('id') id: string) {
    return this.egp.detail(id);
  }

  @Post('import')
  import(@CurrentUser() u: any, @Body() body: any) {
    return this.egp.import(u.tenantId, u.userId, String(body?.egp ?? ''));
  }
}
