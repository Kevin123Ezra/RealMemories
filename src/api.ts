export const AUTH_EXPIRED_EVENT = 'moments-auth-expired';

/**
 * Call the API as the signed-in user. Throws with the server's message when the request fails,
 * and tells the app to sign out when the session is no longer valid.
 */
export const apiFetch = async <T = any>(path: string, init: RequestInit = {}): Promise<T> => {
  const token = localStorage.getItem('moments_token') || '';
  const headers = new Headers(init.headers);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (typeof init.body === 'string') headers.set('Content-Type', 'application/json');

  const response = await fetch(path, { cache: 'no-store', ...init, headers });
  const text = await response.text();
  let payload: any = null;
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    // Not JSON, for example an error page from the host.
  }

  if (response.status === 401) {
    // Ignore a late answer to a request made before the user signed in again.
    if (token === (localStorage.getItem('moments_token') || '')) {
      window.dispatchEvent(new CustomEvent(AUTH_EXPIRED_EVENT));
    }
    throw new Error('Your session has expired. Please sign in again.');
  }
  if (!response.ok || payload === null) {
    throw new Error(payload?.error || `The server could not complete the request (${response.status}).`);
  }
  return payload as T;
};
