// Browser side of tender document storage (Task 18). Signed R2 links are used with plain fetch —
// never HttpClient — because the JWT interceptor would add an Authorization header, which a
// presigned URL must not carry. © Cuidado Technology Pvt. Ltd.

export const DOC_KIND_LABEL: Record<string, string> = {
  NOTICE: 'Notice (IFB)', BIDDING_DOCUMENT: 'Bidding document', BOQ: 'BOQ / price schedule',
  ADDENDUM: 'Addendum / amendment', RESULT: 'Result / award', OTHER: 'Other',
};

/** Guess the document type from its file name (the user can change it). */
export function guessKind(name: string): string {
  const n = name.toLowerCase();
  if (/\bboq\b|bill of quantit|price schedule|price-schedule/.test(n)) return 'BOQ';
  if (/addend|amend|corrigend/.test(n)) return 'ADDENDUM';
  if (/\bifb\b|notice|invitation/.test(n)) return 'NOTICE';
  if (/result|award|loi|letter of intent|acceptance/.test(n)) return 'RESULT';
  if (/sbd|bid(ding)?[ _-]?doc|merged|tender doc/.test(n)) return 'BIDDING_DOCUMENT';
  return 'BIDDING_DOCUMENT';
}

export async function sha256Hex(file: Blob): Promise<string | undefined> {
  try {
    const buf = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch { return undefined; } // older browsers / insecure context: the server simply skips the duplicate check
}

/** PUT the file to the signed storage URL, reporting progress (0–1). */
export function putSigned(url: string, file: Blob, onProgress?: (fraction: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('PUT', url);
    x.setRequestHeader('content-type', 'application/pdf');
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total); };
    x.onload = () => (x.status >= 200 && x.status < 300 ? resolve() : reject(new Error(`storage answered HTTP ${x.status}`)));
    x.onerror = () => reject(new Error('the upload was blocked or interrupted (check the internet connection; if it keeps failing, the storage CORS setting may be missing)'));
    x.send(file);
  });
}

/** Download a signed URL into a File, so the viewer and the Reader can use it. */
export async function fetchAsFile(url: string, fileName: string, onProgress?: (fraction: number) => void): Promise<File> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`storage answered HTTP ${r.status}`);
  const total = Number(r.headers.get('content-length') ?? 0);
  if (!r.body || !total || !onProgress) return new File([await r.blob()], fileName, { type: 'application/pdf' });
  const reader = r.body.getReader();
  const parts: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length; onProgress(Math.min(1, got / total));
  }
  return new File(parts as BlobPart[], fileName, { type: 'application/pdf' });
}

export function fileSize(bytes: number | null | undefined): string {
  if (!bytes) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
