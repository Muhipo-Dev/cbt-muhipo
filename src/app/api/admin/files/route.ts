import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/auth';
import { recordAdminAuditLog } from '@/lib/admin-audit';
import fs from 'fs';
import path from 'path';
import { compressImageBuffer, MAX_MEDIA_FILE_SIZE } from '@/lib/mediaCompression';

const UPLOAD_DIR = path.join(process.cwd(), 'public', 'uploads');

// Pastikan direktori uploads tersedia
if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

export async function GET(request: NextRequest) {
  try {
    const user = await getSessionUser();
    if (!user || !['SUPERADMIN', 'ADMIN', 'GURU', 'PROKTOR'].includes(user.role)) {
      return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
    }

    if (!fs.existsSync(UPLOAD_DIR)) {
      return NextResponse.json({ success: true, data: [] });
    }

    const fileNames = fs.readdirSync(UPLOAD_DIR);
    const fileList = fileNames
      .filter((name) => !name.startsWith('.'))
      .map((name) => {
        const filePath = path.join(UPLOAD_DIR, name);
        const stats = fs.statSync(filePath);
        const ext = path.extname(name).toLowerCase();

        let type: 'image' | 'audio' | 'video' | 'doc' | 'other' = 'other';
        if (['.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg'].includes(ext)) {
          type = 'image';
        } else if (['.mp3', '.wav', '.ogg', '.m4a', '.aac'].includes(ext)) {
          type = 'audio';
        } else if (['.mp4', '.webm', '.ogg'].includes(ext)) {
          type = 'video';
        } else if (['.pdf', '.doc', '.docx', '.xls', '.xlsx'].includes(ext)) {
          type = 'doc';
        }

        return {
          name,
          url: `/uploads/${encodeURIComponent(name)}`,
          size: stats.size,
          sizeFormatted: (stats.size / 1024).toFixed(1) + ' KB',
          createdAt: stats.birthtime || stats.mtime,
          type,
          ext,
        };
      })
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    return NextResponse.json({ success: true, data: fileList });
  } catch (error: any) {
    console.error('File manager error:', error);
    return NextResponse.json(
      { success: false, message: 'Gagal membaca direktori file: ' + error.message },
      { status: 500 }
    );
  }
}

const ALLOWED_UPLOAD_EXTENSIONS = new Set([
  '.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg',
  '.mp3', '.wav', '.ogg', '.m4a', '.aac',
  '.mp4', '.webm',
  '.pdf', '.doc', '.docx', '.xls', '.xlsx',
]);

export async function POST(request: NextRequest) {
  try {
    const user = await getSessionUser();
    if (!user || !['SUPERADMIN', 'ADMIN', 'GURU', 'PROKTOR'].includes(user.role)) {
      return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
    }

    const formData = await request.formData();
    const files = formData.getAll('files') as File[];

    if (!files || files.length === 0) {
      // Periksa single file field 'file'
      const singleFile = formData.get('file') as File | null;
      if (singleFile) {
        files.push(singleFile);
      }
    }

    if (files.length === 0) {
      return NextResponse.json(
        { success: false, message: 'Tidak ada file yang diunggah.' },
        { status: 400 }
      );
    }

    const savedFiles: any[] = [];

    for (const file of files) {
      if (file.size > MAX_MEDIA_FILE_SIZE) {
        return NextResponse.json(
          {
            success: false,
            message: `Ukuran file "${file.name}" (${(file.size / (1024 * 1024)).toFixed(1)} MB) melebihi batas maksimal 300 MB.`,
          },
          { status: 400 }
        );
      }

      let buffer = Buffer.from(await file.arrayBuffer());
      const rawExt = path.extname(file.name || '');
      let originalExt = rawExt.toLowerCase();
      if (!originalExt && file.type) {
        if (file.type === 'image/png') originalExt = '.png';
        else if (file.type === 'image/jpeg' || file.type === 'image/jpg') originalExt = '.jpg';
        else if (file.type === 'image/webp') originalExt = '.webp';
        else if (file.type === 'image/gif') originalExt = '.gif';
        else if (file.type === 'image/svg+xml') originalExt = '.svg';
      }
      const rawBaseName = (path.basename(file.name || 'upload', rawExt) || 'upload').replace(/[^a-zA-Z0-9._-]/g, '_');
      if (!originalExt || !ALLOWED_UPLOAD_EXTENSIONS.has(originalExt)) {
        return NextResponse.json(
          {
            success: false,
            message: `Tipe file "${originalExt || 'tidak dikenal'}" tidak diizinkan demi keamanan sistem. Gunakan gambar, audio, video, atau dokumen (PDF/Word/Excel).`,
          },
          { status: 400 }
        );
      }
      const timestamp = Date.now();

      let type: 'image' | 'audio' | 'video' | 'doc' | 'other' = 'other';
      if (['.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg'].includes(originalExt)) {
        type = 'image';
      } else if (['.mp3', '.wav', '.ogg', '.m4a', '.aac'].includes(originalExt)) {
        type = 'audio';
      } else if (['.mp4', '.webm', '.ogg'].includes(originalExt)) {
        type = 'video';
      } else if (['.pdf', '.doc', '.docx', '.xls', '.xlsx'].includes(originalExt)) {
        type = 'doc';
      }

      let finalExt = originalExt;
      let finalBuffer: Buffer = buffer;
      let isCompressed = false;
      const originalSize = buffer.length;

      // Kompresi otomatis untuk gambar (tetap mempertahankan resolusi maksimal)
      if (type === 'image' && ['.jpg', '.jpeg', '.png', '.webp'].includes(originalExt)) {
        const compResult = await compressImageBuffer(buffer, originalExt);
        finalBuffer = compResult.buffer as Buffer;
        finalExt = compResult.ext;
        isCompressed = compResult.isCompressed;
      }

      const uniqueName = `${timestamp}_${rawBaseName}${finalExt}`;
      const filePath = path.join(UPLOAD_DIR, uniqueName);

      fs.writeFileSync(filePath, finalBuffer);

      savedFiles.push({
        name: uniqueName,
        url: `/uploads/${encodeURIComponent(uniqueName)}`,
        size: finalBuffer.length,
        originalSize,
        sizeFormatted: (finalBuffer.length / 1024).toFixed(1) + ' KB',
        isCompressed,
        type,
      });
    }

    await recordAdminAuditLog({
      user,
      action: 'UPLOAD_MEDIA_FILE',
      preContext: {
        targetLabel: savedFiles.map((f) => `"${f.name}"`).slice(0, 5).join(', '),
      },
    });

    return NextResponse.json({
      success: true,
      message: `Berhasil mengunggah ${savedFiles.length} file!`,
      data: savedFiles,
    });
  } catch (error: any) {
    console.error('Upload file error:', error);
    return NextResponse.json(
      { success: false, message: 'Gagal mengunggah file: ' + error.message },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const user = await getSessionUser();
    if (!user || !['SUPERADMIN', 'ADMIN', 'GURU', 'PROKTOR'].includes(user.role)) {
      return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const fileName = searchParams.get('fileName');

    if (!fileName) {
      return NextResponse.json(
        { success: false, message: 'Nama file wajib disertakan' },
        { status: 400 }
      );
    }

    // Hindari path traversal
    const safeFileName = path.basename(fileName);
    const filePath = path.join(UPLOAD_DIR, safeFileName);

    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      await recordAdminAuditLog({
        user,
        action: 'DELETE_MEDIA_FILE',
        preContext: {
          targetLabel: `"${safeFileName}"`,
        },
      });
      return NextResponse.json({
        success: true,
        message: `File ${safeFileName} berhasil dihapus.`,
      });
    } else {
      return NextResponse.json(
        { success: false, message: 'File tidak ditemukan.' },
        { status: 404 }
      );
    }
  } catch (error: any) {
    console.error('Delete file error:', error);
    return NextResponse.json(
      { success: false, message: 'Gagal menghapus file: ' + error.message },
      { status: 500 }
    );
  }
}
