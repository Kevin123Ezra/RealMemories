import React, { useState, useRef, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Heart, MapPin, Trash2, Play, Send, LoaderCircle } from 'lucide-react';
import { Moment } from '../types';

interface MomentCardProps {
  moment: Moment;
  feedIndex?: number;
  slideDirection?: 1 | -1;
  isActive: boolean;
  shouldAutoplay?: boolean;
  feedAudioEnabled?: boolean;
  feedMuted?: boolean;
  onEnableFeedAudio?: () => void;
  onActiveProgress?: (seconds: number) => void;
  isScrollMuted?: boolean;
  shouldLoadMedia?: boolean;
  shouldPreloadMedia?: boolean;
  onDelete?: (id: string) => void;
  onShareToChat?: (moment: Moment) => void;
  onVideoError?: (momentId: string) => void;
  currentUserName?: string;
}

export const MomentCard: React.FC<MomentCardProps> = ({
  moment,
  feedIndex = -1,
  slideDirection = 1,
  isActive,
  shouldAutoplay = false,
  feedAudioEnabled = false,
  feedMuted = false,
  onEnableFeedAudio,
  onActiveProgress,
  isScrollMuted = false,
  shouldLoadMedia = true,
  shouldPreloadMedia = true,
  onDelete,
  onShareToChat,
  onVideoError,
  currentUserName,
}) => {
  const [liked, setLiked] = useState(moment.isLiked);
  const [likesCount, setLikesCount] = useState(moment.likes);
  const [showHeartAnimation, setShowHeartAnimation] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [showConfirmDelete, setShowConfirmDelete] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isPaused, setIsPaused] = useState(false);
  const [isVideoLoading, setIsVideoLoading] = useState(moment.type === 'video');
  const [hasUserStartedPlayback, setHasUserStartedPlayback] = useState(false);
  const [videoSrc, setVideoSrc] = useState(moment.url);
  const [hasRetriedVideoLoad, setHasRetriedVideoLoad] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const unfocusPauseTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isOwner = !!currentUserName && moment.user.name.toLowerCase() === currentUserName.toLowerCase();
  const uploadedAgeInMs = moment.uploadedAt ? Date.now() - new Date(moment.uploadedAt).getTime() : 0;
  const canDelete = isOwner && (!moment.uploadedAt || uploadedAgeInMs <= 3 * 24 * 60 * 60 * 1000);
  const capturedDate = new Date(moment.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const uploadedDate = moment.uploadedAt
    ? new Date(moment.uploadedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
    : null;
  const shouldAttachMedia = shouldLoadMedia || shouldPreloadMedia || isActive;

  const formatTime = (time: number) => {
    const minutes = Math.floor(time / 60);
    const seconds = Math.floor(time % 60);
    return `${minutes}:${seconds.toString().padStart(2, '0')}`;
  };

  useEffect(() => {
    setIsVideoLoading(moment.type === 'video');
    setVideoSrc(moment.url);
    setHasRetriedVideoLoad(false);
  }, [moment.id, moment.type, moment.url]);

  useEffect(() => {
    if (!shouldAttachMedia) return;

    if (videoRef.current) {
      if (isScrollMuted) {
        videoRef.current.pause();
        setIsPaused(true);
      } else if (isActive && (hasUserStartedPlayback || shouldAutoplay)) {
        videoRef.current.play().catch(() => console.log("Autoplay blocked"));
        setIsPaused(false);
      } else {
        videoRef.current.pause();
        setIsPaused(true);
      }
    }
  }, [hasUserStartedPlayback, isActive, isScrollMuted, shouldAttachMedia, shouldAutoplay]);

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

    if (!feedAudioEnabled) {
      onEnableFeedAudio?.();
      setHasUserStartedPlayback(true);
      videoRef.current.muted = feedMuted;
      if (videoRef.current.paused) {
        videoRef.current.play().catch(() => console.log('Playback blocked'));
      }
      return;
    }
    if (videoRef.current.paused) {
      videoRef.current.play().catch(() => console.log('Playback blocked'));
    } else {
      videoRef.current.pause();
    }
  };

  const handleLike = async () => {
    const newLikedState = !liked;
    
    if (!liked) {
      setLikesCount(prev => prev + 1);
      setShowHeartAnimation(true);
      setTimeout(() => setShowHeartAnimation(false), 1000);
    } else {
      setLikesCount(prev => prev - 1);
    }
    setLiked(newLikedState);

    // Persist like to server
    try {
      await fetch(`/api/moments/${moment.id}/like`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ liked: newLikedState }),
      });
    } catch (err) {
      console.error('Failed to persist like:', err);
    }
  };

  const handleDelete = async () => {
    if (!showConfirmDelete) {
      setShowConfirmDelete(true);
      setTimeout(() => setShowConfirmDelete(false), 3000); // Reset after 3s
      return;
    }
    
    setIsDeleting(true);
    try {
      const res = await fetch(`/api/moments/${moment.id}`, {
        method: 'DELETE',
        headers: {
          'x-user-name': currentUserName || '',
        },
      });
      if (res.ok && onDelete) {
        onDelete(moment.id);
      } else {
        console.error('Delete failed:', await res.text());
      }
    } catch (err) {
      console.error('Failed to delete moment:', err);
    } finally {
      setIsDeleting(false);
      setShowConfirmDelete(false);
    }
  };

  const handleTimeUpdate = () => {
    if (videoRef.current) {
      setCurrentTime(videoRef.current.currentTime);
      if (isActive && onActiveProgress) {
        onActiveProgress(videoRef.current.currentTime);
      }
    }
  };

  const handleLoadedMetadata = () => {
    if (videoRef.current) {
      setDuration(videoRef.current.duration);
    }
    setIsVideoLoading(false);
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const time = parseFloat(e.target.value);
    if (videoRef.current) {
      videoRef.current.currentTime = time;
      setCurrentTime(time);
    }
  };

  const handleVideoError = () => {
    if (!hasRetriedVideoLoad) {
      setHasRetriedVideoLoad(true);
      const separator = moment.url.includes('?') ? '&' : '?';
      setVideoSrc(`${moment.url}${separator}cb=${Date.now()}`);
      setIsVideoLoading(true);
      return;
    }

    setIsVideoLoading(false);
    onVideoError?.(moment.id);
  };

  return (
    <div 
      className="relative h-full w-full bg-black flex items-center justify-center snap-start overflow-hidden group"
      onClick={moment.type === 'video' ? togglePlayPause : undefined}
      onDoubleClick={handleLike}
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
            src={videoSrc}
            data-feed-video="true"
            data-feed-index={String(feedIndex)}
            className="h-full w-full object-cover"
            loop
            playsInline
            muted={isScrollMuted || !isActive || !feedAudioEnabled || feedMuted}
            preload={shouldPreloadMedia ? 'auto' : shouldLoadMedia ? 'metadata' : 'none'}
            poster={moment.thumbnailUrl || undefined}
            onTimeUpdate={handleTimeUpdate}
            onLoadedMetadata={handleLoadedMetadata}
            onLoadedData={() => setIsVideoLoading(false)}
            onWaiting={() => setIsVideoLoading(true)}
            onCanPlay={() => setIsVideoLoading(false)}
            onError={handleVideoError}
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

      {/* Editorial Content Layout */}
      <div className="absolute inset-0 p-6 md:p-12 flex flex-col justify-end pointer-events-none">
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
            <div className="mb-6 md:mb-8 pointer-events-auto">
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
                    background: `linear-gradient(to right, white ${(currentTime / duration) * 100}%, rgba(255,255,255,0.1) ${(currentTime / duration) * 100}%)`
                  }}
                />
              </div>
            </div>
          )}

          <div className="flex items-center gap-6 pointer-events-auto">
            <div className="flex items-center gap-2 text-white/60 text-sm font-medium">
              <MapPin size={16} className="text-emerald-400" />
              {moment.location}
            </div>
            
            <div className="h-4 w-px bg-white/10" />

            <div className="text-white/40 text-[10px] uppercase tracking-widest font-bold flex flex-col leading-tight">
              <span>Captured {capturedDate}</span>
              {uploadedDate && <span>Uploaded {uploadedDate}</span>}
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

            {onDelete && canDelete && (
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

      {moment.type === 'video' && isPaused && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            togglePlayPause();
          }}
          className="absolute z-40 w-16 h-16 md:w-20 md:h-20 rounded-full bg-black/45 border border-white/30 text-white flex items-center justify-center hover:bg-black/60 transition-all"
          title="Play"
        >
          <Play size={30} />
        </button>
      )}
    </div>
  );
};
