// Rules shared by the dev server (server.ts) and the production API (api/[...route].ts).

export const DELETE_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;
export const MAX_CHUNKS = 200;

const sameName = (a: unknown, b: unknown) =>
  String(a || '').toLowerCase().trim() === String(b || '').toLowerCase().trim();

/** Build the stored moment from a client payload. Owner and likes are never taken from the client. */
export const createMoment = (payload: any, user: { id: string; name: string; avatar: string }) => ({
  ...payload,
  user: { id: user.id, name: user.name, avatar: user.avatar },
  likes: 0,
  isLiked: false,
  likedBy: [],
});

/** Like or unlike once per user. Repeating the same request changes nothing. */
export const applyLike = (moment: any, userName: string, liked: boolean) => {
  const likedBy: string[] = Array.isArray(moment.likedBy) ? moment.likedBy : [];
  const hasLiked = likedBy.some((name) => sameName(name, userName));
  if (hasLiked === liked) return { ...moment, likedBy };
  return {
    ...moment,
    likes: Math.max(0, (Number(moment.likes) || 0) + (liked ? 1 : -1)),
    likedBy: liked ? [...likedBy, userName] : likedBy.filter((name) => !sameName(name, userName)),
  };
};

/** Returns an error for a delete that is not allowed, or null when it is. */
export const deleteMomentError = (moment: any, userName: string): string | null => {
  if (!sameName(moment.user?.name, userName)) return 'You can only delete your own moments.';
  const uploadedAtMs = moment.uploadedAt ? new Date(moment.uploadedAt).getTime() : Number.NaN;
  if (!Number.isNaN(uploadedAtMs) && Date.now() - uploadedAtMs > DELETE_WINDOW_MS) {
    return 'Moments older than 3 days cannot be deleted.';
  }
  return null;
};

export const createChatMessage = (payload: any, user: { name: string; avatar: string }) => ({
  ...payload,
  userName: user.name,
  userAvatar: user.avatar,
  seenBy: [user.name],
});

interface ChatChange {
  message?: any;
  status?: number;
  error?: string;
}

const checkMessageOwner = (message: any, userName: string): ChatChange | null => {
  if (!message) return { status: 404, error: 'Message not found.' };
  if (!sameName(message.userName, userName)) return { status: 403, error: 'You can only modify your own messages.' };
  return null;
};

export const editChatMessage = (message: any, userName: string, text: unknown): ChatChange => {
  const denied = checkMessageOwner(message, userName);
  if (denied) return denied;
  if (message.deletedAt) return { status: 409, error: 'This message was deleted.' };
  const nextText = String(text || '').trim();
  if (!nextText) return { status: 400, error: 'Message text cannot be empty.' };
  return { message: { ...message, text: nextText, editedAt: new Date().toISOString() } };
};

/** Keep only what is needed to show "Message deleted"; drop media, reply and shared-moment content. */
export const deleteChatMessage = (message: any, userName: string): ChatChange => {
  const denied = checkMessageOwner(message, userName);
  if (denied) return denied;
  return {
    message: {
      id: message.id,
      type: 'text',
      text: 'Message deleted',
      sender: message.sender,
      userName: message.userName,
      userAvatar: message.userAvatar,
      timestamp: message.timestamp,
      seenBy: message.seenBy,
      deletedAt: message.deletedAt || new Date().toISOString(),
    },
  };
};

/** Mark everything up to a message as seen, in place. */
export const markSeen = (messages: any[], userName: string, lastSeenMessageId: string) => {
  const index = messages.findIndex((m) => m?.id === lastSeenMessageId);
  let changed = false;
  for (let i = 0; i <= index; i += 1) {
    const message = messages[i];
    if (!message || message.userName === userName) continue;
    const seenBy = Array.isArray(message.seenBy) ? message.seenBy : [];
    if (!seenBy.includes(userName)) {
      message.seenBy = [...seenBy, userName];
      changed = true;
    }
  }
  return { found: index >= 0, changed };
};

export const isMediaType = (mimeType: unknown) => /^(image|video)\//i.test(String(mimeType || ''));

// Upload ids become part of a storage path, so only allow plain id characters.
export const isValidUploadId = (value: string) => /^[A-Za-z0-9-]{8,64}$/.test(value);
