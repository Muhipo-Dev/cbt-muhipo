import { SignJWT, jwtVerify } from 'jose';
import bcrypt from 'bcryptjs';
import { cookies } from 'next/headers';

if (!process.env.JWT_SECRET && process.env.NODE_ENV === 'production') {
  console.error('[SECURITY WARNING] JWT_SECRET environment variable is not set in production! Set a strong random JWT_SECRET immediately.');
}

const SECRET_KEY = new TextEncoder().encode(
  process.env.JWT_SECRET || 'cbt-muhipo-default-fallback-secret-2026'
);

export interface TokenPayload {
  userId: string;
  username: string;
  name: string;
  role: 'SUPERADMIN' | 'ADMIN' | 'GURU' | 'PROKTOR' | 'SISWA';
  nomorPeserta?: string | null;
  kelasNama?: string | null;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = await bcrypt.genSalt(10);
  return bcrypt.hash(password, salt);
}

export async function comparePassword(password: string, hashedOrPlain: string): Promise<boolean> {
  if (!password || !hashedOrPlain) return false;
  const isBcryptHash = /^\$2[aby]\$\d{2}\$/.test(hashedOrPlain);
  // Only allow direct plaintext comparison for legacy non-bcrypt stored passwords.
  // Never allow submitting a leaked bcrypt hash string as the password.
  if (!isBcryptHash) {
    return password === hashedOrPlain;
  }
  try {
    return await bcrypt.compare(password, hashedOrPlain);
  } catch {
    return false;
  }
}

export async function signToken(payload: TokenPayload): Promise<string> {
  return new SignJWT({ ...payload })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('12h')
    .sign(SECRET_KEY);
}

export async function verifyToken(token: string): Promise<TokenPayload | null> {
  try {
    const { payload } = await jwtVerify(token, SECRET_KEY);
    return payload as unknown as TokenPayload;
  } catch (error) {
    return null;
  }
}

export async function getSessionUser(): Promise<TokenPayload | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get('cbt_token')?.value;
  if (!token) return null;
  return verifyToken(token);
}

