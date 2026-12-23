import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { TenderModule } from '../tender/tender.module';
import { EgpController } from './egp.controller';
import { EgpService } from './egp.service';
import { EgpAutoImportService } from './egp-auto-import.service';
import { EgpReaderService } from './egp-reader.service';
import { EgpDailyService } from './egp-daily.service';
import { HealthController } from './health.controller';

@Module({
  imports: [PrismaModule, TenderModule],
  controllers: [EgpController, HealthController],
  providers: [EgpService, EgpAutoImportService, EgpReaderService, EgpDailyService],
  exports: [EgpAutoImportService, EgpReaderService],
})
export class EgpModule {}
