import { Test, TestingModule } from '@nestjs/testing';
import { WpiController } from './wpi.controller';
import { WpiService } from './wpi.service';
import { PrismaService } from '../prisma/prisma.service';

describe('WpiController', () => {
  let controller: WpiController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [WpiController],
      providers: [WpiService, { provide: PrismaService, useValue: { platformSetting: { findUnique: async () => null, upsert: async () => ({}) } } }],
    }).compile();

    controller = module.get<WpiController>(WpiController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });
});
