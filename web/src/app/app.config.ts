import { ApplicationConfig, provideZoneChangeDetection } from '@angular/core';
import { DATE_PIPE_DEFAULT_OPTIONS } from '@angular/common';
import { PreloadAllModules, provideRouter, withPreloading } from '@angular/router';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { routes } from './app.routes';
import { jwtInterceptor } from './core/jwt.interceptor';
import { getCacheInterceptor } from './core/get-cache.interceptor';

export const appConfig: ApplicationConfig = {
  providers: [
    provideZoneChangeDetection({ eventCoalescing: true }),
    // Task 36: download every page's code in the background after start-up, so the first click on a menu doesn't wait for it
    provideRouter(routes, withPreloading(PreloadAllModules)),
    provideHttpClient(withInterceptors([jwtInterceptor, getCacheInterceptor])),
    // Every date shown with the | date pipe is in Nepal Time, whatever the viewer's computer clock zone.
    { provide: DATE_PIPE_DEFAULT_OPTIONS, useValue: { timezone: '+0545' } },
  ],
};
