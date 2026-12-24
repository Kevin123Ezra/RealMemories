// Checks shared by the browser app, the dev server and the production API.

// The feed and gallery read these fields on every render, so one bad entry would crash the whole app.
export const isValidMoment = (value: any): boolean =>
  !!value
  && typeof value === 'object'
  && typeof value.id === 'string' && value.id !== ''
  && (value.type === 'video' || value.type === 'image')
  && typeof value.url === 'string' && value.url !== ''
  && typeof value.description === 'string'
  && typeof value.location === 'string'
  && typeof value.user?.name === 'string'
  && Number.isFinite(value.likes)
  && !Number.isNaN(new Date(value.createdAt ?? NaN).getTime());

// The blob store also holds private data files (data/users.json, data/chat-messages.json),
// so the media proxy may only serve the upload folders. ".." is rejected in encoded form too,
// because URL parsing would otherwise resolve it back into data/.
export const isMediaPathname = (pathname: string): boolean => {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  return /^(moments|chat)\//.test(pathname)
    && !decoded.includes('..')
    && !/[\u0000-\u001f\u007f\\]/.test(decoded);
};
