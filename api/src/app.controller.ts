import { Controller, Get } from '@nestjs/common';
import { AppService } from './app.service';

@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get()
  getHello(): string {
    return this.appService.getHello();
  }

  /** Task 35: keep-awake target for cron-job.org (every 10 minutes) — no database, no sign-in. */
  @Get('health')
  health() {
    return { ok: true, at: new Date().toISOString() };
  }
}
