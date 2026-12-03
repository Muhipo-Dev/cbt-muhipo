import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { evaluateExamSubmissionItems } from '@/lib/cbt-scoring';
import { getCalibratedServerNow } from '@/lib/exam-time';

const VIOLATION_ACTIVITIES = [
  'TAB_SWITCH_ALERT',
  'APP_SWITCH_ALERT',
  'WINDOW_BLUR',
  'FULLSCREEN_EXIT',
  'SCREEN_SHARE_STOPPED',
  'KEYBOARD_SHORTCUT_VIOLATION',
  'SECURITY_ALERT',
] as const;

export async function POST(request: NextRequest) {
  try {
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
    }

    const body = await request.json();
    const { pesertaUjianId } = body;
    const rawAktivitas = typeof body.aktivitas === 'string' ? body.aktivitas.trim() : '';
    const aktivitas = (VIOLATION_ACTIVITIES as readonly string[]).includes(rawAktivitas)
      ? rawAktivitas
      : 'SECURITY_ALERT';
    const detail =
      typeof body.detail === 'string' && body.detail.trim().length > 0
        ? body.detail.trim().slice(0, 500)
        : 'Aktivitas mencurigakan / pergantian tab / keluar fullscreen';

    let pesertaMeta: {
      siswaId: string;
      status: string;
      ujian: { lockBrowser: boolean };
    } | null = null;

    if (pesertaUjianId) {
      pesertaMeta = await prisma.pesertaUjian.findUnique({
        where: { id: pesertaUjianId },
        select: {
          siswaId: true,
          status: true,
          ujian: { select: { lockBrowser: true } },
        },
      });

      // Keamanan IDOR: Jika role SISWA, wajib pastikan pesertaUjianId benar-benar milik siswa yang sedang login!
      if (user.role === 'SISWA' && (!pesertaMeta || pesertaMeta.siswaId !== user.userId)) {
        return NextResponse.json({ success: false, message: 'Forbidden' }, { status: 403 });
      }

      // Abaikan log pelanggaran jika ujian sudah SELESAI (mis. request keepalive tertunda saat submit/tutup tab)
      if (pesertaMeta?.status === 'SELESAI') {
        return NextResponse.json({
          success: true,
          data: { totalPelanggaran: 0, isLocked: false, ignored: true },
        });
      }

      // Jika peserta sudah TERKUNCI, jangan tambah log duplikat atau hitung ulang nilai
      if (pesertaMeta?.status === 'TERKUNCI') {
        const existingCount = await prisma.logAktivitasUjian.count({
          where: { pesertaUjianId, aktivitas: { in: [...VIOLATION_ACTIVITIES] } },
        });
        return NextResponse.json({
          success: true,
          data: { totalPelanggaran: existingCount, isLocked: true },
        });
      }
    }

    const logEntry = await prisma.logAktivitasUjian.create({
      data: {
        userId: user.userId,
        pesertaUjianId: pesertaUjianId || null,
        aktivitas,
        detail,
      } as any,
    });

    // Jika pesertaUjianId tersedia, hitung akumulasi pelanggaran
    let totalPelanggaran = 0;
    let isLocked = false;
    let nilaiTotalSaved: number | null = null;

    if (pesertaUjianId) {
      totalPelanggaran = await prisma.logAktivitasUjian.count({
        where: {
          pesertaUjianId,
          aktivitas: {
            in: [...VIOLATION_ACTIVITIES],
          },
        },
      });

      // Kunci ujian otomatis hanya jika lockBrowser aktif dan akumulasi pelanggaran mencapai 5 kali atau lebih
      const shouldEnforceLock = pesertaMeta?.ujian?.lockBrowser !== false;
      if (shouldEnforceLock && totalPelanggaran >= 5) {
        const peserta = await prisma.pesertaUjian.findUnique({
          where: { id: pesertaUjianId },
          include: {
            ujian: {
              include: {
                mataPelajaran: true,
              },
            },
            jawabanPeserta: true,
          },
        });

        let nilaiPG = 0;
        let nilaiEsai = 0;
        let nilaiTotal = 0;
        let isKoreksiSelesai = false;

        if (peserta && peserta.status !== 'SELESAI' && peserta.status !== 'TERKUNCI') {
          let soalIds: string[] = [];
          try {
            if (peserta.urutanSoalIds) {
              soalIds = JSON.parse(peserta.urutanSoalIds);
            }
          } catch {
            soalIds = [];
          }

          const soalList = await prisma.soal.findMany({
            where: soalIds.length > 0 ? { id: { in: soalIds } } : { mataPelajaranId: peserta.ujian.mataPelajaranId },
            include: { opsiJawaban: true },
          });

          const gradeSummary = evaluateExamSubmissionItems({
            soalList,
            jawabanList: peserta.jawabanPeserta,
            nilaiMaksimal: peserta.ujian.mataPelajaran.nilaiMaksimal,
            nilaiMinimal: peserta.ujian.mataPelajaran.nilaiMinimal,
            modePenilaian: (peserta.ujian as any).modePenilaian,
          });

          nilaiPG = gradeSummary.nilaiPG;
          nilaiEsai = gradeSummary.nilaiEsai;
          nilaiTotal = gradeSummary.nilaiTotal;
          nilaiTotalSaved = peserta.ujian.tampilkanHasil ? nilaiTotal : null;
          isKoreksiSelesai = gradeSummary.isKoreksiSelesai;

          const lockOps: any[] = gradeSummary.updates
            .filter((item) => Boolean(item.jawabanId))
            .map((item) =>
              prisma.jawabanPeserta.update({
                where: { id: item.jawabanId! },
                data: {
                  isBenar: item.isBenar,
                  skor: item.skor,
                  ...(item.catatanKoreksi !== undefined ? { catatanKoreksi: item.catatanKoreksi } : {}),
                },
              })
            );

          const nowServer = await getCalibratedServerNow();
          lockOps.push(
            prisma.pesertaUjian.update({
              where: { id: pesertaUjianId },
              data: {
                status: 'TERKUNCI',
                waktuSelesai: nowServer,
                nilaiPG,
                nilaiEsai,
                nilaiTotal,
                isKoreksiSelesai,
              },
            })
          );

          await prisma.$transaction(lockOps);
        }
        isLocked = true;
      }
    }

    return NextResponse.json({
      success: true,
      data: {
        logId: logEntry.id,
        totalPelanggaran,
        isLocked,
        nilaiTotal: nilaiTotalSaved,
      },
    });
  } catch (error) {
    return NextResponse.json({ success: false }, { status: 500 });
  }
}
