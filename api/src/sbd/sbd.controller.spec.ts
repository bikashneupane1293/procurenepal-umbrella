import { Test, TestingModule } from '@nestjs/testing';
import { SbdController } from './sbd.controller';
import { SbdService } from './sbd.service';
import { PrismaService } from '../prisma/prisma.service';

describe('SbdController', () => {
  let controller: SbdController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [SbdController],
      providers: [SbdService, { provide: PrismaService, useValue: { platformSetting: { findUnique: async () => null, upsert: async () => ({}) } } }],
    }).compile();

    controller = module.get<SbdController>(SbdController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });
});
