// Task 41: resource library. GET for any signed-in user (live items only, unless Super Admin);
// PUT (add / edit / remove / make live) is Super Admin only. © Cuidado Technology Pvt. Ltd.
import { Body, Controller, ForbiddenException, Get, Put, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ResourcesService } from './resources.service';

@Controller('resources')
@UseGuards(JwtAuthGuard)
export class ResourcesController {
  constructor(private readonly res: ResourcesService) {}

  @Get()
  get(@CurrentUser() user: any) {
    return this.res.getList(user?.role === 'SUPER_ADMIN');
  }

  @Put()
  async save(@CurrentUser() user: any, @Body() body: any) {
    if (user?.role !== 'SUPER_ADMIN') throw new ForbiddenException('The resource library is managed by Super Admin only');
    return this.res.saveList(body?.items ?? [], user?.email ?? null);
  }
}
