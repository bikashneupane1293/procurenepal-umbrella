// WPI (Wholesale Price Index) admin endpoints — Super Admin only. Used to inflation-adjust
// historical contract values in the qualification engine's turnover/bid-capacity checks.
import { Body, Controller, ForbiddenException, Get, Put, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { WpiService } from './wpi.service';

const platformOnly = (user: any) => {
  if (user?.role !== 'SUPER_ADMIN') throw new ForbiddenException('The WPI table is managed by Super Admin only');
};

@Controller('admin/wpi')
@UseGuards(JwtAuthGuard)
export class WpiController {
  constructor(private readonly wpi: WpiService) {}

  @Get()
  get(@CurrentUser() user: any) {
    platformOnly(user);
    return this.wpi.getTable();
  }

  @Put()
  async save(@CurrentUser() user: any, @Body() body: any) {
    platformOnly(user);
    return this.wpi.saveTable(body?.values ?? body, user?.email ?? null);
  }
}
