import { Controller, Get } from '@nestjs/common';
import { EgpDailyService } from './egp-daily.service';

/** Task 43: public summary of the last 3:30 AM daily check (ok / not ok only — no names, no numbers). */
@Controller('health')
export class HealthController {
  constructor(private readonly daily: EgpDailyService) {}

  @Get('daily')
  daily_() { return this.daily.publicSummary(); }
}
