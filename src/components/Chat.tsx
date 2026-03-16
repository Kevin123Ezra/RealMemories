import React, { useState, useRef, useEffect, useMemo } from 'react';
import { Send, User, Image as ImageIcon, ChevronDown } from 'lucide-react';
import { ChatMessage, User as UserType } from '../types';
import { motion, AnimatePresence } from 'motion/react';
import { io, Socket } from 'socket.io-client';

const socket: Socket = io();
const CHAT_CACHE_KEY = 'moments_chat_cache';

interface ChatProps {
  currentUser: UserType;
}

export const Chat: React.FC<ChatProps> = ({ currentUser }) => {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [inputValue, setInputValue] = useState('');
  const [unseenCount, setUnseenCount] = useState(0);
  const [lastSeenMessageId, setLastSeenMessageId] = useState<string | null>(null);
  const [isUploadingMedia, setIsUploadingMedia] = useState(false);
  const [isTabFocused, setIsTabFocused] = useState<boolean>(() => !document.hidden && document.hasFocus());
  const scrollRef = useRef<HTMLDivElement>(null);
  const chatFileRef = useRef<HTMLInputElement>(null);

  const seenStorageKey = useMemo(
    () => `moments_last_seen_chat_${currentUser.name.toLowerCase()}`,
    [currentUser.name],
  );

  const isNearBottom = () => {
    if (!scrollRef.current) return true;
    const { scrollTop, scrollHeight, clientHeight } = scrollRef.current;
    return scrollHeight - (scrollTop + clientHeight) < 48;
  };

  const recalculateUnseen = (list: ChatMessage[], seenId?: string | null) => {
    const resolvedSeenId = seenId ?? localStorage.getItem(seenStorageKey);
    if (!resolvedSeenId) {
      setUnseenCount(list.length);
      return;
    }

    const seenIndex = list.findIndex((m) => m.id === resolvedSeenId);
    setUnseenCount(seenIndex >= 0 ? Math.max(0, list.length - (seenIndex + 1)) : list.length);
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
        byId.set(msg.id, {
          ...existing,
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

  const persistSeen = (messageId: string | null) => {
    if (!messageId) return;
    localStorage.setItem(seenStorageKey, messageId);
    setLastSeenMessageId(messageId);
    setUnseenCount(0);
    socket.emit('chat_seen', {
      userName: currentUser.name,
      lastSeenMessageId: messageId,
    });
  };

  const maybeMarkSeenNow = (list: ChatMessage[]) => {
    if (!isTabFocused) return;
    const last = list[list.length - 1];
    if (!last) return;
    persistSeen(last.id);
  };

  useEffect(() => {
    const syncHistory = async () => {
      try {
        const response = await fetch('/api/chat/messages');
        const history = await response.json();
        const hydrated: ChatMessage[] = (history || []).map((msg: ChatMessage) => normalizeMessage(msg));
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
    const cached: ChatMessage[] = cachedRaw ? JSON.parse(cachedRaw) : [];
    const normalizedCache = cached.map(normalizeMessage);
    if (normalizedCache.length > 0) {
      setMessages(normalizedCache);
      recalculateUnseen(normalizedCache);
    }

    const seenId = localStorage.getItem(seenStorageKey);
    setLastSeenMessageId(seenId);

    void syncHistory();

    const onFocusSync = () => {
      void syncHistory();
    };
    window.addEventListener('focus', onFocusSync);
    document.addEventListener('visibilitychange', onFocusSync);
    socket.on('connect', onFocusSync);

    const timer = setInterval(() => {
      void syncHistory();
    }, 12000);

    return () => {
      window.removeEventListener('focus', onFocusSync);
      document.removeEventListener('visibilitychange', onFocusSync);
      socket.off('connect', onFocusSync);
      clearInterval(timer);
    };
  }, [currentUser.name, seenStorageKey]);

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
    socket.on('receive_message', (message: ChatMessage) => {
      const normalized: ChatMessage = normalizeMessage(message);

      setMessages(prev => [...prev, normalized]);

      if (isNearBottom() && isTabFocused) {
        setTimeout(() => {
          if (scrollRef.current) {
            scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
          }
        }, 0);
        persistSeen(normalized.id);
      } else {
        setUnseenCount(prev => prev + 1);
      }
    });

    socket.on('chat_seen_update', ({ userName, lastSeenMessageId }) => {
      if (!userName || !lastSeenMessageId) return;
      setMessages((prev) => {
        const updated = markSeenUpTo(prev, userName, lastSeenMessageId);
        localStorage.setItem(CHAT_CACHE_KEY, JSON.stringify(updated));
        return updated;
      });
    });

    return () => {
      socket.off('receive_message');
      socket.off('chat_seen_update');
    };
  }, [isTabFocused, currentUser.name]);

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputValue.trim()) return;

    const newMessage: ChatMessage = {
      id: Date.now().toString(),
      text: inputValue,
      type: 'text',
      sender: 'user',
      userName: currentUser.name,
      userAvatar: currentUser.avatar,
      timestamp: new Date().toISOString(),
      seenBy: [currentUser.name],
    };

    setMessages(prev => [...prev, newMessage]);
    socket.emit('send_message', newMessage);
    persistSeen(newMessage.id);
    setInputValue('');

    setTimeout(() => {
      if (scrollRef.current) {
        scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
      }
    }, 0);
  };

  const handleSendMedia = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/') && !file.type.startsWith('video/')) {
      alert('Please upload an image or video.');
      return;
    }

    setIsUploadingMedia(true);
    try {
      const formData = new FormData();
      formData.append('file', file);

      const response = await fetch('/api/upload', {
        method: 'POST',
        body: formData,
      });

      if (!response.ok) throw new Error('Upload failed');
      const data = await response.json();

      const mediaMessage: ChatMessage = {
        id: `${Date.now()}-media`,
        type: file.type.startsWith('video/') ? 'video' : 'image',
        mediaUrl: data.url,
        text: inputValue.trim() || undefined,
        sender: 'user',
        userName: currentUser.name,
        userAvatar: currentUser.avatar,
        timestamp: new Date().toISOString(),
        seenBy: [currentUser.name],
      };

      setMessages(prev => [...prev, mediaMessage]);
      socket.emit('send_message', mediaMessage);
      persistSeen(mediaMessage.id);
      setInputValue('');
      setTimeout(() => {
        if (scrollRef.current) {
          scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
        }
      }, 0);
    } catch (err) {
      console.error('Failed to upload chat media:', err);
      alert('Failed to send media in chat.');
    } finally {
      setIsUploadingMedia(false);
      e.target.value = '';
    }
  };

  const handleScroll = () => {
    if (!isTabFocused || !isNearBottom()) return;
    const lastMessage = messages[messages.length - 1];
    if (lastMessage) {
      persistSeen(lastMessage.id);
    }
  };

  const jumpToLatest = () => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
    const lastMessage = messages[messages.length - 1];
    if (lastMessage) persistSeen(lastMessage.id);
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
                <div 
                  className={`max-w-[80%] px-4 py-3 rounded-2xl text-sm ${
                    msg.sender === 'user' 
                      ? 'bg-white text-black font-medium rounded-tr-none' 
                      : 'bg-white/10 text-white border border-white/10 rounded-tl-none'
                  }`}
                >
                  {msg.type === 'image' && msg.mediaUrl && (
                    <img src={msg.mediaUrl} alt="chat upload" className="w-full max-w-[220px] rounded-xl mb-2" />
                  )}
                  {msg.type === 'video' && msg.mediaUrl && (
                    <video src={msg.mediaUrl} controls className="w-full max-w-[220px] rounded-xl mb-2" />
                  )}
                  {msg.text}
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
