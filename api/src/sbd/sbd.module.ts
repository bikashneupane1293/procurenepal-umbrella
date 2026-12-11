import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { SbdService } from './sbd.service';
import { SbdController } from './sbd.controller';

@Module({
  imports: [PrismaModule],
  controllers: [SbdController],
  providers: [SbdService],
  exports: [SbdService],
})
export class SbdModule {}
