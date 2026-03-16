import { Moment } from './types';

export const MOCK_MOMENTS: Moment[] = [
  {
    id: '1',
    type: 'video',
    url: 'https://assets.mixkit.co/videos/preview/mixkit-girl-walking-on-the-beach-at-sunset-1512-large.mp4',
    thumbnailUrl: 'https://picsum.photos/seed/beach/400/600',
    user: {
      id: '1',
      name: 'coralgamin',
      avatar: 'https://api.dicebear.com/7.x/adventurer/svg?seed=Felix&flip=true',
    },
    location: 'Malibu Beach, CA',
    description: 'Golden hour walks are the best! 🌅 #beach #sunset #outing',
    likes: 1240,
    isLiked: false,
    tags: ['beach', 'sunset', 'nature'],
    createdAt: '2026-03-10T18:30:00Z',
  },
  {
    id: '2',
    type: 'video',
    url: 'https://assets.mixkit.co/videos/preview/mixkit-serving-a-delicious-pizza-in-a-restaurant-4443-large.mp4',
    thumbnailUrl: 'https://picsum.photos/seed/pizza/400/600',
    user: {
      id: '2',
      name: 'kevnezra',
      avatar: 'https://api.dicebear.com/7.x/adventurer/svg?seed=Max',
    },
    location: 'Tony\'s Pizzeria, NYC',
    description: 'Best pizza in the city! 🍕 Must try the truffle oil topping. #foodie #nyc #pizza',
    likes: 850,
    isLiked: false,
    tags: ['food', 'nyc', 'restaurant'],
    createdAt: '2026-03-12T20:15:00Z',
  },
  {
    id: '3',
    type: 'image',
    url: 'https://picsum.photos/seed/mountain-view/1080/1920',
    thumbnailUrl: 'https://picsum.photos/seed/mountain-view/400/600',
    user: {
      id: '2',
      name: 'kevnezra',
      avatar: 'https://api.dicebear.com/7.x/adventurer/svg?seed=Max',
    },
    location: 'Swiss Alps',
    description: 'Waking up to this view. 🏔️ #mountains #nature #travel',
    likes: 245,
    isLiked: true,
    tags: ['mountains', 'nature'],
    createdAt: '2026-03-15T08:00:00Z',
  }
];
