import {
  Controller,
  Get,
  Post,
  Delete,
  Patch,
  Body,
  Param,
  UseGuards,
} from '@nestjs/common';
import { CertificateService } from './certificate.service';
import { CreateCertificateDto } from './dto/create-certificate.dto';
import { UpdateCertificateDto } from './dto/update-certificate.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ModuleGuard, RequireModule } from '../access/module.guard';

@Controller()
@UseGuards(JwtAuthGuard, ModuleGuard)
@RequireModule('bolpatra')
export class CertificateController {
  constructor(private readonly certificateService: CertificateService) {}

  @Post('companies/:companyId/certificates')
  create(
    @CurrentUser('tenantId') tenantId: string,
    @Param('companyId') companyId: string,
    @Body() dto: CreateCertificateDto,
  ) {
    return this.certificateService.create(tenantId, companyId, dto);
  }

  @Get('certificates')
  findAllAll(@CurrentUser('tenantId') tenantId: string) {
    return this.certificateService.findAll(tenantId);
  }

  @Get('companies/:companyId/certificates')
  findAllForCompany(
    @CurrentUser('tenantId') tenantId: string,
    @Param('companyId') companyId: string,
  ) {
    return this.certificateService.findAll(tenantId, companyId);
  }

  @Get('certificates/:id')
  findOne(@CurrentUser('tenantId') tenantId: string, @Param('id') id: string) {
    return this.certificateService.findOne(tenantId, id);
  }

  @Patch('certificates/:id')
  update(
    @CurrentUser('tenantId') tenantId: string,
    @Param('id') id: string,
    @Body() dto: UpdateCertificateDto,
  ) {
    return this.certificateService.update(tenantId, id, dto);
  }

  @Delete('certificates/:id')
  remove(@CurrentUser('tenantId') tenantId: string, @Param('id') id: string) {
    return this.certificateService.remove(tenantId, id);
  }

  // Task 28 follow-up — one uploaded PDF per certificate, stored in Cloudflare R2
  @Post('certificates/:id/upload')
  startUpload(@CurrentUser('tenantId') tenantId: string, @Param('id') id: string, @Body() body: any) {
    return this.certificateService.startUpload(tenantId, id, body);
  }

  @Post('certificates/:id/upload/complete')
  completeUpload(@CurrentUser('tenantId') tenantId: string, @Param('id') id: string, @Body() body: any) {
    return this.certificateService.completeUpload(tenantId, id, body);
  }

  @Post('certificates/:id/open')
  openFile(@CurrentUser('tenantId') tenantId: string, @Param('id') id: string, @Body() body: any) {
    return this.certificateService.openFile(tenantId, id, body?.download === true);
  }
}
