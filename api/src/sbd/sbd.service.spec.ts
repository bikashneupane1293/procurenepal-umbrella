import { Test, TestingModule } from '@nestjs/testing';
import { SbdService } from './sbd.service';
import { PrismaService } from '../prisma/prisma.service';

describe('SbdService', () => {
  let service: SbdService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [SbdService, { provide: PrismaService, useValue: { platformSetting: { findUnique: async () => null, upsert: async () => ({}) } } }],
    }).compile();

    service = module.get<SbdService>(SbdService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
