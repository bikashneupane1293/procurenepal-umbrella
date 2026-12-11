import { Test, TestingModule } from '@nestjs/testing';
import { WpiService } from './wpi.service';
import { PrismaService } from '../prisma/prisma.service';

describe('WpiService', () => {
  let service: WpiService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [WpiService, { provide: PrismaService, useValue: { platformSetting: { findUnique: async () => null, upsert: async () => ({}) } } }],
    }).compile();

    service = module.get<WpiService>(WpiService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
