import React, { useState, useRef, useEffect, useLayoutEffect, useMemo } from 'react';
import { Send, User, Image as ImageIcon, ChevronDown, Reply, Pencil, Trash2, X, MoreHorizontal } from 'lucide-react';
import { ChatMessage, User as UserType } from '../types';
import { motion, AnimatePresence } from 'motion/react';
import { MAX_MEDIA_UPLOAD_BYTES, uploadMediaFile } from '../upload';
import { apiFetch } from '../api';

const CHAT_CACHE_KEY = 'moments_chat_cache';

interface ChatProps {
  currentUser: UserType;
}

export const Chat: React.FC<ChatProps> = ({ currentUser }) => {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [inputValue, setInputValue] = useState('');
  const [unseenCount, setUnseenCount] = useState(0);
  const [isUploadingMedia, setIsUploadingMedia] = useState(false);
  const [isTabFocused, setIsTabFocused] = useState<boolean>(() => !document.hidden && document.hasFocus());
  const [replyTarget, setReplyTarget] = useState<ChatMessage | null>(null);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editingValue, setEditingValue] = useState('');
  const [activeMenuId, setActiveMenuId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const chatFileRef = useRef<HTMLInputElement>(null);
  const stickToBottomRef = useRef(true);
  const lastSavedSeenIdRef = useRef<string | null>(null);

  const seenStorageKey = useMemo(
    () => `moments_last_seen_chat_${currentUser.name.toLowerCase()}`,
    [currentUser.name],
  );

  const isNearBottom = () => {
    if (!scrollRef.current) return true;
    const { scrollTop, scrollHeight, clientHeight } = scrollRef.current;
    return scrollHeight - (scrollTop + clientHeight) < 48;
  };

  const scrollToBottom = () => {
    stickToBottomRef.current = true;
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  };

  const keepAtBottom = () => {
    if (stickToBottomRef.current) scrollToBottom();
  };

  const recalculateUnseen = (list: ChatMessage[], seenId?: string | null) => {
    const resolvedSeenId = seenId ?? localStorage.getItem(seenStorageKey);
    const seenIndex = list.findIndex((m) => m.id === resolvedSeenId);
    setUnseenCount(list.slice(seenIndex + 1).filter((m) => m.userName !== currentUser.name).length);
  };

  const normalizeMessage = (msg: ChatMessage): ChatMessage => ({
    ...msg,
    sender: msg.userName === currentUser.name ? 'user' : 'other',
    seenBy: Array.isArray(msg.seenBy) ? msg.seenBy : (msg.userName ? [msg.userName] : []),
  });

  const mergeMessages = (a: ChatMessage[], b: ChatMessage[]) => {
    const byId = new Map<string, ChatMessage>();
    [...a, ...b].forEach((msg) => {
      if (!msg?.id) return;
      const existing = byId.get(msg.id);
      if (!existing) {
        byId.set(msg.id, msg);
      } else {
        // The newer copy replaces the old one completely, so removed content does not linger.
        byId.set(msg.id, {
          ...msg,
          seenBy: Array.from(new Set([...(existing.seenBy || []), ...(msg.seenBy || [])])),
        });
      }
    });

    return Array.from(byId.values()).sort(
      (x, y) => new Date(x.timestamp).getTime() - new Date(y.timestamp).getTime(),
    );
  };

  const markSeenUpTo = (list: ChatMessage[], userName: string, targetId: string) => {
    const idx = list.findIndex((m) => m.id === targetId);
    if (idx < 0) return list;

    return list.map((msg, i) => {
      if (i > idx || msg.userName === userName) return msg;
      const seenBy = msg.seenBy || [];
      if (seenBy.includes(userName)) return msg;
      return { ...msg, seenBy: [...seenBy, userName] };
    });
  };

  const persistSeen = async (messageId: string | null) => {
    if (!messageId) return;
    localStorage.setItem(seenStorageKey, messageId);
    setUnseenCount(0);
    if (lastSavedSeenIdRef.current === messageId) return;
    try {
      const { found } = await apiFetch<{ found: boolean }>('/api/chat/seen', {
        method: 'POST',
        body: JSON.stringify({ lastSeenMessageId: messageId }),
      });
      if (found) lastSavedSeenIdRef.current = messageId;
    } catch {
      // Best effort only.
    }
  };

  const maybeMarkSeenNow = (list: ChatMessage[]) => {
    if (!isTabFocused) return;
    const last = list[list.length - 1];
    if (!last) return;
    void persistSeen(last.id);
  };

  const summarizeReply = (msg: ChatMessage) => {
    if (msg.deletedAt) return 'Message deleted';
    if (msg.type === 'image') return 'Image';
    if (msg.type === 'video') return 'Video';
    return (msg.text || '').trim() || 'Message';
  };

  const startEditing = (msg: ChatMessage) => {
    setEditingMessageId(msg.id);
    setEditingValue(msg.text || '');
  };

  const cancelEditing = () => {
    setEditingMessageId(null);
    setEditingValue('');
  };

  const saveEdit = async (messageId: string) => {
    const nextText = editingValue.trim();
    if (!nextText) return;

    try {
      const payload = await apiFetch(`/api/chat/messages/${encodeURIComponent(messageId)}`, {
        method: 'PUT',
        body: JSON.stringify({ text: nextText }),
      });
      const updated = normalizeMessage(payload.message as ChatMessage);
      setMessages((prev) => prev.map((m) => (m.id === messageId ? updated : m)));
      cancelEditing();
    } catch (err) {
      console.error('Failed to edit message:', err);
      alert('Failed to edit message.');
    }
  };

  const deleteMessage = async (messageId: string) => {
    try {
      const payload = await apiFetch(`/api/chat/messages/${encodeURIComponent(messageId)}`, { method: 'DELETE' });
      const updated = normalizeMessage(payload.message as ChatMessage);
      setMessages((prev) => prev.map((m) => (m.id === messageId ? updated : m)));
      if (replyTarget?.id === messageId) {
        setReplyTarget(null);
      }
      if (editingMessageId === messageId) {
        cancelEditing();
      }
    } catch (err) {
      console.error('Failed to delete message:', err);
      alert('Failed to delete message.');
    }
  };

  useEffect(() => {
    const syncHistory = async () => {
      try {
        const history = await apiFetch<ChatMessage[]>('/api/chat/messages');
        const hydrated: ChatMessage[] = history.map((msg: ChatMessage) => normalizeMessage(msg));
        setMessages((prev) => {
          const merged = mergeMessages(prev, hydrated);
          localStorage.setItem(CHAT_CACHE_KEY, JSON.stringify(merged));
          recalculateUnseen(merged);
          return merged;
        });
      } catch (err) {
        console.error('Failed to load chat history:', err);
      }
    };

    const cachedRaw = localStorage.getItem(CHAT_CACHE_KEY);
    let cached: ChatMessage[] = [];
    try {
      const parsed = JSON.parse(cachedRaw || '[]');
      if (Array.isArray(parsed)) cached = parsed;
    } catch {
      localStorage.removeItem(CHAT_CACHE_KEY);
    }
    const normalizedCache = cached.map(normalizeMessage);
    if (normalizedCache.length > 0) {
      setMessages(normalizedCache);
      recalculateUnseen(normalizedCache);
    }

    void syncHistory();

    const onFocusSync = async () => {
      void syncHistory();
      const latestSeen = localStorage.getItem(seenStorageKey);
      if (latestSeen) {
        await persistSeen(latestSeen);
      }
    };
    window.addEventListener('focus', onFocusSync);
    document.addEventListener('visibilitychange', onFocusSync);

    // A hidden tab catches up through the visibilitychange listener.
    const timer = setInterval(() => {
      if (!document.hidden) void syncHistory();
    }, 3000);

    const onLocalMessage = (event: Event) => {
      const detail = (event as CustomEvent<ChatMessage>).detail;
      if (!detail?.id) return;
      const normalized = normalizeMessage(detail);
      setMessages((prev) => mergeMessages(prev, [normalized]));
      stickToBottomRef.current = true;
      void persistSeen(normalized.id);
    };
    window.addEventListener('moments-chat-message-sent', onLocalMessage as EventListener);

    return () => {
      window.removeEventListener('focus', onFocusSync);
      document.removeEventListener('visibilitychange', onFocusSync);
      clearInterval(timer);
      window.removeEventListener('moments-chat-message-sent', onLocalMessage as EventListener);
    };
  }, [currentUser.name, seenStorageKey]);

  // Open at the newest message and follow new ones, unless the user has scrolled up.
  useLayoutEffect(keepAtBottom, [messages]);

  useEffect(() => {
    localStorage.setItem(CHAT_CACHE_KEY, JSON.stringify(messages));
  }, [messages]);

  useEffect(() => {
    const updateFocus = () => {
      const focused = !document.hidden && document.hasFocus();
      setIsTabFocused(focused);
    };

    window.addEventListener('focus', updateFocus);
    window.addEventListener('blur', updateFocus);
    document.addEventListener('visibilitychange', updateFocus);

    return () => {
      window.removeEventListener('focus', updateFocus);
      window.removeEventListener('blur', updateFocus);
      document.removeEventListener('visibilitychange', updateFocus);
    };
  }, []);

  useEffect(() => {
    maybeMarkSeenNow(messages);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isTabFocused, messages.length]);

  useEffect(() => {
    const closeMenu = () => setActiveMenuId(null);
    window.addEventListener('click', closeMenu);
    return () => window.removeEventListener('click', closeMenu);
  }, []);

  // Show the message right away, and take it back if the server did not save it.
  const sendMessage = async (message: ChatMessage) => {
    stickToBottomRef.current = true;
    setMessages((prev) => [...prev, message]);
    try {
      await apiFetch('/api/chat/messages', { method: 'POST', body: JSON.stringify(message) });
    } catch (err) {
      setMessages((prev) => prev.filter((m) => m.id !== message.id));
      throw err;
    }
    void persistSeen(message.id);
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputValue.trim()) return;

    const replyPayload = replyTarget
      ? {
          id: replyTarget.id,
          userName: replyTarget.userName,
          text: summarizeReply(replyTarget),
          type: replyTarget.type,
        }
      : undefined;

    const newMessage: ChatMessage = {
      id: Date.now().toString(),
      text: inputValue,
      type: 'text',
      replyTo: replyPayload,
      sender: 'user',
      userName: currentUser.name,
      timestamp: new Date().toISOString(),
      seenBy: [currentUser.name],
    };

    setInputValue('');
    setReplyTarget(null);
    try {
      await sendMessage(newMessage);
    } catch (err) {
      console.error('Failed to send message:', err);
      setInputValue((current) => current || newMessage.text || '');
      setReplyTarget((current) => current || replyTarget);
      alert(err instanceof Error ? err.message : 'Failed to send message.');
    }
  };

  const handleSendMedia = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/') && !file.type.startsWith('video/')) {
      alert('Please upload an image or video.');
      return;
    }
    if (file.size > MAX_MEDIA_UPLOAD_BYTES) {
      alert(`File is too large. Maximum upload size is ${Math.round(MAX_MEDIA_UPLOAD_BYTES / (1024 * 1024))}MB.`);
      e.target.value = '';
      return;
    }

    setIsUploadingMedia(true);
    try {
      const uploadJson = await uploadMediaFile(file, 'chat');
      const mediaUrl = String(uploadJson.url || '');
      if (!mediaUrl) {
        throw new Error('Upload response did not include a media URL.');
      }

      const replyPayload = replyTarget
        ? {
            id: replyTarget.id,
            userName: replyTarget.userName,
            text: summarizeReply(replyTarget),
            type: replyTarget.type,
          }
        : undefined;

      const mediaMessage: ChatMessage = {
        id: `${Date.now()}-media`,
        type: file.type.startsWith('video/') ? 'video' : 'image',
        mediaUrl,
        text: inputValue.trim() || undefined,
        replyTo: replyPayload,
        sender: 'user',
        userName: currentUser.name,
        timestamp: new Date().toISOString(),
        seenBy: [currentUser.name],
      };

      await sendMessage(mediaMessage);
      setInputValue('');
      setReplyTarget(null);
    } catch (err) {
      console.error('Failed to upload chat media:', err);
      alert(err instanceof Error ? err.message : 'Failed to send media in chat.');
    } finally {
      setIsUploadingMedia(false);
      e.target.value = '';
    }
  };

  const handleScroll = () => {
    stickToBottomRef.current = isNearBottom();
    if (!isTabFocused || !isNearBottom()) return;
    const lastMessage = messages[messages.length - 1];
    if (lastMessage) {
      void persistSeen(lastMessage.id);
    }
  };

  const jumpToLatest = () => {
    scrollToBottom();
    const lastMessage = messages[messages.length - 1];
    if (lastMessage) void persistSeen(lastMessage.id);
  };

  return (
    <div className="flex flex-col h-full bg-black/40 backdrop-blur-2xl border-l border-white/10 w-full max-w-md">
      <div className="p-6 border-b border-white/10 flex items-center gap-3">
        <div className="w-10 h-10 rounded-full bg-gradient-to-tr from-emerald-400 to-cyan-400 flex items-center justify-center">
          <User size={20} className="text-black" />
        </div>
        <div>
          <h2 className="text-white font-bold tracking-tight">Live Discussion</h2>
          <p className="text-white/40 text-xs uppercase tracking-widest font-medium">
            {unseenCount > 0 ? `${unseenCount} new messages` : 'Real-time Chat'}
          </p>
        </div>
      </div>

      <div 
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto p-6 space-y-4 no-scrollbar"
      >
        <AnimatePresence initial={false}>
          {messages.length === 0 ? (
            <div className="h-full flex items-center justify-center text-white/20 text-sm italic">
              No messages yet. Start the conversation.
            </div>
          ) : (
            messages.map((msg) => (
              <motion.div
                key={msg.id}
                initial={{ opacity: 0, y: 10, scale: 0.95 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                className={`flex flex-col ${msg.sender === 'user' ? 'items-end' : 'items-start'}`}
              >
                {msg.userName && msg.sender === 'other' && (
                  <span className="text-[10px] text-white/20 uppercase tracking-widest font-bold mb-1 ml-2">
                    {msg.userName}
                  </span>
                )}
                <div className={`relative flex max-w-full items-start gap-2 ${msg.sender === 'user' ? 'flex-row-reverse' : 'flex-row'}`}>
                  <div 
                    className={`max-w-[80%] min-w-0 [overflow-wrap:anywhere] px-4 py-3 rounded-2xl text-sm ${
                      msg.sender === 'user' 
                        ? 'bg-white text-black font-medium rounded-tr-none' 
                        : 'bg-white/10 text-white border border-white/10 rounded-tl-none'
                    }`}
                  >
                    {msg.replyTo && (
                      <div className={`mb-2 rounded-lg px-2 py-1 text-[11px] ${msg.sender === 'user' ? 'bg-black/10 text-black/70' : 'bg-white/10 text-white/70'}`}>
                        <div className="uppercase tracking-widest text-[9px] font-bold opacity-70">Replying to {msg.replyTo.userName || 'message'}</div>
                        <div className="truncate">{msg.replyTo.text || (msg.replyTo.type === 'video' ? 'Video' : msg.replyTo.type === 'image' ? 'Image' : 'Message')}</div>
                      </div>
                    )}
                    {msg.type === 'image' && msg.mediaUrl && (
                      <img src={msg.mediaUrl} alt="chat upload" onLoad={keepAtBottom} className="w-full max-w-[220px] rounded-xl mb-2" />
                    )}
                    {msg.type === 'video' && msg.mediaUrl && (
                      <video src={msg.mediaUrl} controls onLoadedMetadata={keepAtBottom} className="w-full max-w-[220px] rounded-xl mb-2" />
                    )}
                    {msg.sharedMomentId && (
                      <button
                        type="button"
                        onClick={() => {
                          window.dispatchEvent(new CustomEvent('moments-open-shared-moment', {
                            detail: { momentId: msg.sharedMomentId },
                          }));
                        }}
                        className={`mb-2 w-full rounded-xl border px-3 py-2 text-left ${msg.sender === 'user' ? 'border-black/20 bg-black/10 text-black hover:bg-black/15' : 'border-white/15 bg-white/5 text-white hover:bg-white/10'}`}
                      >
                        <p className="text-[9px] uppercase tracking-[0.2em] opacity-70 font-bold">Gallery Shortcut</p>
                        <p className="text-xs font-medium mt-1 truncate">{msg.sharedMomentDescription || 'Open shared moment in main panel'}</p>
                        {msg.sharedMomentLocation && (
                          <p className="text-[10px] mt-1 opacity-70 truncate">{msg.sharedMomentLocation}</p>
                        )}
                      </button>
                    )}
                    {editingMessageId === msg.id ? (
                      <div className="space-y-2">
                        <input
                          type="text"
                          value={editingValue}
                          onChange={(e) => setEditingValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void saveEdit(msg.id);
                            if (e.key === 'Escape') cancelEditing();
                          }}
                          autoFocus
                          className={`w-full rounded-lg px-2 py-1 text-sm outline-none ${msg.sender === 'user' ? 'bg-black/10 text-black' : 'bg-white/10 text-white border border-white/20'}`}
                        />
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={cancelEditing}
                            className={`text-[10px] uppercase tracking-widest ${msg.sender === 'user' ? 'text-black/60' : 'text-white/60'}`}
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={() => saveEdit(msg.id)}
                            className={`text-[10px] uppercase tracking-widest font-bold ${msg.sender === 'user' ? 'text-black' : 'text-white'}`}
                          >
                            Save
                          </button>
                        </div>
                    </div>
                    ) : (
                      <>
                        <span className={msg.deletedAt ? 'italic opacity-60' : ''}>{msg.text}</span>
                        {msg.editedAt && !msg.deletedAt && (
                          <span className="block mt-1 text-[9px] uppercase tracking-widest opacity-50">Edited</span>
                        )}
                      </>
                    )}
                  </div>
                  <div className="relative pt-1">
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        setActiveMenuId((prev) => (prev === msg.id ? null : msg.id));
                      }}
                      className="w-8 h-8 rounded-full flex items-center justify-center text-white/35 hover:text-white/80 hover:bg-white/5 transition-colors"
                      title="Message options"
                    >
                      <MoreHorizontal size={15} />
                    </button>
                    {activeMenuId === msg.id && (
                      <div
                        className={`absolute top-9 z-30 min-w-[132px] rounded-2xl border border-white/10 bg-zinc-950/95 p-2 shadow-2xl backdrop-blur-xl ${msg.sender === 'user' ? 'right-0' : 'left-0'}`}
                        onClick={(event) => event.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setReplyTarget(msg);
                            cancelEditing();
                            setActiveMenuId(null);
                          }}
                          className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-xs text-white/80 hover:bg-white/5"
                        >
                          <Reply size={13} /> Reply
                        </button>
                        {msg.userName === currentUser.name && !msg.deletedAt && msg.type === 'text' && (
                          <button
                            type="button"
                            onClick={() => {
                              startEditing(msg);
                              setActiveMenuId(null);
                            }}
                            className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-xs text-white/80 hover:bg-white/5"
                          >
                            <Pencil size={13} /> Edit
                          </button>
                        )}
                        {msg.userName === currentUser.name && !msg.deletedAt && (
                          <button
                            type="button"
                            onClick={() => {
                              void deleteMessage(msg.id);
                              setActiveMenuId(null);
                            }}
                            className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-xs text-red-300 hover:bg-white/5"
                          >
                            <Trash2 size={13} /> Delete
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
                {msg.sender === 'user' && (
                  <span className="mt-1 text-[9px] uppercase tracking-widest text-white/30">
                    {(() => {
                      const seenByOthers = (msg.seenBy || []).filter((name) => name !== currentUser.name);
                      if (seenByOthers.length === 0) return 'Sent';
                      if (seenByOthers.length === 1) return `Seen by ${seenByOthers[0]}`;
                      return `Seen by ${seenByOthers.length} people`;
                    })()}
                  </span>
                )}
              </motion.div>
            ))
          )}
        </AnimatePresence>

        {unseenCount > 0 && (
          <button
            onClick={jumpToLatest}
            className="sticky bottom-4 mx-auto flex items-center gap-2 bg-white text-black text-[10px] uppercase tracking-widest font-bold px-4 py-2 rounded-full"
          >
            <ChevronDown size={14} />
            {unseenCount} New
          </button>
        )}
      </div>

      <form onSubmit={handleSend} className="p-6 border-t border-white/10">
        {replyTarget && (
          <div className="mb-3 rounded-xl border border-white/10 bg-white/5 px-3 py-2 flex items-start justify-between gap-3">
            <div>
              <p className="text-[9px] uppercase tracking-widest text-white/40 font-bold">Replying to {replyTarget.userName || 'message'}</p>
              <p className="text-xs text-white/70 truncate max-w-[240px]">{summarizeReply(replyTarget)}</p>
            </div>
            <button
              type="button"
              onClick={() => setReplyTarget(null)}
              className="text-white/40 hover:text-white"
            >
              <X size={14} />
            </button>
          </div>
        )}
        <div className="relative">
          <input
            ref={chatFileRef}
            type="file"
            accept="image/*,video/*"
            className="hidden"
            onChange={handleSendMedia}
          />
          <button
            type="button"
            onClick={() => chatFileRef.current?.click()}
            className="absolute left-2 top-1/2 -translate-y-1/2 w-10 h-10 border border-white/15 rounded-full flex items-center justify-center text-white/60 hover:text-white"
            title="Send photo or video"
            disabled={isUploadingMedia}
          >
            <ImageIcon size={16} />
          </button>
          <input 
            type="text"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            placeholder="Type a message..."
            className="w-full bg-white/5 border border-white/10 rounded-full py-4 pl-14 pr-14 text-white placeholder:text-white/20 focus:outline-none focus:border-white/40 transition-colors"
          />
          <button 
            type="submit"
            disabled={!inputValue.trim()}
            className="absolute right-2 top-1/2 -translate-y-1/2 w-10 h-10 bg-white rounded-full flex items-center justify-center text-black hover:scale-105 transition-transform"
          >
            <Send size={18} />
          </button>
        </div>
      </form>
    </div>
  );
};
