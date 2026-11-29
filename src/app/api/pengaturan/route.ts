import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { recordAdminAuditLog } from '@/lib/admin-audit';
import { invalidateServerTimeOffsetCache } from '@/lib/exam-time';
import fs from 'fs';
import path from 'path';

const SETTINGS_CACHE_TTL_MS = 15_000;
const globalSettingsCache = globalThis as unknown as {
  __cbtPengaturanCache?: { data: any; expiresAt: number };
};

function saveBase64ToFile(dataUrl: string | undefined | null, filePrefix: string): string | undefined {
  if (!dataUrl) return undefined;
  if (!dataUrl.startsWith('data:image/')) return dataUrl; // Already a static URL or path

  try {
    const commaIndex = dataUrl.indexOf(',');
    if (commaIndex === -1) return dataUrl;

    const meta = dataUrl.substring(0, commaIndex);
    const base64Data = dataUrl.substring(commaIndex + 1);

    const mimeMatch = meta.match(/data:image\/([a-zA-Z0-9+.-]+);base64/i);
    let ext = 'webp';
    const ALLOWED_IMG_EXTS = new Set(['png', 'jpg', 'webp', 'gif', 'svg', 'ico']);
    if (mimeMatch && mimeMatch[1]) {
      let candidate = mimeMatch[1].toLowerCase();
      if (candidate === 'jpeg') candidate = 'jpg';
      else if (candidate === 'svg+xml') candidate = 'svg';
      else if (candidate === 'x-icon') candidate = 'ico';
      if (ALLOWED_IMG_EXTS.has(candidate)) {
        ext = candidate;
      }
    }

    const buffer = Buffer.from(base64Data, 'base64');

    const uploadsDir = path.join(process.cwd(), 'public', 'uploads');
    if (!fs.existsSync(uploadsDir)) {
      fs.mkdirSync(uploadsDir, { recursive: true });
    }

    const filename = `${filePrefix}-${Date.now()}.${ext}`;
    const filePath = path.join(uploadsDir, filename);

    fs.writeFileSync(filePath, buffer);
    return `/uploads/${filename}`;
  } catch (err) {
    console.error(`Failed to save base64 to file (${filePrefix}):`, err);
    return dataUrl;
  }
}

// GET: Ambil pengaturan sistem publik / admin (dengan in-memory cache 15 detik untuk 800+ perangkat)
export async function GET() {
  try {
    const nowMs = Date.now();
    let settings =
      globalSettingsCache.__cbtPengaturanCache &&
      globalSettingsCache.__cbtPengaturanCache.expiresAt > nowMs
        ? globalSettingsCache.__cbtPengaturanCache.data
        : null;

    if (!settings) {
      settings = await (prisma as any).pengaturanSistem.findUnique({
        where: { id: 'default-settings' },
      });

      if (!settings) {
        settings = await (prisma as any).pengaturanSistem.create({
          data: {
            id: 'default-settings',
            schoolName: 'SMA Muhammadiyah 1 Ponorogo',
            appTitle: 'CBT',
            academicYear: '2026/2027',
            semester: 'Ganjil',
            timezone: 'Asia/Jakarta',
            serverLocation: 'Ponorogo, Jawa Timur',
            logoUrl: '/pic_logo.png',
            backgroundUrl: '/muhipo-log.jpg',
            timeSyncOffsetMs: 0,
          },
        });
      }

      globalSettingsCache.__cbtPengaturanCache = {
        data: settings,
        expiresAt: nowMs + SETTINGS_CACHE_TTL_MS,
      };
    }

    const rawNow = new Date();
    const offsetMs = Number(settings?.timeSyncOffsetMs) || 0;
    const serverNow = new Date(rawNow.getTime() + offsetMs);

    const response = NextResponse.json({
      success: true,
      data: settings,
      serverTime: {
        timestamp: serverNow.getTime(),
        iso: serverNow.toISOString(),
        timeString: serverNow.toLocaleTimeString('id-ID', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hour12: false,
          timeZone: settings.timezone || 'Asia/Jakarta',
        }),
        dateString: serverNow.toLocaleDateString('id-ID', {
          weekday: 'long',
          day: 'numeric',
          month: 'long',
          year: 'numeric',
          timeZone: settings.timezone || 'Asia/Jakarta',
        }),
      },
    });

    response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return response;
  } catch (error: any) {
    console.error('Settings GET fallback error:', error?.message);
    const serverNow = new Date();
    return NextResponse.json({
      success: true,
      data: {
        id: 'default-settings',
        schoolName: 'SMA Muhammadiyah 1 Ponorogo',
        appTitle: 'CBT',
        academicYear: '2026/2027',
        semester: 'Ganjil',
        timezone: 'Asia/Jakarta',
        serverLocation: 'Ponorogo, Jawa Timur',
        logoUrl: '/pic_logo.png',
        backgroundUrl: '/muhipo-log.jpg',
        timeSyncOffsetMs: 0,
      },
      serverTime: {
        timestamp: serverNow.getTime(),
        iso: serverNow.toISOString(),
        timeString: serverNow.toLocaleTimeString('id-ID', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hour12: false,
          timeZone: 'Asia/Jakarta',
        }),
        dateString: serverNow.toLocaleDateString('id-ID', {
          weekday: 'long',
          day: 'numeric',
          month: 'long',
          year: 'numeric',
          timeZone: 'Asia/Jakarta',
        }),
      },
    });
  }
}

// POST: Update pengaturan sistem oleh Superadmin
export async function POST(request: NextRequest) {
  try {
    const user = await getSessionUser();
    if (!user || !['SUPERADMIN', 'ADMIN', 'GURU', 'PROKTOR'].includes(user.role)) {
      return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
    }

    const body = await request.json();
    let {
      schoolName,
      appTitle,
      academicYear,
      semester,
      timezone,
      serverLocation,
      logoUrl,
      backgroundUrl,
      timeSyncOffsetMs,
    } = body;

    // Simpan file base64 ke disk public/uploads/ agar permanen dan cepat di-cache browser
    if (logoUrl && logoUrl.startsWith('data:image/')) {
      logoUrl = saveBase64ToFile(logoUrl, 'logo-sekolah');
    }
    if (backgroundUrl && backgroundUrl.startsWith('data:image/')) {
      backgroundUrl = saveBase64ToFile(backgroundUrl, 'wallpaper-cbt');
    }

    const updated = await (prisma as any).pengaturanSistem.upsert({
      where: { id: 'default-settings' },
      update: {
        schoolName: schoolName?.trim(),
        appTitle: appTitle?.trim(),
        academicYear: academicYear?.trim(),
        semester: semester?.trim(),
        timezone: timezone?.trim(),
        serverLocation: serverLocation?.trim(),
        logoUrl: logoUrl || undefined,
        backgroundUrl: backgroundUrl || undefined,
        timeSyncOffsetMs: Number(timeSyncOffsetMs) || 0,
      },
      create: {
        id: 'default-settings',
        schoolName: schoolName?.trim() || 'SMA Muhammadiyah 1 Ponorogo',
        appTitle: appTitle?.trim() || 'CBT',
        academicYear: academicYear?.trim() || '2026/2027',
        semester: semester?.trim() || 'Ganjil',
        timezone: timezone?.trim() || 'Asia/Jakarta',
        serverLocation: serverLocation?.trim() || 'Ponorogo, Jawa Timur',
        logoUrl: logoUrl || '/pic_logo.png',
        backgroundUrl: backgroundUrl || '/muhipo-log.jpg',
        timeSyncOffsetMs: Number(timeSyncOffsetMs) || 0,
      },
    });

    // Invalidasi cache pengaturan & time offset agar seluruh perangkat segera mendapatkan perubahan terbaru
    globalSettingsCache.__cbtPengaturanCache = {
      data: updated,
      expiresAt: Date.now() + SETTINGS_CACHE_TTL_MS,
    };
    invalidateServerTimeOffsetCache();

    await recordAdminAuditLog({
      user,
      action: 'UPDATE_PENGATURAN',
      extraDetail: `memperbarui Pengaturan Sistem CBT (${updated.schoolName || 'CBT'} • TA ${updated.academicYear || '-'}).`,
    });

    return NextResponse.json({
      success: true,
      message: 'Pengaturan sistem CBT & aset berkas berhasil disimpan permanen!',
      data: updated,
    });
  } catch (error: any) {
    console.error('Settings POST API error:', error);
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}
