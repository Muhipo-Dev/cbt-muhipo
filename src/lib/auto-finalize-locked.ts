import { prisma } from '@/lib/prisma';
import { StatusPeserta } from '@/lib/enums';
import { evaluateExamSubmissionItems } from '@/lib/cbt-scoring';
import { getCalibratedServerNow, computeAccurateExamRemainingSeconds } from '@/lib/exam-time';

const CHECK_COOLDOWN_MS = 30_000;

const globalAutoFinalize = globalThis as unknown as {
  __cbtAutoFinalizeLastCheck?: Map<string, number>;
  __cbtAutoFinalizeInFlight?: Map<string, Promise<{ finalizedCount: number }>>;
};

const lastCheckMap =
  globalAutoFinalize.__cbtAutoFinalizeLastCheck ?? new Map<string, number>();
globalAutoFinalize.__cbtAutoFinalizeLastCheck = lastCheckMap;

const inFlightMap =
  globalAutoFinalize.__cbtAutoFinalizeInFlight ??
  new Map<string, Promise<{ finalizedCount: number }>>();
globalAutoFinalize.__cbtAutoFinalizeInFlight = inFlightMap;

/**
 * Secara otomatis menghitung dan menyimpan nilai peserta berstatus `TERKUNCI`
 * setelah jadwal tes (`ujian.waktuSelesai`) berakhir, lalu mengubah statusnya
 * menjadi `SELESAI` secara atomik & idempotent tanpa menghapus jawaban apa pun.
 */
export async function autoFinalizeExpiredLockedParticipants(options?: {
  ujianId?: string | null;
  siswaId?: string | null;
  force?: boolean;
}): Promise<{ finalizedCount: number }> {
  const ujianId = options?.ujianId || undefined;
  const siswaId = options?.siswaId || undefined;
  const force = Boolean(options?.force);

  const cacheKey = ujianId ? `ujian:${ujianId}` : siswaId ? `siswa:${siswaId}` : 'ALL';
  const nowMs = Date.now();

  if (!force) {
    const existingPromise = inFlightMap.get(cacheKey);
    if (existingPromise) {
      return existingPromise;
    }
    const lastChecked = lastCheckMap.get(cacheKey) || 0;
    if (nowMs - lastChecked < CHECK_COOLDOWN_MS) {
      return { finalizedCount: 0 };
    }
  }

  const runPromise = (async () => {
    try {
      const nowServer = await getCalibratedServerNow();

      const lockedPesertaList = await prisma.pesertaUjian.findMany({
        where: {
          status: { in: [StatusPeserta.TERKUNCI, StatusPeserta.SEDANG_MENGERJAKAN] },
          ...(ujianId ? { ujianId } : {}),
          ...(siswaId ? { siswaId } : {}),
          ujian: {
            waktuSelesai: { lt: nowServer },
          },
        },
        include: {
          ujian: {
            include: {
              mataPelajaran: {
                select: {
                  id: true,
                  nilaiMaksimal: true,
                  nilaiMinimal: true,
                },
              },
            },
          },
          jawabanPeserta: true,
        },
        take: 100,
      });

      if (lockedPesertaList.length === 0) {
        lastCheckMap.set(cacheKey, Date.now());
        return { finalizedCount: 0 };
      }

      // Ambil bank soal sekali per mataPelajaranId unik (menghindari duplikasi 100x di memori/DB)
      const uniqueMapelIds = Array.from(
        new Set(lockedPesertaList.map((p) => p.ujian.mataPelajaranId))
      );
      const allSoalRows = await prisma.soal.findMany({
        where: { mataPelajaranId: { in: uniqueMapelIds } },
        include: { opsiJawaban: true },
      });
      const soalByMapel = new Map<string, typeof allSoalRows>();
      for (const s of allSoalRows) {
        const list = soalByMapel.get(s.mataPelajaranId) || [];
        list.push(s);
        soalByMapel.set(s.mataPelajaranId, list);
      }

      let finalizedCount = 0;

      for (const p of lockedPesertaList) {
        // Jangan akhiri peserta SEDANG_MENGERJAKAN yang masih memiliki bonus waktu dari Proktor (ADD_TIME)
        if (p.status === StatusPeserta.SEDANG_MENGERJAKAN) {
          const remaining = computeAccurateExamRemainingSeconds({
            now: nowServer,
            durasiMenit: p.ujian.durasiMenit,
            jadwalSelesai: p.ujian.waktuSelesai,
            pesertaWaktuMulai: p.waktuMulai,
            pesertaSisaDetikTersimpan: p.sisaDetik,
            pesertaUpdatedAt: p.updatedAt,
            pesertaStatus: p.status,
          });
          if (remaining > 0) {
            continue;
          }
        }

        const mapel = p.ujian.mataPelajaran;
        let soalList = soalByMapel.get(p.ujian.mataPelajaranId) || [];

        if (p.urutanSoalIds) {
          try {
            const orderIds = JSON.parse(p.urutanSoalIds);
            if (Array.isArray(orderIds) && orderIds.length > 0) {
              const orderSet = new Set(orderIds);
              const filtered = soalList.filter((s) => orderSet.has(s.id));
              if (filtered.length > 0) {
                soalList = filtered;
              }
            }
          } catch {
            // fallback to full soalList
          }
        }

        const gradeSummary = evaluateExamSubmissionItems({
          soalList,
          jawabanList: p.jawabanPeserta,
          nilaiMaksimal: mapel.nilaiMaksimal,
          nilaiMinimal: mapel.nilaiMinimal,
          preserveManualEssayScores: false,
          modePenilaian: (p.ujian as any).modePenilaian,
        });

        const sortedUpdates = [...gradeSummary.updates].sort((a, b) =>
          a.soalId.localeCompare(b.soalId)
        );

        const finalizedAt = p.waktuSelesai || p.ujian.waktuSelesai || nowServer;

        const txResult = await prisma.$transaction(async (tx) => {
          // Optimistic guard: pastikan status masih TERKUNCI atau SEDANG_MENGERJAKAN
          const updated = await tx.pesertaUjian.updateMany({
            where: {
              id: p.id,
              status: { in: [StatusPeserta.TERKUNCI, StatusPeserta.SEDANG_MENGERJAKAN] },
            },
            data: {
              status: StatusPeserta.SELESAI,
              waktuSelesai: finalizedAt,
              sisaDetik: 0,
              nilaiPG: gradeSummary.nilaiPG,
              nilaiEsai: gradeSummary.nilaiEsai,
              nilaiTotal: gradeSummary.nilaiTotal,
              isKoreksiSelesai: gradeSummary.isKoreksiSelesai,
            },
          });

          if (updated.count === 0) {
            return false;
          }

          for (const item of sortedUpdates) {
            await tx.jawabanPeserta.upsert({
              where: {
                pesertaUjianId_soalId: {
                  pesertaUjianId: p.id,
                  soalId: item.soalId,
                },
              },
              update: {
                isBenar: item.isBenar,
                skor: item.skor,
                ...(item.catatanKoreksi !== undefined
                  ? { catatanKoreksi: item.catatanKoreksi }
                  : {}),
              },
              create: {
                pesertaUjianId: p.id,
                soalId: item.soalId,
                jawabanDipilih: item.jawabanDipilih || '',
                raguRagu: false,
                isBenar: item.isBenar,
                skor: item.skor,
                catatanKoreksi: item.catatanKoreksi ?? null,
              },
            });
          }

          await tx.logAktivitasUjian.create({
            data: {
              userId: p.siswaId,
              pesertaUjianId: p.id,
              aktivitas: p.status === StatusPeserta.TERKUNCI ? 'AUTO_FINALIZE_TERKUNCI' : 'AUTO_FINALIZE_EXPIRED',
              detail: `Jadwal tes telah berakhir. Nilai peserta (${p.status}) otomatis dihitung dan status diubah menjadi SELESAI (PG: ${gradeSummary.nilaiPG}, Isian/Esai: ${gradeSummary.nilaiEsai}, Total: ${gradeSummary.nilaiTotal}).`,
            },
          });

          return true;
        });

        if (txResult) {
          finalizedCount++;
        }
      }

      // Hanya set cooldown jika seluruh batch (< 100) sudah selesai diproses
      if (lockedPesertaList.length < 100) {
        lastCheckMap.set(cacheKey, Date.now());
      }

      return { finalizedCount };
    } catch (error) {
      console.error('autoFinalizeExpiredLockedParticipants error:', error);
      return { finalizedCount: 0 };
    } finally {
      inFlightMap.delete(cacheKey);
    }
  })();

  if (!force) {
    inFlightMap.set(cacheKey, runPromise);
  }

  return runPromise;
}

