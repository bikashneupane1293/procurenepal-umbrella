import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ModuleGuard, RequireModule } from '../access/module.guard';
import { TenderDocumentsService } from './tender-documents.service';

// Task 18 — documents kept for a tender (see tender-documents.service.ts)
@Controller('tenders/:tenderId/documents')
@UseGuards(JwtAuthGuard, ModuleGuard)
@RequireModule('bolpatra')
export class TenderDocumentsController {
  constructor(private readonly docs: TenderDocumentsService) {}

  @Get()
  list(@CurrentUser() u: any, @Param('tenderId') tenderId: string, @Query('removed') removed?: string) {
    return this.docs.list(u.tenantId, tenderId, removed === '1');
  }

  @Post()
  start(@CurrentUser() u: any, @Param('tenderId') tenderId: string, @Body() body: any) {
    return this.docs.startUpload(u.tenantId, u.userId, tenderId, body);
  }

  @Post(':id/complete')
  complete(@CurrentUser() u: any, @Param('tenderId') tenderId: string, @Param('id') id: string, @Body() body: any) {
    return this.docs.complete(u.tenantId, tenderId, id, body);
  }

  // POST (not GET) so every opening/downloading is written to the Activity Log
  @Post(':id/open')
  open(@CurrentUser() u: any, @Param('tenderId') tenderId: string, @Param('id') id: string, @Body() body: any) {
    return this.docs.open(u.tenantId, tenderId, id, body?.download === true);
  }

  @Patch(':id')
  update(@CurrentUser() u: any, @Param('tenderId') tenderId: string, @Param('id') id: string, @Body() body: any) {
    return this.docs.update(u.tenantId, tenderId, id, body);
  }

  // Hides the document; the file is kept
  @Delete(':id')
  remove(@CurrentUser() u: any, @Param('tenderId') tenderId: string, @Param('id') id: string) {
    return this.docs.remove(u.tenantId, u.userId, tenderId, id);
  }

  @Post(':id/restore')
  restore(@CurrentUser() u: any, @Param('tenderId') tenderId: string, @Param('id') id: string) {
    return this.docs.restore(u.tenantId, u.role, tenderId, id);
  }
}

@Controller('documents')
@UseGuards(JwtAuthGuard)
export class DocumentStatusController {
  constructor(private readonly docs: TenderDocumentsService) {}

  /** Is file storage set up? (the web app shows "upload" or a plain notice) */
  @Get('status')
  status() {
    return this.docs.status();
  }
}
