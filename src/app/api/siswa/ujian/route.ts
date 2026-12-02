import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { getCalibratedServerNow, computeAccurateExamRemainingSeconds } from '@/lib/exam-time';
import { autoFinalizeExpiredLockedParticipants } from '@/lib/auto-finalize-locked';

async function fetchActiveUjianCatalogFromDb() {
  return prisma.ujian.findMany({
    where: {
      status: { notIn: ['DRAFT'] },
      mataPelajaran: { status: { not: 'TERHAPUS' } },
    },
    include: {
      mataPelajaran: {
        include: {
          modul: { select: { id: true, nama: true } },
          gurus: {
            include: { guru: { select: { id: true, name: true } } },
          },
          pembuat: { select: { id: true, name: true, role: true } },
          _count: {
            select: { soalList: true },
          },
          soalList: {
            select: { id: true, tipeSoal: true },
          },
        },
      },
      ujianKelas: {
        include: { kelas: { select: { id: true, nama: true } } },
      },
    },
    orderBy: [{ waktuMulai: 'asc' }, { createdAt: 'desc' }],
  });
}

type ActiveUjianCatalogItem = Awaited<ReturnType<typeof fetchActiveUjianCatalogFromDb>>[number];

// Cache 10 detik katalog ujian aktif (read-only) agar ratusan siswa multi-topik yang membuka dashboard
// secara bersamaan berbagi 1 query katalog DB, lalu difilter per kelasId di memori.
const UJIAN_CATALOG_CACHE_TTL_MS = 10_000;
const globalCatalogCache = globalThis as unknown as {
  __cbtActiveUjianCatalogCache?: { items: ActiveUjianCatalogItem[]; expiresAt: number };
};

async function getCachedActiveUjianCatalog(): Promise<ActiveUjianCatalogItem[]> {
  const nowMs = Date.now();
  const cached = globalCatalogCache.__cbtActiveUjianCatalogCache;
  if (cached && cached.expiresAt > nowMs) {
    return cached.items;
  }

  const items = await fetchActiveUjianCatalogFromDb();

  globalCatalogCache.__cbtActiveUjianCatalogCache = {
    items,
    expiresAt: nowMs + UJIAN_CATALOG_CACHE_TTL_MS,
  };
  return items;
}

export async function GET(request: NextRequest) {
  try {
    const user = await getSessionUser();
    if (!user || user.role !== 'SISWA') {
      return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const searchKeyword = searchParams.get('q')?.toLowerCase().trim();
    const modulFilter = searchParams.get('modul')?.trim();

    const dbUser = await prisma.user.findUnique({
      where: { id: user.userId },
      include: {
        kelas: true,
      },
    });

    if (!dbUser) {
      return NextResponse.json({ success: false, message: 'User tidak ditemukan' }, { status: 404 });
    }

    // 1. Ambil seluruh ujian yang ditargetkan untuk kelas siswa ini atau terbuka untuk seluruh kelas (dari cache katalog 10 detik)
    const userKelasId = dbUser.kelasId;
    const userKelasNama = dbUser.kelas?.nama;

    const allPublishedUjianList = await getCachedActiveUjianCatalog();
    const accessibleUjianList = allPublishedUjianList.filter((u: any) => {
      if (!u.ujianKelas || u.ujianKelas.length === 0) return true;
      return u.ujianKelas.some(
        (uk: any) =>
          (userKelasId && uk.kelasId === userKelasId) ||
          (userKelasNama && uk.kelas?.nama === userKelasNama)
      );
    });

    // 2. Finalisasi otomatis peserta TERKUNCI yang jadwal tesnya sudah berakhir, lalu ambil record PesertaUjian
    await autoFinalizeExpiredLockedParticipants({ siswaId: dbUser.id });
    const existingPesertaList = await prisma.pesertaUjian.findMany({
      where: { siswaId: dbUser.id },
    });

    const pesertaMap = new Map<string, (typeof existingPesertaList)[0]>();
    existingPesertaList.forEach((p) => pesertaMap.set(p.ujianId, p));

    const now = await getCalibratedServerNow();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

    const formattedList = accessibleUjianList.map((u) => {
      const p = pesertaMap.get(u.id);
      const scheduledStart = u.waktuMulai ? new Date(u.waktuMulai) : null;
      const scheduledEnd = u.waktuSelesai ? new Date(u.waktuSelesai) : null;

      const statusPeserta = p?.status || 'BELUM_MULAI';
      const realSisaDetik = computeAccurateExamRemainingSeconds({
        now,
        durasiMenit: u.durasiMenit,
        jadwalSelesai: u.waktuSelesai,
        pesertaWaktuMulai: p?.waktuMulai,
        pesertaSisaDetikTersimpan: p?.sisaDetik,
        pesertaUpdatedAt: p?.updatedAt,
        pesertaStatus: statusPeserta,
      });

      const guruPengampuNama =
        u.mataPelajaran?.gurus?.[0]?.guru?.name ||
        (u.mataPelajaran?.pembuat?.role === 'GURU' ? u.mataPelajaran?.pembuat?.name : 'Guru Pengampu');

      const allSoal = u.mataPelajaran?.soalList || [];
      const totalSoalBank = u.mataPelajaran?._count?.soalList ?? allSoal.length;
      let assignedSoal = allSoal;
      let totalSoal = totalSoalBank;
      if (p?.urutanSoalIds) {
        try {
          const parsed = JSON.parse(p.urutanSoalIds);
          if (Array.isArray(parsed) && parsed.length > 0) {
            const parsedSet = new Set(parsed);
            const matched = allSoal.filter((s) => parsedSet.has(s.id));
            if (matched.length > 0) assignedSoal = matched;
            totalSoal = parsed.length;
          }
        } catch {}
      } else if ((u as any).maxSoal && (u as any).maxSoal > 0) {
        totalSoal = Math.min(totalSoalBank, (u as any).maxSoal);
      }
      const soalEsaiCount =
        assignedSoal.length === totalSoal
          ? assignedSoal.filter((s) => s.tipeSoal === 'ESAI' || s.tipeSoal === 'ISIAN').length
          : Math.min(totalSoal, allSoal.filter((s) => s.tipeSoal === 'ESAI' || s.tipeSoal === 'ISIAN').length);
      const soalPgObjektifCount = Math.max(0, totalSoal - soalEsaiCount);
      const isHanyaPG = totalSoal > 0 && soalEsaiCount === 0;

      const isArchived = u.status === 'NONAKTIF';
      const isStarted = scheduledStart ? now >= scheduledStart : true;
      const isEnded = scheduledEnd ? now > scheduledEnd : false;

      // Status waktu & kesiapan
      const isMulaiHariIni = scheduledStart ? scheduledStart >= startOfToday && scheduledStart <= endOfToday : false;
      const isSedangBerlangsungHariIni = scheduledStart && scheduledEnd
        ? scheduledStart <= endOfToday && scheduledEnd >= startOfToday
        : isMulaiHariIni;

      const isToday = isSedangBerlangsungHariIni && !isArchived;
      const isFuture = scheduledStart ? scheduledStart > now : false;
      const isPast = (scheduledEnd ? now > scheduledEnd : false) || isArchived;
      
      const isReady = isStarted && (!isEnded || (statusPeserta === 'SEDANG_MENGERJAKAN' && realSisaDetik > 0)) && !isArchived && statusPeserta !== 'SELESAI';
      const isWorking = statusPeserta === 'SEDANG_MENGERJAKAN' && realSisaDetik > 0;
      const isFinished = statusPeserta === 'SELESAI';
      const isArsip = isArchived || isPast || (isFinished && isPast);

      const modulNama = u.mataPelajaran?.namaModul || u.mataPelajaran?.modul?.nama || 'Default';

      return {
        pesertaUjianId: p?.id || null,
        ujianId: u.id,
        kodeUjian: u.kodeUjian,
        judul: u.judul,
        deskripsi: u.deskripsi,
        mataPelajaran: u.mataPelajaran?.nama || 'Mata Pelajaran',
        modulNama,
        tingkat: u.mataPelajaran?.tingkat || 10,
        kkm: u.mataPelajaran?.kkm || 75,
        guruPengampu: guruPengampuNama,
        durasiMenit: u.durasiMenit,
        jumlahSoal: totalSoal,
        minJawaban: (u as any).minJawaban ?? null,
        jumlahSoalPG: soalPgObjektifCount,
        jumlahSoalEsai: soalEsaiCount,
        isHanyaPG,
        waktuMulai: u.waktuMulai,
        waktuSelesai: u.waktuSelesai,
        statusUjian: u.status,
        statusPeserta,
        nilaiPG: u.tampilkanHasil && p?.nilaiPG != null ? Number(Number(p.nilaiPG).toFixed(2)) : null,
        nilaiEsai: u.tampilkanHasil && p?.nilaiEsai != null ? Number(Number(p.nilaiEsai).toFixed(2)) : null,
        nilaiTotal: u.tampilkanHasil && p?.nilaiTotal != null ? Number(Number(p.nilaiTotal).toFixed(2)) : null,
        isKoreksiSelesai: p?.isKoreksiSelesai ?? false,
        tampilkanHasil: u.tampilkanHasil,
        sisaDetik: realSisaDetik,
        isReady,
        isWorking,
        isFinished,
        isToday,
        isPast,
        isFuture,
        isArchived,
        isArsip,
      };
    });

    // Pisahkan jadwal tes aktif/mendatang vs arsip/selesai/lampau
    const activeAndUpcomingList = formattedList.filter(
      (item) => !item.isFinished && !item.isArchived && (!item.isPast || item.isWorking)
    );
    const archivedAndCompletedAll = formattedList.filter(
      (item) => item.isFinished || item.isArchived || (item.isPast && !item.isWorking)
    );

    // Modul list unik untuk filter tab di frontend
    const availableModuls = Array.from(
      new Set(formattedList.map((item) => item.modulNama).filter(Boolean))
    );

    // Filter server-side opsional jika parameter q atau modul dikirim
    const applySearchAndModul = (list: typeof formattedList) => {
      let res = list;
      if (searchKeyword) {
        res = res.filter(
          (item) =>
            item.judul.toLowerCase().includes(searchKeyword) ||
            item.kodeUjian.toLowerCase().includes(searchKeyword) ||
            item.mataPelajaran.toLowerCase().includes(searchKeyword) ||
            item.modulNama.toLowerCase().includes(searchKeyword) ||
            item.guruPengampu.toLowerCase().includes(searchKeyword)
        );
      }
      if (modulFilter && modulFilter !== 'SEMUA') {
        res = res.filter(
          (item) => item.modulNama.toLowerCase() === modulFilter.toLowerCase()
        );
      }
      return res;
    };

    const filteredList = applySearchAndModul(activeAndUpcomingList);
    const arsipList = applySearchAndModul(archivedAndCompletedAll);

    const ujianListHariIni = filteredList.filter((item) => item.isToday);
    const ujianListAktifReady = filteredList.filter((item) => item.isReady || item.isWorking);
    const ujianListMendatang = filteredList.filter((item) => item.isFuture);

    // Statistik komprehensif
    const stats = {
      totalSemua: activeAndUpcomingList.length,
      totalSiap: activeAndUpcomingList.filter((item) => item.isReady || item.isWorking).length,
      totalSedangMengerjakan: activeAndUpcomingList.filter((item) => item.isWorking).length,
      totalHariIni: activeAndUpcomingList.filter((item) => item.isToday).length,
      totalMendatang: activeAndUpcomingList.filter((item) => item.isFuture).length,
      totalSelesai: archivedAndCompletedAll.filter((item) => item.isFinished).length,
      totalArsip: archivedAndCompletedAll.length,
    };

    return NextResponse.json({
      success: true,
      data: {
        siswa: {
          id: dbUser.id,
          name: dbUser.name,
          username: dbUser.username,
          nomorPeserta: dbUser.nomorPeserta,
          kelas: dbUser.kelas?.nama,
          ruangUjian: dbUser.ruangUjian,
          sesiUjian: dbUser.sesiUjian,
          foto: dbUser.foto,
        },
        semuaList: filteredList,
        ujianList: ujianListHariIni.length > 0 ? ujianListHariIni : filteredList,
        ujianListAktifReady,
        ujianListMendatang,
        arsipList,
        availableModuls,
        stats,
        serverTime: now.toISOString(),
      },
    });
  } catch (error: any) {
    console.error('Error fetch siswa ujian:', error);
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}
