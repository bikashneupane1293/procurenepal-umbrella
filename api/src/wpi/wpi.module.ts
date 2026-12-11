import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { WpiService } from './wpi.service';
import { WpiController } from './wpi.controller';

@Module({
  imports: [PrismaModule],
  controllers: [WpiController],
  providers: [WpiService],
  exports: [WpiService],
})
export class WpiModule {}
