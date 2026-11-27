import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { TenderModule } from '../tender/tender.module';
import { EgpController } from './egp.controller';
import { EgpService } from './egp.service';
import { EgpAutoImportService } from './egp-auto-import.service';

@Module({
  imports: [PrismaModule, TenderModule],
  controllers: [EgpController],
  providers: [EgpService, EgpAutoImportService],
  exports: [EgpAutoImportService],
})
export class EgpModule {}
