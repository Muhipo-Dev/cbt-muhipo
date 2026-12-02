import { NextRequest, NextResponse } from 'next/server';
import { generateSEBConfigFile } from '@/lib/seb-config';

// GET: Unduh atau konfigurasi langsung Safe Exam Browser (.seb)
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const rawUjianId = searchParams.get('ujianId')?.trim() || '';
    const ujianId = rawUjianId && /^[a-zA-Z0-9_-]{1,64}$/.test(rawUjianId) ? rawUjianId : null;
    
    // Ambil dan validasi host & proto dari request headers untuk mencegah header/XML injection
    const rawHost = (request.headers.get('host') || 'localhost:4020').trim();
    const host = /^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(rawHost) ? rawHost : 'localhost:4020';
    const rawProto = (request.headers.get('x-forwarded-proto') || (request.url.startsWith('https') ? 'https' : 'http')).split(',')[0].trim().toLowerCase();
    const proto = rawProto === 'https' ? 'https' : 'http';
    
    const startUrl = ujianId 
      ? `${proto}://${host}/siswa/ujian/${ujianId}`
      : `${proto}://${host}/login`;

    const sebXml = generateSEBConfigFile({
      startUrl,
      title: 'CBT MUHIPO - Safe Exam Browser',
      allowPreferencesWindow: false,
      allowReload: true,
    });

    return new NextResponse(sebXml, {
      status: 200,
      headers: {
        'Content-Type': 'application/x-seb',
        'Content-Disposition': `attachment; filename="cbt-muhipo${ujianId ? `-${ujianId}` : ''}.seb"`,
        'Cache-Control': 'no-store, no-cache, must-revalidate',
      },
    });
  } catch (error: any) {
    console.error('Error generating SEB config:', error);
    return NextResponse.json({ success: false, message: 'Gagal membuat file konfigurasi SEB' }, { status: 500 });
  }
}
