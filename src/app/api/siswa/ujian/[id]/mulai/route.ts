import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { getCalibratedServerNow, computeAccurateExamRemainingSeconds } from '@/lib/exam-time';
import { buildStudentSoalOrder } from '@/lib/soal-order';

// Cache 10 detik khusus payload paket ujian + bank soal (read-only) agar 790 siswa mulai serentak tidak memukul DB 790x
const UJIAN_BUNDLE_CACHE_TTL_MS = 10_000;
const globalMulaiCache = globalThis as unknown as {
  __cbtMulaiUjianCache?: Map<string, { ujian: any; targetClasses: any[]; expiresAt: number }>;
};
const mulaiUjianCache =
  globalMulaiCache.__cbtMulaiUjianCache ?? new Map<string, { ujian: any; targetClasses: any[]; expiresAt: number }>();
globalMulaiCache.__cbtMulaiUjianCache = mulaiUjianCache;

// Fungsi deterministik Fisher-Yates untuk mengacak array apa pun dengan seed tertentu
function seededShuffleArray<T>(items: T[], seedStr: string): T[] {
  if (items.length <= 1) return [...items];
  const arr = [...items];
  let hash = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    hash ^= seedStr.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const nextRand = () => {
    hash += hash << 13;
    hash ^= hash >>> 7;
    hash += hash << 3;
    hash ^= hash >>> 17;
    hash += hash << 5;
    return (hash >>> 0) / 4294967296;
  };

  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(nextRand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// Fungsi deterministik untuk mengacak opsi jawaban per peserta & per soal (jika ujian.acakOpsi === true)
// Menggunakan seed dari pesertaId + soalId agar urutan opsi konsisten meskipun halaman di-refresh!
function seededShuffleOptions<T extends { label: string }>(options: T[], seedStr: string): T[] {
  if (options.length <= 1) return options;
  const arr = seededShuffleArray(options, seedStr);

  // Tetapkan ulang label tampilan A, B, C, D, E secara berurutan agar rapi di layar peserta
  const letters = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
  return arr.map((item, idx) => ({
    ...item,
    label: letters[idx] || item.label,
  }));
}

// Sanitasi & acak data MENJODOHKAN agar kunci pasangan (left->right) TIDAK PERNAH bocor ke browser siswa!
function sanitizeAndShuffleMatchingData(
  rawMatchingData: string | null | undefined,
  seedStr: string,
  shouldShuffleLeft: boolean
): string | undefined {
  if (!rawMatchingData) return undefined;
  try {
    const parsed = JSON.parse(rawMatchingData);
    if (!Array.isArray(parsed) || parsed.length === 0) return undefined;

    const rawLefts = parsed
      .map((p: any) => String(p?.left ?? '').trim())
      .filter(Boolean);
    const uniqueRights = Array.from(
      new Set(
        parsed
          .map((p: any) => String(p?.right ?? '').trim())
          .filter(Boolean)
      )
    );

    const leftItems = shouldShuffleLeft
      ? seededShuffleArray(rawLefts, `${seedStr}_left`)
      : rawLefts;
    const rightOptions = seededShuffleArray(uniqueRights, `${seedStr}_right`);

    return JSON.stringify({ leftItems, rightOptions });
  } catch {
    return undefined;
  }
}

// POST: Memulai Ujian (Membaca Butir Soal Langsung dari Topik / Mata Pelajaran)
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getSessionUser();
    if (!user || user.role !== 'SISWA') {
      return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
    }

    const { id: ujianId } = await params;

    // 1. Ambil data Ujian, Topik / Mata Pelajaran, dan Target Kelas (dengan cache 10 detik untuk 790 siswa serentak)
    const nowCacheMs = Date.now();
    const cachedBundle = mulaiUjianCache.get(ujianId);
    let ujian: any;
    let targetClasses: any[];

    if (cachedBundle && cachedBundle.expiresAt > nowCacheMs) {
      ujian = cachedBundle.ujian;
      targetClasses = cachedBundle.targetClasses;
    } else {
      const [fetchedUjian, fetchedClasses] = await Promise.all([
        prisma.ujian.findUnique({
          where: { id: ujianId },
          include: {
            mataPelajaran: {
              include: {
                soalList: {
                  include: {
                    opsiJawaban: {
                      orderBy: { label: 'asc' },
                    },
                  },
                  orderBy: [{ nomorUrut: 'asc' }, { id: 'asc' }],
                },
                gurus: {
                  include: {
                    guru: { select: { id: true, name: true } },
                  },
                },
                pembuat: { select: { id: true, name: true, role: true } },
              },
            },
          },
        }),
        prisma.ujianKelas.findMany({
          where: { ujianId },
          include: { kelas: true },
        }),
      ]);
      ujian = fetchedUjian;
      targetClasses = fetchedClasses;
      if (ujian) {
        mulaiUjianCache.set(ujianId, {
          ujian,
          targetClasses,
          expiresAt: nowCacheMs + UJIAN_BUNDLE_CACHE_TTL_MS,
        });
      }
    }

    if (!ujian || ujian.mataPelajaran?.status === 'TERHAPUS') {
      return NextResponse.json({ success: false, message: 'Jadwal ujian tidak ditemukan atau telah dihapus.' }, { status: 404 });
    }

    if (ujian.status === 'NONAKTIF' || ujian.status === 'DRAFT') {
      return NextResponse.json({
        success: false,
        message: 'Jadwal ujian ini sedang dinonaktifkan atau belum diterbitkan oleh pengawas.',
      }, { status: 403 });
    }

    // 2. Verifikasi Kesiapan Butir Soal di Topik / Mata Pelajaran
    if (!ujian.mataPelajaran?.soalList || ujian.mataPelajaran.soalList.length === 0) {
      return NextResponse.json({
        success: false,
        message: 'Soal belum siap diujikan. Hubungi Pengawas / Guru Pengampu.',
      }, { status: 400 });
    }

    // 2b. Verifikasi Batasan Kelas Ujian
    if (targetClasses.length > 0) {
      const studentUser = await prisma.user.findUnique({
        where: { id: user.userId },
        include: { kelas: true },
      });

      const isEligibleClass =
        (studentUser?.kelasId && targetClasses.some((tc) => tc.kelasId === studentUser.kelasId)) ||
        (studentUser?.kelas?.nama && targetClasses.some((tc) => tc.kelas.nama === studentUser.kelas?.nama));

      if (!isEligibleClass) {
        return NextResponse.json({
          success: false,
          message: 'Ujian ini tidak diperuntukkan bagi kelas Anda.',
        }, { status: 403 });
      }
    }

    // 3. Verifikasi Status Pendaftaran Peserta Siswa & Waktu Server Terkalibrasi
    let peserta = await prisma.pesertaUjian.findUnique({
      where: {
        ujianId_siswaId: {
          ujianId,
          siswaId: user.userId,
        },
      },
    });

    const now = await getCalibratedServerNow();
    const totalMaxDetik = Math.max(60, (Number(ujian.durasiMenit) || 90) * 60);

    // Validasi jadwal waktuMulai
    if (ujian.waktuMulai) {
      const scheduledStart = new Date(ujian.waktuMulai);
      if (now < scheduledStart) {
        const formattedStart = scheduledStart.toLocaleString('id-ID', {
          dateStyle: 'full',
          timeStyle: 'short',
          timeZone: 'Asia/Jakarta',
        });
        return NextResponse.json({
          success: false,
          message: `Ujian belum dibuka. Jadwal mulai: ${formattedStart} WIB.`,
        }, { status: 400 });
      }
    }

    if (peserta?.status === 'SELESAI') {
      return NextResponse.json({
        success: false,
        message: 'Anda sudah menyelesaikan ujian ini.',
      }, { status: 400 });
    }

    if (peserta?.status === 'TERKUNCI') {
      return NextResponse.json({
        success: false,
        message: 'Akun ujian Anda terkunci karena melebihi batas pelanggaran atau dikunci pengawas. Silakan hubungi proktor ruang.',
      }, { status: 403 });
    }

    if (ujian.status === 'SELESAI' && (!peserta || peserta.status === 'BELUM_MULAI')) {
      return NextResponse.json({
        success: false,
        message: 'Jadwal ujian ini telah berakhir/ditutup oleh pengawas.',
      }, { status: 403 });
    }

    // Helper pembentuk urutan soal per siswa:
    // - Soal pilihan (PG, PG_KOMPLEKS, BENAR_SALAH, MENJODOHKAN) diacak bila acakSoal aktif
    // - Soal ISIAN / ESAI TIDAK diacak, selalu berurutan dari nomor awal hingga akhir
    const generateStudentSoalOrder = () => {
      const orderedIds = buildStudentSoalOrder({
        soalList: ujian.mataPelajaran.soalList as any[],
        acakSoal: Boolean(ujian.acakSoal),
        minSoal: (ujian as any).minSoal,
        maxSoal: (ujian as any).maxSoal,
      });
      return JSON.stringify(orderedIds);
    };

    const ipAddr =
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      request.headers.get('x-real-ip') ||
      null;
    const uaHeader = request.headers.get('user-agent') || null;

    let currentSisaDetik = totalMaxDetik;

    if (!peserta) {
      // Peserta baru pertama kali klik mulai ujian (on-demand)
      currentSisaDetik = computeAccurateExamRemainingSeconds({
        now,
        durasiMenit: ujian.durasiMenit,
        jadwalSelesai: ujian.waktuSelesai,
        pesertaWaktuMulai: null,
        pesertaStatus: 'BELUM_MULAI',
      });

      if (currentSisaDetik <= 0) {
        return NextResponse.json({
          success: false,
          message: 'Waktu pelaksanaan ujian ini telah berakhir.',
        }, { status: 400 });
      }

      const initialOrder = generateStudentSoalOrder();
      try {
        peserta = await prisma.pesertaUjian.create({
          data: {
            ujianId,
            siswaId: user.userId,
            status: 'SEDANG_MENGERJAKAN',
            waktuMulai: now,
            sisaDetik: currentSisaDetik,
            urutanSoalIds: initialOrder,
            ipAddress: ipAddr,
            userAgent: uaHeader,
          },
        });

        await prisma.logAktivitasUjian.create({
          data: {
            userId: user.userId,
            pesertaUjianId: peserta.id,
            aktivitas: 'MULAI_UJIAN',
            detail: `Siswa ${user.name} (${user.username}) memulai pengerjaan ujian. Alokasi waktu: ${Math.ceil(currentSisaDetik / 60)} menit.`,
          },
        });
      } catch (createErr: any) {
        // Tangani race condition double-tap pada layar sentuh (P2002 unique constraint)
        if (createErr?.code === 'P2002') {
          peserta = await prisma.pesertaUjian.findUnique({
            where: {
              ujianId_siswaId: {
                ujianId,
                siswaId: user.userId,
              },
            },
          });
          if (!peserta) throw createErr;
        } else {
          throw createErr;
        }
      }
    } else if (peserta.status === 'BELUM_MULAI') {
      // Peserta sudah didaftarkan saat pembuatan tes, baru mulai sekarang
      currentSisaDetik = computeAccurateExamRemainingSeconds({
        now,
        durasiMenit: ujian.durasiMenit,
        jadwalSelesai: ujian.waktuSelesai,
        pesertaWaktuMulai: null,
        pesertaStatus: 'BELUM_MULAI',
      });

      if (currentSisaDetik <= 0) {
        return NextResponse.json({
          success: false,
          message: 'Waktu pelaksanaan ujian ini telah berakhir.',
        }, { status: 400 });
      }

      const initialOrder = peserta.urutanSoalIds || generateStudentSoalOrder();
      peserta = await prisma.pesertaUjian.update({
        where: { id: peserta.id },
        data: {
          status: 'SEDANG_MENGERJAKAN',
          waktuMulai: now,
          sisaDetik: currentSisaDetik,
          urutanSoalIds: initialOrder,
          ipAddress: ipAddr || peserta.ipAddress,
          userAgent: uaHeader || peserta.userAgent,
        },
      });

      await prisma.logAktivitasUjian.create({
        data: {
          userId: user.userId,
          pesertaUjianId: peserta.id,
          aktivitas: 'MULAI_UJIAN',
          detail: `Siswa ${user.name} (${user.username}) memulai pengerjaan ujian. Alokasi waktu: ${Math.ceil(currentSisaDetik / 60)} menit.`,
        },
      });
    } else if (peserta.status === 'RESET_LOGIN') {
      // PENTING: Ketika Proktor melakukan RESET_LOGIN (karena pindah HP/browser macet),
      // JANGAN me-reset waktuMulai ke 'now' dan JANGAN mengacak ulang urutanSoalIds jika siswa sudah pernah mulai!
      // Pertahankan waktuMulai asli, sisa waktu akurat (termasuk extra time proktor), serta urutan soal & jawaban siswa!
      const effectiveStart = peserta.waktuMulai || now;
      const wasAlreadyStarted = Boolean(peserta.waktuMulai);

      currentSisaDetik = computeAccurateExamRemainingSeconds({
        now,
        durasiMenit: ujian.durasiMenit,
        jadwalSelesai: ujian.waktuSelesai,
        pesertaWaktuMulai: wasAlreadyStarted ? peserta.waktuMulai : null,
        pesertaSisaDetikTersimpan: peserta.sisaDetik,
        pesertaUpdatedAt: peserta.updatedAt,
        pesertaStatus: wasAlreadyStarted ? 'SEDANG_MENGERJAKAN' : 'BELUM_MULAI',
      });

      if (currentSisaDetik <= 0) {
        return NextResponse.json({
          success: false,
          message: 'Waktu pengerjaan ujian Anda telah habis.',
        }, { status: 400 });
      }

      const preservedOrder = peserta.urutanSoalIds || generateStudentSoalOrder();
      peserta = await prisma.pesertaUjian.update({
        where: { id: peserta.id },
        data: {
          status: 'SEDANG_MENGERJAKAN',
          waktuMulai: effectiveStart,
          sisaDetik: currentSisaDetik,
          urutanSoalIds: preservedOrder,
          ipAddress: ipAddr || peserta.ipAddress,
          userAgent: uaHeader || peserta.userAgent,
        },
      });

      await prisma.logAktivitasUjian.create({
        data: {
          userId: user.userId,
          pesertaUjianId: peserta.id,
          aktivitas: 'RESUME_UJIAN',
          detail: `Siswa ${user.name} melanjutkan ujian setelah Reset Login. Sisa waktu: ${Math.ceil(currentSisaDetik / 60)} menit.`,
        },
      });
    } else {
      // Status SEDANG_MENGERJAKAN (melanjutkan / refresh halaman)
      currentSisaDetik = computeAccurateExamRemainingSeconds({
        now,
        durasiMenit: ujian.durasiMenit,
        jadwalSelesai: ujian.waktuSelesai,
        pesertaWaktuMulai: peserta.waktuMulai,
        pesertaSisaDetikTersimpan: peserta.sisaDetik,
        pesertaUpdatedAt: peserta.updatedAt,
        pesertaStatus: 'SEDANG_MENGERJAKAN',
      });

      // Pastikan urutanSoalIds selalu ada bahkan untuk peserta on-demand lama
      const ensuredOrder = peserta.urutanSoalIds || generateStudentSoalOrder();
      if (!peserta.urutanSoalIds || (ipAddr && ipAddr !== peserta.ipAddress)) {
        peserta = await prisma.pesertaUjian.update({
          where: { id: peserta.id },
          data: {
            urutanSoalIds: ensuredOrder,
            ipAddress: ipAddr || peserta.ipAddress,
            userAgent: uaHeader || peserta.userAgent,
          },
        });
      }
    }

    let rawSoalList = ujian.mataPelajaran.soalList;
    if (peserta.urutanSoalIds) {
      try {
        const orderIds = JSON.parse(peserta.urutanSoalIds);
        if (Array.isArray(orderIds) && orderIds.length > 0) {
          const allSoalList = rawSoalList as any[];
          const mapSoal = new Map(allSoalList.map((s: any) => [s.id, s]));
          const ordered: typeof rawSoalList = [];
          const seenIds = new Set<string>();

          // 1. Pertahankan urutan soal lama yang masih ada (otomatis membuang soal yang dihapus admin)
          orderIds.forEach((sid) => {
            const idStr = String(sid);
            const item = mapSoal.get(idStr);
            if (item && !seenIds.has(idStr)) {
              ordered.push(item);
              seenIds.add(idStr);
            }
          });

          // 2. Tambahkan soal baru hanya jika tidak ada kuota minSoal/maxSoal, atau jika kuota minimal belum terpenuhi
          const minQuota = (ujian as any).minSoal && Number((ujian as any).minSoal) > 0
            ? Number((ujian as any).minSoal)
            : null;
          const maxQuota = (ujian as any).maxSoal && Number((ujian as any).maxSoal) > 0
            ? Number((ujian as any).maxSoal)
            : null;
          const hasExplicitQuota = minQuota !== null || maxQuota !== null;
          const fillTarget = hasExplicitQuota
            ? (minQuota !== null ? minQuota : maxQuota)
            : null;

          if (!hasExplicitQuota || (fillTarget !== null && ordered.length < fillTarget)) {
            for (const s of allSoalList) {
              if (fillTarget !== null && ordered.length >= fillTarget) break;
              if (!seenIds.has(s.id)) {
                ordered.push(s);
                seenIds.add(s.id);
              }
            }
          }

          if (ordered.length > 0) {
            rawSoalList = ordered;
            const nextOrderIds = ordered.map((s: any) => s.id);
            const nextOrderJson = JSON.stringify(nextOrderIds);
            // Sinkronkan urutanSoalIds di DB jika ada penambahan/penghapusan soal agar endpoint /jawaban & /selesai menerima soal baru
            if (nextOrderJson !== peserta.urutanSoalIds) {
              await prisma.pesertaUjian.update({
                where: { id: peserta.id },
                data: { urutanSoalIds: nextOrderJson },
              });
              peserta.urutanSoalIds = nextOrderJson;
            }
          }
        }
      } catch {
        // use default order
      }
    }

    // Hitung jumlah pelanggaran saat ini agar indikator pelanggaran pada client sinkron saat halaman di-refresh
    const totalPelanggaran = await prisma.logAktivitasUjian.count({
      where: {
        pesertaUjianId: peserta.id,
        aktivitas: {
          in: [
            'TAB_SWITCH_ALERT',
            'APP_SWITCH_ALERT',
            'WINDOW_BLUR',
            'FULLSCREEN_EXIT',
            'SCREEN_SHARE_STOPPED',
            'KEYBOARD_SHORTCUT_VIOLATION',
            'SECURITY_ALERT',
          ],
        },
      },
    });

    if (totalPelanggaran >= 5) {
      await prisma.pesertaUjian.update({
        where: { id: peserta.id },
        data: { status: 'TERKUNCI', waktuSelesai: peserta.waktuSelesai || now },
      });
      return NextResponse.json(
        {
          success: false,
          isLocked: true,
          message:
            'Akun ujian Anda terkunci karena mencapai batas maksimal 5 kali pelanggaran. Nilai dari jawaban yang telah masuk sudah tersimpan.',
        },
        { status: 403 }
      );
    }

    const jawabanTersimpan = await prisma.jawabanPeserta.findMany({
      where: { pesertaUjianId: peserta.id },
      select: {
        soalId: true,
        jawabanDipilih: true,
        raguRagu: true,
      },
    });

    const formattedSoalList = (rawSoalList as any[]).map((s: any, idx: number) => {
      const baseOpsi = (s.opsiJawaban || []).map((o: any) => ({
        id: o.id,
        label: o.label,
        konten: o.konten,
        gambar: o.gambar || undefined,
      }));

      // Acak urutan opsi pilihan secara konsisten per peserta untuk PG & PG_KOMPLEKS bila fitur acakOpsi diaktifkan
      const shouldShuffleOpsi =
        ujian.acakOpsi && (s.tipeSoal === 'PG' || s.tipeSoal === 'PG_KOMPLEKS');
      const finalOpsi = shouldShuffleOpsi
        ? seededShuffleOptions(baseOpsi, `${peserta!.id}_${s.id}`)
        : baseOpsi;

      const safeMatchingData =
        s.tipeSoal === 'MENJODOHKAN'
          ? sanitizeAndShuffleMatchingData(s.matchingData, `${peserta!.id}_${s.id}_match`, Boolean(ujian.acakOpsi))
          : undefined;

      return {
        id: s.id,
        nomorUrutTampil: idx + 1,
        tipeSoal: s.tipeSoal,
        pertanyaan: s.pertanyaan,
        mediaAudio: s.mediaAudio || undefined,
        mediaGambar: s.mediaGambar || undefined,
        bobot: s.bobot,
        matchingData: safeMatchingData,
        opsiJawaban: finalOpsi,
      };
    });

    const guruPengampuNama =
      ujian.mataPelajaran.gurus?.[0]?.guru?.name ||
      (ujian.mataPelajaran.pembuat?.role === 'GURU' ? ujian.mataPelajaran.pembuat?.name : 'Guru Pengampu');

    // Hitung timestamp absolut berakhirnya waktu peserta (berbasis server) untuk timer anti-drift di smartphone
    const serverNowMs = now.getTime();
    const targetEndTimestampMs = serverNowMs + currentSisaDetik * 1000;

    return NextResponse.json({
      success: true,
      message: 'Ujian berhasil dimuat.',
      data: {
        pesertaUjianId: peserta.id,
        totalPelanggaran,
        serverTimestampMs: serverNowMs,
        targetEndTimestampMs,
        ujian: {
          id: ujian.id,
          judul: ujian.judul,
          kodeUjian: ujian.kodeUjian,
          durasiMenit: ujian.durasiMenit,
          waktuMulai: ujian.waktuMulai,
          waktuSelesai: ujian.waktuSelesai,
          minJawaban: (ujian as any).minJawaban ?? null,
          modePenilaian: (ujian as any).modePenilaian || 'SKALA_100',
          sisaWaktuDetik: currentSisaDetik,
          lockBrowser: ujian.lockBrowser !== false,
          mapel: ujian.mataPelajaran.nama,
          guruPengampu: guruPengampuNama,
        },
        soalList: formattedSoalList,
        jawabanTersimpan,
      },
    });
  } catch (error: any) {
    console.error('Mulai ujian error:', error);
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}
