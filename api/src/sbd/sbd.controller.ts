// PPMO Standard Bidding Documents (SBD) reference library.
// GET is open to any signed-in user (bid teams need it while preparing a bid or running the
// qualification check). Only PUT (adding/editing/removing SBD entries) is Super Admin only.
import { Body, Controller, ForbiddenException, Get, Put, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { SbdService } from './sbd.service';

@Controller('sbd')
@UseGuards(JwtAuthGuard)
export class SbdController {
  constructor(private readonly sbd: SbdService) {}

  @Get()
  get() {
    return this.sbd.getList();
  }

  @Put()
  async save(@CurrentUser() user: any, @Body() body: any) {
    if (user?.role !== 'SUPER_ADMIN') throw new ForbiddenException('The PPMO SBD library is managed by Super Admin only');
    return this.sbd.saveList(body?.items ?? [], user?.email ?? null);
  }
}
