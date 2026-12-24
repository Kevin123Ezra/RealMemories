export interface User {
  id: string;
  name: string;
  avatar: string;
}

export interface Moment {
  id: string;
  type: 'video' | 'image';
  url: string;
  thumbnailUrl: string;
  user: User;
  location: string;
  description: string;
  likes: number;
  isLiked: boolean;
  likedBy?: string[];
  tags: string[];
  createdAt: string;
  uploadedAt?: string;
}

export interface ChatMessage {
  id: string;
  text?: string;
  type: 'text' | 'image' | 'video';
  mediaUrl?: string;
  sharedMomentId?: string;
  sharedMomentType?: 'video' | 'image';
  sharedMomentDescription?: string;
  sharedMomentLocation?: string;
  replyTo?: {
    id: string;
    userName?: string;
    text?: string;
    type?: 'text' | 'image' | 'video';
  };
  seenBy?: string[];
  sender: 'user' | 'other';
  userName?: string;
  userAvatar?: string;
  timestamp: string;
  editedAt?: string;
  deletedAt?: string;
}
