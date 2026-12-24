import React, { useState, useRef, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Heart, MapPin, Trash2, Pause, Play, Send, LoaderCircle, Volume2, VolumeX, Maximize } from 'lucide-react';
import { Moment } from '../types';
import { apiFetch } from '../api';

const SPEED_BOOST_RATE = 2;
const HOLD_TO_SPEED_MS = 180;

// Controls sit on top of the card, so their clicks must not also play, pause or like.
const stopPropagation = (event: React.SyntheticEvent) => event.stopPropagation();
const isolateFromCard = {
  onClick: stopPropagation,
  onDoubleClick: stopPropagation,
  onPointerDown: stopPropagation,
};

interface MomentCardProps {
  moment: Moment;
  feedIndex?: number;
  slideDirection?: 1 | -1;
  isActive: boolean;
  shouldAutoplay?: boolean;
  isScrollMuted?: boolean;
  shouldLoadMedia?: boolean;
  shouldPreloadMedia?: boolean;
  onDelete?: (id: string) => void;
  onLikeChange?: (id: string, likes: number, likedBy: string[]) => void;
  onShareToChat?: (moment: Moment) => void;
  currentUserName?: string;
}

export const MomentCard: React.FC<MomentCardProps> = ({
  moment,
  feedIndex = -1,
  slideDirection = 1,
  isActive,
  shouldAutoplay = false,
  isScrollMuted = false,
  shouldLoadMedia = true,
  shouldPreloadMedia = true,
  onDelete,
  onLikeChange,
  onShareToChat,
  currentUserName,
}) => {
  const [isSavingLike, setIsSavingLike] = useState(false);
  const [showHeartAnimation, setShowHeartAnimation] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [showConfirmDelete, setShowConfirmDelete] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isPaused, setIsPaused] = useState(false);
  const [isVideoLoading, setIsVideoLoading] = useState(moment.type === 'video');
  const [hasUserStartedPlayback, setHasUserStartedPlayback] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [isLandscapeVideo, setIsLandscapeVideo] = useState(false);
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() => window.innerWidth < 768);
  const [transientPlaybackIcon, setTransientPlaybackIcon] = useState<'play' | 'pause' | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const unfocusPauseTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const playbackIconTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const spaceHoldTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pointerHoldTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previousVolumeRef = useRef(1);
  const isSpaceDownRef = useRef(false);
  const speedBoostFromSpaceRef = useRef(false);
  const speedBoostFromPointerRef = useRef(false);
  const suppressClickRef = useRef(false);
  const wasPausedBeforeClickRef = useRef(false);
  const likedBy = moment.likedBy || [];
  const likesCount = moment.likes;
  const liked = !!currentUserName && likedBy.some((name) => name.toLowerCase() === currentUserName.toLowerCase());
  // Videos start muted until the user interacts, so show the sound icon only when there is sound.
  const isSilent = !hasUserStartedPlayback || isMuted || volume === 0;
  const isOwner = !!currentUserName && moment.user.name.toLowerCase() === currentUserName.toLowerCase();
  const uploadedAgeInMs = moment.uploadedAt ? Date.now() - new Date(moment.uploadedAt).getTime() : 0;
  const canDelete = isOwner && (!moment.uploadedAt || uploadedAgeInMs <= 3 * 24 * 60 * 60 * 1000);
  const capturedDate = new Date(moment.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const shouldAttachMedia = shouldLoadMedia || shouldPreloadMedia || isActive;

  const formatTime = (time: number) => {
    const minutes = Math.floor(time / 60);
    const seconds = Math.floor(time % 60);
    return `${minutes}:${seconds.toString().padStart(2, '0')}`;
  };

  useEffect(() => {
    setIsVideoLoading(moment.type === 'video');
    setIsLandscapeVideo(false);
  }, [moment.id, moment.type, moment.url]);

  useEffect(() => {
    const handleResize = () => {
      setIsMobileViewport(window.innerWidth < 768);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  useEffect(() => {
    return () => {
      if (playbackIconTimeoutRef.current) {
        clearTimeout(playbackIconTimeoutRef.current);
      }
      if (spaceHoldTimeoutRef.current) {
        clearTimeout(spaceHoldTimeoutRef.current);
      }
      if (pointerHoldTimeoutRef.current) {
        clearTimeout(pointerHoldTimeoutRef.current);
      }
    };
  }, []);

  const showPlaybackIcon = (icon: 'play' | 'pause') => {
    setTransientPlaybackIcon(icon);
    if (playbackIconTimeoutRef.current) {
      clearTimeout(playbackIconTimeoutRef.current);
    }
    playbackIconTimeoutRef.current = setTimeout(() => {
      setTransientPlaybackIcon(null);
      playbackIconTimeoutRef.current = null;
    }, 500);
  };

  const setPlaybackRate = (rate: number) => {
    if (!videoRef.current) return;
    videoRef.current.playbackRate = rate;
  };

  const enableSpeedBoost = (source: 'space' | 'pointer') => {
    if (!videoRef.current || videoRef.current.paused) return false;
    if (source === 'space') speedBoostFromSpaceRef.current = true;
    if (source === 'pointer') speedBoostFromPointerRef.current = true;
    setPlaybackRate(SPEED_BOOST_RATE);
    return true;
  };

  const disableSpeedBoost = (source: 'space' | 'pointer') => {
    if (source === 'space') speedBoostFromSpaceRef.current = false;
    if (source === 'pointer') speedBoostFromPointerRef.current = false;
    if (!speedBoostFromSpaceRef.current && !speedBoostFromPointerRef.current) {
      setPlaybackRate(1);
    }
  };

  const toggleMuteState = () => {
    const mediaElement = videoRef.current;

    if (moment.type === 'video' && isActive && !hasUserStartedPlayback) {
      setHasUserStartedPlayback(true);
      const restoreVolume = Math.max(0.05, previousVolumeRef.current || 1);
      setVolume(restoreVolume);
      setIsMuted(false);
      if (mediaElement && mediaElement.paused) {
        mediaElement.play().catch(() => console.log('Playback blocked'));
      }
      return;
    }

    if (!isMuted) {
      if (volume > 0) previousVolumeRef.current = volume;
      setVolume(0);
      setIsMuted(true);
      return;
    }

    setVolume(Math.max(0.05, previousVolumeRef.current || 1));
    setIsMuted(false);
    // An explicit unmute is a user gesture, so mobile can play with audio immediately.
    if (moment.type === 'video' && isActive && mediaElement?.paused) {
      mediaElement.play().catch(() => console.log('Playback blocked'));
    }
  };

  useEffect(() => {
    if (!shouldAttachMedia) return;

    if (videoRef.current) {
      if (isScrollMuted) {
        videoRef.current.pause();
        setPlaybackRate(1);
        setIsPaused(true);
      } else if (isActive && (hasUserStartedPlayback || shouldAutoplay)) {
        videoRef.current.play().catch(() => console.log("Autoplay blocked"));
        setIsPaused(false);
      } else {
        videoRef.current.pause();
        setPlaybackRate(1);
        setIsPaused(true);
      }
    }
  }, [hasUserStartedPlayback, isActive, isScrollMuted, shouldAttachMedia, shouldAutoplay]);

  useEffect(() => {
    if (moment.type !== 'video' || !videoRef.current) return;
    if (!isActive || isScrollMuted) {
      videoRef.current.pause();
      setPlaybackRate(1);
      setIsPaused(true);
    }
  }, [isActive, isScrollMuted, moment.type]);

  useEffect(() => {
    if (!videoRef.current) return;
    videoRef.current.volume = volume;
  }, [volume, isActive, shouldAttachMedia]); // The video element is replaced when a card becomes active.

  useEffect(() => {
    if (!videoRef.current) return;
    videoRef.current.muted = isScrollMuted || !isActive || !hasUserStartedPlayback || isMuted;
  }, [hasUserStartedPlayback, isActive, isMuted, isScrollMuted]);

  useEffect(() => {
    if (moment.type !== 'video' || !isActive) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isTyping = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if (isTyping) return;

      if (event.code === 'Space') {
        event.preventDefault();
        if (isSpaceDownRef.current) return;
        isSpaceDownRef.current = true;
        spaceHoldTimeoutRef.current = setTimeout(() => {
          enableSpeedBoost('space');
          spaceHoldTimeoutRef.current = null;
        }, HOLD_TO_SPEED_MS);
      }

      if (event.key.toLowerCase() === 'm') {
        event.preventDefault();
        toggleMuteState();
      }
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      // Ignore a Space that was typed in a text field, such as the chat box.
      if (event.code !== 'Space' || !isSpaceDownRef.current) return;
      event.preventDefault();

      if (spaceHoldTimeoutRef.current) {
        clearTimeout(spaceHoldTimeoutRef.current);
        spaceHoldTimeoutRef.current = null;
      }

      if (speedBoostFromSpaceRef.current) {
        disableSpeedBoost('space');
      } else {
        togglePlayPause();
      }

      isSpaceDownRef.current = false;
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      if (spaceHoldTimeoutRef.current) {
        clearTimeout(spaceHoldTimeoutRef.current);
        spaceHoldTimeoutRef.current = null;
      }
      isSpaceDownRef.current = false;
      disableSpeedBoost('space');
    };
  }, [isActive, moment.type, hasUserStartedPlayback, isMuted, volume]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (moment.type !== 'video') return;

    const clearTimer = () => {
      if (unfocusPauseTimeoutRef.current) {
        clearTimeout(unfocusPauseTimeoutRef.current);
        unfocusPauseTimeoutRef.current = null;
      }
    };

    const schedulePauseIfUnfocused = () => {
      clearTimer();
      if (!videoRef.current || videoRef.current.paused) return;
      unfocusPauseTimeoutRef.current = setTimeout(() => {
        const isUnfocused = document.hidden || !document.hasFocus();
        if (isUnfocused && videoRef.current && !videoRef.current.paused) {
          videoRef.current.pause();
          setIsPaused(true);
        }
      }, 5000);
    };

    const handleVisibilityChange = () => {
      const isUnfocused = document.hidden || !document.hasFocus();
      if (isUnfocused) {
        schedulePauseIfUnfocused();
      } else {
        clearTimer();
      }
    };

    window.addEventListener('blur', handleVisibilityChange);
    window.addEventListener('focus', handleVisibilityChange);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      clearTimer();
      window.removeEventListener('blur', handleVisibilityChange);
      window.removeEventListener('focus', handleVisibilityChange);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [moment.type]);

  const togglePlayPause = () => {
    if (!videoRef.current) return;
    if (!hasUserStartedPlayback) {
      setHasUserStartedPlayback(true);
      setIsMuted(false);
      if (videoRef.current.paused) {
        videoRef.current.play().catch(() => console.log('Playback blocked'));
        showPlaybackIcon('pause');
      }
      return;
    }
    if (videoRef.current.paused) {
      videoRef.current.play().catch(() => console.log('Playback blocked'));
      showPlaybackIcon('pause');
    } else {
      videoRef.current.pause();
      showPlaybackIcon('play');
    }
  };

  const handlePointerDown = () => {
    if (moment.type !== 'video' || !isActive) return;
    suppressClickRef.current = false;
    if (pointerHoldTimeoutRef.current) {
      clearTimeout(pointerHoldTimeoutRef.current);
    }
    pointerHoldTimeoutRef.current = setTimeout(() => {
      if (enableSpeedBoost('pointer')) suppressClickRef.current = true;
      pointerHoldTimeoutRef.current = null;
    }, HOLD_TO_SPEED_MS);
  };

  const handlePointerRelease = () => {
    if (pointerHoldTimeoutRef.current) {
      clearTimeout(pointerHoldTimeoutRef.current);
      pointerHoldTimeoutRef.current = null;
    }
    if (speedBoostFromPointerRef.current) {
      disableSpeedBoost('pointer');
      suppressClickRef.current = true;
    }
  };

  const handleLike = async () => {
    if (!currentUserName || isSavingLike) return;
    const nextLiked = !liked;
    const nextLikedBy = nextLiked
      ? [...likedBy, currentUserName]
      : likedBy.filter((name) => name.toLowerCase() !== currentUserName.toLowerCase());

    if (nextLiked) {
      setShowHeartAnimation(true);
      setTimeout(() => setShowHeartAnimation(false), 1000);
    }

    // Show the change right away, then use the server's count, or undo it if saving fails.
    onLikeChange?.(moment.id, Math.max(0, likesCount + (nextLiked ? 1 : -1)), nextLikedBy);
    setIsSavingLike(true);
    try {
      const saved = await apiFetch<{ likes: number; likedBy: string[] }>(`/api/moments/${encodeURIComponent(moment.id)}/like`, {
        method: 'POST',
        body: JSON.stringify({ liked: nextLiked }),
      });
      onLikeChange?.(moment.id, saved.likes, saved.likedBy);
    } catch (err) {
      console.error('Failed to save like:', err);
      onLikeChange?.(moment.id, likesCount, likedBy);
    } finally {
      setIsSavingLike(false);
    }
  };

  // Double-click only ever likes, and undoes the play/pause of its two single clicks.
  const handleDoubleClick = () => {
    if (!liked) void handleLike();
    const video = videoRef.current;
    if (!video || video.paused === wasPausedBeforeClickRef.current) return;
    if (wasPausedBeforeClickRef.current) video.pause();
    else video.play().catch(() => console.log('Playback blocked'));
  };

  const handleDelete = async () => {
    if (!showConfirmDelete) {
      setShowConfirmDelete(true);
      setTimeout(() => setShowConfirmDelete(false), 3000); // Reset after 3s
      return;
    }
    
    setIsDeleting(true);
    try {
      await apiFetch(`/api/moments/${encodeURIComponent(moment.id)}`, { method: 'DELETE' });
      onDelete?.(moment.id);
    } catch (err) {
      console.error('Failed to delete moment:', err);
      alert(err instanceof Error ? err.message : 'Failed to delete this moment.');
    } finally {
      setIsDeleting(false);
      setShowConfirmDelete(false);
    }
  };

  const handleTimeUpdate = () => {
    if (videoRef.current) {
      setCurrentTime(videoRef.current.currentTime);
    }
  };

  const handleLoadedMetadata = () => {
    if (videoRef.current) {
      setDuration(videoRef.current.duration);
      setIsLandscapeVideo(videoRef.current.videoWidth > videoRef.current.videoHeight);
    }
    setIsVideoLoading(false);
  };

  const openFullscreenLandscape = async () => {
    if (!videoRef.current) return;

    try {
      if (!document.fullscreenElement) {
        await videoRef.current.requestFullscreen();
      }

      const orientationApi = (screen.orientation as any);
      if (orientationApi && typeof orientationApi.lock === 'function') {
        await orientationApi.lock('landscape');
      }
    } catch (err) {
      console.error('Failed to rotate video:', err);
    }
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const time = parseFloat(e.target.value);
    if (videoRef.current) {
      videoRef.current.currentTime = time;
      setCurrentTime(time);
    }
  };

  const progressPercent = duration > 0 ? (currentTime / duration) * 100 : 0;

  return (
    <div 
      className="relative h-full w-full bg-black flex items-center justify-center snap-start overflow-hidden group"
      onClick={moment.type === 'video' ? (event) => {
        if (event.detail === 1) wasPausedBeforeClickRef.current = !!videoRef.current?.paused;
        if (suppressClickRef.current) {
          suppressClickRef.current = false;
          return;
        }
        togglePlayPause();
      } : undefined}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerRelease}
      onPointerCancel={handlePointerRelease}
      onPointerLeave={handlePointerRelease}
      onDoubleClick={handleDoubleClick}
    >
      {/* Media Element */}
      {moment.type === 'video' ? (
        shouldAttachMedia ? (
        <motion.div
          key={`${moment.id}-${isActive ? 'active' : 'inactive'}`}
          initial={{ y: isActive ? slideDirection * 36 : 0, opacity: isActive ? 0.85 : 1 }}
          animate={{ y: 0, opacity: 1 }}
          transition={{ duration: 0.24, ease: 'easeOut' }}
          className="h-full w-full"
        >
          <video
            ref={videoRef}
            src={moment.url}
            data-feed-video="true"
            data-feed-index={String(feedIndex)}
            className={`h-full w-full ${isMobileViewport && isLandscapeVideo ? 'object-contain' : 'object-cover'}`}
            controls={false}
            loop
            playsInline
            x-webkit-airplay="deny"
            airplay="deny"
            controlsList="noremoteplayback nodownload nofullscreen"
            disablePictureInPicture
            disableRemotePlayback
            muted={isScrollMuted || !isActive || !hasUserStartedPlayback || isMuted}
            preload={shouldPreloadMedia ? 'auto' : shouldLoadMedia ? 'metadata' : 'none'}
            poster={moment.thumbnailUrl || undefined}
            onTimeUpdate={handleTimeUpdate}
            onLoadedMetadata={handleLoadedMetadata}
            onLoadedData={() => setIsVideoLoading(false)}
            onError={() => setIsVideoLoading(false)}
            onWaiting={() => setIsVideoLoading(true)}
            onCanPlay={() => setIsVideoLoading(false)}
            onPlay={() => setIsPaused(false)}
            onPause={() => setIsPaused(true)}
          />
          {isVideoLoading && (
            <div className="absolute inset-0 flex items-center justify-center bg-black/22 pointer-events-none">
              <div className="w-14 h-14 rounded-full border border-white/15 bg-black/45 backdrop-blur-md flex items-center justify-center">
                <LoaderCircle size={24} className="text-white/80 animate-spin" />
              </div>
            </div>
          )}
            {moment.type === 'video' && isActive && isMobileViewport && isLandscapeVideo && (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  void openFullscreenLandscape();
                }}
                className="absolute bottom-[calc(10.8rem+env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2 z-40 px-4 h-10 rounded-full bg-black/55 border border-white/25 text-white flex items-center justify-center gap-2 hover:bg-black/70 transition-all"
                title="Full screen"
              >
                <Maximize size={16} />
                <span className="text-sm font-semibold">Full screen</span>
              </button>
            )}
        </motion.div>
        ) : (
          <div className="h-full w-full bg-zinc-950 flex items-center justify-center">
            <div className="w-14 h-14 rounded-full border border-white/10 bg-black/30 flex items-center justify-center">
              <LoaderCircle size={24} className="text-white/70 animate-spin" />
            </div>
          </div>
        )
      ) : (
        <motion.div 
          className="h-full w-full relative overflow-hidden"
          initial={{ scale: 1.1 }}
          animate={{ scale: isActive ? 1 : 1.1 }}
          transition={{ duration: 10, ease: "linear" }}
        >
          {shouldAttachMedia ? (
            <img 
              src={moment.url} 
              alt={moment.description} 
              className="h-full w-full object-cover"
              loading={shouldPreloadMedia ? 'eager' : 'lazy'}
              fetchPriority={isActive ? 'high' : 'auto'}
              referrerPolicy="no-referrer"
            />
          ) : (
            <div className="h-full w-full bg-zinc-950" />
          )}
          {/* Subtle Ken Burns effect for images */}
          <motion.div 
            className="absolute inset-0 bg-black/10"
            animate={{ opacity: isActive ? 0 : 0.3 }}
          />
        </motion.div>
      )}

      {/* Minimal Overlay */}
      <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-black/20 pointer-events-none" />

      {/* Desktop Editorial Content Layout */}
      <div className="hidden md:flex absolute inset-0 p-6 md:p-12 pb-[calc(7rem+env(safe-area-inset-bottom))] md:pb-12 flex-col justify-end pointer-events-none">
        <motion.div 
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: isActive ? 1 : 0, y: isActive ? 0 : 20 }}
          transition={{ duration: 0.6, delay: 0.2 }}
          className="max-w-xl"
        >
          <div className="flex items-center gap-3 mb-4 md:mb-6">
            <div className="w-10 h-10 md:w-12 md:h-12 rounded-full border border-white/20 overflow-hidden bg-white/10 backdrop-blur-md">
              <img src={moment.user.avatar} alt={moment.user.name} className="w-full h-full object-cover" referrerPolicy="no-referrer" />
            </div>
            <div>
              <p className="text-white/40 text-[8px] md:text-[10px] uppercase tracking-[0.2em] font-bold">Posted By</p>
              <h3 className="text-white font-medium tracking-tight text-base md:text-lg">@{moment.user.name}</h3>
            </div>
          </div>

          <h1 className="text-white text-3xl md:text-5xl font-light tracking-tighter leading-tight mb-4 md:mb-6 italic serif">
            {moment.description}
          </h1>

          {/* Progress Bar (Only for Video) */}
          {moment.type === 'video' && (
            <div {...isolateFromCard} className="mb-6 md:mb-8 pointer-events-auto">
              <div className="flex items-center justify-between text-[10px] text-white/40 uppercase tracking-widest font-bold mb-2">
                <span>{formatTime(currentTime)}</span>
                <span>{formatTime(duration)}</span>
              </div>
              <div className="relative group/progress h-6 flex items-center">
                <input 
                  type="range"
                  min="0"
                  max={duration || 0}
                  step="0.1"
                  value={currentTime}
                  onChange={handleSeek}
                  className="absolute inset-0 w-full h-1 bg-white/10 rounded-full appearance-none cursor-pointer accent-white hover:h-1.5 transition-all outline-none"
                  style={{
                    background: `linear-gradient(to right, white ${progressPercent}%, rgba(255,255,255,0.1) ${progressPercent}%)`
                  }}
                />
              </div>
            </div>
          )}

          <div {...isolateFromCard} className="flex items-center gap-6 pointer-events-auto">
            <div className="flex items-center gap-2 text-white/60 text-sm font-medium">
              <MapPin size={16} className="text-emerald-400" />
              {moment.location}
            </div>
            
            <div className="h-4 w-px bg-white/10" />

            <div className="text-white/40 text-[10px] uppercase tracking-widest font-bold flex flex-col leading-tight">
              <span>Captured {capturedDate}</span>
            </div>
            
            <div className="h-4 w-px bg-white/10" />

            <button 
              onClick={handleLike}
              className="flex items-center gap-2 group/like"
            >
              <Heart 
                size={20} 
                className={`transition-all duration-300 ${liked ? 'text-red-500 fill-red-500 scale-110' : 'text-white/40 group-hover/like:text-white'}`} 
              />
              <span className="text-white/40 text-sm font-medium group-hover/like:text-white transition-colors">
                {likesCount.toLocaleString()}
              </span>
            </button>

            {moment.type === 'video' && (
              <>
                <div className="h-4 w-px bg-white/10" />
                <div className="flex items-center gap-2 text-white/50">
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      toggleMuteState();
                    }}
                    className="text-white/60 hover:text-white transition-colors"
                    title={isSilent ? 'Unmute (M)' : 'Mute (M)'}
                  >
                    {isSilent ? <VolumeX size={18} /> : <Volume2 size={18} />}
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={isSilent ? 0 : volume}
                    onChange={(event) => {
                      const nextVolume = Number(event.target.value);
                      setHasUserStartedPlayback(true);
                      setVolume(nextVolume);
                      if (nextVolume > 0) {
                        previousVolumeRef.current = nextVolume;
                        if (isMuted) setIsMuted(false);
                      } else {
                        setIsMuted(true);
                      }
                    }}
                    className="w-20 accent-white"
                    title="Volume"
                  />
                </div>
              </>
            )}

            {moment.type === 'video' && onShareToChat && (
              <>
                <div className="h-4 w-px bg-white/10" />
                <button
                  onClick={() => onShareToChat(moment)}
                  className="flex items-center gap-2 text-white/40 hover:text-white transition-colors"
                  title="Share to live chat"
                >
                  <Send size={18} />
                  <span className="text-[10px] uppercase tracking-widest font-bold">Share</span>
                </button>
              </>
            )}

            {onDelete && canDelete && !isMobileViewport && (
              <>
                <div className="h-4 w-px bg-white/10" />
                <button 
                  onClick={handleDelete}
                  disabled={isDeleting}
                  className={`flex items-center gap-2 transition-all duration-300 ${showConfirmDelete ? 'text-red-500 font-bold scale-110' : 'text-white/40 hover:text-red-500'} disabled:opacity-50`}
                  title={showConfirmDelete ? "Click again to confirm" : "Delete Moment"}
                >
                  <Trash2 size={20} />
                  {showConfirmDelete && <span className="text-[10px] uppercase tracking-tighter">Confirm?</span>}
                </button>
              </>
            )}
          </div>
        </motion.div>
      </div>

      {/* Mobile TikTok-style UI */}
      <div className="md:hidden pointer-events-none absolute inset-0">
        <div {...isolateFromCard} className="absolute right-3 bottom-[calc(7.2rem+env(safe-area-inset-bottom))] z-40 flex flex-col items-center gap-4 pointer-events-auto">
          <div className="w-11 h-11 rounded-full border border-white/30 overflow-hidden bg-black/30 backdrop-blur-sm">
            <img src={moment.user.avatar} alt={moment.user.name} className="w-full h-full object-cover" referrerPolicy="no-referrer" />
          </div>

          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              void handleLike();
            }}
            className="flex flex-col items-center text-white"
          >
            <Heart
              size={26}
              className={`${liked ? 'text-red-500 fill-red-500' : 'text-white'}`}
            />
            <span className="text-[11px] font-semibold mt-1">{likesCount.toLocaleString()}</span>
          </button>

          {moment.type === 'video' && (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                toggleMuteState();
              }}
              className="flex flex-col items-center text-white"
              title={isSilent ? 'Unmute (M)' : 'Mute (M)'}
            >
              {isSilent ? <VolumeX size={24} /> : <Volume2 size={24} />}
              <span className="text-[11px] font-semibold mt-1">Sound</span>
            </button>
          )}

          {moment.type === 'video' && onShareToChat && (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onShareToChat(moment);
              }}
              className="flex flex-col items-center text-white"
              title="Share"
            >
              <Send size={24} />
              <span className="text-[11px] font-semibold mt-1">Share</span>
            </button>
          )}
        </div>

        <div className="absolute left-3 right-20 bottom-[calc(6.6rem+env(safe-area-inset-bottom))] z-40 pointer-events-none">
          <p className="text-white text-sm font-semibold mb-1">@{moment.user.name}</p>
          <p className="text-white/90 text-sm leading-snug mb-1 line-clamp-2">{moment.description}</p>
          <p className="text-white/70 text-xs uppercase tracking-wide">{moment.location} • {capturedDate}</p>
        </div>
      </div>

      {/* Double Click Heart Animation */}
      <AnimatePresence>
        {showHeartAnimation && (
          <motion.div
            initial={{ scale: 0, opacity: 0, rotate: -20 }}
            animate={{ scale: 1.2, opacity: 1, rotate: 0 }}
            exit={{ scale: 1.5, opacity: 0, rotate: 20 }}
            className="absolute z-50 pointer-events-none"
          >
            <Heart size={120} fill="#ef4444" className="text-red-500 drop-shadow-2xl" />
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {moment.type === 'video' && transientPlaybackIcon && (
          <motion.div
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 1.08 }}
            className="absolute z-40 w-16 h-16 md:w-20 md:h-20 rounded-full bg-black/45 border border-white/30 text-white flex items-center justify-center pointer-events-none"
          >
            {transientPlaybackIcon === 'play' ? <Play size={30} /> : <Pause size={30} />}
          </motion.div>
        )}
      </AnimatePresence>

      {moment.type === 'video' && isPaused && isActive && !isMobileViewport && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            toggleMuteState();
          }}
          className="absolute z-40 top-6 right-6 w-12 h-12 rounded-full bg-black/45 border border-white/30 text-white flex items-center justify-center hover:bg-black/60 transition-all"
          title={isSilent ? 'Unmute (M)' : 'Mute (M)'}
        >
          {isSilent ? <VolumeX size={20} /> : <Volume2 size={20} />}
        </button>
      )}
    </div>
  );
};
