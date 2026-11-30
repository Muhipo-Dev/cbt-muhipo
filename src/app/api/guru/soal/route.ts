import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { resolveAuditPreContext, recordAdminAuditLog } from '@/lib/admin-audit';
import { TipeSoal } from '@/lib/enums';
import { convertEquationToKatex } from '@/lib/katexConverter';
import { extractAndCompressBase64Media, cacheExternalImagesToLocal } from '@/lib/mediaCompression';
import {
  normalizeIncomingSoalItem,
  parseAIQuestionsFromTextOrJson,
} from '@/lib/ai-automation';

function invalidateExamScheduleCaches(ujianId?: string) {
  const g = globalThis as unknown as {
    __cbtActiveUjianCatalogCache?: unknown;
    __cbtMulaiUjianCache?: Map<string, unknown>;
    __cbtSelesaiUjianCache?: Map<string, unknown>;
    __cbtProktorCache?: Map<string, unknown>;
  };
  g.__cbtActiveUjianCatalogCache = undefined;
  if (ujianId) {
    g.__cbtMulaiUjianCache?.delete(ujianId);
    g.__cbtSelesaiUjianCache?.delete(ujianId);
  } else {
    g.__cbtMulaiUjianCache?.clear();
    g.__cbtSelesaiUjianCache?.clear();
  }
  g.__cbtProktorCache?.clear();
}

async function canAccessMapel(user: { userId: string; role: string }, mataPelajaranId: string): Promise<boolean> {
  if (user.role !== 'GURU') return true;
  const found = await prisma.mataPelajaran.findFirst({
    where: {
      id: mataPelajaranId,
      OR: [{ pembuatId: user.userId }, { gurus: { some: { guruId: user.userId } } }],
    },
    select: { id: true },
  });
  return Boolean(found);
}

// Helper untuk kalkulasi otomatis poin butir soal secara seimbang dan proporsional dalam sebuah Topik / Mata Pelajaran
async function recalculateTopikPoints(mataPelajaranId: string) {
  try {
    const mapel = await prisma.mataPelajaran.findUnique({
      where: { id: mataPelajaranId },
      include: {
        soalList: {
          select: { id: true, nomorUrut: true, tipeSoal: true },
          orderBy: { nomorUrut: 'asc' },
        },
      },
    });

    if (!mapel || !mapel.soalList || mapel.soalList.length === 0) return;

    const soalList = mapel.soalList;
    const maxScore = Number(mapel?.nilaiMaksimal) || 100.0;

    const getRatio = (tipe: string): number => {
      switch (tipe) {
        case 'ESAI':
          return 4.0;
        case 'ISIAN':
          return 2.0;
        case 'PG_KOMPLEKS':
        case 'BENAR_SALAH_KOMPLEKS':
          return 1.5;
        case 'MENJODOHKAN':
          return 1.0;
        case 'PG':
        case 'BENAR_SALAH':
        default:
          return 1.0;
      }
    };

    let totalWeightUnits = 0;
    for (const s of soalList) {
      totalWeightUnits += getRatio(s.tipeSoal);
    }

    if (totalWeightUnits === 0) totalWeightUnits = soalList.length;

    const unitValue = maxScore / totalWeightUnits;
    let accumulatedScore = 0;
    const updates: { id: string; bobot: number }[] = [];

    for (let i = 0; i < soalList.length; i++) {
      const s = soalList[i];
      const isLast = i === soalList.length - 1;

      if (!isLast) {
        const rawPoint = getRatio(s.tipeSoal) * unitValue;
        const roundedPoint = Math.max(0.1, Number(rawPoint.toFixed(2)));
        accumulatedScore += roundedPoint;
        updates.push({ id: s.id, bobot: roundedPoint });
      } else {
        const remainingPoint = Number((maxScore - accumulatedScore).toFixed(2));
        const finalPoint = remainingPoint > 0 ? remainingPoint : Number((getRatio(s.tipeSoal) * unitValue).toFixed(2));
        updates.push({ id: s.id, bobot: finalPoint });
      }
    }

    await Promise.all(
      updates.map((item) =>
        prisma.soal.update({
          where: { id: item.id },
          data: { bobot: item.bobot },
        })
      )
    );
  } catch (err) {
    console.error('Recalculate topik points error:', err);
  }
}

// GET: Ambil Data Topik / Mata Pelajaran & Soal-soal di dalamnya
export async function GET(request: NextRequest) {
  try {
    const user = await getSessionUser();
    if (!user || !['SUPERADMIN', 'ADMIN', 'GURU', 'PROKTOR'].includes(user.role)) {
      return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const mataPelajaranId = searchParams.get('mataPelajaranId') || searchParams.get('topikId') || searchParams.get('bankSoalId');

    if (mataPelajaranId) {
      const mapelWhereById: any = { id: mataPelajaranId, status: { not: 'TERHAPUS' } };
      if (user.role === 'GURU') {
        mapelWhereById.OR = [
          { pembuatId: user.userId },
          { gurus: { some: { guruId: user.userId } } },
        ];
      }
      const mapel = await prisma.mataPelajaran.findFirst({
        where: mapelWhereById,
        include: {
          gurus: {
            include: {
              guru: { select: { id: true, name: true, username: true } },
            },
          },
          pembuat: { select: { id: true, name: true, username: true } },
          soalList: {
            include: {
              opsiJawaban: {
                orderBy: { label: 'asc' },
              },
            },
            orderBy: [{ nomorUrut: 'asc' }, { id: 'asc' }],
          },
        },
      });

      if (!mapel) {
        return NextResponse.json({
          success: false,
          message: 'Topik / Mata Pelajaran tidak ditemukan atau Anda tidak memiliki hak akses.',
        }, { status: 404 });
      }

      return NextResponse.json({
        success: true,
        data: {
          ...mapel,
          bankSoalList: [mapel],
        },
      });
    }

    const mapelWhereClause =
      user.role === 'GURU'
        ? {
            OR: [
              { pembuatId: user.userId },
              { gurus: { some: { guruId: user.userId } } },
            ],
          }
        : {};

    const list = await prisma.mataPelajaran.findMany({
      where: {
        ...mapelWhereClause,
        status: { not: 'TERHAPUS' },
      },
      include: {
        gurus: {
          include: {
            guru: { select: { id: true, name: true, username: true } },
          },
        },
        pembuat: { select: { id: true, name: true, username: true, role: true } },
        _count: {
          select: { soalList: true, gurus: true },
        },
      },
      orderBy: { nama: 'asc' },
    });

    let kelasList: any[] = [];
    if (user.role === 'GURU') {
      const guruKelasAssigned = await prisma.guruKelas.findMany({
        where: { guruId: user.userId },
        include: { kelas: true },
      });

      if (guruKelasAssigned.length > 0) {
        kelasList = guruKelasAssigned
          .map((gk: { kelas: any }) => gk.kelas)
          .sort((a: { nama: string }, b: { nama: string }) => a.nama.localeCompare(b.nama));
      } else {
        kelasList = await prisma.kelas.findMany({ orderBy: { nama: 'asc' } });
      }
    } else {
      kelasList = await prisma.kelas.findMany({ orderBy: { nama: 'asc' } });
    }

    return NextResponse.json({
      success: true,
      data: {
        mapelList: list,
        topikList: list,
        bankSoalList: list, // Alias kompatibilitas
        kelasList,
      },
    });
  } catch (error: any) {
    console.error('Guru topik & soal get error:', error);
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}

// POST: Buat Topik / Simpan Butir Soal / Import Soal
export async function POST(request: NextRequest) {
  try {
    const user = await getSessionUser();
    if (!user || !['SUPERADMIN', 'ADMIN', 'GURU', 'PROKTOR'].includes(user.role)) {
      return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
    }

    const body = await request.json();
    const { action } = body;

    const preContext = await resolveAuditPreContext(action, body);
    const response = await handleGuruSoalPostAction(user, body);
    if (response.status >= 200 && response.status < 300 && action) {
      await recordAdminAuditLog({
        user,
        action,
        body,
        preContext,
      });
    }
    return response;
  } catch (error: any) {
    console.error('Guru topik & soal post error:', error);
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}

async function handleGuruSoalPostAction(user: any, body: any): Promise<NextResponse> {
  try {
    const { action } = body;

    // 1. Buat Topik / Mata Pelajaran Baru
    if (action === 'CREATE_MAPEL' || action === 'CREATE_TOPIK' || action === 'CREATE_BANK_SOAL') {
      const { kode, kodeBank, nama, tingkat, jurusan, durasiMenit, kkm, nilaiMinimal, nilaiMaksimal, guruPengampuId, status } = body;
      const cleanKode = (kode || kodeBank || '').trim().toUpperCase();
      if (!cleanKode || !nama?.trim()) {
        return NextResponse.json({ success: false, message: 'Kode dan Nama Topik / Mata Pelajaran wajib diisi' }, { status: 400 });
      }

      const existing = await prisma.mataPelajaran.findUnique({ where: { kode: cleanKode } });
      if (existing) {
        return NextResponse.json({ success: false, message: `Kode '${cleanKode}' sudah digunakan` }, { status: 400 });
      }

      const finalPembuatId = guruPengampuId || user.userId;

      const mapel = await prisma.mataPelajaran.create({
        data: {
          kode: cleanKode,
          nama: nama.trim(),
          tingkat: tingkat !== undefined ? Number(tingkat) : 10,
          jurusan: jurusan || 'UMUM',
          durasiMenit: Number(durasiMenit) || 90,
          status: status === 'NONAKTIF' ? 'NONAKTIF' : 'AKTIF',
          kkm: kkm !== undefined ? Number(kkm) : 75.0,
          nilaiMinimal: nilaiMinimal !== undefined ? Number(nilaiMinimal) : 0.0,
          nilaiMaksimal: nilaiMaksimal !== undefined ? Number(nilaiMaksimal) : 100.0,
          pembuatId: finalPembuatId,
          ...(user.role === 'GURU'
            ? {
                gurus: {
                  create: { guruId: user.userId },
                },
              }
            : {}),
        },
      });

      return NextResponse.json({ success: true, data: mapel, message: 'Topik / Mata Pelajaran berhasil dibuat' });
    }

    // 1b. Update Topik / Mata Pelajaran
    if (action === 'UPDATE_MAPEL' || action === 'UPDATE_TOPIK' || action === 'UPDATE_BANK_SOAL') {
      const { id, mataPelajaranId, bankSoalId, kode, kodeBank, nama, tingkat, jurusan, durasiMenit, kkm, nilaiMinimal, nilaiMaksimal, status } = body;
      const targetId = id || mataPelajaranId || bankSoalId;

      const existing = await prisma.mataPelajaran.findUnique({
        where: { id: targetId },
        include: { gurus: true },
      });
      if (!existing) {
        return NextResponse.json({ success: false, message: 'Topik / Mata Pelajaran tidak ditemukan' }, { status: 404 });
      }

      const isTeacherOfMapel = existing.gurus?.some((g) => g.guruId === user.userId);
      if (user.role === 'GURU' && existing.pembuatId !== user.userId && !isTeacherOfMapel) {
        return NextResponse.json({ success: false, message: 'Akses ditolak. Anda bukan guru pengampu topik ini.' }, { status: 403 });
      }

      const cleanKode = (kode || kodeBank) ? (kode || kodeBank).trim().toUpperCase() : undefined;

      const mapel = await prisma.mataPelajaran.update({
        where: { id: targetId },
        data: {
          kode: cleanKode,
          nama: nama ? nama.trim() : undefined,
          tingkat: tingkat !== undefined ? Number(tingkat) : undefined,
          jurusan: jurusan || undefined,
          durasiMenit: durasiMenit ? Number(durasiMenit) : undefined,
          status: status ? (status === 'NONAKTIF' ? 'NONAKTIF' : 'AKTIF') : undefined,
          kkm: kkm !== undefined ? Number(kkm) : undefined,
          nilaiMinimal: nilaiMinimal !== undefined ? Number(nilaiMinimal) : undefined,
          nilaiMaksimal: nilaiMaksimal !== undefined ? Number(nilaiMaksimal) : undefined,
        },
      });

      await recalculateTopikPoints(targetId);
      invalidateExamScheduleCaches();

      return NextResponse.json({ success: true, data: mapel, message: 'Topik / Mata Pelajaran berhasil diperbarui' });
    }

    // 1b.2 Arsipkan Topik
    if (action === 'ARCHIVE_MAPEL' || action === 'ARCHIVE_TOPIK' || action === 'ARCHIVE_BANK_SOAL') {
      const { id, mataPelajaranId, bankSoalId, status = 'NONAKTIF' } = body;
      const targetId = id || mataPelajaranId || bankSoalId;

      const existing = await prisma.mataPelajaran.findUnique({
        where: { id: targetId },
        include: { gurus: true },
      });
      if (!existing) {
        return NextResponse.json({ success: false, message: 'Topik tidak ditemukan' }, { status: 404 });
      }

      const isTeacherOfMapel = existing.gurus?.some((g) => g.guruId === user.userId);
      if (user.role === 'GURU' && existing.pembuatId !== user.userId && !isTeacherOfMapel) {
        return NextResponse.json({ success: false, message: 'Akses ditolak.' }, { status: 403 });
      }

      const updated = await prisma.mataPelajaran.update({
        where: { id: targetId },
        data: { status: status as any },
      });

      return NextResponse.json({
        success: true,
        data: updated,
        message: `Topik "${updated.nama}" berhasil diarsipkan. Seluruh butir soal tetap aman.`,
      });
    }

    // 1b.3 Pulihkan / Aktifkan Kembali Topik
    if (action === 'UNARCHIVE_MAPEL' || action === 'UNARCHIVE_TOPIK' || action === 'UNARCHIVE_BANK_SOAL') {
      const { id, mataPelajaranId, bankSoalId } = body;
      const targetId = id || mataPelajaranId || bankSoalId;

      const existing = await prisma.mataPelajaran.findUnique({
        where: { id: targetId },
        include: { gurus: true },
      });
      if (!existing) {
        return NextResponse.json({ success: false, message: 'Topik tidak ditemukan' }, { status: 404 });
      }

      const isTeacherOfMapel = existing.gurus?.some((g) => g.guruId === user.userId);
      if (user.role === 'GURU' && existing.pembuatId !== user.userId && !isTeacherOfMapel) {
        return NextResponse.json({ success: false, message: 'Akses ditolak.' }, { status: 403 });
      }

      const updated = await prisma.mataPelajaran.update({
        where: { id: targetId },
        data: { status: 'AKTIF' },
      });

      return NextResponse.json({
        success: true,
        data: updated,
        message: `Topik "${updated.nama}" berhasil diaktifkan kembali.`,
      });
    }

    // 1c. Hapus Topik / Mata Pelajaran (Khusus Admin / Proktor)
    if (action === 'DELETE_MAPEL' || action === 'DELETE_TOPIK' || action === 'DELETE_BANK_SOAL') {
      const { id, mataPelajaranId, bankSoalId } = body;
      const targetId = id || mataPelajaranId || bankSoalId;

      if (user.role === 'GURU') {
        return NextResponse.json(
          {
            success: false,
            message: 'Penghapusan Topik / Bank Soal dibatasi hanya untuk Administrator & Proktor. Silakan gunakan fitur Arsipkan jika bank soal sudah tidak digunakan.',
          },
          { status: 403 }
        );
      }

      const existing = await prisma.mataPelajaran.findUnique({
        where: { id: targetId },
      });
      if (!existing) {
        return NextResponse.json({ success: false, message: 'Topik / Mata Pelajaran tidak ditemukan' }, { status: 404 });
      }

      // Soft delete ke Recycle Bin
      await prisma.mataPelajaran.update({
        where: { id: targetId },
        data: { status: 'TERHAPUS' },
      });

      return NextResponse.json({
        success: true,
        message: 'Topik berhasil dipindahkan ke Recycle Bin.',
      });
    }

    // 1d. Import Soal Massal Langsung ke Topik / Mata Pelajaran (Mendukung Excel, JSON AI, maupun Teks/Markdown ChatGPT & Gemini Task)
    if (action === 'IMPORT_SOAL' || action === 'IMPORT_AI_SOAL' || action === 'BULK_CREATE_SOAL') {
      const {
        mataPelajaranId,
        topikId,
        bankSoalId,
        kodeTopik,
        namaTopik,
        autoCreateTopik,
        soalItems,
        questions,
        items,
        rawText,
        markdown,
        durasiMenit,
      } = body;

      let targetMapelId = mataPelajaranId || topikId || bankSoalId;

      // Pastikan jika targetMapelId diisi, benar-benar ada sebagai ID di DB; jika tidak (misal AI mengirim kodeTopik di field mataPelajaranId), resolusi via kode/nama!
      if (targetMapelId) {
        const byId = await prisma.mataPelajaran.findFirst({
          where: { id: String(targetMapelId), status: { not: 'TERHAPUS' } },
          select: { id: true },
        });
        if (!byId) {
          targetMapelId = undefined;
        }
      }

      // Resolusi otomatis Topik berdasarkan kodeTopik / namaTopik jika AI Agent belum memegang cuid mataPelajaranId
      const fallbackKode = kodeTopik || mataPelajaranId || topikId || bankSoalId;
      if (!targetMapelId && (fallbackKode || namaTopik)) {
        const cleanKode = fallbackKode ? String(fallbackKode).trim().toUpperCase() : undefined;
        const cleanNama = namaTopik ? String(namaTopik).trim() : undefined;

        const existingMapel = await prisma.mataPelajaran.findFirst({
          where: {
            status: { not: 'TERHAPUS' },
            OR: [
              ...(cleanKode ? [{ kode: cleanKode }] : []),
              ...(cleanNama ? [{ nama: { equals: cleanNama } }] : []),
            ],
          },
        });

        if (existingMapel) {
          targetMapelId = existingMapel.id;
        } else if (autoCreateTopik && (cleanKode || cleanNama)) {
          const generatedKode =
            cleanKode ||
            `AI-${(cleanNama || 'TOPIK')
              .replace(/[^a-zA-Z0-9]/g, '')
              .slice(0, 6)
              .toUpperCase()}-${Date.now().toString().slice(-4)}`;
          const createdMapel = await prisma.mataPelajaran.create({
            data: {
              kode: generatedKode,
              nama: cleanNama || generatedKode,
              tingkat: Number(body.tingkat) || 10,
              jurusan: body.jurusan || 'UMUM',
              durasiMenit: Number(durasiMenit) || 90,
              status: 'AKTIF',
              kkm: 75.0,
              pembuatId: user.userId,
            },
          });
          targetMapelId = createdMapel.id;
        }
      }

      // Kumpulkan daftar soal baik dari array objek fleksibel maupun dari rawText/markdown AI
      const rawArrayInput = Array.isArray(soalItems)
        ? soalItems
        : Array.isArray(questions)
          ? questions
          : Array.isArray(items)
            ? items
            : null;

      const normalizedList = rawArrayInput
        ? rawArrayInput
            .map((it: any) => normalizeIncomingSoalItem(it))
            .filter((x): x is NonNullable<typeof x> => Boolean(x))
        : typeof (rawText ?? markdown) === 'string' && String(rawText ?? markdown).trim()
          ? parseAIQuestionsFromTextOrJson(String(rawText ?? markdown))
          : [];

      if (!targetMapelId || normalizedList.length === 0) {
        return NextResponse.json(
          {
            success: false,
            message:
              'Pilih Topik tujuan (mataPelajaranId / kodeTopik) dan sertakan data soal yang valid (soalItems JSON atau rawText bernomor).',
          },
          { status: 400 }
        );
      }

      if (!(await canAccessMapel(user, targetMapelId))) {
        return NextResponse.json({ success: false, message: 'Akses ditolak. Anda bukan guru pengampu topik ini.' }, { status: 403 });
      }

      if (durasiMenit && Number(durasiMenit) > 0) {
        await prisma.mataPelajaran.update({
          where: { id: targetMapelId },
          data: { durasiMenit: Number(durasiMenit) },
        });
      }

      let startOrder = (await prisma.soal.count({ where: { mataPelajaranId: targetMapelId } })) + 1;
      let importedCount = 0;

      for (const item of normalizedList) {
        const tipe = item.tipeSoal;
        let pertanyaan = await extractAndCompressBase64Media(item.pertanyaan);
        pertanyaan = await cacheExternalImagesToLocal(pertanyaan);
        if (!pertanyaan) continue;

        const bobot = Number(item.bobot) || 1.0;
        let kunciTeks = item.kunciJawabanTeks;
        if (kunciTeks) {
          kunciTeks = await extractAndCompressBase64Media(kunciTeks);
        }

        const opsiList: { label: string; konten: string; isBenar: boolean }[] = [];
        if (tipe === 'PG' || tipe === 'PG_KOMPLEKS' || tipe === 'BENAR_SALAH' || tipe === 'BENAR_SALAH_KOMPLEKS') {
          if (item.opsi.length > 0) {
            for (const o of item.opsi) {
              if (o.konten && String(o.konten).trim()) {
                const convertedKonten = await extractAndCompressBase64Media(o.konten);
                opsiList.push({
                  label: String(o.label || '').toUpperCase(),
                  konten: convertedKonten,
                  isBenar: Boolean(o.isBenar),
                });
              }
            }
          } else if (tipe === 'BENAR_SALAH') {
            opsiList.push(
              { label: 'A', konten: 'Benar', isBenar: true },
              { label: 'B', konten: 'Salah', isBenar: false }
            );
          }
        }

        let rawMatching: string | null = null;
        if (item.matchingData && item.matchingData.length > 0) {
          const convertedPairs = [];
          for (const p of item.matchingData) {
            const leftConverted = await extractAndCompressBase64Media(p.left);
            const rightConverted = await extractAndCompressBase64Media(p.right);
            convertedPairs.push({ left: leftConverted, right: rightConverted });
          }
          rawMatching = JSON.stringify(convertedPairs);
        }

        await prisma.soal.create({
          data: {
            mataPelajaranId: targetMapelId,
            nomorUrut: startOrder++,
            tipeSoal: tipe as TipeSoal,
            pertanyaan,
            bobot,
            mediaGambar: item.mediaGambar || null,
            mediaAudio: item.mediaAudio || null,
            kunciJawabanTeks: kunciTeks,
            matchingData: rawMatching,
            opsiJawaban: {
              create: opsiList,
            },
          },
        });
        importedCount++;
      }

      await recalculateTopikPoints(targetMapelId);
      invalidateExamScheduleCaches();

      return NextResponse.json({
        success: true,
        message: `Berhasil mengimport ${importedCount} butir soal ke dalam Topik / Mata Pelajaran!`,
        importedCount,
        mataPelajaranId: targetMapelId,
      });
    }

    // 1e. Kirim / Jadwalkan Ujian Langsung dari Topik / Mata Pelajaran
    if (action === 'KIRIM_KE_KELAS') {
      const {
        mataPelajaranId,
        topikId,
        bankSoalId,
        kelasIds,
        judul,
        kodeUjian,
        durasiMenit,
        waktuMulai,
        waktuSelesai,
        lockBrowser,
        acakSoal,
        acakOpsi,
        tampilkanHasil,
      } = body;

      const targetMapelId = mataPelajaranId || topikId || bankSoalId;

      if (!targetMapelId || !kelasIds || !Array.isArray(kelasIds) || kelasIds.length === 0) {
        return NextResponse.json({ success: false, message: 'Pilih Topik dan minimal 1 group / kelas target tujuan' }, { status: 400 });
      }

      if (!(await canAccessMapel(user, targetMapelId))) {
        return NextResponse.json({ success: false, message: 'Akses ditolak. Anda bukan guru pengampu topik ini.' }, { status: 403 });
      }

      const mapel = await prisma.mataPelajaran.findUnique({ where: { id: targetMapelId } });
      if (!mapel) {
        return NextResponse.json({ success: false, message: 'Topik / Mata Pelajaran tidak ditemukan' }, { status: 404 });
      }

      const generatedKode = kodeUjian || `UJIAN-${mapel.kode}-${Date.now().toString().slice(-4)}`;
      const examTitle = judul || `Ujian: ${mapel.nama}`;
      const duration = Number(durasiMenit) || mapel.durasiMenit || 90;

      if (duration <= 0) {
        return NextResponse.json({ success: false, message: 'Durasi ujian harus lebih besar dari 0 menit.' }, { status: 400 });
      }

      if (waktuMulai && waktuSelesai) {
        const startDt = new Date(waktuMulai);
        const endDt = new Date(waktuSelesai);
        if (isNaN(startDt.getTime()) || isNaN(endDt.getTime())) {
          return NextResponse.json({ success: false, message: 'Format waktu mulai atau selesai tidak valid.' }, { status: 400 });
        }
        if (endDt <= startDt) {
          return NextResponse.json({ success: false, message: 'Jadwal waktu selesai harus setelah waktu mulai.' }, { status: 400 });
        }
        const rentangMenit = Math.floor((endDt.getTime() - startDt.getTime()) / (1000 * 60));
        if (rentangMenit > 1440) {
          return NextResponse.json({
            success: false,
            message: 'Jadwal pengerjaan tidak boleh lebih dari 1 hari (maksimal 24 jam).',
          }, { status: 400 });
        }
        if (rentangMenit < duration) {
          return NextResponse.json({
            success: false,
            message: `Waktu tidak sinkron! Rentang jadwal ujian (${rentangMenit} menit) lebih kecil dari durasi pengerjaan yang ditentukan (${duration} menit). Jadwal selesai minimal harus ${duration} menit setelah waktu mulai.`,
          }, { status: 400 });
        }
      }

      const newUjian = await prisma.ujian.create({
        data: {
          kodeUjian: generatedKode,
          judul: examTitle,
          mataPelajaranId: targetMapelId,
          durasiMenit: duration,
          waktuMulai: waktuMulai ? new Date(waktuMulai) : new Date(),
          waktuSelesai: waktuSelesai ? new Date(waktuSelesai) : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
          lockBrowser: lockBrowser !== false,
          acakSoal: acakSoal !== false,
          acakOpsi: acakOpsi !== false,
          tampilkanHasil: tampilkanHasil === true,
          status: 'DIJADWALKAN',
          ujianKelas: {
            create: kelasIds.map((kId: string) => ({ kelasId: kId })),
          },
        },
      });

      const uniqueKelasIds = Array.from(new Set(kelasIds.filter(Boolean)));
      const targetSiswa = await prisma.user.findMany({
        where: {
          role: 'SISWA',
          kelasId: { in: uniqueKelasIds },
        },
      });

      if (targetSiswa.length > 0) {
        const uniqueSiswaMap = new Map();
        targetSiswa.forEach((s) => uniqueSiswaMap.set(s.id, s));
        const uniqueSiswa = Array.from(uniqueSiswaMap.values());

        await prisma.pesertaUjian.createMany({
          data: uniqueSiswa.map((s) => ({
            ujianId: newUjian.id,
            siswaId: s.id,
            status: 'BELUM_MULAI',
            sisaDetik: duration * 60,
          })),
          skipDuplicates: true,
        });
      }

      return NextResponse.json({
        success: true,
        message: `Ujian berhasil dibuat dan didistribusikan ke ${targetSiswa.length} peserta pada ${kelasIds.length} rombel kelas!`,
        data: { ujian: newUjian, totalPeserta: targetSiswa.length },
      });
    }

    // 2. Tambah / Simpan Butir Soal (Mendukung payload standar UI maupun variasi JSON AI Agent)
    if (action === 'SAVE_SOAL' || action === 'CREATE_SOAL' || action === 'UPDATE_SOAL') {
      const normalizedAI = normalizeIncomingSoalItem(body);
      const {
        mataPelajaranId,
        topikId,
        bankSoalId,
        soalId,
        nomorUrut,
        bobot,
        mediaGambar,
        mediaAudio,
      } = body;
      const tipeSoal = normalizedAI?.tipeSoal || body.tipeSoal || 'PG';
      const pertanyaan = normalizedAI?.pertanyaan || body.pertanyaan || '';
      const opsiJawaban =
        Array.isArray(body.opsiJawaban) && body.opsiJawaban.length > 0
          ? body.opsiJawaban
          : normalizedAI && normalizedAI.opsi.length > 0
            ? normalizedAI.opsi
            : undefined;
      const kunciJawabanTeks =
        body.kunciJawabanTeks !== undefined ? body.kunciJawabanTeks : normalizedAI?.kunciJawabanTeks;
      const matchingData =
        body.matchingData !== undefined ? body.matchingData : normalizedAI?.matchingData;
      const targetMapelId = mataPelajaranId || topikId || bankSoalId;

      let cleanPertanyaan = convertEquationToKatex(String(pertanyaan || '').trim());
      cleanPertanyaan = await extractAndCompressBase64Media(cleanPertanyaan);
      cleanPertanyaan = await cacheExternalImagesToLocal(cleanPertanyaan);

      let cleanKunciTeks = kunciJawabanTeks ? convertEquationToKatex(String(kunciJawabanTeks)) : null;
      if (cleanKunciTeks) {
        cleanKunciTeks = await extractAndCompressBase64Media(cleanKunciTeks);
      }

      let rawMatchingString: string | null = null;
      if (matchingData) {
        try {
          const parsed = typeof matchingData === 'string' ? JSON.parse(matchingData) : matchingData;
          if (Array.isArray(parsed)) {
            const convertedPairs = [];
            for (const p of parsed) {
              const leftConverted = await extractAndCompressBase64Media(convertEquationToKatex(String(p.left || '')));
              const rightConverted = await extractAndCompressBase64Media(convertEquationToKatex(String(p.right || '')));
              convertedPairs.push({ left: leftConverted, right: rightConverted });
            }
            rawMatchingString = JSON.stringify(convertedPairs);
          } else {
            rawMatchingString = typeof matchingData === 'string' ? matchingData : JSON.stringify(matchingData);
          }
        } catch {
          rawMatchingString = typeof matchingData === 'string' ? matchingData : JSON.stringify(matchingData);
        }
      }

      if (soalId) {
        const existingSoal = await prisma.soal.findUnique({
          where: { id: soalId },
          include: { opsiJawaban: true },
        });

        if (!existingSoal) {
          return NextResponse.json({ success: false, message: 'Butir soal tidak ditemukan' }, { status: 404 });
        }

        const effectiveMapelId = targetMapelId || existingSoal.mataPelajaranId;
        if (!(await canAccessMapel(user, existingSoal.mataPelajaranId))) {
          return NextResponse.json({ success: false, message: 'Akses ditolak. Anda bukan guru pengampu topik ini.' }, { status: 403 });
        }

        // Validasi dan sinkronisasi opsiJawaban
        const isChoiceType = ['PG', 'PG_KOMPLEKS', 'BENAR_SALAH', 'BENAR_SALAH_KOMPLEKS'].includes(tipeSoal);
        let finalOpsiToSave: { label: string; konten: string; isBenar: boolean }[] | null = null;

        if (isChoiceType) {
          if (opsiJawaban && Array.isArray(opsiJawaban) && opsiJawaban.length > 0) {
            // Jika ada perubahan opsi yang dikirim
            finalOpsiToSave = [];
            for (let idx = 0; idx < opsiJawaban.length; idx++) {
              const o = opsiJawaban[idx];
              let kontenConv = convertEquationToKatex(String(o.konten || '').trim());
              kontenConv = await extractAndCompressBase64Media(kontenConv);
              finalOpsiToSave.push({
                label: (o.label || String.fromCharCode(65 + idx)).trim().toUpperCase(),
                konten: kontenConv,
                isBenar: Boolean(o.isBenar),
              });
            }
          } else if (existingSoal.tipeSoal === tipeSoal && existingSoal.opsiJawaban.length > 0) {
            // Tetap pertahankan opsi jawaban yang sudah ada jika tidak diubah
            finalOpsiToSave = existingSoal.opsiJawaban.map((o) => ({
              label: o.label,
              konten: o.konten,
              isBenar: o.isBenar,
            }));
          } else {
            // Default sesuai tipe baru
            if (tipeSoal === 'BENAR_SALAH') {
              finalOpsiToSave = [
                { label: 'A', konten: 'Benar', isBenar: true },
                { label: 'B', konten: 'Salah', isBenar: false },
              ];
            } else {
              finalOpsiToSave = [
                { label: 'A', konten: 'Pilihan Jawaban A', isBenar: true },
                { label: 'B', konten: 'Pilihan Jawaban B', isBenar: false },
                { label: 'C', konten: 'Pilihan Jawaban C', isBenar: false },
                { label: 'D', konten: 'Pilihan Jawaban D', isBenar: false },
                { label: 'E', konten: 'Pilihan Jawaban E', isBenar: false },
              ];
            }
          }

          // Pastikan untuk PG tunggal dan BENAR_SALAH tepat ada 1 kunci jawaban benar
          if (tipeSoal === 'PG' || tipeSoal === 'BENAR_SALAH') {
            const hasBenar = finalOpsiToSave.some((o) => o.isBenar);
            if (!hasBenar && finalOpsiToSave.length > 0) {
              finalOpsiToSave[0].isBenar = true;
            } else {
              let firstFound = false;
              finalOpsiToSave.forEach((o) => {
                if (o.isBenar) {
                  if (!firstFound) firstFound = true;
                  else o.isBenar = false;
                }
              });
            }
          }
        }

        const updatedSoal = await prisma.soal.update({
          where: { id: soalId },
          data: {
            nomorUrut: nomorUrut !== undefined ? Number(nomorUrut) : existingSoal.nomorUrut,
            tipeSoal: tipeSoal as TipeSoal,
            pertanyaan: cleanPertanyaan,
            bobot: bobot !== undefined && Number(bobot) > 0 ? Number(bobot) : existingSoal.bobot,
            mediaGambar: mediaGambar !== undefined ? mediaGambar : existingSoal.mediaGambar,
            mediaAudio: mediaAudio !== undefined ? mediaAudio : existingSoal.mediaAudio,
            kunciJawabanTeks: isChoiceType ? null : (kunciJawabanTeks !== undefined ? cleanKunciTeks : existingSoal.kunciJawabanTeks),
            matchingData: tipeSoal === 'MENJODOHKAN' ? (matchingData !== undefined ? rawMatchingString : existingSoal.matchingData) : null,
          },
        });

        // Update opsi jawaban secara in-place (MEMPERTAHANKAN ID opsi lama agar jawaban siswa tidak menjadi orphan!)
        if (!isChoiceType || !finalOpsiToSave || finalOpsiToSave.length === 0) {
          await prisma.opsiJawaban.deleteMany({ where: { soalId } });
        } else {
          const existingOpsiList = await prisma.opsiJawaban.findMany({
            where: { soalId },
            orderBy: { label: 'asc' },
          });
          const existingById = new Map(existingOpsiList.map((eo) => [eo.id, eo]));
          const existingByLabel = new Map(existingOpsiList.map((eo) => [eo.label.trim().toUpperCase(), eo]));
          const keptIds = new Set<string>();
          const opsiTxOps: any[] = [];

          for (const o of finalOpsiToSave as Array<{ id?: string; label: string; konten: string; isBenar: boolean; gambar?: string | null }>) {
            const normLabel = String(o.label || '').trim().toUpperCase();
            const matched =
              (o.id && existingById.get(o.id)) ||
              existingByLabel.get(normLabel) ||
              null;

            if (matched && !keptIds.has(matched.id)) {
              keptIds.add(matched.id);
              opsiTxOps.push(
                prisma.opsiJawaban.update({
                  where: { id: matched.id },
                  data: {
                    label: o.label,
                    konten: o.konten,
                    isBenar: o.isBenar,
                    ...(o.gambar !== undefined ? { gambar: o.gambar } : {}),
                  },
                })
              );
            } else {
              opsiTxOps.push(
                prisma.opsiJawaban.create({
                  data: {
                    soalId,
                    label: o.label,
                    konten: o.konten,
                    isBenar: o.isBenar,
                    ...(o.gambar !== undefined ? { gambar: o.gambar } : {}),
                  },
                })
              );
            }
          }

          const toDeleteIds = existingOpsiList
            .map((eo) => eo.id)
            .filter((id) => !keptIds.has(id));
          if (toDeleteIds.length > 0) {
            opsiTxOps.push(
              prisma.opsiJawaban.deleteMany({
                where: { id: { in: toDeleteIds } },
              })
            );
          }

          if (opsiTxOps.length > 0) {
            await prisma.$transaction(opsiTxOps);
          }
        }

        if (effectiveMapelId) {
          await recalculateTopikPoints(effectiveMapelId);
        }
        invalidateExamScheduleCaches();

        const refreshedSoal = await prisma.soal.findUnique({
          where: { id: soalId },
          include: {
            opsiJawaban: {
              orderBy: { label: 'asc' },
            },
          },
        });

        return NextResponse.json({
          success: true,
          data: refreshedSoal,
          message: 'Butir soal berhasil diperbarui',
        });
      } else {
        if (!targetMapelId) {
          return NextResponse.json({ success: false, message: 'Pilih Topik / Mata Pelajaran terlebih dahulu' }, { status: 400 });
        }
        if (!(await canAccessMapel(user, targetMapelId))) {
          return NextResponse.json({ success: false, message: 'Akses ditolak. Anda bukan guru pengampu topik ini.' }, { status: 403 });
        }

        const isChoiceType = ['PG', 'PG_KOMPLEKS', 'BENAR_SALAH', 'BENAR_SALAH_KOMPLEKS'].includes(tipeSoal);
        const count = await prisma.soal.count({ where: { mataPelajaranId: targetMapelId } });

        let finalOpsiToCreate: { label: string; konten: string; isBenar: boolean }[] | undefined = undefined;
        if (isChoiceType) {
          if (opsiJawaban && Array.isArray(opsiJawaban) && opsiJawaban.length > 0) {
            finalOpsiToCreate = [];
            for (let idx = 0; idx < opsiJawaban.length; idx++) {
              const o = opsiJawaban[idx];
              let kontenConv = convertEquationToKatex(String(o.konten || '').trim());
              kontenConv = await extractAndCompressBase64Media(kontenConv);
              finalOpsiToCreate.push({
                label: (o.label || String.fromCharCode(65 + idx)).trim().toUpperCase(),
                konten: kontenConv,
                isBenar: Boolean(o.isBenar),
              });
            }
          } else if (tipeSoal === 'BENAR_SALAH') {
            finalOpsiToCreate = [
              { label: 'A', konten: 'Benar', isBenar: true },
              { label: 'B', konten: 'Salah', isBenar: false },
            ];
          } else {
            finalOpsiToCreate = [
              { label: 'A', konten: 'Pilihan Jawaban A', isBenar: true },
              { label: 'B', konten: 'Pilihan Jawaban B', isBenar: false },
              { label: 'C', konten: 'Pilihan Jawaban C', isBenar: false },
              { label: 'D', konten: 'Pilihan Jawaban D', isBenar: false },
              { label: 'E', konten: 'Pilihan Jawaban E', isBenar: false },
            ];
          }

          if (tipeSoal === 'PG' || tipeSoal === 'BENAR_SALAH') {
            const hasBenar = finalOpsiToCreate.some((o) => o.isBenar);
            if (!hasBenar && finalOpsiToCreate.length > 0) {
              finalOpsiToCreate[0].isBenar = true;
            } else {
              let firstFound = false;
              finalOpsiToCreate.forEach((o) => {
                if (o.isBenar) {
                  if (!firstFound) firstFound = true;
                  else o.isBenar = false;
                }
              });
            }
          }
        }

        const newSoal = await prisma.soal.create({
          data: {
            mataPelajaranId: targetMapelId,
            nomorUrut: count + 1,
            tipeSoal: tipeSoal as TipeSoal,
            pertanyaan: cleanPertanyaan,
            bobot: bobot !== undefined && Number(bobot) > 0 ? Number(bobot) : 1.0,
            mediaGambar: mediaGambar || null,
            mediaAudio: mediaAudio || null,
            kunciJawabanTeks: isChoiceType ? null : cleanKunciTeks,
            matchingData: tipeSoal === 'MENJODOHKAN' ? rawMatchingString : null,
            opsiJawaban: isChoiceType && finalOpsiToCreate
              ? {
                  create: finalOpsiToCreate,
                }
              : undefined,
          },
          include: {
            opsiJawaban: {
              orderBy: { label: 'asc' },
            },
          },
        });

        await recalculateTopikPoints(targetMapelId);
        invalidateExamScheduleCaches();

        return NextResponse.json({ success: true, data: newSoal, message: 'Butir soal baru berhasil disimpan' });
      }
    }

    // 3. Delete Soal
    if (action === 'DELETE_SOAL') {
      const { soalId, mataPelajaranId, topikId, bankSoalId } = body;
      if (!soalId || typeof soalId !== 'string') {
        return NextResponse.json({ success: false, message: 'ID soal (soalId) wajib disertakan' }, { status: 400 });
      }

      const foundSoal = await prisma.soal.findUnique({ where: { id: soalId }, select: { id: true, mataPelajaranId: true } });
      if (!foundSoal) {
        return NextResponse.json({ success: false, message: 'Butir soal tidak ditemukan' }, { status: 404 });
      }
      const targetMapelId = mataPelajaranId || topikId || bankSoalId || foundSoal.mataPelajaranId;
      if (!(await canAccessMapel(user, foundSoal.mataPelajaranId))) {
        return NextResponse.json({ success: false, message: 'Akses ditolak. Anda bukan guru pengampu topik ini.' }, { status: 403 });
      }

      await prisma.jawabanPeserta.deleteMany({ where: { soalId } });
      await prisma.opsiJawaban.deleteMany({ where: { soalId } });
      await prisma.soal.delete({ where: { id: soalId } });

      if (targetMapelId) {
        // Re-sequence nomorUrut agar selalu urut konsisten 1..N
        const remainingSoals = await prisma.soal.findMany({
          where: { mataPelajaranId: targetMapelId },
          orderBy: [{ nomorUrut: 'asc' }, { id: 'asc' }],
          select: { id: true },
        });

        for (let i = 0; i < remainingSoals.length; i++) {
          await prisma.soal.update({
            where: { id: remainingSoals[i].id },
            data: { nomorUrut: i + 1 },
          });
        }

        await recalculateTopikPoints(targetMapelId);
      }
      invalidateExamScheduleCaches();

      return NextResponse.json({ success: true, message: 'Butir soal berhasil dihapus' });
    }

    // 4. Arsipkan Jadwal Ujian
    if (action === 'ARCHIVE_UJIAN') {
      const { ujianId, status = 'NONAKTIF' } = body;
      if (!ujianId) {
        return NextResponse.json({ success: false, message: 'ujianId wajib disertakan' }, { status: 400 });
      }
      const updated = await prisma.ujian.update({
        where: { id: ujianId },
        data: { status: status as any },
      });
      invalidateExamScheduleCaches(ujianId);
      return NextResponse.json({
        success: true,
        message: 'Jadwal ujian berhasil diarsipkan',
        data: updated,
      });
    }

    // 5. Pulihkan / Aktifkan Kembali Jadwal Ujian
    if (action === 'UNARCHIVE_UJIAN') {
      const { ujianId } = body;
      if (!ujianId) {
        return NextResponse.json({ success: false, message: 'ujianId wajib disertakan' }, { status: 400 });
      }
      const updated = await prisma.ujian.update({
        where: { id: ujianId },
        data: { status: 'DIJADWALKAN' },
      });
      invalidateExamScheduleCaches(ujianId);
      return NextResponse.json({
        success: true,
        message: 'Jadwal ujian berhasil diaktifkan kembali dari arsip.',
        data: updated,
      });
    }

    return NextResponse.json({ success: false, message: 'Aksi tidak dikenali' }, { status: 400 });
  } catch (error: any) {
    console.error('Guru topik & soal post error:', error);
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}
