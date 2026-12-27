// Talks to the server. Every write is JSON from this page, which the server requires (with SameSite cookies) against
// cross-site requests. Errors come back as { status, code, message, fields }.
export class ApiError extends Error {
  constructor(status, body) {
    const e = body?.error || {};
    super(e.message || 'Something went wrong. Please try again.');
    this.status = status; this.code = e.code; this.fields = e.fields || {}; this.extra = e;
  }
}

let onSignedOut = () => {};
export const setSignedOutHandler = (fn) => { onSignedOut = fn; };

export async function api(method, path, body, { timeoutMs = 0 } = {}) {
  let res;
  // With a time limit, a request that gets no answer in time is given up, as if the connection dropped.
  const ctl = timeoutMs && typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
  try {
    res = await fetch(`api${path}`, {
      method, credentials: 'same-origin', headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), ...(ctl ? { signal: ctl.signal } : {}),
    });
  } catch {
    if (ctl?.signal.aborted) throw new ApiError(0, { error: { code: 'timeout', message: 'No answer came from the server in time.' } });
    throw new ApiError(0, { error: { code: 'offline', message: 'No connection to the server. Check the internet and try again.' } });
  } finally { if (timer) clearTimeout(timer); }
  const json = await res.json().catch(() => null);
  if (res.status === 401 && path !== '/auth/login') onSignedOut();
  if (!res.ok) throw new ApiError(res.status, json);
  return json;
}
export const get = (p) => api('GET', p);
export const post = (p, b = {}, opts) => api('POST', p, b, opts);
export const put = (p, b = {}) => api('PUT', p, b);
export const patch = (p, b = {}) => api('PATCH', p, b);

/** A key that makes a retried save return the first bill instead of a second one. */
export const newClientKey = () => {
  const a = new Uint8Array(16); crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
};
