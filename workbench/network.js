export class DeskError extends Error {
  constructor(status, payload) {
    super(payload.message);
    this.code = payload.code;
    this.status = status;
  }
}

export async function api(path, args, options = {}) {
  const params = new URLSearchParams(Object.entries(args ?? {}).filter(([, value]) => value !== '' && value != null));
  const response = await fetch('/api/' + path + (params.size ? '?' + params : ''), options);
  const payload = await response.json();
  if (!response.ok) throw new DeskError(response.status, payload);
  return payload;
}

export function post(path, id, body, { mutation = true, signal } = {}) {
  const settings = {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(mutation ? { ...body, request: crypto.randomUUID().toUpperCase() } : body),
    signal,
  };
  return api(path, { id }, settings).catch(error => {
    if (mutation && error instanceof TypeError) return api(path, { id }, settings);
    throw error;
  });
}
