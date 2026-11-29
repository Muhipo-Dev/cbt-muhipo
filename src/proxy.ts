import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { waitingRoomService } from '@/lib/waiting-room';
import { verifyToken } from '@/lib/auth';

const STAFF_ROLES = new Set(['SUPERADMIN', 'ADMIN', 'GURU', 'PROKTOR']);

export async function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname;

  // 1. Bypass murni untuk aset publik & Next.js internals (tanpa dihitung RPS)
  if (
    pathname.startsWith('/_next') ||
    pathname.startsWith('/favicon.ico') ||
    pathname.startsWith('/pic_logo.png') ||
    pathname.startsWith('/llms.txt') ||
    pathname.startsWith('/manifest.webmanifest') ||
    (pathname.includes('.') && !pathname.startsWith('/api/') && !pathname.startsWith('/uploads/'))
  ) {
    return NextResponse.next();
  }

  // 1b. Proteksi folder /uploads/* (mencegah anonim dari luar mengunduh gambar/audio soal di public/uploads!)
  if (pathname.startsWith('/uploads/')) {
    const fileName = pathname.split('/').pop() || '';
    const isPublicBrandingAsset =
      fileName.startsWith('logo-sekolah-') || fileName.startsWith('wallpaper-cbt-');
    if (!isPublicBrandingAsset) {
      const rawToken = request.cookies.get('cbt_token')?.value;
      const session = rawToken ? await verifyToken(rawToken) : null;
      if (!session) {
        return new NextResponse('Unauthorized: Akses media soal memerlukan otentikasi.', { status: 401 });
      }
    }
    return NextResponse.next();
  }

  // 2. DEFENSE-IN-DEPTH: Proteksi Server-Side RBAC pada seluruh halaman & API Admin/Guru/Proktor/Sistem
  //    Mencegah siswa maupun pengguna anonim dari luar mengakses halaman, bundle, atau API internal!
  const isStaffPage =
    pathname === '/admin' ||
    pathname.startsWith('/admin/') ||
    pathname === '/guru' ||
    pathname.startsWith('/guru/') ||
    pathname === '/proktor' ||
    pathname.startsWith('/proktor/');

  const isStaffApi =
    pathname.startsWith('/api/admin') ||
    pathname.startsWith('/api/guru') ||
    pathname.startsWith('/api/proktor') ||
    pathname.startsWith('/api/ai-guide') ||
    pathname.startsWith('/api/waiting-room/admin') ||
    pathname.startsWith('/api/waiting-room/metrics');

  const isSiswaPage = pathname === '/siswa' || pathname.startsWith('/siswa/');
  const isSiswaApi = pathname.startsWith('/api/siswa');

  if (isStaffPage || isStaffApi || isSiswaPage || isSiswaApi) {
    const rawToken = request.cookies.get('cbt_token')?.value;
    const session = rawToken ? await verifyToken(rawToken) : null;

    if (isStaffPage || isStaffApi) {
      if (!session || !STAFF_ROLES.has(session.role)) {
        if (isStaffApi) {
          return NextResponse.json(
            {
              success: false,
              message: 'Akses ditolak. Endpoint ini khusus Administrator / Guru / Proktor terotentikasi.',
            },
            { status: session ? 403 : 401 }
          );
        }
        const redirectTarget = session?.role === 'SISWA' ? '/siswa' : '/login';
        return NextResponse.redirect(new URL(redirectTarget, request.url));
      }
      // Staff terverifikasi selalu melewati waiting room agar monitoring admin tidak pernah terhambat
      return NextResponse.next();
    }

    if (isSiswaPage || isSiswaApi) {
      if (!session) {
        if (isSiswaApi) {
          return NextResponse.json(
            { success: false, message: 'Unauthorized. Silakan login terlebih dahulu.' },
            { status: 401 }
          );
        }
        return NextResponse.redirect(new URL('/login', request.url));
      }
    }
  }

  // 3. Bypass waiting room untuk endpoint auth, waiting-room status, pengaturan, & SEB config
  if (
    pathname.startsWith('/api/waiting-room') ||
    pathname.startsWith('/api/auth') ||
    pathname.startsWith('/api/pengaturan') ||
    pathname.startsWith('/api/seb')
  ) {
    return NextResponse.next();
  }

  waitingRoomService.recordRequest();

  // Jangan pernah blokir penyimpanan jawaban, submit akhir, atau log keamanan siswa yang sedang ujian
  if (
    pathname.startsWith('/api/siswa/ujian/') &&
    (pathname.endsWith('/jawaban') || pathname.endsWith('/selesai') || pathname === '/api/siswa/ujian/log')
  ) {
    return NextResponse.next();
  }

  // Jika kondisi traffic kritis (CPU > 90% & RAM > 90%, RPS > 500, concurrent > 1200, atau forceEnabled)
  if (waitingRoomService.isTrafficCritical()) {
    const clientToken =
      request.headers.get('x-waiting-room-token') ||
      request.nextUrl.searchParams.get('wr_token') ||
      request.cookies.get('cbt_wr_token')?.value;

    if (!waitingRoomService.isAdmitted(clientToken)) {
      // Jika request API, kembalikan response 429
      if (pathname.startsWith('/api')) {
        return NextResponse.json(
          {
            statusCode: 429,
            error: 'Waiting Room Required',
            message:
              'Lalu lintas server sedang sangat padat. Anda dialihkan ke ruang tunggu antrean.',
            redirectWaitingRoom: true,
          },
          { status: 429 }
        );
      }
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    /*
     * Match all request paths except for the ones starting with:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - api/admin/files (multipart upload up to 200MB — must bypass proxy body buffering; protected by getSessionUser() in route handler)
     * Catatan: /uploads/* SENGAJA tetap melalui proxy agar media soal di public/uploads tidak bisa diakses anonim!
     */
    '/((?!_next/static|_next/image|favicon.ico|api/admin/files).*)',
  ],
};
