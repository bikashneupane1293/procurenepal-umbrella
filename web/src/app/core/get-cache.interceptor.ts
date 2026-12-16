// Task 36: faster menu switching. Going back to a page you opened a moment ago re-used to wait for the
// API again (on Render's free tier that can be seconds). This keeps successful GET answers in memory
// for a short while, so switching menus back and forth is instant:
//   • only plain JSON GETs of our own API, only for TTL_MS;
//   • ANY change you make (POST / PUT / PATCH / DELETE) clears the whole cache, so you never see
//     stale data after saving something;
//   • never cached: sign-in, e-GP live reads / auto-read status, health, exports, files.
// Cleared on logout/user switch (the key includes the signed-in token). © Cuidado Technology Pvt. Ltd.
import { HttpEvent, HttpInterceptorFn, HttpResponse } from '@angular/common/http';
import { Observable, of, tap } from 'rxjs';

const TTL_MS = 45_000;
const SKIP = /\/(auth|health|egp\/read|egp\/live|egp\/tenders|backup|export|files?|download|uploads?)(\/|\?|$)/i;
const cache = new Map<string, { at: number; res: HttpResponse<unknown> }>();

export function clearGetCache() { cache.clear(); }

export const getCacheInterceptor: HttpInterceptorFn = (req, next): Observable<HttpEvent<unknown>> => {
  if (req.method !== 'GET') {
    cache.clear(); // something is being changed — everything cached may now be out of date
    return next(req);
  }
  if (req.responseType !== 'json' || SKIP.test(req.url) || req.headers.has('x-no-cache')) return next(req);
  const key = (req.headers.get('Authorization') ?? '') + ' ' + req.urlWithParams;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return of(hit.res.clone());
  return next(req).pipe(
    tap((ev) => {
      if (ev instanceof HttpResponse && ev.status === 200) {
        if (cache.size > 200) cache.clear();
        cache.set(key, { at: Date.now(), res: ev.clone() });
      }
    }),
  );
};
