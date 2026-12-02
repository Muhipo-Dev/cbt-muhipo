import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import fs from 'fs';
import path from 'path';

// Cache 5 detik status keaktifan ujian siswa agar 790 siswa memuat gambar soal tidak membebani DB
const ACTIVE_EXAM_CACHE_TTL_MS = 5_000;
const globalActiveExamCache = globalThis as unknown as {
  __cbtActiveExamStudentCache?: Map<string, { isActive: boolean; expiresAt: number }>;
};
const activeExamStudentCache =
  globalActiveExamCache.__cbtActiveExamStudentCache ??
  new Map<string, { isActive: boolean; expiresAt: number }>();
globalActiveExamCache.__cbtActiveExamStudentCache = activeExamStudentCache;

async function isStudentCurrentlyInExam(siswaId: string): Promise<boolean> {
  const now = Date.now();
  const cached = activeExamStudentCache.get(siswaId);
  if (cached && cached.expiresAt > now) {
    return cached.isActive;
  }
  const activeCount = await prisma.pesertaUjian.count({
    where: {
      siswaId,
      status: 'SEDANG_MENGERJAKAN',
    },
  });
  const isActive = activeCount > 0;
  activeExamStudentCache.set(siswaId, {
    isActive,
    expiresAt: now + ACTIVE_EXAM_CACHE_TTL_MS,
  });
  return isActive;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  try {
    const { path: pathSegments } = await params;
    if (!pathSegments || pathSegments.length === 0) {
      return new NextResponse('Bad Request', { status: 400 });
    }

    const safePathSegments = pathSegments
      .map((segment) => path.basename(segment))
      .filter((segment) => segment && segment !== '.' && segment !== '..');
    if (safePathSegments.length === 0 || safePathSegments.length !== pathSegments.length) {
      return new NextResponse('Bad Request', { status: 400 });
    }
    const fileName = safePathSegments[safePathSegments.length - 1] || '';

    // Aset branding sekolah (logo/wallpaper di halaman login) boleh diakses publik;
    // seluruh media soal (soal_media_*, audio, dsb.) WAJIB terotentikasi & anti-kebocoran!
    const isPublicBrandingAsset =
      fileName.startsWith('logo-sekolah-') || fileName.startsWith('wallpaper-cbt-');

    if (!isPublicBrandingAsset) {
      const user = await getSessionUser();
      if (!user) {
        return new NextResponse('Unauthorized', { status: 401 });
      }
      if (user.role === 'SISWA') {
        const inExam = await isStudentCurrentlyInExam(user.userId);
        if (!inExam) {
          return new NextResponse('Forbidden: Media soal hanya dapat diakses saat sesi ujian aktif berlangsung.', {
            status: 403,
          });
        }
      }
    }

    const uploadsRoot = path.resolve(process.cwd(), 'public', 'uploads');
    const filePath = path.resolve(uploadsRoot, ...safePathSegments);
    if (!filePath.startsWith(uploadsRoot + path.sep)) {
      return new NextResponse('Forbidden', { status: 403 });
    }

    let fileBuffer: Buffer;
    try {
      fileBuffer = await fs.promises.readFile(filePath);
    } catch {
      return new NextResponse('File Not Found', { status: 404 });
    }

    const ext = path.extname(filePath).toLowerCase();

    let contentType = 'application/octet-stream';
    if (ext === '.jpg' || ext === '.jpeg') contentType = 'image/jpeg';
    else if (ext === '.png') contentType = 'image/png';
    else if (ext === '.webp') contentType = 'image/webp';
    else if (ext === '.svg') contentType = 'image/svg+xml';
    else if (ext === '.gif') contentType = 'image/gif';
    else if (ext === '.mp3') contentType = 'audio/mpeg';
    else if (ext === '.wav') contentType = 'audio/wav';
    else if (ext === '.ogg') contentType = 'audio/ogg';
    else if (ext === '.m4a') contentType = 'audio/mp4';
    else if (ext === '.aac') contentType = 'audio/aac';
    else if (ext === '.mp4') contentType = 'video/mp4';
    else if (ext === '.webm') contentType = 'video/webm';
    else if (ext === '.pdf') contentType = 'application/pdf';

    const responseHeaders: Record<string, string> = {
      'Content-Type': contentType,
      'Cache-Control': isPublicBrandingAsset
        ? 'public, max-age=86400'
        : 'private, max-age=3600, no-transform',
      'X-Content-Type-Options': 'nosniff',
    };

    // Proteksi Stored XSS pada file SVG: blokir total eksekusi script di dalam SVG
    if (ext === '.svg') {
      responseHeaders['Content-Security-Policy'] = "default-src 'none'; sandbox";
    }

    return new NextResponse(new Uint8Array(fileBuffer), {
      status: 200,
      headers: responseHeaders,
    });
  } catch (error: any) {
    console.error('Error serving upload file:', error);
    return new NextResponse('Internal Server Error', { status: 500 });
  }
}
