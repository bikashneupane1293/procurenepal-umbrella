import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { TenderModule } from '../tender/tender.module';
import { EgpController } from './egp.controller';
import { EgpService } from './egp.service';

@Module({
  imports: [PrismaModule, TenderModule],
  controllers: [EgpController],
  providers: [EgpService],
})
export class EgpModule {}
