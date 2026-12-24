import { randomBytes, scryptSync, timingSafeEqual, createHmac } from 'crypto';

export interface AuthUser {
  id: string;
  name: string;
  avatar: string;
}

export interface StoredUser {
  id: string;
  name: string;
  avatar: string;
  passwordHash: string;
}

export interface ResetToken {
  token: string;
  userName: string;
  expiresAt: number;
}

const hashPassword = (password: string): string => {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
};

const verifyPassword = (password: string, stored: string): boolean => {
  const parts = stored.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hash] = parts;
  try {
    const computed = scryptSync(password, salt, 64);
    const expected = Buffer.from(hash, 'hex');
    if (computed.length !== expected.length) return false;
    return timingSafeEqual(computed, expected);
  } catch {
    return false;
  }
};

const isProduction = (): boolean => process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);

export const MIN_PASSWORD_LENGTH = 8;

const secret = (): string => {
  if (process.env.AUTH_SECRET) return process.env.AUTH_SECRET;
  // With a known secret anyone could forge a login, so never fall back in production.
  if (isProduction()) throw new Error('AUTH_SECRET is not set.');
  return 'dev-insecure-secret-change-me';
};

const b64url = (buf: Buffer | string): string => {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  return b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const signToken = (user: AuthUser): string => {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64url(JSON.stringify({
    sub: user.id,
    name: user.name,
    avatar: user.avatar,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30,
  }));
  const sig = b64url(createHmac('sha256', secret()).update(`${header}.${payload}`).digest());
  return `${header}.${payload}.${sig}`;
};

const verifyToken = (token: string): AuthUser | null => {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, payload, sig] = parts;
  const expectedSig = b64url(createHmac('sha256', secret()).update(`${header}.${payload}`).digest());
  try {
    if (!timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))) return null;
  } catch {
    return null;
  }
  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64').toString('utf8')) as any;
    if (!decoded || typeof decoded !== 'object') return null;
    if (typeof decoded.exp === 'number' && decoded.exp < Math.floor(Date.now() / 1000)) return null;
    if (!decoded.sub || !decoded.name) return null;
    return { id: String(decoded.sub), name: String(decoded.name), avatar: String(decoded.avatar || '') };
  } catch {
    return null;
  }
};

const userFromAuthHeader = (headerValue: string | undefined): AuthUser | null => {
  if (!headerValue) return null;
  const match = headerValue.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  return verifyToken(match[1].trim());
};

// --- user-array operations ---

const findUser = (users: StoredUser[], name: string): StoredUser | undefined =>
  users.find((u) => u.name.toLowerCase() === name.toLowerCase().trim());

const login = (users: StoredUser[], username: string, password: string): { token: string; user: AuthUser } | null => {
  const user = findUser(users, username);
  if (!user) return null;
  if (!verifyPassword(password, user.passwordHash)) return null;
  const authUser: AuthUser = { id: user.id, name: user.name, avatar: user.avatar };
  return { token: signToken(authUser), user: authUser };
};

const register = (users: StoredUser[], username: string, password: string): { ok: true; user: AuthUser; token: string; users: StoredUser[] } | { ok: false; error: string } => {
  const name = username.trim();
  if (!name || !password) return { ok: false, error: 'Username and password are required.' };
  if (password.length < MIN_PASSWORD_LENGTH) return { ok: false, error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` };
  if (findUser(users, name)) return { ok: false, error: 'Username already taken.' };
  const newUser: StoredUser = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name,
    avatar: `https://api.dicebear.com/7.x/adventurer/svg?seed=${encodeURIComponent(name)}`,
    passwordHash: hashPassword(password),
  };
  const authUser: AuthUser = { id: newUser.id, name: newUser.name, avatar: newUser.avatar };
  return { ok: true, user: authUser, token: signToken(authUser), users: [...users, newUser] };
};

// Default accounts, created only when no users are stored yet. Passwords come from the environment.
const seedPassword = (name: string, envName: string): string => {
  const configured = process.env[envName];
  if (configured) {
    if (configured.length < 8) throw new Error(`${envName} must be at least 8 characters.`);
    return configured;
  }
  if (isProduction()) throw new Error(`${envName} is not set.`);
  const generated = randomBytes(9).toString('base64url');
  console.log(`[dev] ${envName} is not set. Created "${name}" with password: ${generated}`);
  return generated;
};

const defaultUsers = (): StoredUser[] => ([
  { id: '1', name: 'coralgamin', avatar: 'https://api.dicebear.com/7.x/adventurer/svg?seed=Felix&flip=true', passwordHash: hashPassword(seedPassword('coralgamin', 'SEED_PASSWORD_CORALGAMIN')) },
  { id: '2', name: 'kevnezra', avatar: 'https://api.dicebear.com/7.x/adventurer/svg?seed=Max', passwordHash: hashPassword(seedPassword('kevnezra', 'SEED_PASSWORD_KEVNEZRA')) },
]);

export { hashPassword, verifyPassword, signToken, verifyToken, userFromAuthHeader, findUser, login, register, defaultUsers };