import { Controller, ForbiddenException, Get, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ReferencesService } from './references.service';

@Controller('references')
@UseGuards(JwtAuthGuard)
export class ReferencesController {
  constructor(private readonly refs: ReferencesService) {}

  private needSuperAdmin(user: any) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException('External References is only available to the platform Super Admin.');
  }

  @Get()
  list(@CurrentUser() user: any) {
    this.needSuperAdmin(user);
    return this.refs.list();
  }

  // Manual for now — no scheduler is wired up yet (see PROGRESS.md "Next works").
  @Post('check')
  check(@CurrentUser() user: any) {
    this.needSuperAdmin(user);
    return this.refs.checkAll();
  }
}
