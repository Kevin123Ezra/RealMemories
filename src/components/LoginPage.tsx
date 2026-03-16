import React, { useState } from 'react';
import { motion } from 'motion/react';
import { Eye, EyeOff } from 'lucide-react';
import { User } from '../types';

interface LoginPageProps {
  onLogin: (user: User) => void;
}

const ALLOWED_USERS = [
  { id: '1', name: 'coralgamin', avatar: 'https://api.dicebear.com/7.x/adventurer/svg?seed=Felix&flip=true', password: 'akash123' },
  { id: '2', name: 'kevnezra', avatar: 'https://api.dicebear.com/7.x/adventurer/svg?seed=Max', password: 'kevin123' }
];


export const LoginPage: React.FC<LoginPageProps> = ({ onLogin }) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const handleLogin = (e: React.FormEvent) => {
    e.preventDefault();
    const user = ALLOWED_USERS.find(u => u.name.toLowerCase() === username.toLowerCase());
    if (user) {
      if (password === user.password) {
        onLogin({ id: user.id, name: user.name, avatar: user.avatar });
      } else {
        setError('Incorrect password.');
        setTimeout(() => setError(''), 3000);
      }
    } else {
      setError('Access denied. This space is reserved.');
      setTimeout(() => setError(''), 3000);
    }
  };

  return (
    <div className="fixed inset-0 bg-black flex items-center justify-center p-6 z-[100]">
      <div className="max-w-md w-full">
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.8 }}
          className="text-center w-full"
        >
          <h1 className="text-white text-5xl md:text-6xl font-light tracking-tighter mb-4 italic serif">
            Moments
          </h1>
          <p className="text-white/40 text-[10px] md:text-xs uppercase tracking-[0.3em] mb-8 md:mb-12">
            Private Collection
          </p>

          <form onSubmit={handleLogin} className="space-y-6 max-w-sm mx-auto" autoComplete="on">
            <div className="relative mb-4">
              <input
                type="text"
                name="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Enter Username"
                className="w-full bg-transparent border-b border-white/10 py-4 text-white text-center focus:outline-none focus:border-white/40 transition-colors tracking-widest uppercase text-sm"
                autoFocus
                autoComplete="username"
              />
            </div>
            <div className="relative mb-4">
              <input
                type={showPassword ? 'text' : 'password'}
                name="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter Password"
                className="w-full bg-transparent border-b border-white/10 py-4 pr-10 text-white text-center focus:outline-none focus:border-white/40 transition-colors tracking-widest uppercase text-sm"
                autoComplete="current-password"
              />
              <button
                type="button"
                onClick={() => setShowPassword(prev => !prev)}
                className="absolute right-0 top-1/2 -translate-y-1/2 text-white/40 hover:text-white transition-colors p-1"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
              {error && (
                <motion.p
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  className="absolute -bottom-8 left-0 right-0 text-red-500 text-[10px] uppercase tracking-widest"
                >
                  {error}
                </motion.p>
              )}
            </div>
            <button
              type="submit"
              className="w-full py-4 bg-white text-black text-[10px] uppercase tracking-[0.4em] font-bold hover:bg-emerald-400 transition-colors duration-500 mt-8"
              autoComplete="off"
            >
              Enter Space
            </button>
          </form>

          <div className="mt-24 flex justify-center gap-8">
            {ALLOWED_USERS.map(user => (
              <button
                key={user.id}
                type="button"
                onClick={() => {
                  setUsername(user.name);
                  setError('');
                }}
                className="text-center opacity-20 hover:opacity-100 transition-opacity cursor-pointer"
                title={`Use @${user.name}`}
              >
                <div className="w-10 h-10 rounded-full border border-white/20 overflow-hidden mb-2 mx-auto grayscale">
                  <img src={user.avatar} alt={user.name} className="w-full h-full object-cover" />
                </div>
                <p className="text-[8px] text-white uppercase tracking-widest">@{user.name}</p>
              </button>
            ))}
          </div>
        </motion.div>
      </div>
    </div>
  );
};
