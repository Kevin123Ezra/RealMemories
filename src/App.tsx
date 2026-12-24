import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { MomentCard } from './components/MomentCard';
import { Chat } from './components/Chat';
import { LoginPage } from './components/LoginPage';
import { Search, PlusSquare, X, Upload, MapPin as MapPinIcon, MessageSquare, LogOut, Image as ImageIcon, Video as VideoIcon, HardDrive, ChevronUp, ChevronDown } from 'lucide-react';
import { Moment, User } from './types';
import { motion, AnimatePresence } from 'motion/react';
import { MAX_MEDIA_UPLOAD_BYTES, uploadMediaFile } from './upload';
import { isValidMoment } from './validation';
import { AUTH_EXPIRED_EVENT, apiFetch } from './api';
import { createAvatar } from './image';

const PROFILE_OVERRIDES_KEY = 'moments_profile_overrides';
const SEEN_IDS_KEY = (userName: string) => `moments_seen_ids_${userName.toLowerCase()}`;
const FEED_MEDIA_PRELOAD_DISTANCE = 5;
const FEED_MEDIA_LOOKBEHIND = 1;
const FEED_SCROLL_IDLE_MS = 90;
const FEED_END_REFRESH_COOLDOWN_MS = 4000;

const shuffleArray = <T,>(arr: T[]): T[] => {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
};

const fetchMoments = async (): Promise<Moment[]> => {
  const data = await apiFetch('/api/moments');
  if (!Array.isArray(data)) throw new Error('Unexpected moments response.');

  const valid = data.filter(isValidMoment) as Moment[];
  if (valid.length !== data.length) {
    console.warn(`Skipped ${data.length - valid.length} invalid moment(s).`);
  }
  return valid;
};

// Local calendar day as YYYY-MM-DD. toISOString() would give the UTC day instead.
const toDateKey = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const todayString = () => toDateKey(new Date());

interface StorageUsage {
  provider?: string;
  usedBytes: number;
  quotaBytes: number;
  remainingBytes: number;
}

const STORAGE_LABELS: Record<string, string> = {
  r2: 'Cloudflare R2 media usage',
  supabase: 'Supabase media usage',
  local: 'Local uploads folder',
};

const formatBytes = (bytes: number) => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / (1024 ** exponent);
  return `${value.toFixed(exponent === 0 ? 0 : 1)} ${units[exponent]}`;
};

export default function App() {
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [isRestoringSession, setIsRestoringSession] = useState(() => !!localStorage.getItem('moments_token'));
  const [isLoadingMoments, setIsLoadingMoments] = useState(true);
  const [activeVideoIndex, setActiveVideoIndex] = useState(0);
  const [uploadedMoments, setUploadedMoments] = useState<Moment[]>([]);
  const [isUploadModalOpen, setIsUploadModalOpen] = useState(false);
  const [uploadType, setUploadType] = useState<'video' | 'image' | 'mixed'>('video');
  const [isChatOpen, setIsChatOpen] = useState(false);
  const [viewMode, setViewMode] = useState<'feed' | 'gallery'>('feed');
  const [filterType, setFilterType] = useState<'all' | 'video' | 'image'>('all');
  const [uploadFiles, setUploadFiles] = useState<File[]>([]);
  const [uploadDescription, setUploadDescription] = useState('');
  const [uploadLocation, setUploadLocation] = useState('');
  const [uploadDate, setUploadDate] = useState(todayString());
  const [dateInputMode, setDateInputMode] = useState<'auto' | 'manual'>('manual');
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);
  const [isStorageModalOpen, setIsStorageModalOpen] = useState(false);
  const [gallerySortBy, setGallerySortBy] = useState<'date' | 'location'>('date');
  const [galleryMediaFilter, setGalleryMediaFilter] = useState<'all' | 'video' | 'image'>('all');
  const [slideDirection, setSlideDirection] = useState<1 | -1>(1);
  const [storageUsage, setStorageUsage] = useState<StorageUsage | null>(null);
  const [storageError, setStorageError] = useState('');
  const [unreadChatCount, setUnreadChatCount] = useState(0);
  const [feedStatusNotice, setFeedStatusNotice] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const profileFileInputRef = useRef<HTMLInputElement>(null);
  const scrollIdleTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const navigationLockRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const feedNoticeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollSessionStartIndexRef = useRef<number | null>(null);
  const programmaticScrollTargetRef = useRef<number | null>(null);
  const touchStartYRef = useRef<number | null>(null);
  const touchStartIndexRef = useRef<number | null>(null);
  const lastEndRefreshAtRef = useRef(0);
  const [feedOrder, setFeedOrder] = useState<Moment[]>([]);
  const [seenIds, setSeenIds] = useState<Set<string>>(new Set());
  const [feedOrderInitialized, setFeedOrderInitialized] = useState(false);
  const [isFeedScrolling, setIsFeedScrolling] = useState(false);
  const [feedRenderEpoch, setFeedRenderEpoch] = useState(0);
  const [pendingScroll, setPendingScroll] = useState<{ index: number; behavior: 'auto' | 'smooth' } | null>(null);

  // Scrolls the feed from code. handleScroll ignores the cards passed on the way to the target.
  const scrollFeedTo = (index: number, behavior: 'auto' | 'smooth') => {
    const container = containerRef.current;
    if (!container) return;
    if (scrollIdleTimeoutRef.current) {
      clearTimeout(scrollIdleTimeoutRef.current);
      scrollIdleTimeoutRef.current = null;
    }
    scrollSessionStartIndexRef.current = null;
    const top = index * container.clientHeight;
    programmaticScrollTargetRef.current = Math.abs(container.scrollTop - top) > 2 ? index : null;
    container.scrollTo({ top, behavior });
  };

  const getCurrentFeedIndexFromScroll = () => {
    if (programmaticScrollTargetRef.current !== null) return programmaticScrollTargetRef.current;
    if (!containerRef.current) return activeVideoIndex;
    const viewportHeight = containerRef.current.clientHeight;
    if (viewportHeight <= 0) return activeVideoIndex;

    const rawIndex = Math.round(containerRef.current.scrollTop / viewportHeight);
    if (!Number.isFinite(rawIndex)) return activeVideoIndex;

    return Math.max(0, Math.min(rawIndex, Math.max(0, feedMoments.length - 1)));
  };

  const fetchStorageUsage = async () => {
    try {
      setStorageUsage(await apiFetch<StorageUsage>('/api/storage/usage'));
      setStorageError('');
    } catch (err) {
      setStorageError(err instanceof Error ? err.message : 'Could not load storage usage.');
    }
  };

  const showFeedNotice = (message: string, durationMs = 1800) => {
    setFeedStatusNotice(message);
    if (feedNoticeTimeoutRef.current) {
      clearTimeout(feedNoticeTimeoutRef.current);
    }
    feedNoticeTimeoutRef.current = setTimeout(() => {
      setFeedStatusNotice('');
      feedNoticeTimeoutRef.current = null;
    }, durationMs);
  };

  const rebuildFeedOrder = (moments: Moment[], seenSet: Set<string>) => {
    const unseen = moments.filter((moment) => !seenSet.has(moment.id));
    const seen = moments.filter((moment) => seenSet.has(moment.id));
    return [...shuffleArray(unseen), ...shuffleArray(seen)];
  };

  const handleStorageClick = () => {
    setIsStorageModalOpen(true);
    void fetchStorageUsage();
  };

  const handleShareMomentToChat = async (moment: Moment) => {
    if (!currentUser) return;

    const sharedMessage = {
      id: `${Date.now()}-share`,
      type: 'text',
      text: 'Shared a moment shortcut from gallery',
      sharedMomentId: moment.id,
      sharedMomentType: moment.type,
      sharedMomentDescription: moment.description,
      sharedMomentLocation: moment.location,
      sender: 'user',
      userName: currentUser.name,
      timestamp: new Date().toISOString(),
      seenBy: [currentUser.name],
    };

    try {
      setIsChatOpen(true);
      await apiFetch('/api/chat/messages', { method: 'POST', body: JSON.stringify(sharedMessage) });
      window.dispatchEvent(new CustomEvent('moments-chat-message-sent', { detail: sharedMessage }));
    } catch (err) {
      console.error('Failed to share moment to chat:', err);
      alert('Failed to share this moment to chat.');
    }
  };

  const resetFeedView = () => {
    setViewMode('feed');
    setFilterType('all');
    setSearchQuery('');
    setIsSearchOpen(false);
    setIsProfileModalOpen(false);
    setIsStorageModalOpen(false);
    setIsUploadModalOpen(false);
    setActiveVideoIndex(0);

    requestAnimationFrame(() => scrollFeedTo(0, 'smooth'));
  };

  const refreshHomeFeed = async (options?: { preserveSeen?: boolean }) => {
    const latest = await fetchMoments();
    const preserveSeen = options?.preserveSeen ?? false;
    const nextSeenSet = preserveSeen && currentUser
      ? new Set<string>(JSON.parse(localStorage.getItem(SEEN_IDS_KEY(currentUser.name)) || '[]'))
      : new Set<string>();

    setUploadedMoments(latest);
    setSeenIds(nextSeenSet);
    setFeedOrder(rebuildFeedOrder(latest, nextSeenSet));
    setFeedOrderInitialized(true);
    setActiveVideoIndex(0);
    setFeedRenderEpoch((prev) => prev + 1);
    return latest;
  };

  const handleHomeClick = async () => {
    resetFeedView();
    setFeedRenderEpoch((prev) => prev + 1);

    try {
      await Promise.all([refreshHomeFeed(), fetchStorageUsage()]);
    } catch (err) {
      console.error('Failed to refresh home feed:', err);
      showFeedNotice('Could not refresh feed.');
    }
  };

  const refreshFeedAtEnd = async () => {
    const now = Date.now();
    if (now - lastEndRefreshAtRef.current < FEED_END_REFRESH_COOLDOWN_MS) {
      return;
    }

    lastEndRefreshAtRef.current = now;
    showFeedNotice('You reached the end. Reloading feed...', 2200);

    try {
      await refreshHomeFeed({ preserveSeen: true });
      requestAnimationFrame(() => scrollFeedTo(0, 'auto'));
    } catch (err) {
      console.error('Failed to refresh feed at end:', err);
      showFeedNotice('Could not refresh feed.', 1800);
    }
  };

  const refreshUnreadChatCount = async () => {
    if (!currentUser) return;

    try {
      const messages = await apiFetch<Array<{ id?: string; userName?: string }>>('/api/chat/messages');
      const seenId = localStorage.getItem(`moments_last_seen_chat_${currentUser.name.toLowerCase()}`);

      // With no seen message (index -1) every message from someone else is unread.
      const seenIndex = messages.findIndex((message) => message.id === seenId);
      setUnreadChatCount(messages.slice(seenIndex + 1).filter((message) => message.userName !== currentUser.name).length);
    } catch {
      // Best effort badge update.
    }
  };

  const getAvatarOverride = (userName: string): string | null => {
    try {
      const raw = localStorage.getItem(PROFILE_OVERRIDES_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Record<string, string>;
      return parsed[userName.toLowerCase()] || null;
    } catch {
      return null;
    }
  };

  const saveAvatarOverride = (userName: string, avatar: string) => {
    try {
      const raw = localStorage.getItem(PROFILE_OVERRIDES_KEY);
      const parsed = raw ? (JSON.parse(raw) as Record<string, string>) : {};
      parsed[userName.toLowerCase()] = avatar;
      localStorage.setItem(PROFILE_OVERRIDES_KEY, JSON.stringify(parsed));
    } catch (err) {
      console.error('Failed to persist avatar override:', err);
    }
  };

  const filteredMoments = uploadedMoments.filter(moment => {
    const matchesSearch = moment.description.toLowerCase().includes(searchQuery.toLowerCase()) ||
                         moment.location.toLowerCase().includes(searchQuery.toLowerCase());
    const matchesFilter = filterType === 'all' || moment.type === filterType;
    return matchesSearch && matchesFilter;
  });

  // Feed uses a stable randomized order: unseen first (shuffled), then seen (shuffled).
  // Empty until feedOrder is initialized: scroll snapping follows a card when the list is reordered,
  // so showing the unshuffled list first would open the feed at a random position.
  const feedMoments = feedOrder.filter(moment => {
    const matchesSearch = moment.description.toLowerCase().includes(searchQuery.toLowerCase()) ||
                         moment.location.toLowerCase().includes(searchQuery.toLowerCase());
    const matchesFilter = filterType === 'all' || moment.type === filterType;
    return matchesSearch && matchesFilter;
  });

  const galleryMoments = filteredMoments
    .filter((moment) => galleryMediaFilter === 'all' || moment.type === galleryMediaFilter)
    .sort((a, b) => {
      if (gallerySortBy === 'date') {
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      }
      return a.location.localeCompare(b.location);
    });

  const galleryLocationGroups = galleryMoments.reduce((acc, moment) => {
    const key = (moment.location || 'Unknown Location').trim() || 'Unknown Location';
    if (!acc[key]) acc[key] = [];
    acc[key].push(moment);
    return acc;
  }, {} as Record<string, Moment[]>);

  const galleryDateGroups = Object.entries(
    galleryMoments.reduce((acc, moment) => {
      const dateKey = toDateKey(new Date(moment.createdAt));
      if (!acc[dateKey]) acc[dateKey] = [];
      acc[dateKey].push(moment);
      return acc;
    }, {} as Record<string, Moment[]>),
  ).sort((a, b) => new Date(b[0]).getTime() - new Date(a[0]).getTime());

  const openMomentInMainPanel = (momentId: string, baseFeed = feedOrderInitialized ? feedOrder : uploadedMoments) => {
    const targetIndex = baseFeed.findIndex((moment) => moment.id === momentId);
    if (targetIndex < 0) return;

    // On phones the chat covers the feed.
    if (window.matchMedia('(max-width: 767px)').matches) setIsChatOpen(false);

    setViewMode('feed');
    setFilterType('all');
    setSearchQuery('');
    setIsSearchOpen(false);
    setActiveVideoIndex(targetIndex);

    setPendingScroll({ index: targetIndex, behavior: 'smooth' });
  };

  const handleScroll = () => {
    const target = programmaticScrollTargetRef.current;
    if (target !== null && containerRef.current) {
      const distance = Math.abs(containerRef.current.scrollTop - target * containerRef.current.clientHeight);
      if (scrollIdleTimeoutRef.current) {
        clearTimeout(scrollIdleTimeoutRef.current);
        scrollIdleTimeoutRef.current = null;
      }
      if (distance <= 2) {
        programmaticScrollTargetRef.current = null;
        return;
      }
      // If scrolling stops short of the target (the user took over), use the card actually shown.
      scrollIdleTimeoutRef.current = setTimeout(() => {
        scrollIdleTimeoutRef.current = null;
        programmaticScrollTargetRef.current = null;
        setActiveVideoIndex(getCurrentFeedIndexFromScroll());
      }, FEED_SCROLL_IDLE_MS);
      return;
    }

    setIsFeedScrolling(true);
    if (scrollSessionStartIndexRef.current === null) {
      scrollSessionStartIndexRef.current = activeVideoIndex;
    }
    if (scrollIdleTimeoutRef.current) {
      clearTimeout(scrollIdleTimeoutRef.current);
    }
    scrollIdleTimeoutRef.current = setTimeout(() => {
      const isMobileViewport = window.matchMedia('(max-width: 767px)').matches;
      const sessionStartIndex = scrollSessionStartIndexRef.current;

      if (isMobileViewport && sessionStartIndex !== null && containerRef.current) {
        const viewportHeight = containerRef.current.clientHeight;
        if (viewportHeight > 0) {
          const rawIndex = Math.round(containerRef.current.scrollTop / viewportHeight);
          if (Number.isFinite(rawIndex)) {
            const boundedIndex = Math.max(0, Math.min(rawIndex, Math.max(0, feedMoments.length - 1)));
            const delta = boundedIndex - sessionStartIndex;
            if (Math.abs(delta) > 1) {
              const clampedIndex = sessionStartIndex + (delta > 0 ? 1 : -1);
              setActiveVideoIndex((prev) => {
                if (prev !== clampedIndex) {
                  setSlideDirection(clampedIndex > prev ? 1 : -1);
                }
                return clampedIndex;
              });
              scrollFeedTo(clampedIndex, 'smooth');
            }
          }
        }
      }

      setIsFeedScrolling(false);
      scrollSessionStartIndexRef.current = null;
      scrollIdleTimeoutRef.current = null;
    }, FEED_SCROLL_IDLE_MS);

    if (containerRef.current) {
      const viewportHeight = containerRef.current.clientHeight;
      if (viewportHeight <= 0) return;

      const index = Math.round(containerRef.current.scrollTop / viewportHeight);
      if (!Number.isFinite(index)) return;
      const bounded = Math.max(0, Math.min(index, Math.max(0, feedMoments.length - 1)));
      setActiveVideoIndex((prev) => {
        if (prev !== bounded) {
          setSlideDirection(bounded > prev ? 1 : -1);
        }
        return prev === bounded ? prev : bounded;
      });
    }
  };

  const scrollToFeedIndex = (index: number) => {
    if (!containerRef.current) return;
    if (navigationLockRef.current) return;

    const currentIndex = getCurrentFeedIndexFromScroll();
    const bounded = Math.max(0, Math.min(index, Math.max(0, feedMoments.length - 1)));
    setSlideDirection(bounded > currentIndex ? 1 : -1);
    setIsFeedScrolling(false);
    scrollSessionStartIndexRef.current = null;
    setActiveVideoIndex(bounded);
    scrollFeedTo(bounded, 'smooth');

    navigationLockRef.current = setTimeout(() => {
      navigationLockRef.current = null;
    }, 180);
  };

  const stepFeedBy = (delta: number) => {
    const currentIndex = getCurrentFeedIndexFromScroll();
    if (delta > 0 && currentIndex >= Math.max(0, feedMoments.length - 1)) {
      void refreshFeedAtEnd();
      return;
    }
    scrollToFeedIndex(currentIndex + delta);
  };

  const handleFeedTouchStart = (event: React.TouchEvent<HTMLDivElement>) => {
    if (!window.matchMedia('(max-width: 767px)').matches) return;
    touchStartYRef.current = event.touches[0]?.clientY ?? null;
    touchStartIndexRef.current = getCurrentFeedIndexFromScroll();
  };

  const handleFeedTouchEnd = (event: React.TouchEvent<HTMLDivElement>) => {
    if (!window.matchMedia('(max-width: 767px)').matches) return;

    const startY = touchStartYRef.current;
    const startIndex = touchStartIndexRef.current;
    const endY = event.changedTouches[0]?.clientY ?? null;
    touchStartYRef.current = null;
    touchStartIndexRef.current = null;

    if (startY === null || startIndex === null || endY === null) return;

    const deltaY = endY - startY;
    if (Math.abs(deltaY) < 18) {
      scrollToFeedIndex(startIndex);
      return;
    }

    const direction = deltaY < 0 ? 1 : -1;
    if (direction > 0 && startIndex >= feedMoments.length - 1) {
      void refreshFeedAtEnd();
      return;
    }
    scrollToFeedIndex(startIndex + direction);
  };

  useEffect(() => {
    const handleOpenSharedMoment = (event: Event) => {
      const detail = (event as CustomEvent<{ momentId?: string }>).detail;
      const momentId = String(detail?.momentId || '').trim();
      if (!momentId) return;
      if (uploadedMoments.some((moment) => moment.id === momentId)) {
        openMomentInMainPanel(momentId);
        return;
      }

      // It may have been posted after this feed was loaded.
      fetchMoments()
        .then((latest) => {
          if (!latest.some((moment) => moment.id === momentId)) {
            showFeedNotice('This moment is no longer available.', 2500);
            return;
          }
          const known = new Set(feedOrder.map((moment) => moment.id));
          // Added at the end, because scroll snapping would follow the current card if cards appeared above it.
          const nextOrder = [...feedOrder, ...latest.filter((moment) => !known.has(moment.id))];
          setUploadedMoments(latest);
          setFeedOrder(nextOrder);
          setFeedOrderInitialized(true);
          openMomentInMainPanel(momentId, nextOrder);
        })
        .catch(() => showFeedNotice('Could not open this moment.', 2500));
    };

    window.addEventListener('moments-open-shared-moment', handleOpenSharedMoment as EventListener);
    return () => window.removeEventListener('moments-open-shared-moment', handleOpenSharedMoment as EventListener);
  }, [feedOrderInitialized, feedOrder, uploadedMoments]); // eslint-disable-line react-hooks/exhaustive-deps

  // The feed is unmounted while the gallery or login page shows, so restore its position when it returns.
  const isFeedMounted = viewMode === 'feed' && currentUser !== null;
  useLayoutEffect(() => {
    if (!isFeedMounted) return;
    setIsFeedScrolling(false);
    scrollFeedTo(activeVideoIndex, 'auto');
  }, [isFeedMounted]); // eslint-disable-line react-hooks/exhaustive-deps

  // Scroll once the cards the target depends on are on the page.
  useLayoutEffect(() => {
    if (pendingScroll) scrollFeedTo(pendingScroll.index, pendingScroll.behavior);
  }, [pendingScroll]);

  useEffect(() => () => {
    [scrollIdleTimeoutRef, navigationLockRef, feedNoticeTimeoutRef].forEach((ref) => {
      if (ref.current) clearTimeout(ref.current);
      ref.current = null;
    });
  }, []);

  useEffect(() => {
    if (feedMoments.length === 0) {
      if (activeVideoIndex !== 0) {
        setActiveVideoIndex(0);
      }
      return;
    }

    const boundedIndex = Math.min(activeVideoIndex, feedMoments.length - 1);
    if (boundedIndex !== activeVideoIndex) {
      setActiveVideoIndex(boundedIndex);
    }
  }, [activeVideoIndex, feedMoments.length]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = Array.from(e.target.files || []) as File[];
    e.target.value = ''; // Lets the same file be picked again.
    if (selectedFiles.length === 0) return;

    const isValidForMode = (file: File) => {
      if (uploadType === 'video') return file.type.startsWith('video/');
      if (uploadType === 'image') return file.type.startsWith('image/');
      return file.type.startsWith('video/') || file.type.startsWith('image/');
    };

    const validFiles = selectedFiles.filter(isValidForMode);
    if (validFiles.length !== selectedFiles.length) {
      alert(`Some files were skipped because they do not match the ${uploadType} upload mode.`);
    }

    const tooLarge = validFiles.find((file) => file.size > MAX_MEDIA_UPLOAD_BYTES);
    if (tooLarge) {
      alert(`"${tooLarge.name}" is too large. Maximum upload size is ${Math.round(MAX_MEDIA_UPLOAD_BYTES / (1024 * 1024))}MB.`);
      return;
    }

    if (validFiles.length > 0) {
      setUploadFiles(validFiles);
    }
  };

  useEffect(() => {
    const token = localStorage.getItem('moments_token');
    if (!token) {
      // A saved user without a token comes from an older version and could not do anything.
      localStorage.removeItem('moments_user');
      return;
    }

    const signIn = (user: User) => {
      const avatarOverride = getAvatarOverride(user.name);
      const userWithOverride = avatarOverride ? { ...user, avatar: avatarOverride } : user;
      setCurrentUser(userWithOverride);
      localStorage.setItem('moments_user', JSON.stringify(userWithOverride));
    };

    fetch('/api/auth/me', { headers: { Authorization: `Bearer ${token}` } })
      .then(async (res) => {
        if (res.status === 401) {
          localStorage.removeItem('moments_token');
          localStorage.removeItem('moments_user');
          return;
        }
        if (!res.ok) throw new Error(`Could not check the session (${res.status}).`);
        signIn((await res.json()).user);
      })
      .catch(() => {
        // The server cannot be reached, so keep the user signed in for now.
        try {
          const savedUser = JSON.parse(localStorage.getItem('moments_user') || 'null') as User | null;
          if (savedUser?.name) signIn(savedUser);
        } catch {
          localStorage.removeItem('moments_user');
        }
      })
      .finally(() => setIsRestoringSession(false));
  }, []);

  useEffect(() => {
    const handleAuthExpired = () => handleLogout();
    window.addEventListener(AUTH_EXPIRED_EVENT, handleAuthExpired);
    return () => window.removeEventListener(AUTH_EXPIRED_EVENT, handleAuthExpired);
  }, []);

  const currentUserName = currentUser?.name;
  useEffect(() => {
    if (!currentUserName) return;
    let isCurrent = true;
    setIsLoadingMoments(true);
    fetchMoments()
      .then((moments) => {
        if (isCurrent) setUploadedMoments(moments);
      })
      .catch((err) => {
        if (!isCurrent) return;
        console.error('Failed to load moments:', err);
        showFeedNotice('Could not load moments. Reload to try again.', 6000);
      })
      .finally(() => {
        if (isCurrent) setIsLoadingMoments(false);
      });
    void fetchStorageUsage();
    void refreshUnreadChatCount();
    return () => {
      isCurrent = false;
    };
  }, [currentUserName]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!isChatOpen) return;
    const timer = setTimeout(() => {
      void refreshUnreadChatCount();
    }, 800);
    return () => clearTimeout(timer);
  }, [isChatOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!currentUser) return;

    // The badge is hidden while the chat is open, and nobody sees it in a hidden tab.
    const timer = setInterval(() => {
      if (!isChatOpen && !document.hidden) void refreshUnreadChatCount();
    }, 3500);

    const onLocalChatUpdate = () => {
      void refreshUnreadChatCount();
    };

    window.addEventListener('moments-chat-message-sent', onLocalChatUpdate as EventListener);

    return () => {
      clearInterval(timer);
      window.removeEventListener('moments-chat-message-sent', onLocalChatUpdate as EventListener);
    };
  }, [currentUser, isChatOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  // Initialize randomized feed order once when both user and moments are ready.
  useEffect(() => {
    if (!currentUser || uploadedMoments.length === 0 || feedOrderInitialized) return;
    const seenRaw = localStorage.getItem(SEEN_IDS_KEY(currentUser.name));
    const seenSet = new Set<string>(seenRaw ? JSON.parse(seenRaw) : []);
    setFeedOrder(rebuildFeedOrder(uploadedMoments, seenSet));
    setSeenIds(seenSet);
    setFeedOrderInitialized(true);
  }, [currentUser, uploadedMoments, feedOrderInitialized]);

  // Mark moment as seen when it becomes the active card.
  useEffect(() => {
    if (!currentUser || feedMoments.length === 0) return;
    const moment = feedMoments[activeVideoIndex];
    if (!moment || seenIds.has(moment.id)) return;
    const newSeenIds = new Set(seenIds);
    newSeenIds.add(moment.id);
    setSeenIds(newSeenIds);
    localStorage.setItem(SEEN_IDS_KEY(currentUser.name), JSON.stringify([...newSeenIds]));
  }, [activeVideoIndex, feedOrderInitialized, feedRenderEpoch]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const feedVideos = container.querySelectorAll('video[data-feed-video="true"]');
    feedVideos.forEach((videoElement) => {
      const node = videoElement as HTMLVideoElement;
      const index = Number(node.dataset.feedIndex || '-1');
      if (!Number.isFinite(index)) return;

      if (isFeedScrolling || index !== activeVideoIndex) {
        node.pause();
      }
    });
  }, [activeVideoIndex, isFeedScrolling]);

  const handleLogin = (user: User, token?: string) => {
    const avatarOverride = getAvatarOverride(user.name);
    const userWithOverride = avatarOverride ? { ...user, avatar: avatarOverride } : user;
    setCurrentUser(userWithOverride);
    localStorage.setItem('moments_user', JSON.stringify(userWithOverride));
    if (token) localStorage.setItem('moments_token', token);
    setFeedOrderInitialized(false);
    setFeedOrder([]);
    setSeenIds(new Set());
  };

  const handleLogout = () => {
    setCurrentUser(null);
    localStorage.removeItem('moments_user');
    localStorage.removeItem('moments_token');
    setFeedOrderInitialized(false);
    setFeedOrder([]);
    setSeenIds(new Set());
    setUploadedMoments([]);
    setActiveVideoIndex(0);
    setViewMode('feed');
    setFilterType('all');
    setSearchQuery('');
    setIsSearchOpen(false);
    setIsProfileModalOpen(false);
    setIsStorageModalOpen(false);
    setIsUploadModalOpen(false);
    setIsChatOpen(false);
    setUnreadChatCount(0);
    setUploadFiles([]);
  };

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (uploadFiles.length === 0) return;

    setIsUploading(true);
    setUploadProgress(0);
    const newMoments: Moment[] = [];

    try {
      const baseDate =
        dateInputMode === 'manual' && uploadDate
          ? new Date(`${uploadDate}T12:00:00`).toISOString()
          : new Date(uploadFiles[0].lastModified).toISOString();

      const resolvedLocation = uploadLocation.trim() || 'Unknown Location';

      for (let i = 0; i < uploadFiles.length; i += 1) {
        const file = uploadFiles[i];
        const uploadJson = await uploadMediaFile(file, 'moments', (percent) => {
          const overallProgress = ((i + percent / 100) / uploadFiles.length) * 100;
          setUploadProgress(Math.round(overallProgress));
        });
        const url = String(uploadJson.url || '');
        if (!url) {
          throw new Error('Upload response did not include a media URL.');
        }

        const fileType: Moment['type'] = file.type.startsWith('video/') ? 'video' : 'image';
        const newMoment: Moment = {
          id: `${Date.now()}-${i}`,
          type: fileType,
          url,
          thumbnailUrl: '',
          user: currentUser || {
            id: 'anon',
            name: 'Anonymous',
            avatar: 'https://api.dicebear.com/7.x/avataaars/svg?seed=anon',
          },
          location: resolvedLocation,
          description: uploadDescription,
          likes: 0,
          isLiked: false,
          tags: uploadType === 'mixed' ? ['event'] : [],
          createdAt: baseDate,
          uploadedAt: new Date().toISOString(),
        };

        // The server fills in the owner from the token.
        const { user: _owner, ...payload } = newMoment;
        await apiFetch('/api/moments', { method: 'POST', body: JSON.stringify(payload) });
        newMoments.unshift(newMoment);
      }

      setIsUploadModalOpen(false);
      setUploadFiles([]);
      setUploadDescription('');
      setUploadLocation('');
      setUploadDate(todayString());
      setDateInputMode('manual');
    } catch (err) {
      console.error('Upload error:', err);
      // Keep only the files that still need uploading, so a retry does not post duplicates.
      setUploadFiles(uploadFiles.slice(newMoments.length));
      const message = err instanceof Error ? err.message : 'Failed to upload media. Please try again.';
      alert(message);
    } finally {
      if (newMoments.length > 0) {
        setUploadedMoments((prev) => [...newMoments, ...prev]);
        setFeedOrder((prev) => [...newMoments, ...prev]);
        setActiveVideoIndex(0);
        setFeedRenderEpoch((prev) => prev + 1); // New card elements, so scroll snapping cannot follow the old one.
        setPendingScroll({ index: 0, behavior: 'auto' });
      }
      setIsUploading(false);
    }
  };

  const handleProfileImageChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !currentUser) return;

    if (!file.type.startsWith('image/')) {
      alert('Please select an image file for your profile picture.');
      return;
    }

    try {
      const avatar = await createAvatar(file);
      const updatedUser: User = { ...currentUser, avatar };
      setCurrentUser(updatedUser);
      localStorage.setItem('moments_user', JSON.stringify(updatedUser));
      saveAvatarOverride(currentUser.name, avatar);

      const applyAvatar = (moments: Moment[]) => moments.map((moment) => (
        moment.user.name.toLowerCase() === currentUser.name.toLowerCase()
          ? { ...moment, user: { ...moment.user, avatar } }
          : moment
      ));
      setUploadedMoments(applyAvatar);
      setFeedOrder(applyAvatar);
    } catch (err) {
      console.error('Failed to update profile picture:', err);
      alert('Could not use this image. Please try another one.');
    }
  };

  if (isRestoringSession) {
    return <div className="h-screen w-full bg-black" aria-busy="true" />;
  }

  if (!currentUser) {
    return <LoginPage onLogin={handleLogin} />;
  }

  const hasActiveFilter = searchQuery !== '' || filterType !== 'all';
  const myMoments = uploadedMoments.filter(moment => (
    moment.user.id === currentUser.id || moment.user.name.toLowerCase() === currentUser.name.toLowerCase()
  ));
  const uploadedVideosCount = myMoments.filter(moment => moment.type === 'video').length;
  const uploadedImagesCount = myMoments.filter(moment => moment.type === 'image').length;
  const totalLikesReceived = myMoments.reduce((sum, moment) => sum + moment.likes, 0);

  return (
    <div className="relative h-screen w-full bg-black overflow-hidden font-sans flex flex-col md:flex-row">
      {/* Navigation - Left Rail (Desktop) / Bottom Bar (Mobile) */}
      <div className="desktop-sidebar fixed inset-x-0 bottom-0 md:static order-2 md:order-1 w-full md:w-20 h-16 md:h-full border-t md:border-t-0 md:border-r border-white/10 flex flex-row md:flex-col items-center md:items-center justify-center py-0 md:py-8 pb-[env(safe-area-inset-bottom)] md:pb-8 z-[95] bg-black">
        <button
          type="button"
          onClick={handleHomeClick}
          className="hidden md:flex w-full justify-center text-white font-black text-xl tracking-tight text-center cursor-pointer hover:text-emerald-300 transition-colors"
          title="Home"
        >
          RM
        </button>
        
        <div className="desktop-sidebar-actions w-full md:w-auto flex flex-row md:flex-col justify-evenly md:justify-start gap-0 md:gap-6 items-center md:mt-8">
          <button
            onClick={() => {
              if (viewMode === 'gallery') {
                setViewMode('feed');
              } else {
                setGallerySortBy('date');
                setViewMode('gallery');
              }
            }}
            className={`w-14 h-14 md:w-12 md:h-12 rounded-none md:rounded-full border-0 md:border flex items-center justify-center transition-all ${viewMode === 'gallery' ? 'text-white md:bg-white md:text-black md:border-white' : 'text-white md:border-white/20 md:hover:border-white'}`}
            title={viewMode === 'gallery' ? 'Switch to Feed' : 'Switch to Gallery'}
          >
            <ImageIcon size={22} className="md:w-[18px] md:h-[18px]" />
          </button>

          <button 
            onClick={() => setIsSearchOpen(!isSearchOpen)}
            className={`w-14 h-14 md:w-12 md:h-12 rounded-none md:rounded-full border-0 md:border flex items-center justify-center transition-all ${isSearchOpen ? 'text-white md:bg-white md:text-black md:border-white' : 'text-white md:border-white/20 md:hover:border-white'}`}
          >
            <Search size={22} className="md:w-[18px] md:h-[18px]" />
          </button>

          <button 
            onClick={() => {
              setDateInputMode('manual');
              setUploadDate(todayString());
              setIsUploadModalOpen(true);
            }}
            className="w-14 h-14 md:w-12 md:h-12 rounded-none md:rounded-full border-0 md:border md:border-white/20 flex items-center justify-center text-white md:hover:bg-white md:hover:text-black transition-all"
          >
            <PlusSquare size={22} className="md:w-[18px] md:h-[18px]" />
          </button>

          <button 
            onClick={() => setIsChatOpen(!isChatOpen)}
            className={`relative w-14 h-14 md:w-12 md:h-12 rounded-none md:rounded-full border-0 md:border flex items-center justify-center transition-all ${isChatOpen ? 'text-white md:bg-white md:text-black md:border-white' : 'text-white md:border-white/20 md:hover:border-white'}`}
          >
            <MessageSquare size={22} className="md:w-[18px] md:h-[18px]" />
            {!isChatOpen && unreadChatCount > 0 && (
              <span className="absolute top-2 right-2 md:-top-1 md:-right-1 min-w-5 h-5 px-1 rounded-full bg-red-500 text-white text-[10px] font-bold flex items-center justify-center">
                {unreadChatCount > 9 ? '9+' : unreadChatCount}
              </span>
            )}
          </button>

          <button
            onClick={handleStorageClick}
            className="hidden md:flex w-12 h-12 rounded-full border border-white/20 items-center justify-center text-white hover:border-emerald-300 hover:text-emerald-300 transition-all"
            title={storageUsage
              ? `Remaining: ${formatBytes(storageUsage.remainingBytes)}`
              : 'Check storage usage'}
          >
            <HardDrive size={18} />
          </button>

          <button
            onClick={() => setIsProfileModalOpen(true)}
            className="w-14 h-14 md:w-12 md:h-12 rounded-lg md:rounded-full border-0 md:border md:border-white/20 flex items-center justify-center overflow-hidden md:hover:border-white transition-all"
            title="Profile"
          >
            <img src={currentUser.avatar} alt={currentUser.name} className="w-full h-full object-cover" />
          </button>
        </div>
      </div>

      {/* Profile Modal */}
      <AnimatePresence>
        {isProfileModalOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[105] bg-black/90 backdrop-blur-xl flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-black w-full max-w-xl border border-white/10 rounded-[28px] shadow-2xl overflow-hidden"
            >
              <div className="flex items-center justify-between p-6 border-b border-white/10">
                <div>
                  <h2 className="text-white text-2xl md:text-3xl font-light tracking-tighter italic serif">Profile</h2>
                  <p className="text-white/40 text-[10px] uppercase tracking-[0.2em] font-bold mt-1">Manage your account</p>
                </div>
                <button
                  onClick={() => setIsProfileModalOpen(false)}
                  className="w-10 h-10 rounded-full border border-white/10 flex items-center justify-center text-white/40 hover:text-white hover:border-white transition-all"
                >
                  <X size={18} />
                </button>
              </div>

              <div className="p-6 md:p-8 space-y-8">
                <div className="flex items-center gap-5">
                  <button
                    type="button"
                    onClick={() => profileFileInputRef.current?.click()}
                    className="w-20 h-20 rounded-full overflow-hidden border border-white/20 hover:border-white transition-all flex items-center justify-center"
                    title="Upload profile picture"
                  >
                    <img src={currentUser.avatar} alt={currentUser.name} className="w-full h-full object-cover" />
                  </button>
                  <div>
                    <p className="text-white text-lg font-medium tracking-tight">@{currentUser.name}</p>
                    <button
                      type="button"
                      onClick={() => profileFileInputRef.current?.click()}
                      className="text-emerald-400 text-[10px] uppercase tracking-[0.2em] font-bold mt-1 hover:text-emerald-300"
                    >
                      Change Profile Picture
                    </button>
                    <input
                      ref={profileFileInputRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={handleProfileImageChange}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 md:gap-4">
                  <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
                    <p className="text-white/40 text-[10px] uppercase tracking-[0.2em] font-bold">Total Uploads</p>
                    <p className="text-white text-3xl font-light mt-2">{myMoments.length}</p>
                  </div>
                  <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
                    <p className="text-white/40 text-[10px] uppercase tracking-[0.2em] font-bold">Videos</p>
                    <p className="text-white text-3xl font-light mt-2">{uploadedVideosCount}</p>
                  </div>
                  <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
                    <p className="text-white/40 text-[10px] uppercase tracking-[0.2em] font-bold">Images</p>
                    <p className="text-white text-3xl font-light mt-2">{uploadedImagesCount}</p>
                  </div>
                  <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
                    <p className="text-white/40 text-[10px] uppercase tracking-[0.2em] font-bold">Total Likes</p>
                    <p className="text-white text-3xl font-light mt-2">{totalLikesReceived}</p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleLogout}
                  className="w-full rounded-2xl border border-red-500/40 bg-red-500/10 px-5 py-4 text-red-300 hover:bg-red-500/20 transition-colors text-[10px] uppercase tracking-[0.25em] font-bold flex items-center justify-center gap-2"
                >
                  <LogOut size={14} />
                  Sign Out
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {isStorageModalOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[106] bg-black/90 backdrop-blur-xl flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-black w-full max-w-xl border border-white/10 rounded-[28px] shadow-2xl overflow-hidden"
            >
              <div className="flex items-center justify-between p-6 border-b border-white/10">
                <div>
                  <h2 className="text-white text-2xl md:text-3xl font-light tracking-tighter italic serif">Storage</h2>
                  <p className="text-white/40 text-[10px] uppercase tracking-[0.2em] font-bold mt-1">{STORAGE_LABELS[storageUsage?.provider || ''] || 'Media usage'}</p>
                </div>
                <button
                  onClick={() => setIsStorageModalOpen(false)}
                  className="w-10 h-10 rounded-full border border-white/10 flex items-center justify-center text-white/40 hover:text-white hover:border-white transition-all"
                >
                  <X size={18} />
                </button>
              </div>

              <div className="p-6 md:p-8 space-y-6">
                <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
                  <p className="text-white/40 text-[10px] uppercase tracking-[0.2em] font-bold">Usage</p>
                  <p className="text-white text-xl font-medium mt-2">
                    {storageUsage
                      ? `${formatBytes(storageUsage.usedBytes)} / ${formatBytes(storageUsage.quotaBytes)}`
                      : storageError ? 'Unavailable' : 'Loading...'}
                  </p>
                  {storageError && <p role="alert" className="text-red-300 text-sm mt-2">{storageError}</p>}
                  <div className="mt-4 h-2 rounded-full bg-white/10 overflow-hidden">
                    <div
                      className="h-full bg-emerald-400 transition-all"
                      style={{
                        width: storageUsage
                          ? `${Math.min(100, Math.round((storageUsage.usedBytes / Math.max(1, storageUsage.quotaBytes)) * 100))}%`
                          : '0%',
                      }}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 md:gap-4">
                  <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
                    <p className="text-white/40 text-[10px] uppercase tracking-[0.2em] font-bold">Used</p>
                    <p className="text-white text-2xl font-light mt-2">{storageUsage ? formatBytes(storageUsage.usedBytes) : '–'}</p>
                  </div>
                  <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
                    <p className="text-white/40 text-[10px] uppercase tracking-[0.2em] font-bold">Remaining</p>
                    <p className="text-white text-2xl font-light mt-2">{storageUsage ? formatBytes(storageUsage.remainingBytes) : '–'}</p>
                  </div>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Search & Filter Bar Overlay */}
      <AnimatePresence>
        {isSearchOpen && (
          <motion.div 
            initial={{ opacity: 0, y: -20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -20 }}
            className="fixed top-0 left-0 md:left-20 right-0 z-[60] p-4 md:p-6 flex flex-col items-center gap-4 pointer-events-none"
          >
            <div className="w-full max-w-2xl bg-black/80 backdrop-blur-2xl border border-white/10 rounded-full px-6 md:px-8 py-3 md:py-4 flex items-center gap-3 md:gap-4 pointer-events-auto shadow-2xl">
              <Search size={18} className="text-white/40" />
              <input 
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search moments..."
                className="flex-1 bg-transparent border-none text-white text-base md:text-lg font-light placeholder:text-white/10 focus:outline-none"
                autoFocus
              />
              {searchQuery && (
                <button onClick={() => setSearchQuery('')} className="text-white/40 hover:text-white">
                  <X size={16} />
                </button>
              )}
            </div>

            <div className="flex gap-2 pointer-events-auto">
              {(['all', 'video', 'image'] as const).map((type) => (
                <button
                  key={type}
                  onClick={() => setFilterType(type)}
                  className={`px-6 py-2 rounded-full text-[10px] uppercase tracking-widest font-bold transition-all ${filterType === type ? 'bg-white text-black' : 'bg-black/40 text-white/40 border border-white/10 hover:text-white'}`}
                >
                  {type}
                </button>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {feedStatusNotice && (
          <motion.div
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 18 }}
            className="fixed bottom-8 left-1/2 -translate-x-1/2 z-[120] rounded-full border border-white/10 bg-black/85 px-5 py-3 text-[10px] uppercase tracking-[0.25em] text-white/80 shadow-2xl backdrop-blur-xl"
          >
            {feedStatusNotice}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main Content Area */}
      <div className="order-1 md:order-2 flex-1 flex h-full relative overflow-hidden pb-[calc(4rem+env(safe-area-inset-bottom))] md:pb-0">
        {/* Video Feed / Gallery / Timeline */}
        <div className="flex-1 h-full relative">
          {viewMode === 'feed' ? (
            <div 
              ref={containerRef}
              className="h-full w-full overflow-y-scroll snap-y snap-mandatory no-scrollbar"
              onScroll={handleScroll}
              onTouchStart={handleFeedTouchStart}
              onTouchEnd={handleFeedTouchEnd}
            >
              {feedMoments.length > 0 ? (
                feedMoments.map((moment, index) => (
                  <div key={`${feedRenderEpoch}-${moment.id}`} className="h-full w-full snap-start">
                    <MomentCard 
                      moment={moment} 
                      feedIndex={index}
                      slideDirection={slideDirection}
                      isActive={index === activeVideoIndex} 
                      shouldAutoplay
                      isScrollMuted={isFeedScrolling}
                      shouldLoadMedia={index >= activeVideoIndex - FEED_MEDIA_LOOKBEHIND && index <= activeVideoIndex + FEED_MEDIA_PRELOAD_DISTANCE}
                      shouldPreloadMedia={index >= activeVideoIndex && index <= activeVideoIndex + FEED_MEDIA_PRELOAD_DISTANCE}
                      currentUserName={currentUser.name}
                      onShareToChat={handleShareMomentToChat}
                      onLikeChange={(id, likes, likedBy) => {
                        const applyLikes = (moments: Moment[]) => moments.map(m => (m.id === id ? { ...m, likes, likedBy } : m));
                        setUploadedMoments(applyLikes);
                        setFeedOrder(applyLikes);
                      }}
                      onDelete={(id) => {
                        setUploadedMoments(prev => prev.filter(m => m.id !== id));
                        setFeedOrder(prev => prev.filter(m => m.id !== id));
                      }}
                    />
                  </div>
                ))
              ) : (
                <div className="h-full w-full flex flex-col items-center justify-center text-white p-6 md:p-12 text-center bg-zinc-950">
                  <motion.div 
                    initial={{ opacity: 0, scale: 0.9 }}
                    animate={{ opacity: 1, scale: 1 }}
                    className="max-w-md"
                  >
                    <h1 className="text-5xl md:text-7xl font-light tracking-tighter italic serif mb-6 md:mb-8">
                      {isLoadingMoments ? 'Loading moments...' : hasActiveFilter ? 'No matches found.' : 'No moments captured yet.'}
                    </h1>
                    <p className="text-white/40 text-base md:text-lg mb-8 md:mb-12 font-light">
                      {isLoadingMoments ? '' : hasActiveFilter ? 'Try searching for something else or clear the filter.' : 'Share your first outing to begin your editorial feed.'}
                    </p>
                    {!isLoadingMoments && !hasActiveFilter && (
                      <button 
                        onClick={() => {
                          setDateInputMode('manual');
                          setUploadDate(todayString());
                          setIsUploadModalOpen(true);
                        }}
                        className="group flex items-center gap-4 text-white font-bold text-lg md:text-xl mx-auto"
                      >
                        <span className="w-12 h-12 md:w-16 md:h-16 rounded-full border border-white/20 flex items-center justify-center group-hover:bg-white group-hover:text-black transition-all">
                          <Upload size={20} />
                        </span>
                        Upload Moment
                      </button>
                    )}
                  </motion.div>
                </div>
              )}

              {feedMoments.length > 1 && (
                <div className="pointer-events-none absolute right-4 md:right-8 top-1/2 -translate-y-1/2 z-40 hidden md:flex flex-col gap-3">
                  <button
                    type="button"
                    onClick={() => stepFeedBy(-1)}
                    disabled={activeVideoIndex <= 0}
                    className="pointer-events-auto w-11 h-11 rounded-full border border-white/20 bg-black/50 backdrop-blur-md text-white flex items-center justify-center disabled:opacity-30"
                    title="Previous"
                  >
                    <ChevronUp size={18} />
                  </button>
                  <button
                    type="button"
                    onClick={() => stepFeedBy(1)}
                    className="pointer-events-auto w-11 h-11 rounded-full border border-white/20 bg-black/50 backdrop-blur-md text-white flex items-center justify-center disabled:opacity-30"
                    title={activeVideoIndex >= feedMoments.length - 1 ? 'Reload feed' : 'Next'}
                  >
                    <ChevronDown size={18} />
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="h-full w-full overflow-y-auto p-4 md:p-10 bg-zinc-950 no-scrollbar">
              <div className="max-w-7xl mx-auto">
                <div className="flex items-center justify-between mb-12">
                  <h1 className="text-white text-4xl md:text-6xl font-light tracking-tighter italic serif">Gallery</h1>
                  <button 
                    onClick={() => setViewMode('feed')}
                    className="text-white/40 hover:text-white text-[10px] uppercase tracking-[0.2em] font-bold border border-white/10 px-6 py-3 rounded-full transition-all"
                  >
                    Back to Feed
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2 mb-6">
                  {(['all', 'video', 'image'] as const).map((mediaType) => (
                    <button
                      key={mediaType}
                      onClick={() => setGalleryMediaFilter(mediaType)}
                      className={`px-4 py-2 rounded-full text-[10px] uppercase tracking-widest font-bold transition-all ${galleryMediaFilter === mediaType ? 'bg-white text-black' : 'bg-black/40 text-white/40 border border-white/10 hover:text-white'}`}
                    >
                      {mediaType}
                    </button>
                  ))}

                  {(['date', 'location'] as const).map((sortBy) => (
                    <button
                      key={sortBy}
                      onClick={() => setGallerySortBy(sortBy)}
                      className={`px-4 py-2 rounded-full text-[10px] uppercase tracking-widest font-bold transition-all ${gallerySortBy === sortBy ? 'bg-emerald-400 text-black' : 'bg-black/40 text-white/40 border border-white/10 hover:text-white'}`}
                    >
                      Sort: {sortBy}
                    </button>
                  ))}
                </div>

                {gallerySortBy === 'location' ? (
                  <div className="space-y-10">
                    {Object.entries(galleryLocationGroups).map(([location, moments], groupIndex) => (
                      <div key={location}>
                        <h2 className="text-white/60 text-xs md:text-sm uppercase tracking-[0.25em] font-bold mb-4">{location}</h2>
                        <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 md:gap-8">
                          {(moments as Moment[]).map((moment, index) => (
                            <motion.div
                              key={moment.id}
                              initial={{ opacity: 0, y: 20 }}
                              animate={{ opacity: 1, y: 0 }}
                              transition={{ delay: (groupIndex * 0.04) + (index * 0.03) }}
                              onClick={() => openMomentInMainPanel(moment.id)}
                              className="aspect-[3/4] relative rounded-3xl overflow-hidden cursor-pointer group"
                            >
                              {moment.type === 'video' ? (
                                <video src={moment.url} className="w-full h-full object-cover" muted />
                              ) : (
                                <img src={moment.url} className="w-full h-full object-cover transition-transform duration-700 group-hover:scale-110" referrerPolicy="no-referrer" />
                              )}
                              <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex flex-col justify-end p-6">
                                <p className="text-white text-xs font-bold uppercase tracking-widest mb-1">@{moment.user.name}</p>
                                <p className="text-white/60 text-[10px] line-clamp-2">{moment.description}</p>
                              </div>
                              {moment.type === 'video' && (
                                <div className="absolute top-4 right-4 w-8 h-8 rounded-full bg-black/50 backdrop-blur-md flex items-center justify-center">
                                  <VideoIcon size={14} className="text-white" />
                                </div>
                              )}
                            </motion.div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="space-y-16 max-w-4xl mx-auto">
                    {galleryDateGroups.map(([dateKey, moments], dateIndex) => (
                      <div key={dateKey} className="relative pl-8 md:pl-12 border-l border-white/10">
                        <div className="absolute left-[-5px] top-0 w-[9px] h-[9px] rounded-full bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.5)]" />

                        <h2 className="text-white/40 text-[10px] uppercase tracking-[0.3em] font-bold mb-6">
                          {new Date(`${dateKey}T12:00:00`).toLocaleDateString('en-US', {
                            month: 'long',
                            day: 'numeric',
                            year: 'numeric',
                          })}
                        </h2>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
                          {(moments as Moment[]).map((moment, mIndex) => (
                            <motion.div
                              key={moment.id}
                              initial={{ opacity: 0, x: -20 }}
                              animate={{ opacity: 1, x: 0 }}
                              transition={{ delay: (dateIndex * 0.08) + (mIndex * 0.04) }}
                              onClick={() => openMomentInMainPanel(moment.id)}
                              className="bg-white/5 rounded-3xl overflow-hidden border border-white/5 hover:border-white/20 transition-all cursor-pointer group"
                            >
                              <div className="aspect-video relative overflow-hidden">
                                {moment.type === 'video' ? (
                                  <video src={moment.url} className="w-full h-full object-cover" muted />
                                ) : (
                                  <img src={moment.url} className="w-full h-full object-cover transition-transform duration-700 group-hover:scale-110" referrerPolicy="no-referrer" />
                                )}
                                <div className="absolute top-4 right-4 px-3 py-1 rounded-full bg-black/50 backdrop-blur-md text-[8px] text-white uppercase tracking-widest font-bold">
                                  {moment.type}
                                </div>
                              </div>
                              <div className="p-6">
                                <div className="flex items-center gap-2 mb-3">
                                  <img src={moment.user.avatar} className="w-5 h-5 rounded-full border border-white/10" referrerPolicy="no-referrer" />
                                  <span className="text-white/60 text-[10px] font-bold uppercase tracking-widest">@{moment.user.name}</span>
                                </div>
                                <p className="text-white text-sm font-light line-clamp-2 mb-4">{moment.description}</p>
                                <div className="flex items-center gap-2 text-white/20 text-[10px] uppercase tracking-widest font-bold">
                                  <MapPinIcon size={12} className="text-emerald-400" />
                                  {moment.location}
                                </div>
                              </div>
                            </motion.div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
            </div>
          </div>
          )}
        </div>

        {/* Chat Panel */}
        <AnimatePresence>
          {isChatOpen && (
            <motion.div 
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ type: 'spring', damping: 25, stiffness: 200 }}
              className="absolute md:relative inset-x-0 top-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] md:inset-auto md:w-full md:max-w-md md:h-full z-[70] md:z-40"
            >
              <div className="h-full relative">
                <Chat currentUser={currentUser} />
                {/* Mobile Close Chat Button */}
                <button 
                  onClick={() => setIsChatOpen(false)}
                  className="md:hidden absolute top-6 right-6 w-10 h-10 rounded-full bg-black/50 backdrop-blur-md border border-white/10 flex items-center justify-center text-white"
                >
                  <X size={20} />
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Upload Modal */}
      <AnimatePresence>
        {isUploadModalOpen && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[100] bg-black/90 backdrop-blur-xl flex items-center justify-center p-4"
          >
            <motion.div 
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-black w-full max-w-2xl h-full md:h-auto md:rounded-[40px] overflow-y-auto md:overflow-hidden border-0 md:border md:border-white/10 shadow-2xl"
            >
              <div className="flex items-center justify-between p-6 md:p-10 border-b border-white/5">
                <div className="flex flex-col">
                  <h2 className="text-white font-light text-3xl md:text-4xl tracking-tighter italic serif">New Moment</h2>
                  <div className="flex gap-4 mt-4">
                    <button 
                      type="button"
                      onClick={() => { setUploadType('video'); setUploadFiles([]); }}
                      className={`flex items-center gap-2 px-4 py-2 rounded-full text-[10px] uppercase tracking-widest font-bold transition-all ${uploadType === 'video' ? 'bg-white text-black' : 'text-white/40 hover:text-white border border-white/10'}`}
                    >
                      <VideoIcon size={14} />
                      Video
                    </button>
                    <button 
                      type="button"
                      onClick={() => { setUploadType('image'); setUploadFiles([]); }}
                      className={`flex items-center gap-2 px-4 py-2 rounded-full text-[10px] uppercase tracking-widest font-bold transition-all ${uploadType === 'image' ? 'bg-white text-black' : 'text-white/40 hover:text-white border border-white/10'}`}
                    >
                      <ImageIcon size={14} />
                      Image
                    </button>
                    <button
                      type="button"
                      onClick={() => { setUploadType('mixed'); setUploadFiles([]); }}
                      className={`flex items-center gap-2 px-4 py-2 rounded-full text-[10px] uppercase tracking-widest font-bold transition-all ${uploadType === 'mixed' ? 'bg-white text-black' : 'text-white/40 hover:text-white border border-white/10'}`}
                    >
                      <Upload size={14} />
                      Event
                    </button>
                  </div>
                </div>
                <button 
                  onClick={() => setIsUploadModalOpen(false)}
                  className="w-10 h-10 md:w-12 md:h-12 rounded-full border border-white/10 flex items-center justify-center text-white/40 hover:text-white hover:border-white transition-all"
                >
                  <X size={20} />
                </button>
              </div>

              <form onSubmit={handleUploadSubmit} className="p-6 md:p-10 grid grid-cols-1 md:grid-cols-2 gap-6 md:gap-10">
                <div 
                  onClick={() => fileInputRef.current?.click()}
                  className="aspect-video md:aspect-[3/4] border border-white/10 rounded-[24px] md:rounded-[32px] flex flex-col items-center justify-center gap-4 md:gap-6 cursor-pointer hover:bg-white/5 transition-all group"
                >
                  <input 
                    type="file" 
                    ref={fileInputRef} 
                    onChange={handleFileChange} 
                    accept={uploadType === 'video' ? 'video/*' : uploadType === 'image' ? 'image/*' : 'video/*,image/*'}
                    multiple
                    className="hidden" 
                  />
                  {uploadFiles.length > 0 ? (
                    <div className="text-center p-4">
                      <div className="text-emerald-400 font-bold text-lg md:text-xl mb-1 md:mb-2">Ready to Post</div>
                      <div className="text-white/40 text-xs md:text-sm truncate max-w-[220px]">
                        {uploadFiles.length} file{uploadFiles.length > 1 ? 's' : ''} selected
                      </div>
                      <div className="text-white/20 text-[10px] mt-1 truncate max-w-[220px]">{uploadFiles[0].name}</div>
                    </div>
                  ) : (
                    <>
                      <div className="w-14 h-14 md:w-20 md:h-20 rounded-full border border-white/10 flex items-center justify-center group-hover:scale-110 transition-transform">
                        {uploadType === 'video' ? <VideoIcon size={24} className="text-white/40" /> : uploadType === 'image' ? <ImageIcon size={24} className="text-white/40" /> : <Upload size={24} className="text-white/40" />}
                      </div>
                      <div className="text-white/40 text-[10px] md:text-sm font-medium uppercase tracking-widest">
                        {uploadType === 'mixed' ? 'Select Images/Videos' : `Select ${uploadType}`}
                      </div>
                    </>
                  )}
                </div>

                <div className="flex flex-col justify-between py-2 md:py-4">
                  <div className="space-y-6 md:space-y-8">
                    <div>
                      <label className="text-white/20 text-[10px] uppercase font-bold tracking-[0.2em] block mb-2 md:mb-4">The Story</label>
                      <textarea 
                        value={uploadDescription}
                        onChange={(e) => setUploadDescription(e.target.value)}
                        placeholder="What happened?"
                        className="w-full bg-transparent border-b border-white/10 py-2 md:py-4 text-xl md:text-2xl font-light placeholder:text-white/10 focus:outline-none focus:border-white transition-colors resize-none h-24 md:h-32"
                        required
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-2 md:mb-4">
                        <label className="text-white/20 text-[10px] uppercase font-bold tracking-[0.2em]">Date</label>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => setDateInputMode('auto')}
                            className={`px-3 py-1 rounded-full text-[9px] uppercase tracking-widest font-bold ${dateInputMode === 'auto' ? 'bg-white text-black' : 'text-white/40 border border-white/10 hover:text-white'}`}
                          >
                            Auto
                          </button>
                          <button
                            type="button"
                            onClick={() => setDateInputMode('manual')}
                            className={`px-3 py-1 rounded-full text-[9px] uppercase tracking-widest font-bold ${dateInputMode === 'manual' ? 'bg-white text-black' : 'text-white/40 border border-white/10 hover:text-white'}`}
                          >
                            Manual
                          </button>
                        </div>
                      </div>

                      {dateInputMode === 'manual' ? (
                        <input
                          type="date"
                          value={uploadDate}
                          onChange={(e) => setUploadDate(e.target.value)}
                          className="w-full bg-transparent border-b border-white/10 py-2 md:py-4 text-white text-base md:text-lg font-light focus:outline-none focus:border-white transition-colors"
                          required
                        />
                      ) : (
                        <div className="w-full border-b border-white/10 py-2 md:py-4 text-white/50 text-sm">
                          {uploadFiles.length > 0
                            ? `Using file metadata: ${new Date(uploadFiles[0].lastModified).toLocaleDateString('en-US', {
                                month: 'long',
                                day: 'numeric',
                                year: 'numeric',
                              })}`
                            : 'Select file(s) to auto-extract date from media metadata.'}
                        </div>
                      )}
                    </div>

                    <div>
                      <label className="text-white/20 text-[10px] uppercase font-bold tracking-[0.2em] block mb-2 md:mb-4">Location (Optional)</label>
                      <div className="relative">
                        <MapPinIcon size={16} className="absolute left-0 top-1/2 -translate-y-1/2 text-emerald-400" />
                        <input
                          type="text"
                          value={uploadLocation}
                          onChange={(e) => setUploadLocation(e.target.value)}
                          placeholder="Where was this event?"
                          className="w-full bg-transparent border-b border-white/10 py-2 md:py-4 pl-6 md:pl-8 text-white text-base md:text-lg font-light placeholder:text-white/10 focus:outline-none focus:border-white transition-colors"
                        />
                      </div>
                    </div>
                  </div>

                  <div className="space-y-4">
                    {isUploading && (
                      <div className="space-y-2">
                        <div className="flex justify-between items-center text-[10px] uppercase tracking-widest font-bold">
                          <span className="text-white/40">Uploading...</span>
                          <span className="text-emerald-400">{uploadProgress}%</span>
                        </div>
                        <div className="h-1 w-full bg-white/5 rounded-full overflow-hidden">
                          <motion.div 
                            className="h-full bg-emerald-400"
                            initial={{ width: 0 }}
                            animate={{ width: `${uploadProgress}%` }}
                            transition={{ type: "spring", bounce: 0, duration: 0.3 }}
                          />
                        </div>
                      </div>
                    )}

                    <button 
                      type="submit"
                      disabled={uploadFiles.length === 0 || isUploading || (dateInputMode === 'manual' && !uploadDate)}
                      className="w-full bg-white text-black py-4 md:py-6 rounded-full font-bold text-base md:text-lg hover:scale-[1.02] active:scale-[0.98] transition-all disabled:opacity-20 disabled:cursor-not-allowed mt-2 md:mt-4 flex items-center justify-center gap-3"
                    >
                      {isUploading ? (
                        <>
                          <div className="w-4 h-4 md:w-5 md:h-5 border-2 border-black/20 border-t-black rounded-full animate-spin" />
                          Publishing...
                        </>
                      ) : 'Publish Moment'}
                    </button>
                  </div>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
