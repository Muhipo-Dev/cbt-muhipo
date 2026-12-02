import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { StatusPeserta, TipeSoal } from '@/lib/enums';
import {
  evaluateExamSubmissionItems,
} from '@/lib/cbt-scoring';
import { getCalibratedServerNow, computeAccurateExamRemainingSeconds } from '@/lib/exam-time';

async function fetchUjianWithSoalFromDb(ujianId: string) {
  return prisma.ujian.findUnique({
    where: { id: ujianId },
    include: {
      mataPelajaran: {
        include: {
          soalList: {
            include: {
              opsiJawaban: true,
            },
          },
        },
      },
    },
  });
}

type CachedUjianWithSoal = NonNullable<Awaited<ReturnType<typeof fetchUjianWithSoalFromDb>>>;

// Cache read-only 15 detik untuk paket ujian + bank soal + opsi jawaban saat ratusan siswa
// (200+ siswa per topik) melakukan submit / auto-submit serentak — menekan query DB > 90%!
const SELESAI_UJIAN_CACHE_TTL_MS = 15_000;
const globalSelesaiCache = globalThis as unknown as {
  __cbtSelesaiUjianCache?: Map<string, { ujian: CachedUjianWithSoal; expiresAt: number }>;
};
const selesaiUjianCache =
  globalSelesaiCache.__cbtSelesaiUjianCache ?? new Map<string, { ujian: CachedUjianWithSoal; expiresAt: number }>();
globalSelesaiCache.__cbtSelesaiUjianCache = selesaiUjianCache;

async function getCachedUjianWithSoal(ujianId: string): Promise<CachedUjianWithSoal | null> {
  const nowMs = Date.now();
  const cached = selesaiUjianCache.get(ujianId);
  if (cached && cached.expiresAt > nowMs) {
    return cached.ujian;
  }
  const ujian = await fetchUjianWithSoalFromDb(ujianId);
  if (ujian) {
    if (selesaiUjianCache.size > 100) {
      for (const [k, v] of selesaiUjianCache.entries()) {
        if (v.expiresAt <= nowMs) selesaiUjianCache.delete(k);
      }
    }
    selesaiUjianCache.set(ujianId, {
      ujian,
      expiresAt: nowMs + SELESAI_UJIAN_CACHE_TTL_MS,
    });
  }
  return ujian;
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getSessionUser();
    if (!user || user.role !== 'SISWA') {
      return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
    }

    const { id: ujianId } = await context.params;

    const [pesertaBase, cachedUjian] = await Promise.all([
      prisma.pesertaUjian.findUnique({
        where: {
          ujianId_siswaId: {
            ujianId,
            siswaId: user.userId,
          },
        },
        include: {
          jawabanPeserta: true,
        },
      }),
      getCachedUjianWithSoal(ujianId),
    ]);

    if (!pesertaBase || !cachedUjian) {
      return NextResponse.json({ success: false, message: 'Data peserta tidak ditemukan' }, { status: 404 });
    }

    const pesertaUjian = {
      ...pesertaBase,
      ujian: cachedUjian,
    };

    // Idempotency guard: jika ujian sudah SELESAI (misal double-click atau retry jaringan),
    // langsung kembalikan nilai tersimpan tanpa menimpa jawaban atau menimbulkan P2002 error!
    if (pesertaUjian.status === StatusPeserta.SELESAI) {
      const canShowScore = Boolean(pesertaUjian.ujian.tampilkanHasil);
      return NextResponse.json({
        success: true,
        alreadyFinished: true,
        message: 'Ujian sudah diselesaikan dan tersimpan sebelumnya.',
        data: {
          nilaiPG: canShowScore ? pesertaUjian.nilaiPG : null,
          nilaiEsai: canShowScore ? pesertaUjian.nilaiEsai : null,
          nilaiTotal: canShowScore ? pesertaUjian.nilaiTotal : null,
          tampilkanHasil: canShowScore,
        },
      });
    }

    if (pesertaUjian.status === StatusPeserta.TERKUNCI) {
      return NextResponse.json(
        {
          success: false,
          isLocked: true,
          message: 'Akun ujian Anda terkunci oleh Pengawas/Proktor. Silakan hubungi pengawas ruang.',
        },
        { status: 403 }
      );
    }

    let isAuto = false;
    let clientJawabanMap: Record<string, { jawabanDipilih?: string; raguRagu?: boolean }> | null = null;
    try {
      const body = await request.json();
      if (body) {
        if (body.isAuto) isAuto = true;
        if (body.jawabanMap && typeof body.jawabanMap === 'object') {
          clientJawabanMap = body.jawabanMap;
        }
      }
    } catch {
      // no body or non-json
    }

    // Tentukan daftar soal milik peserta ini terlebih dahulu agar validasi soalId akurat (anti FK error P2003)
    let soalList = pesertaUjian.ujian.mataPelajaran.soalList;
    if (pesertaUjian.urutanSoalIds) {
      try {
        const orderIds = JSON.parse(pesertaUjian.urutanSoalIds);
        if (Array.isArray(orderIds) && orderIds.length > 0) {
          const orderSet = new Set(orderIds);
          const filtered = soalList.filter((s) => orderSet.has(s.id));
          if (filtered.length > 0) soalList = filtered;
        }
      } catch {
        // use default soalList
      }
    }

    const validSoalIdSet = new Set(soalList.map((s) => s.id));

    // Gabungkan jawaban dari clientJawabanMap di memori terlebih dahulu (tanpa N+1 DB roundtrips)
    const mergedJawabanBySoalId = new Map<string, any>(
      pesertaUjian.jawabanPeserta.map((j) => [j.soalId, { ...j }])
    );

    if (clientJawabanMap && Object.keys(clientJawabanMap).length > 0) {
      for (const [soalId, item] of Object.entries(clientJawabanMap)) {
        if (!soalId || !item || !validSoalIdSet.has(soalId)) continue;
        const chosenVal = item.jawabanDipilih !== undefined && item.jawabanDipilih !== null ? String(item.jawabanDipilih) : '';
        const raguVal = Boolean(item.raguRagu);
        const existing = mergedJawabanBySoalId.get(soalId);
        if (existing) {
          existing.jawabanDipilih = chosenVal;
          existing.raguRagu = raguVal;
        } else {
          mergedJawabanBySoalId.set(soalId, {
            id: undefined,
            pesertaUjianId: pesertaUjian.id,
            soalId,
            jawabanDipilih: chosenVal,
            raguRagu: raguVal,
          });
        }
      }
    }

    const mergedJawabanList = Array.from(mergedJawabanBySoalId.values());
    const jawabanMap = mergedJawabanBySoalId;

    // Verifikasi otoritatif di server: flag isAuto hanya boleh melewati validasi kelengkapan soal
    // apabila sisa waktu server benar-benar sudah habis (toleransi jitter jaringan 15 detik).
    const nowServer = await getCalibratedServerNow();
    const serverRemainingSec = computeAccurateExamRemainingSeconds({
      now: nowServer,
      durasiMenit: pesertaUjian.ujian.durasiMenit,
      jadwalSelesai: pesertaUjian.ujian.waktuSelesai,
      pesertaWaktuMulai: pesertaUjian.waktuMulai,
      pesertaSisaDetikTersimpan: pesertaUjian.sisaDetik,
      pesertaUpdatedAt: pesertaUjian.updatedAt,
      pesertaStatus: pesertaUjian.status,
    });
    const isVerifiedAutoTimeout = isAuto && serverRemainingSec <= 15;

    // Validasi Wajib Mengisi Seluruh Soal (atau Minimal Jawaban jika disetel khusus) sebelum menyelesaikan ujian!
    // Pengecualian hanya ketika waktu habis otomatis terverifikasi server (isVerifiedAutoTimeout).
    if (!isVerifiedAutoTimeout) {
      const totalSoalWajib =
        (pesertaUjian.ujian as any).minJawaban && Number((pesertaUjian.ujian as any).minJawaban) > 0
          ? Math.min(soalList.length, Number((pesertaUjian.ujian as any).minJawaban))
          : soalList.length;

      const jumlahTerjawab = soalList.filter((s) => {
        const j = jawabanMap.get(s.id);
        if (!j || !j.jawabanDipilih) return false;
        const val = j.jawabanDipilih.trim();
        if (!val || val === '[]' || val === '{}') return false;
        if (s.tipeSoal === TipeSoal.MENJODOHKAN && s.matchingData) {
          try {
            const expectedPairs = JSON.parse(s.matchingData);
            const answeredPairs = JSON.parse(val);
            if (Array.isArray(expectedPairs) && expectedPairs.length > 0 && typeof answeredPairs === 'object' && answeredPairs !== null) {
              return Object.keys(answeredPairs).filter((k) => Boolean(answeredPairs[k])).length >= expectedPairs.length;
            }
          } catch {}
        }
        if (s.tipeSoal === 'BENAR_SALAH_KOMPLEKS' && Array.isArray(s.opsiJawaban) && s.opsiJawaban.length > 0) {
          try {
            const answeredPairs = JSON.parse(val);
            if (typeof answeredPairs === 'object' && answeredPairs !== null && !Array.isArray(answeredPairs)) {
              return s.opsiJawaban.every((o) => {
                const v = String(answeredPairs[o.id] ?? '').trim().toUpperCase();
                return v === 'BENAR' || v === 'SALAH';
              });
            }
          } catch {
            return false;
          }
        }
        return true;
      }).length;

      if (jumlahTerjawab < totalSoalWajib) {
        const belumDijawab = totalSoalWajib - jumlahTerjawab;
        return NextResponse.json(
          {
            success: false,
            message: `Belum dapat menyelesaikan ujian! Anda wajib mengisi seluruh soal terlebih dahulu (masih ada ${belumDijawab} soal yang belum dijawab dari ${totalSoalWajib} soal).`,
          },
          { status: 400 }
        );
      }
    }

    const mapel = pesertaUjian.ujian.mataPelajaran;
    const gradeSummary = evaluateExamSubmissionItems({
      soalList,
      jawabanList: mergedJawabanList,
      nilaiMaksimal: mapel.nilaiMaksimal,
      nilaiMinimal: mapel.nilaiMinimal,
      preserveManualEssayScores: false,
      modePenilaian: (pesertaUjian.ujian as any).modePenilaian,
    });

    const finalNilaiPG = gradeSummary.nilaiPG;
    const finalNilaiEsai = gradeSummary.nilaiEsai;
    const nilaiTotal = gradeSummary.nilaiTotal;

    // Urutkan update berdasarkan soalId agar urutan row-lock PostgreSQL selalu deterministik (anti deadlock 40P01)
    const sortedGradeUpdates = [...gradeSummary.updates].sort((a, b) => a.soalId.localeCompare(b.soalId));

    // Simpan seluruh jawaban & skor + status SELESAI dalam SATU transaksi dengan optimistic guard
    const finalized = await prisma.$transaction(async (tx) => {
      // Optimistic status guard: pastikan status masih SEDANG_MENGERJAKAN (mencegah menimpa TERKUNCI atau double-submit)
      const statusUpdate = await tx.pesertaUjian.updateMany({
        where: {
          id: pesertaUjian.id,
          status: StatusPeserta.SEDANG_MENGERJAKAN,
        },
        data: {
          status: StatusPeserta.SELESAI,
          waktuSelesai: nowServer,
          sisaDetik: 0,
          nilaiPG: finalNilaiPG,
          nilaiEsai: finalNilaiEsai,
          nilaiTotal,
          isKoreksiSelesai: gradeSummary.isKoreksiSelesai,
        },
      });

      if (statusUpdate.count === 0) {
        return false;
      }

      for (const item of sortedGradeUpdates) {
        const merged = mergedJawabanBySoalId.get(item.soalId);
        const chosenVal = merged?.jawabanDipilih ?? item.jawabanDipilih ?? '';
        const raguVal = Boolean(merged?.raguRagu);

        await tx.jawabanPeserta.upsert({
          where: {
            pesertaUjianId_soalId: {
              pesertaUjianId: pesertaUjian.id,
              soalId: item.soalId,
            },
          },
          update: {
            jawabanDipilih: chosenVal,
            raguRagu: raguVal,
            isBenar: item.isBenar,
            skor: item.skor,
            ...(item.catatanKoreksi !== undefined ? { catatanKoreksi: item.catatanKoreksi } : {}),
          },
          create: {
            pesertaUjianId: pesertaUjian.id,
            soalId: item.soalId,
            jawabanDipilih: chosenVal,
            raguRagu: raguVal,
            isBenar: item.isBenar,
            skor: item.skor,
            catatanKoreksi: item.catatanKoreksi ?? null,
          },
        });
      }

      await tx.logAktivitasUjian.create({
        data: {
          userId: user.userId,
          pesertaUjianId: pesertaUjian.id,
          aktivitas: 'SELESAI_UJIAN',
          detail: `Siswa menyelesaikan ujian. Nilai PG: ${finalNilaiPG}, Nilai Isian/Esai: ${finalNilaiEsai}, Total: ${nilaiTotal}.`,
        },
      });

      return true;
    });

    if (!finalized) {
      return NextResponse.json(
        {
          success: false,
          message: 'Status ujian telah berubah (terkunci atau sudah diselesaikan). Silakan muat ulang halaman.',
        },
        { status: 409 }
      );
    }

    const canShowScore = Boolean(pesertaUjian.ujian.tampilkanHasil);

    return NextResponse.json({
      success: true,
      message: 'Ujian berhasil diselesaikan dan disimpan.',
      data: {
        nilaiPG: canShowScore ? finalNilaiPG : null,
        nilaiEsai: canShowScore ? finalNilaiEsai : null,
        nilaiTotal: canShowScore ? nilaiTotal : null,
        tampilkanHasil: canShowScore,
      },
    });
  } catch (error: any) {
    console.error('Selesai ujian error:', error);
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}
