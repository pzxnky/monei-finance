// Thin fetch wrapper: same-origin cookies, CSRF header, JSON errors, 401 -> sign-in screen.
let csrf = '';
export function setCsrf(v) { csrf = v || ''; }

export class ApiError extends Error {
  constructor(status, message, details) { super(message); this.status = status; this.details = details; }
}

async function request(method, url, body, { form, raw } = {}) {
  const headers = { 'X-Requested-With': 'monei' };
  if (csrf) headers['X-CSRF-Token'] = csrf;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  let res;
  try {
    res = await fetch(url, { method, headers, body: payload, credentials: 'same-origin', cache: 'no-store' });
  } catch {
    throw new ApiError(0, 'Cannot reach Monei Finance. Is the app still running? Start it with start.bat.');
  }
  if (res.status === 401 && !url.startsWith('/api/auth/')) {
    window.dispatchEvent(new CustomEvent('monei:auth-lost'));
  }
  if (!res.ok) {
    let msg = res.statusText, details;
    try { const j = await res.json(); msg = j.error || msg; details = j.details; } catch { /* not json */ }
    throw new ApiError(res.status, msg, details);
  }
  if (raw) return res;
  const ct = res.headers.get('content-type') || '';
  return ct.includes('application/json') ? res.json() : res.text();
}

export const api = {
  get: (u) => request('GET', u),
  post: (u, b) => request('POST', u, b ?? {}),
  put: (u, b) => request('PUT', u, b ?? {}),
  del: (u) => request('DELETE', u),
  upload: (u, form) => request('POST', u, undefined, { form }),
  raw: (method, u, b, o) => request(method, u, b, { ...o, raw: true }),
};

/** Download a file from the API (GET or POST) and save it with the server's filename. */
export async function download(url, { method = 'GET', body } = {}) {
  const res = await request(method, url, body, { raw: true });
  const blob = await res.blob();
  const cd = res.headers.get('content-disposition') || '';
  const m = /filename="([^"]+)"/.exec(cd);
  const name = m ? m[1] : 'download';
  const a = document.createElement('a');
  const href = URL.createObjectURL(blob);
  a.href = href; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 5000);
  return name;
}

export function qs(obj) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(obj || {})) if (v !== undefined && v !== null && v !== '') p.set(k, Array.isArray(v) ? v.join(',') : v);
  const s = p.toString();
  return s ? '?' + s : '';
}
