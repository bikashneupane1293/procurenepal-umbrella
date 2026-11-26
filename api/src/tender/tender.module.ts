import { Module } from '@nestjs/common';
import { TenderService } from './tender.service';
import { TenderController } from './tender.controller';
import { TenderRequirementsController } from './tender-requirements.controller';
import { TenderRequirementsService } from './tender-requirements.service';
import { DocumentStatusController, TenderDocumentsController } from './tender-documents.controller';
import { TenderDocumentsService } from './tender-documents.service';
import { PrismaModule } from '../prisma/prisma.module';
import { QualificationModule } from '../qualification/qualification.module';

@Module({
  imports: [PrismaModule, QualificationModule],
  controllers: [TenderController, TenderRequirementsController, TenderDocumentsController, DocumentStatusController],
  providers: [TenderService, TenderRequirementsService, TenderDocumentsService],
  exports: [TenderService, TenderDocumentsService],
})
export class TenderModule {}
