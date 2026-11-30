import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { comparePassword, signToken } from '@/lib/auth';
import { pruneAdminAuditLogs, ADMIN_AUDIT_ROLES } from '@/lib/admin-audit';

// Proteksi Brute-Force Login per (IP + Username) agar 790 siswa di 1 Wi-Fi NAT sekolah tidak saling memblokir,
// namun percobaan tebak password Admin/Guru/Siswa langsung diblokir sementara setelah 8 kali gagal dalam 5 menit.
const MAX_LOGIN_FAILURES = 8;
const LOGIN_LOCK_WINDOW_MS = 5 * 60 * 1000;
const globalLoginGuard = globalThis as unknown as {
  __cbtLoginFailMap?: Map<string, { count: number; firstAttemptAt: number; lockedUntil: number }>;
};
const loginFailMap =
  globalLoginGuard.__cbtLoginFailMap ??
  new Map<string, { count: number; firstAttemptAt: number; lockedUntil: number }>();
globalLoginGuard.__cbtLoginFailMap = loginFailMap;

function recordLoginFailure(key: string) {
  const now = Date.now();
  if (loginFailMap.size > 2000) {
    for (const [k, v] of loginFailMap.entries()) {
      if (now - v.firstAttemptAt > LOGIN_LOCK_WINDOW_MS && v.lockedUntil <= now) {
        loginFailMap.delete(k);
      }
    }
  }
  const entry = loginFailMap.get(key);
  if (!entry || now - entry.firstAttemptAt > LOGIN_LOCK_WINDOW_MS) {
    loginFailMap.set(key, { count: 1, firstAttemptAt: now, lockedUntil: 0 });
    return;
  }
  entry.count += 1;
  if (entry.count >= MAX_LOGIN_FAILURES) {
    entry.lockedUntil = now + LOGIN_LOCK_WINDOW_MS;
  }
}

export async function POST(request: NextRequest) {
  try {
    const { username, password } = await request.json();

    if (!username || !password) {
      return NextResponse.json(
        { success: false, message: 'ID / Username / No Peserta dan Password wajib diisi' },
        { status: 400 }
      );
    }

    const trimmedInput = String(username).trim();
    const clientIp =
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      request.headers.get('x-real-ip') ||
      'local';
    const rateKey = `${clientIp}::${trimmedInput.toLowerCase()}`;
    const existingLimit = loginFailMap.get(rateKey);
    if (existingLimit && existingLimit.lockedUntil > Date.now()) {
      const waitSec = Math.ceil((existingLimit.lockedUntil - Date.now()) / 1000);
      return NextResponse.json(
        {
          success: false,
          message: `Terlalu banyak percobaan login gagal. Silakan tunggu ${Math.ceil(waitSec / 60)} menit sebelum mencoba kembali.`,
        },
        { status: 429 }
      );
    }

    // 1. CARI USER DI DATABASE CBT
    // Untuk SISWA, username login wajib menggunakan Nomor Peserta (nomorPeserta)
    // Untuk ADMIN/GURU/PROKTOR, bisa via username atau nip
    const user = await prisma.user.findFirst({
      where: {
        OR: [
          { nomorPeserta: trimmedInput, role: 'SISWA' },
          { username: trimmedInput, nomorPeserta: null, role: 'SISWA' },
          { username: trimmedInput, role: { not: 'SISWA' } },
          { nip: trimmedInput, role: { not: 'SISWA' } },
        ],
      },
      include: {
        kelas: true,
      },
    });

    if (!user) {
      recordLoginFailure(rateKey);
      return NextResponse.json(
        {
          success: false,
          message: 'Akun tidak ditemukan. Pastikan ID / Username terdaftar.',
        },
        { status: 401 }
      );
    }

    // 2. Verifikasi Password
    const isPasswordValid = await comparePassword(password, user.password);

    if (!isPasswordValid) {
      recordLoginFailure(rateKey);
      return NextResponse.json(
        {
          success: false,
          message: 'Kata Sandi salah. Silakan coba kembali atau hubungi proktor/administrator.',
        },
        { status: 401 }
      );
    }

    // Bersihkan counter gagal setelah login berhasil
    loginFailMap.delete(rateKey);

    // 3. Catat log aktivitas login
    await prisma.logAktivitasUjian.create({
      data: {
        userId: user.id,
        aktivitas: 'LOGIN',
        detail: `Pengguna ${user.name} (${user.role}) berhasil login ke CBT MUHIPO.`,
      },
    });
    if ((ADMIN_AUDIT_ROLES as readonly string[]).includes(user.role)) {
      await pruneAdminAuditLogs();
    }

    // 4. Generate JWT Token
    const token = await signToken({
      userId: user.id,
      username: user.username,
      name: user.name,
      role: user.role as any,
      nomorPeserta: user.nomorPeserta,
      kelasNama: user.kelas?.nama || null,
    });

    const response = NextResponse.json({
      success: true,
      message: 'Login berhasil',
      user: {
        id: user.id,
        username: user.username,
        name: user.name,
        role: user.role,
        nomorPeserta: user.nomorPeserta,
        kelas: user.kelas?.nama || null,
        ruangUjian: user.ruangUjian,
        sesiUjian: user.sesiUjian,
      },
    });

    // Deteksi protokol apakah HTTPS
    const forwardedProto = request.headers.get('x-forwarded-proto');
    const isHttps = forwardedProto ? forwardedProto === 'https' : request.url.startsWith('https://');

    // Set cookie HTTP-only
    response.cookies.set({
      name: 'cbt_token',
      value: token,
      httpOnly: true,
      secure: isHttps,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 12, // 12 Jam
    });

    return response;
  } catch (error: any) {
    console.error('Login error:', error);
    return NextResponse.json(
      { success: false, message: 'Terjadi kesalahan pada server: ' + (error?.message || '') },
      { status: 500 }
    );
  }
}

