import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import {
  resolveAuditPreContext,
  recordAdminAuditLog,
  MAX_ADMIN_AUDIT_LOGS,
  ADMIN_AUDIT_ROLES,
} from '@/lib/admin-audit';
import bcrypt from 'bcryptjs';

export const dynamic = 'force-dynamic';

function generateRandomToken(length = 6): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let token = '';
  for (let i = 0; i < length; i++) {
    token += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return token;
}

/**
 * Parser waktu jadwal tes tahan perbedaan timezone server (UTC vs WIB / Asia/Jakarta):
 * - Jika string sudah memiliki offset/Z (ISO-8601 dari browser), parse langsung.
 * - Jika string polos dari datetime-local / AI Agent tanpa offset (misal "2026-11-29T08:00"),
 *   asumsikan zona waktu sekolah WIB (+07:00) agar tidak meleset 7 jam di server UTC!
 */
function parseExamScheduleDate(raw: unknown): Date | null {
  if (!raw) return null;
  if (raw instanceof Date) return isNaN(raw.getTime()) ? null : raw;
  const s = String(raw).trim();
  if (!s) return null;
  const hasExplicitTz = /(?:Z|[+\-]\d{2}:?\d{2})$/i.test(s);
  const normalized = !hasExplicitTz && /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?$/.test(s)
    ? `${s.replace(' ', 'T')}+07:00`
    : s;
  const dt = new Date(normalized);
  return isNaN(dt.getTime()) ? null : dt;
}

/**
 * Validasi konsistensi kuota soal (minSoal, maxSoal) dan minimal wajib dijawab (minJawaban).
 * Mencegah bug AI/user memasukkan minJawaban lebih tinggi dari kuota soal yang ditampilkan.
 */
async function validateExamQuestionQuotas(
  mapelId: string,
  minSoalVal: number | null,
  maxSoalVal: number | null,
  minJawabanVal: number | null
): Promise<string | null> {
  if (
    (minSoalVal !== null && (!Number.isFinite(minSoalVal) || minSoalVal < 1)) ||
    (maxSoalVal !== null && (!Number.isFinite(maxSoalVal) || maxSoalVal < 1)) ||
    (minJawabanVal !== null && (!Number.isFinite(minJawabanVal) || minJawabanVal < 1))
  ) {
    return 'Kuota soal (min/max) dan minimal wajib dijawab harus bernilai minimal 1.';
  }
  if (minSoalVal !== null && maxSoalVal !== null && minSoalVal > maxSoalVal) {
    return `Minimal soal ditampilkan (${minSoalVal}) tidak boleh lebih besar daripada maksimal soal ditampilkan (${maxSoalVal}).`;
  }
  if (minJawabanVal !== null && maxSoalVal !== null && minJawabanVal > maxSoalVal) {
    return `Minimal wajib dijawab (${minJawabanVal}) tidak boleh lebih tinggi daripada maksimal soal ditampilkan (${maxSoalVal}).`;
  }
  if (minJawabanVal !== null && minSoalVal !== null && minJawabanVal > minSoalVal) {
    return `Minimal wajib dijawab (${minJawabanVal}) tidak boleh lebih tinggi daripada minimal soal ditampilkan (${minSoalVal}), karena siswa dapat menerima hanya ${minSoalVal} butir soal.`;
  }
  if (minJawabanVal !== null && mapelId) {
    const totalSoalInTopic = await prisma.soal.count({ where: { mataPelajaranId: mapelId } });
    if (totalSoalInTopic > 0 && minJawabanVal > totalSoalInTopic) {
      return `Minimal wajib dijawab (${minJawabanVal}) tidak boleh melebihi jumlah soal yang tersedia di topik ini (${totalSoalInTopic} soal).`;
    }
  }
  return null;
}

/**
 * Invalidate seluruh cache in-memory terkait jadwal ujian secara instan
 * saat Admin/Guru membuat, mengubah, mengarsipkan, atau menghapus jadwal tes.
 */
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

export async function GET(request: NextRequest) {
  try {
    const user = await getSessionUser();
    if (!user || !['SUPERADMIN', 'ADMIN', 'GURU', 'PROKTOR'].includes(user.role)) {
      return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const tab = searchParams.get('tab') || 'dashboard';

    if (tab === 'dashboard') {
      const now = new Date();
      const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
      const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

      const [
        countSiswa,
        countGuru,
        countKelas,
        countTopik,
        countSoalTotal,
        countUjianTotal,
        countUjianHariIni,
        countPesertaMengerjakan,
        countPesertaSelesai,
      ] = await Promise.all([
        prisma.user.count({ where: { role: 'SISWA' } }),
        prisma.user.count({
          where: {
            OR: [
              { role: 'GURU' },
              { mataPelajaran: { some: {} } },
            ],
          },
        }),
        prisma.kelas.count(),
        prisma.mataPelajaran.count({ where: { status: { not: 'TERHAPUS' } } }),
        prisma.soal.count({ where: { mataPelajaran: { status: { not: 'TERHAPUS' } } } }),
        prisma.ujian.count(),
        prisma.ujian.count({
          where: {
            waktuMulai: { lte: endOfToday },
            waktuSelesai: { gte: startOfToday },
          },
        }),
        prisma.pesertaUjian.count({
          where: {
            status: 'SEDANG_MENGERJAKAN',
            ujian: {
              waktuMulai: { lte: endOfToday },
              waktuSelesai: { gte: startOfToday },
            },
          },
        }),
        prisma.pesertaUjian.count({
          where: {
            status: 'SELESAI',
            OR: [
              { waktuSelesai: { gte: startOfToday, lte: endOfToday } },
              {
                ujian: {
                  waktuMulai: { lte: endOfToday },
                  waktuSelesai: { gte: startOfToday },
                },
              },
            ],
          },
        }),
      ]);

      const rawRecentUjian = await prisma.ujian.findMany({
        take: 10,
        orderBy: [{ waktuMulai: 'desc' }, { createdAt: 'desc' }],
        include: {
          mataPelajaran: {
            include: {
              _count: { select: { soalList: true } },
            },
          },
          _count: { select: { pesertaUjian: true } },
        },
      });

      const recentUjian = rawRecentUjian.map((u) => {
        const wMulai = u.waktuMulai ? new Date(u.waktuMulai) : null;
        const wSelesai = u.waktuSelesai ? new Date(u.waktuSelesai) : null;
        const isArchived = u.status === 'NONAKTIF';
        const isMulaiHariIni = wMulai ? wMulai >= startOfToday && wMulai <= endOfToday : false;
        const isToday = isMulaiHariIni && !isArchived;
        const isPast = (wMulai ? wMulai < startOfToday : false) || (wSelesai ? wSelesai < startOfToday : false) || isArchived;
        return {
          ...u,
          isToday,
          isPast,
          isArchived,
        };
      });

      const recentLogs = await prisma.logAktivitasUjian.findMany({
        where: {
          user: {
            role: { in: ['SUPERADMIN', 'ADMIN', 'GURU', 'PROKTOR'] },
          },
        },
        take: 15,
        orderBy: { createdAt: 'desc' },
        include: {
          user: {
            select: {
              id: true,
              name: true,
              username: true,
              role: true,
            },
          },
        },
      });

      // Ensure default modul exists
      const defaultModulCount = await prisma.modul.count();
      if (defaultModulCount === 0) {
        await prisma.modul.createMany({
          data: [
            { nama: 'Default', deskripsi: 'Modul Utama / Standar CBT' },
            { nama: 'Ujian Sekolah', deskripsi: 'Asesmen & Ujian Sekolah' },
            { nama: 'Asesmen Sekolah', deskripsi: 'Evaluasi & Asesmen Sekolah' },
          ],
        });
      }

      // Query Master Data CBT secara paralel
      const [
        modulList,
        mapelList,
        kelasList,
        siswaList,
        ujianList,
      ] = await Promise.all([
        prisma.modul.findMany({
          include: {
            _count: { select: { topikList: true } },
          },
          orderBy: { nama: 'asc' },
        }),
        prisma.mataPelajaran.findMany({
          include: {
            modul: true,
            gurus: { include: { guru: { select: { id: true, name: true, role: true } } } },
            pembuat: { select: { id: true, name: true, role: true } },
            _count: { select: { soalList: true, gurus: true } },
          },
          orderBy: { nama: 'asc' },
        }),
        prisma.kelas.findMany({
          include: {
            _count: { select: { users: true, ujianList: true } },
          },
          orderBy: { nama: 'asc' },
        }),
        prisma.user.findMany({
          where: { role: 'SISWA' },
          include: { kelas: true },
          orderBy: [{ kelas: { nama: 'asc' } }, { name: 'asc' }],
        }),
        prisma.ujian.findMany({
          include: {
            mataPelajaran: {
              include: {
                _count: { select: { soalList: true } },
              },
            },
            ujianKelas: { include: { kelas: true } },
            _count: { select: { pesertaUjian: true } },
          },
          orderBy: { createdAt: 'desc' },
        }),
      ]);

      const sanitizedSiswaList = siswaList.map((s: any) => ({
        ...s,
        plainPassword: s.plainPassword || (!s.password?.startsWith('$2') ? s.password : '123456'),
        password: s.plainPassword || (!s.password?.startsWith('$2') ? s.password : '123456'),
      }));

      return NextResponse.json({
        success: true,
        data: {
          dashboard: {
            counts: {
              countSiswa,
              countGuru,
              countKelas,
              countTopik,
              countSoalTotal,
              countBankSoal: countTopik, // Alias kompatibilitas
              countUjian: countUjianHariIni > 0 ? countUjianHariIni : countUjianTotal,
              countUjianTotal,
              countUjianHariIni,
              countPesertaMengerjakan,
              countPesertaSelesai,
            },
            stats: {
              totalSiswa: countSiswa,
              totalKelas: countKelas,
              totalMapel: countTopik,
              totalBankSoal: countTopik,
              totalSoal: countSoalTotal,
              totalUjianAktif: countUjianHariIni > 0 ? countUjianHariIni : countUjianTotal,
            },
            recentUjian,
            recentLogs,
            serverDate: now.toISOString(),
          },
          modulList,
          modul: modulList,
          bankSoal: mapelList, // Alias agar komponen lama yang membaca bankSoal tetap jalan
          mapel: mapelList,
          kelas: kelasList,
          siswa: { siswaList: sanitizedSiswaList, kelasList },
          jadwal: { ujianList, mapelList, bankSoalList: mapelList, kelasList },
        },
      });
    }

    if (tab === 'siswa' || tab === 'peserta') {
      const siswaList = await prisma.user.findMany({
        where: { role: 'SISWA' },
        include: { kelas: true },
        orderBy: [{ kelas: { nama: 'asc' } }, { name: 'asc' }],
      });
      const sanitizedSiswaList = siswaList.map((s: any) => ({
        ...s,
        plainPassword: s.plainPassword || (!s.password?.startsWith('$2') ? s.password : '123456'),
        password: s.plainPassword || (!s.password?.startsWith('$2') ? s.password : '123456'),
      }));
      const kelasList = await prisma.kelas.findMany({
        orderBy: { nama: 'asc' },
        include: { _count: { select: { users: true } } },
      });
      return NextResponse.json({ success: true, data: { siswaList: sanitizedSiswaList, kelasList } });
    }

    if (tab === 'guru') {
      const guruList = await prisma.user.findMany({
        where: {
          OR: [
            { role: 'GURU' },
            { mataPelajaran: { some: {} } },
          ],
        },
        select: {
          id: true,
          username: true,
          name: true,
          role: true,
          nip: true,
          jenisKelamin: true,
          foto: true,
          createdAt: true,
          updatedAt: true,
          mataPelajaran: { include: { mataPelajaran: true } },
          guruKelas: { include: { kelas: true } },
        },
        orderBy: { name: 'asc' },
      });
      const mapelList = await prisma.mataPelajaran.findMany({ orderBy: { nama: 'asc' } });
      const kelasList = await prisma.kelas.findMany({ orderBy: { nama: 'asc' } });
      return NextResponse.json({ success: true, data: { guruList, mapelList, kelasList } });
    }

    if (tab === 'kelas' || tab === 'group') {
      const kelasList = await prisma.kelas.findMany({
        include: {
          _count: { select: { users: true, ujianList: true } },
        },
        orderBy: { nama: 'asc' },
      });
      return NextResponse.json({ success: true, data: kelasList });
    }

    if (tab === 'modul') {
      const modulList = await prisma.modul.findMany({
        include: {
          _count: { select: { topikList: true } },
        },
        orderBy: { nama: 'asc' },
      });
      return NextResponse.json({ success: true, data: modulList });
    }

    if (tab === 'mapel' || tab === 'topik') {
      const mapelList = await prisma.mataPelajaran.findMany({
        include: {
          modul: true,
          gurus: { include: { guru: { select: { id: true, name: true, role: true } } } },
          pembuat: { select: { id: true, name: true, role: true } },
          _count: { select: { soalList: true, gurus: true } },
        },
        orderBy: { nama: 'asc' },
      });
      return NextResponse.json({ success: true, data: mapelList });
    }

    if (tab === 'jadwal' || tab === 'tes') {
      const jadwalList = await prisma.ujian.findMany({
        include: {
          mataPelajaran: {
            include: {
              _count: { select: { soalList: true } },
            },
          },
          ujianKelas: { include: { kelas: true } },
          _count: { select: { pesertaUjian: true } },
        },
        orderBy: { createdAt: 'desc' },
      });
      const mapelList = await prisma.mataPelajaran.findMany({
        include: {
          _count: { select: { soalList: true } },
        },
        orderBy: { nama: 'asc' },
      });
      const kelasList = await prisma.kelas.findMany({ orderBy: { nama: 'asc' } });
      return NextResponse.json({ success: true, data: { jadwalList, mapelList, bankSoalList: mapelList, kelasList } });
    }

    if (tab === 'users') {
      const usersList = await prisma.user.findMany({
        where: {
          role: { in: ['SUPERADMIN', 'ADMIN', 'GURU', 'PROKTOR'] },
        },
        select: {
          id: true,
          username: true,
          name: true,
          role: true,
          nip: true,
          ruangUjian: true,
          sesiUjian: true,
          jenisKelamin: true,
          kelasId: true,
          kelas: { select: { id: true, nama: true } },
          createdAt: true,
        },
        orderBy: [{ role: 'asc' }, { name: 'asc' }],
      });
      return NextResponse.json({ success: true, data: usersList });
    }

    if (tab === 'logs' || tab === 'audit' || tab === 'log_aktivitas') {
      const limitParam = Number(searchParams.get('limit')) || 250;
      const takeCount = Math.min(MAX_ADMIN_AUDIT_LOGS, Math.max(20, limitParam));
      const adminWhere = {
        user: {
          role: { in: [...ADMIN_AUDIT_ROLES] },
        },
        NOT: {
          aktivitas: {
            in: [
              'ADMIN_AUDIT:TRACK_ADMIN_NAV',
              'TRACK_ADMIN_NAV',
              'ADMIN_AUDIT:LOGOUT',
              'LOGOUT',
            ],
          },
        },
      };
      const [auditLogs, totalCount] = await Promise.all([
        prisma.logAktivitasUjian.findMany({
          where: adminWhere,
          take: takeCount,
          orderBy: { createdAt: 'desc' },
          include: {
            user: {
              select: {
                id: true,
                name: true,
                username: true,
                role: true,
              },
            },
          },
        }),
        prisma.logAktivitasUjian.count({ where: adminWhere }),
      ]);
      return NextResponse.json(
        {
          success: true,
          data: auditLogs,
          totalCount,
          maxLimit: MAX_ADMIN_AUDIT_LOGS,
        },
        {
          headers: {
            'Cache-Control': 'no-store, no-cache, must-revalidate',
          },
        }
      );
    }

    return NextResponse.json({ success: false, message: 'Tab invalid' }, { status: 400 });
  } catch (error: any) {
    console.error('Admin API error:', error);
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await getSessionUser();
    if (!user || !['SUPERADMIN', 'ADMIN', 'GURU', 'PROKTOR'].includes(user.role)) {
      return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
    }

    const body = await request.json();
    const { action } = body;

    if (action === 'CLEAR_OLD_AUDIT_LOGS') {
      if (user.role !== 'SUPERADMIN') {
        return NextResponse.json(
          { success: false, message: 'Hanya Super Admin yang berhak membersihkan log audit sistem.' },
          { status: 403 }
        );
      }
      const days = Number(body.days) || 30;
      const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
      const deleted = await prisma.logAktivitasUjian.deleteMany({
        where: {
          pesertaUjianId: null,
          createdAt: { lt: cutoff },
        },
      });
      return NextResponse.json({
        success: true,
        message: `Berhasil membersihkan ${deleted.count} catatan log sistem yang berusia lebih dari ${days} hari.`,
      });
    }

    if (action === 'TRACK_ADMIN_NAV') {
      // Navigasi buka menu tidak lagi dicatat ke Log Aktivitas Admin (hanya Tambah, Ubah, Hapus, Login)
      return NextResponse.json({ success: true });
    }

    const preContext = await resolveAuditPreContext(action, body);
    const response = await handleAdminPostAction(user, body);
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
    console.error('Admin POST API error:', error);
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}

async function handleAdminPostAction(user: any, body: any): Promise<NextResponse> {
  try {
    const { action } = body;

    const ADMIN_ONLY_ACTIONS = new Set([
      'CREATE_USER',
      'UPDATE_USER',
      'DELETE_USER',
      'CREATE_GURU',
      'CREATE_SISWA',
      'IMPORT_PESERTA_EXCEL',
      'DELETE_ALL_SISWA',
      'BULK_DELETE_SISWA',
      'DELETE_SISWA',
      'CREATE_KELAS',
      'UPDATE_KELAS',
      'DELETE_KELAS',
      'CREATE_MODUL',
      'UPDATE_MODUL',
      'DELETE_MODUL',
      'PERMANENT_DELETE_MAPEL',
      'PERMANENT_DELETE_TOPIK',
      'BULK_PERMANENT_DELETE_MAPEL',
      'BULK_PERMANENT_DELETE_TOPIK',
      'EMPTY_TRASH_MAPEL',
      'EMPTY_TRASH_TOPIK',
      'DELETE_UJIAN',
    ]);
    if (ADMIN_ONLY_ACTIONS.has(action) && !['SUPERADMIN', 'ADMIN'].includes(user.role)) {
      return NextResponse.json(
        { success: false, message: 'Forbidden: Aksi ini hanya dapat dilakukan oleh Administrator / Super Admin.' },
        { status: 403 }
      );
    }

    // --- 1. CRUD PESERTA & IMPORT EXCEL ---
    if (action === 'CREATE_SISWA') {
      const {
        username,
        password,
        name,
        nomorPeserta,
        kelasId,
        ruangUjian,
        sesiUjian,
        jenisKelamin,
      } = body;
      const cleanUsername = (username || nomorPeserta || '').trim();
      if (!cleanUsername) {
        return NextResponse.json({ success: false, message: 'Username / Nomor Peserta wajib diisi.' }, { status: 400 });
      }
      const existingSiswa = await prisma.user.findUnique({ where: { username: cleanUsername } });
      if (existingSiswa) {
        return NextResponse.json({ success: false, message: `Username "${cleanUsername}" sudah terdaftar.` }, { status: 400 });
      }
      const rawPassword = (password || cleanUsername || '123456').trim();
      const hashedPassword = await bcrypt.hash(rawPassword, 10);

      const newSiswa = await prisma.user.create({
        data: {
          username: cleanUsername,
          password: hashedPassword,
          plainPassword: rawPassword,
          name: name?.trim() || 'Peserta Ujian',
          role: 'SISWA',
          nomorPeserta: nomorPeserta?.trim() || cleanUsername,
          kelasId: kelasId || null,
          ruangUjian: ruangUjian?.trim() || null,
          sesiUjian: Number(sesiUjian) || 1,
          jenisKelamin: jenisKelamin === 'P' ? 'P' : 'L',
        },
      });
      return NextResponse.json({ success: true, message: 'Peserta berhasil ditambahkan', data: newSiswa });
    }

    if (action === 'UPDATE_SISWA') {
      const {
        id,
        username,
        password,
        name,
        nomorPeserta,
        kelasId,
        ruangUjian,
        sesiUjian,
        jenisKelamin,
      } = body;

      if (!id || typeof id !== 'string') {
        return NextResponse.json({ success: false, message: 'ID peserta wajib disertakan.' }, { status: 400 });
      }

      const targetSiswa = await prisma.user.findUnique({
        where: { id },
        select: { id: true, role: true },
      });
      if (!targetSiswa) {
        return NextResponse.json({ success: false, message: 'Data peserta tidak ditemukan.' }, { status: 404 });
      }
      if (targetSiswa.role !== 'SISWA') {
        return NextResponse.json(
          { success: false, message: 'Forbidden: Aksi UPDATE_SISWA hanya boleh mengubah akun SISWA.' },
          { status: 403 }
        );
      }

      const updateData: any = {
        name: name?.trim(),
        username: username?.trim(),
        nomorPeserta: nomorPeserta !== undefined ? (nomorPeserta?.trim() || null) : undefined,
        kelasId: kelasId !== undefined ? (kelasId || null) : undefined,
        ruangUjian: ruangUjian !== undefined ? (ruangUjian?.trim() || null) : undefined,
        sesiUjian: sesiUjian !== undefined ? (Number(sesiUjian) || 1) : undefined,
        jenisKelamin: jenisKelamin !== undefined ? (jenisKelamin === 'P' ? 'P' : 'L') : undefined,
      };

      if (password && password.trim() !== '') {
        updateData.password = await bcrypt.hash(password.trim(), 10);
        updateData.plainPassword = password.trim();
      }

      const updated = await prisma.user.update({
        where: { id },
        data: updateData,
        select: {
          id: true,
          username: true,
          name: true,
          role: true,
          nomorPeserta: true,
          kelasId: true,
          ruangUjian: true,
          sesiUjian: true,
          jenisKelamin: true,
          updatedAt: true,
        },
      });

      return NextResponse.json({ success: true, message: 'Data peserta berhasil diperbarui', data: updated });
    }

    if (action === 'DELETE_SISWA') {
      const { id } = body;
      if (!id || typeof id !== 'string') {
        return NextResponse.json({ success: false, message: 'ID peserta wajib disertakan.' }, { status: 400 });
      }
      await prisma.user.delete({ where: { id } });
      return NextResponse.json({ success: true, message: 'Peserta berhasil dihapus' });
    }

    if (action === 'BULK_DELETE_SISWA') {
      const { ids } = body;
      if (!Array.isArray(ids) || ids.length === 0) {
        return NextResponse.json({ success: false, message: 'Daftar ID siswa tidak boleh kosong.' }, { status: 400 });
      }
      const res = await prisma.user.deleteMany({
        where: {
          id: { in: ids },
          role: 'SISWA',
        },
      });
      return NextResponse.json({
        success: true,
        message: `${res.count} data peserta (siswa) berhasil dihapus serentak.`,
      });
    }

    if (action === 'DELETE_ALL_SISWA') {
      const res = await prisma.user.deleteMany({
        where: {
          role: 'SISWA',
        },
      });
      return NextResponse.json({
        success: true,
        message: `Seluruh data peserta (${res.count} siswa) berhasil dikosongkan.`,
      });
    }

    if (action === 'IMPORT_PESERTA_EXCEL') {
      const { rows, mergeMode = 'REPLACE_MERGE' } = body;
      // mergeMode:
      // 'REPLACE_MERGE' (default) -> smart merge: update pengguna duplikat hanya pada kolom yang diisi (tidak menimpa ruang/sesi/gender/password dengan default kosong)
      // 'UPDATE_PASSWORD_ONLY' -> khusus ganti password peserta yang sudah terdaftar tanpa mengubah profil/kelas/group/relasi ujian
      // 'SKIP_DUPLICATE' -> lewati pengguna jika sudah ada, hanya tambahkan yang baru
      if (!Array.isArray(rows) || rows.length === 0) {
        return NextResponse.json({ success: false, message: 'Data baris Excel kosong.' }, { status: 400 });
      }

      let insertedCount = 0;
      let updatedCount = 0;
      let skippedCount = 0;
      let protectedCount = 0;

      const kelasCache = new Map<string, string>();
      const existingKelas = await prisma.kelas.findMany();
      existingKelas.forEach((k) => kelasCache.set(k.nama.toUpperCase().trim(), k.id));

      // Batch-load semua user untuk lookup O(1) case-insensitive & proteksi akun non-SISWA (ADMIN/GURU/PROKTOR)
      const allUsers = await prisma.user.findMany({
        select: {
          id: true,
          username: true,
          role: true,
          name: true,
          plainPassword: true,
          nomorPeserta: true,
          group: true,
          kelasId: true,
          ruangUjian: true,
          sesiUjian: true,
          jenisKelamin: true,
        },
      });
      const existingUserMap = new Map<string, (typeof allUsers)[number]>();
      for (const u of allUsers) {
        if (u.username) {
          existingUserMap.set(u.username.trim().toLowerCase(), u);
        }
      }

      // Helper pembersih & normalisasi karakter simbol (petik tunggal/ganda, whitespace unicode, zero-width)
      const sanitizeImportText = (val: any, opts?: { isUsername?: boolean; isPassword?: boolean; fallback?: string }): string => {
        if (val === undefined || val === null) return opts?.fallback || '';
        let str = String(val);
        // Hapus karakter kontrol unicode & normalisasi spasi
        str = str.replace(/[\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]/g, ' ');
        str = str.replace(/[\u200B-\u200D]/g, '');

        if (opts?.isPassword) {
          // Untuk password, hanya trim spasi terluar tanpa mengubah karakter simbol/petik di dalam password
          const trimmedPwd = str.trim();
          return trimmedPwd || (opts?.fallback || '');
        }

        str = str.trim();

        if (opts?.isUsername) {
          // Buang petik tunggal/ganda pembungkus terluar (artefak sel Excel teks seperti '12345),
          // tetapi jika username memiliki karakter simbol di dalamnya, tetap dipertahankan.
          str = str.replace(/^['"`]+|['"`]+$/g, '').trim();
          return str || (opts?.fallback || '');
        }

        // Normalisasi curly quote agar konsisten di database dan pencarian tanpa merusak nama (Ma'ruf, Syafi'i, O'Connor)
        str = str.replace(/[\u2018\u2019\u201B\u0060]/g, "'");
        str = str.replace(/[\u201C\u201D]/g, '"');
        str = str.replace(/ {2,}/g, ' ').trim();

        return str || (opts?.fallback || '');
      };

      // Jika di dalam rows file Excel ada multiple duplikat dengan username yang sama,
      // kita urutkan dan ambil data yang paling akhir (data terbaru dalam urutan file)
      const dedupedRowsMap = new Map<string, any>();
      for (const row of rows) {
        const u = sanitizeImportText(row.username || row.Username || row.id || row.ID || '', { isUsername: true });
        if (u) {
          dedupedRowsMap.set(u.toLowerCase(), row);
        }
      }
      const processedRows = Array.from(dedupedRowsMap.values());

      for (const row of processedRows) {
        const username = sanitizeImportText(row.username || row.Username || row.id || row.ID || '', { isUsername: true });
        if (!username) continue;

        const existingUser = existingUserMap.get(username.toLowerCase());

        // Proteksi SAST: Jangan pernah menimpa akun ADMIN / GURU / PROKTOR melalui import peserta
        if (existingUser && existingUser.role !== 'SISWA') {
          protectedCount++;
          continue;
        }

        const rawPasswordProvided = sanitizeImportText(row.password ?? row.Password, { isPassword: true });
        const rawNameProvided = sanitizeImportText(
          row.name ?? row.Nama ?? row['Nama Lengkap'] ?? row['Nama Peserta'] ?? row['Nama Siswa']
        );
        const rawNomorPesertaProvided = sanitizeImportText(
          row.nomorPeserta ?? row['No Peserta'] ?? row['Nomor Peserta'],
          { isUsername: true }
        );
        const rawKelas = sanitizeImportText(row.kelas ?? row.Kelas ?? '');
        const rawGroup = sanitizeImportText(row.group ?? row.Group ?? row.grup ?? row.Grup ?? '');
        const rawRuangProvided = row.ruang ?? row['Ruang Ujian'] ?? row.Ruang;
        const rawSesiProvided = row.sesi ?? row['Sesi Ujian'] ?? row.Sesi;
        const rawGenderProvided = row.gender ?? row['Jenis Kelamin'] ?? row.jk;

        // MODE 1: SKIP_DUPLICATE
        if (existingUser && mergeMode === 'SKIP_DUPLICATE') {
          skippedCount++;
          continue;
        }

        // MODE 2: UPDATE_PASSWORD_ONLY (Khusus ganti password peserta lama tanpa ubah profil/kelas/group/relasi)
        if (mergeMode === 'UPDATE_PASSWORD_ONLY') {
          if (!existingUser || !rawPasswordProvided) {
            skippedCount++;
            continue;
          }
          if (existingUser.plainPassword !== rawPasswordProvided) {
            const hashedPassword = await bcrypt.hash(rawPasswordProvided, 10);
            await prisma.user.update({
              where: { id: existingUser.id },
              data: {
                password: hashedPassword,
                plainPassword: rawPasswordProvided,
              },
            });
            existingUser.plainPassword = rawPasswordProvided;
            updatedCount++;
          } else {
            skippedCount++;
          }
          continue;
        }

        // Helper resolve kelasId jika kelas/group diisi (atau untuk user baru)
        const resolveKelasId = async (kelasStr: string, groupStrVal: string) => {
          const kelasTingkatStr = kelasStr || groupStrVal || 'X';
          const finalGroupStr = groupStrVal || kelasStr || 'Umum';
          let tingkatNum = 10;
          const upperKelas = kelasTingkatStr.toUpperCase();
          if (upperKelas === 'X' || upperKelas === '10' || upperKelas.startsWith('10') || upperKelas.startsWith('X-') || upperKelas.startsWith('X ')) {
            tingkatNum = 10;
          } else if (upperKelas === 'XI' || upperKelas === '11' || upperKelas.startsWith('11') || upperKelas.startsWith('XI-') || upperKelas.startsWith('XI ')) {
            tingkatNum = 11;
          } else if (upperKelas === 'XII' || upperKelas === '12' || upperKelas.startsWith('12') || upperKelas.startsWith('XII-') || upperKelas.startsWith('XII ')) {
            tingkatNum = 12;
          } else {
            const m = (kelasStr + ' ' + groupStrVal).match(/\d+/);
            if (m && [10, 11, 12].includes(parseInt(m[0]))) {
              tingkatNum = parseInt(m[0]);
            }
          }

          const kelasNama = finalGroupStr || (kelasStr ? `Kelas ${kelasStr}` : 'Umum');
          let kId = kelasCache.get(kelasNama.toUpperCase());
          if (!kId) {
            const newKelas = await prisma.kelas.upsert({
              where: { nama: kelasNama },
              update: { tingkat: tingkatNum },
              create: {
                nama: kelasNama,
                tingkat: tingkatNum,
                jurusan: kelasNama.toUpperCase().includes('IPS') ? 'IPS' : kelasNama.toUpperCase().includes('MIPA') ? 'MIPA' : 'Umum',
              },
            });
            kId = newKelas.id;
            kelasCache.set(kelasNama.toUpperCase(), kId);
          }
          return { kelasId: kId, groupStr: finalGroupStr };
        };

        if (existingUser) {
          // MODE 3: REPLACE_MERGE (Smart Merge: hanya update kolom yang diisi di Excel, pertahankan data lama yang tidak diisi)
          const updateData: any = {};

          if (rawNameProvided) {
            updateData.name = rawNameProvided;
          }
          if (rawPasswordProvided && existingUser.plainPassword !== rawPasswordProvided) {
            updateData.password = await bcrypt.hash(rawPasswordProvided, 10);
            updateData.plainPassword = rawPasswordProvided;
          }
          if (rawNomorPesertaProvided) {
            updateData.nomorPeserta = rawNomorPesertaProvided;
          }
          if (rawKelas || rawGroup) {
            const resolved = await resolveKelasId(rawKelas, rawGroup);
            updateData.kelasId = resolved.kelasId;
            updateData.group = resolved.groupStr;
          }
          if (rawRuangProvided !== undefined && rawRuangProvided !== null && String(rawRuangProvided).trim() !== '') {
            updateData.ruangUjian = String(rawRuangProvided).trim();
          }
          if (rawSesiProvided !== undefined && rawSesiProvided !== null && Number(rawSesiProvided) > 0) {
            updateData.sesiUjian = Number(rawSesiProvided);
          }
          if (rawGenderProvided !== undefined && rawGenderProvided !== null && String(rawGenderProvided).trim() !== '') {
            updateData.jenisKelamin = String(rawGenderProvided).toUpperCase().startsWith('P') ? 'P' : 'L';
          }

          if (Object.keys(updateData).length > 0) {
            await prisma.user.update({
              where: { id: existingUser.id },
              data: updateData,
            });
            if (updateData.plainPassword) {
              existingUser.plainPassword = updateData.plainPassword;
            }
            updatedCount++;
          } else {
            skippedCount++;
          }
        } else {
          // User benar-benar baru
          const finalPassword = rawPasswordProvided || '123456';
          const hashedPassword = await bcrypt.hash(finalPassword, 10);
          const finalName = rawNameProvided || 'Peserta';
          const finalNomorPeserta = rawNomorPesertaProvided || username;
          const resolved = await resolveKelasId(rawKelas, rawGroup);
          const ruangUjian = rawRuangProvided ? String(rawRuangProvided).trim() : 'Ruang 1';
          const sesiUjian = Number(rawSesiProvided || 1) || 1;
          const jenisKelamin = String(rawGenderProvided || 'L').toUpperCase().startsWith('P') ? 'P' : 'L';

          const created = await prisma.user.create({
            data: {
              username,
              password: hashedPassword,
              plainPassword: finalPassword,
              name: finalName,
              role: 'SISWA',
              nomorPeserta: finalNomorPeserta || null,
              group: resolved.groupStr,
              kelasId: resolved.kelasId,
              ruangUjian,
              sesiUjian,
              jenisKelamin,
            },
          });
          existingUserMap.set(username.toLowerCase(), created as any);
          insertedCount++;
        }
      }

      const duplicateFileDetected = rows.length - processedRows.length;
      let infoMsg =
        mergeMode === 'UPDATE_PASSWORD_ONLY'
          ? `Ganti password massal selesai! ${updatedCount} password peserta berhasil diperbarui.`
          : `Import selesai! ${insertedCount} peserta baru didaftarkan, ${updatedCount} data peserta diperbarui (merge/replace).`;
      if (skippedCount > 0) {
        infoMsg += ` ${skippedCount} baris dilewati (duplikat / tidak ada perubahan).`;
      }
      if (protectedCount > 0) {
        infoMsg += ` ${protectedCount} akun non-siswa (Admin/Guru) dilindungi dan tidak ditimpa.`;
      }
      if (duplicateFileDetected > 0) {
        infoMsg += ` (${duplicateFileDetected} duplikasi internal baris file Excel diselesaikan dengan mengambil entri terbaru).`;
      }

      return NextResponse.json({
        success: true,
        message: infoMsg,
        data: {
          insertedCount,
          updatedCount,
          skippedCount,
          protectedCount,
          duplicateFileDetected,
        },
      });
    }

    // --- 2. CRUD GROUP / KELAS ---
    if (action === 'CREATE_KELAS') {
      const { nama, tingkat, jurusan } = body;
      const newKelas = await prisma.kelas.create({
        data: {
          nama: nama.trim(),
          tingkat: Number(tingkat) || 10,
          jurusan: jurusan?.trim() || 'Umum',
        },
      });
      return NextResponse.json({ success: true, message: 'Group/Kelas berhasil dibuat', data: newKelas });
    }

    if (action === 'UPDATE_KELAS') {
      const { id, nama, tingkat, jurusan } = body;
      const updated = await prisma.kelas.update({
        where: { id },
        data: {
          nama: nama.trim(),
          tingkat: Number(tingkat) || 10,
          jurusan: jurusan?.trim() || 'Umum',
        },
      });
      return NextResponse.json({ success: true, message: 'Group/Kelas berhasil diperbarui', data: updated });
    }

    if (action === 'DELETE_KELAS') {
      const { id } = body;
      if (!id || typeof id !== 'string') {
        return NextResponse.json({ success: false, message: 'ID Group/Kelas wajib disertakan.' }, { status: 400 });
      }
      await prisma.user.updateMany({ where: { kelasId: id }, data: { kelasId: null } });
      await prisma.ujianKelas.deleteMany({ where: { kelasId: id } });
      await prisma.kelas.delete({ where: { id } });
      return NextResponse.json({ success: true, message: 'Group/Kelas berhasil dihapus' });
    }

    // --- 2.1 CRUD MODUL ---
    if (action === 'CREATE_MODUL') {
      const { nama, deskripsi } = body;
      const cleanNama = (nama || '').trim();
      if (!cleanNama) {
        return NextResponse.json({ success: false, message: 'Nama modul wajib diisi' }, { status: 400 });
      }

      const existing = await prisma.modul.findFirst({
        where: { nama: cleanNama },
      });
      if (existing) {
        return NextResponse.json({ success: false, message: `Modul "${cleanNama}" sudah ada` }, { status: 400 });
      }

      const newModul = await prisma.modul.create({
        data: {
          nama: cleanNama,
          deskripsi: deskripsi?.trim() || null,
        },
      });

      return NextResponse.json({ success: true, message: 'Modul baru berhasil ditambahkan', data: newModul });
    }

    if (action === 'UPDATE_MODUL') {
      const { id, nama, deskripsi } = body;
      if (!id) {
        return NextResponse.json({ success: false, message: 'ID modul tidak valid' }, { status: 400 });
      }

      const existing = await prisma.modul.findUnique({ where: { id } });
      if (!existing) {
        return NextResponse.json({ success: false, message: 'Modul tidak ditemukan' }, { status: 404 });
      }

      const updated = await prisma.modul.update({
        where: { id },
        data: {
          nama: nama?.trim() || existing.nama,
          deskripsi: deskripsi !== undefined ? (deskripsi?.trim() || null) : existing.deskripsi,
        },
      });

      // Update denormalized namaModul on related MataPelajaran
      if (nama && nama.trim() !== existing.nama) {
        await prisma.mataPelajaran.updateMany({
          where: { modulId: id },
          data: { namaModul: nama.trim() },
        });
      }

      return NextResponse.json({ success: true, message: 'Modul berhasil diperbarui', data: updated });
    }

    if (action === 'DELETE_MODUL') {
      const { id } = body;
      if (!id) {
        return NextResponse.json({ success: false, message: 'ID modul tidak valid' }, { status: 400 });
      }

      const targetModul = await prisma.modul.findUnique({ where: { id } });
      if (!targetModul) {
        return NextResponse.json({ success: false, message: 'Modul tidak ditemukan' }, { status: 404 });
      }

      if (targetModul.nama.toLowerCase() === 'default') {
        return NextResponse.json({ success: false, message: 'Modul Default adalah modul sistem dan tidak dapat dihapus' }, { status: 400 });
      }

      // Pastikan modul "Default" tersedia untuk fallback topik
      let defaultModul = await prisma.modul.findFirst({
        where: { nama: 'Default' },
      });

      if (!defaultModul) {
        defaultModul = await prisma.modul.create({
          data: {
            nama: 'Default',
            deskripsi: 'Modul Utama Default',
          },
        });
      }

      // Alihkan topik ke modul Default agar topik dan soal tidak hilang
      await prisma.mataPelajaran.updateMany({
        where: { modulId: id },
        data: {
          modulId: defaultModul.id,
          namaModul: 'Default',
        },
      });

      await prisma.modul.delete({ where: { id } });

      return NextResponse.json({
        success: true,
        message: `Modul "${targetModul.nama}" berhasil dihapus. Topik di dalamnya telah dipindahkan ke modul Default.`,
      });
    }

    // --- 3. CRUD TOPIK / MATA PELAJARAN (KONTAINER UTAMA SOAL) ---
    if (action === 'CREATE_MAPEL' || action === 'CREATE_TOPIK' || action === 'CREATE_BANK_SOAL') {
      const { kode, kodeBank, nama, modul, modulId, namaModul, deskripsi, tingkat, jurusan, durasiMenit, kkm, nilaiMinimal, nilaiMaksimal, status } = body;
      const cleanKode = (kode || kodeBank || '').trim().toUpperCase();
      if (!cleanKode || !nama?.trim()) {
        return NextResponse.json({ success: false, message: 'Kode dan Nama Topik / Mata Pelajaran wajib diisi' }, { status: 400 });
      }

      const existing = await prisma.mataPelajaran.findUnique({ where: { kode: cleanKode } });
      if (existing) {
        return NextResponse.json({ success: false, message: `Kode '${cleanKode}' sudah digunakan` }, { status: 400 });
      }

      const targetModulNama = (namaModul || modul || 'Default').trim();
      let resolvedModulId = modulId;
      if (!resolvedModulId) {
        let matchedModul = await prisma.modul.findFirst({
          where: { nama: targetModulNama },
        });
        if (!matchedModul) {
          matchedModul = await prisma.modul.create({
            data: {
              nama: targetModulNama,
            },
          });
        }
        resolvedModulId = matchedModul.id;
      }

      const targetJurusan = deskripsi?.trim() || jurusan?.trim() || 'UMUM';
      const targetStatus = status === 'NONAKTIF' ? 'NONAKTIF' : 'AKTIF';

      const newMapel = await prisma.mataPelajaran.create({
        data: {
          kode: cleanKode,
          nama: nama.trim(),
          modulId: resolvedModulId,
          namaModul: targetModulNama,
          tingkat: tingkat !== undefined ? Number(tingkat) : 10,
          jurusan: targetJurusan,
          durasiMenit: Number(durasiMenit) || 90,
          status: targetStatus,
          kkm: kkm !== undefined ? Number(kkm) : 75.0,
          nilaiMinimal: nilaiMinimal !== undefined ? Number(nilaiMinimal) : 0.0,
          nilaiMaksimal: nilaiMaksimal !== undefined ? Number(nilaiMaksimal) : 100.0,
          pembuatId: user.userId,
        },
      });
      return NextResponse.json({ success: true, message: 'Topik / Mata Pelajaran berhasil dibuat', data: newMapel });
    }

    if (action === 'UPDATE_MAPEL' || action === 'UPDATE_TOPIK' || action === 'UPDATE_BANK_SOAL') {
      const { id, bankSoalId, mataPelajaranId, kode, kodeBank, nama, modul, modulId, namaModul, deskripsi, tingkat, jurusan, durasiMenit, kkm, nilaiMinimal, nilaiMaksimal, status } = body;
      const targetId = id || bankSoalId || mataPelajaranId;
      if (!targetId) {
        return NextResponse.json({ success: false, message: 'ID Topik / Mapel wajib disertakan' }, { status: 400 });
      }

      const cleanKode = (kode || kodeBank) ? (kode || kodeBank).trim().toUpperCase() : undefined;
      const targetJurusan = deskripsi !== undefined ? (deskripsi.trim() || 'UMUM') : (jurusan ? jurusan.trim() : undefined);

      let updateModulId = modulId;
      let updateModulNama = namaModul || modul;
      if (updateModulNama && !updateModulId) {
        let matchedModul = await prisma.modul.findFirst({
          where: { nama: updateModulNama },
        });
        if (!matchedModul) {
          matchedModul = await prisma.modul.create({
            data: {
              nama: updateModulNama,
            },
          });
        }
        updateModulId = matchedModul.id;
      }

      const updated = await prisma.mataPelajaran.update({
        where: { id: targetId },
        data: {
          kode: cleanKode,
          nama: nama ? nama.trim() : undefined,
          modulId: updateModulId || undefined,
          namaModul: updateModulNama || undefined,
          tingkat: tingkat !== undefined ? Number(tingkat) : undefined,
          jurusan: targetJurusan,
          durasiMenit: durasiMenit ? Number(durasiMenit) : undefined,
          status: status ? (status === 'NONAKTIF' ? 'NONAKTIF' : 'AKTIF') : undefined,
          kkm: kkm !== undefined ? Number(kkm) : undefined,
          nilaiMinimal: nilaiMinimal !== undefined ? Number(nilaiMinimal) : undefined,
          nilaiMaksimal: nilaiMaksimal !== undefined ? Number(nilaiMaksimal) : undefined,
        },
      });
      return NextResponse.json({ success: true, message: 'Topik / Mata Pelajaran berhasil diperbarui', data: updated });
    }

    if (action === 'ARCHIVE_MAPEL' || action === 'ARCHIVE_TOPIK' || action === 'ARCHIVE_BANK_SOAL') {
      const { id, bankSoalId, mataPelajaranId, status = 'NONAKTIF' } = body;
      const targetId = id || bankSoalId || mataPelajaranId;
      if (!targetId) {
        return NextResponse.json({ success: false, message: 'ID Topik / Mapel wajib disertakan' }, { status: 400 });
      }

      const updated = await prisma.mataPelajaran.update({
        where: { id: targetId },
        data: { status: status as any },
      });

      return NextResponse.json({
        success: true,
        message: `Topik "${updated.nama}" berhasil diarsipkan. Topik tidak akan aktif pada ujian baru, tetapi seluruh data soal tetap aman.`,
        data: updated,
      });
    }

    if (action === 'UNARCHIVE_MAPEL' || action === 'UNARCHIVE_TOPIK' || action === 'UNARCHIVE_BANK_SOAL') {
      const { id, bankSoalId, mataPelajaranId } = body;
      const targetId = id || bankSoalId || mataPelajaranId;
      if (!targetId) {
        return NextResponse.json({ success: false, message: 'ID Topik / Mapel wajib disertakan' }, { status: 400 });
      }

      const updated = await prisma.mataPelajaran.update({
        where: { id: targetId },
        data: { status: 'AKTIF' },
      });

      return NextResponse.json({
        success: true,
        message: `Topik "${updated.nama}" berhasil diaktifkan kembali.`,
        data: updated,
      });
    }

    if (action === 'BULK_ARCHIVE_MAPEL' || action === 'BULK_ARCHIVE_TOPIK') {
      const { ids } = body;
      if (!Array.isArray(ids) || ids.length === 0) {
        return NextResponse.json({ success: false, message: 'Daftar ID Topik tidak boleh kosong' }, { status: 400 });
      }

      await prisma.mataPelajaran.updateMany({
        where: { id: { in: ids } },
        data: { status: 'NONAKTIF' },
      });

      return NextResponse.json({
        success: true,
        message: `Berhasil mengarsipkan ${ids.length} topik terpilih. Data soal tetap aman dan tersimpan rapi.`,
      });
    }

    if (action === 'BULK_UNARCHIVE_MAPEL' || action === 'BULK_UNARCHIVE_TOPIK') {
      const { ids } = body;
      if (!Array.isArray(ids) || ids.length === 0) {
        return NextResponse.json({ success: false, message: 'Daftar ID Topik tidak boleh kosong' }, { status: 400 });
      }

      await prisma.mataPelajaran.updateMany({
        where: { id: { in: ids } },
        data: { status: 'AKTIF' },
      });

      return NextResponse.json({
        success: true,
        message: `Berhasil mengaktifkan kembali ${ids.length} topik terpilih.`,
      });
    }

    // Soft Delete: Pindahkan Topik ke Recycle Bin
    if (action === 'DELETE_MAPEL' || action === 'DELETE_TOPIK' || action === 'DELETE_BANK_SOAL') {
      const { id, bankSoalId, mataPelajaranId } = body;
      const targetId = id || bankSoalId || mataPelajaranId;
      if (!targetId) {
        return NextResponse.json({ success: false, message: 'ID Topik / Mapel wajib disertakan' }, { status: 400 });
      }

      await prisma.mataPelajaran.update({
        where: { id: targetId },
        data: { status: 'TERHAPUS' },
      });

      return NextResponse.json({
        success: true,
        message: 'Topik dipindahkan ke Recycle Bin.',
      });
    }

    // Soft Delete Massal: Pindahkan banyak topik ke Recycle Bin
    if (action === 'BULK_DELETE_MAPEL' || action === 'BULK_DELETE_TOPIK') {
      const { ids } = body;
      if (!Array.isArray(ids) || ids.length === 0) {
        return NextResponse.json({ success: false, message: 'Daftar ID Topik tidak boleh kosong' }, { status: 400 });
      }

      await prisma.mataPelajaran.updateMany({
        where: { id: { in: ids } },
        data: { status: 'TERHAPUS' },
      });

      return NextResponse.json({
        success: true,
        message: `Berhasil memindahkan ${ids.length} topik ke Recycle Bin.`,
      });
    }

    // Restore / Pulihkan Topik Tunggal dari Recycle Bin
    if (action === 'RESTORE_MAPEL' || action === 'RESTORE_TOPIK') {
      const { id, bankSoalId, mataPelajaranId } = body;
      const targetId = id || bankSoalId || mataPelajaranId;
      if (!targetId) {
        return NextResponse.json({ success: false, message: 'ID Topik / Mapel wajib disertakan' }, { status: 400 });
      }

      await prisma.mataPelajaran.update({
        where: { id: targetId },
        data: { status: 'AKTIF' },
      });

      return NextResponse.json({
        success: true,
        message: 'Topik berhasil dipulihkan.',
      });
    }

    // Restore Massal: Pulihkan banyak topik sekaligus
    if (action === 'BULK_RESTORE_MAPEL' || action === 'BULK_RESTORE_TOPIK') {
      const { ids } = body;
      if (!Array.isArray(ids) || ids.length === 0) {
        return NextResponse.json({ success: false, message: 'Daftar ID Topik tidak boleh kosong' }, { status: 400 });
      }

      await prisma.mataPelajaran.updateMany({
        where: { id: { in: ids } },
        data: { status: 'AKTIF' },
      });

      return NextResponse.json({
        success: true,
        message: `Berhasil memulihkan ${ids.length} topik.`,
      });
    }

    // Hapus Permanen Tunggal (Permanent Hard Delete)
    if (action === 'PERMANENT_DELETE_MAPEL' || action === 'PERMANENT_DELETE_TOPIK') {
      const { id, bankSoalId, mataPelajaranId } = body;
      const targetId = id || bankSoalId || mataPelajaranId;
      if (!targetId) {
        return NextResponse.json({ success: false, message: 'ID Topik / Mapel wajib disertakan' }, { status: 400 });
      }

      const soalList = await prisma.soal.findMany({ where: { mataPelajaranId: targetId }, select: { id: true } });
      const soalIds = soalList.map((s) => s.id);
      if (soalIds.length > 0) {
        await prisma.jawabanPeserta.deleteMany({ where: { soalId: { in: soalIds } } });
        await prisma.opsiJawaban.deleteMany({ where: { soalId: { in: soalIds } } });
        await prisma.soal.deleteMany({ where: { mataPelajaranId: targetId } });
      }

      const ujianList = await prisma.ujian.findMany({ where: { mataPelajaranId: targetId }, select: { id: true } });
      for (const u of ujianList) {
        const peserta = await prisma.pesertaUjian.findMany({ where: { ujianId: u.id }, select: { id: true } });
        const pesertaIds = peserta.map((p) => p.id);
        if (pesertaIds.length > 0) {
          await prisma.jawabanPeserta.deleteMany({ where: { pesertaUjianId: { in: pesertaIds } } });
          await prisma.logAktivitasUjian.deleteMany({ where: { pesertaUjianId: { in: pesertaIds } } });
          await prisma.pesertaUjian.deleteMany({ where: { ujianId: u.id } });
        }
        await prisma.ujianKelas.deleteMany({ where: { ujianId: u.id } });
        await prisma.ujian.delete({ where: { id: u.id } });
      }

      await prisma.guruMataPelajaran.deleteMany({ where: { mataPelajaranId: targetId } });
      await prisma.mataPelajaran.delete({ where: { id: targetId } });

      return NextResponse.json({ success: true, message: 'Topik telah dihapus permanen.' });
    }

    // Hapus Permanen Massal (Bulk Permanent Delete)
    if (action === 'BULK_PERMANENT_DELETE_MAPEL' || action === 'BULK_PERMANENT_DELETE_TOPIK') {
      const { ids } = body;
      if (!Array.isArray(ids) || ids.length === 0) {
        return NextResponse.json({ success: false, message: 'Daftar ID Topik tidak boleh kosong' }, { status: 400 });
      }

      for (const targetId of ids) {
        const soalList = await prisma.soal.findMany({ where: { mataPelajaranId: targetId }, select: { id: true } });
        const soalIds = soalList.map((s) => s.id);
        if (soalIds.length > 0) {
          await prisma.jawabanPeserta.deleteMany({ where: { soalId: { in: soalIds } } });
          await prisma.opsiJawaban.deleteMany({ where: { soalId: { in: soalIds } } });
          await prisma.soal.deleteMany({ where: { mataPelajaranId: targetId } });
        }

        const ujianList = await prisma.ujian.findMany({ where: { mataPelajaranId: targetId }, select: { id: true } });
        for (const u of ujianList) {
          const peserta = await prisma.pesertaUjian.findMany({ where: { ujianId: u.id }, select: { id: true } });
          const pesertaIds = peserta.map((p) => p.id);
          if (pesertaIds.length > 0) {
            await prisma.jawabanPeserta.deleteMany({ where: { pesertaUjianId: { in: pesertaIds } } });
            await prisma.logAktivitasUjian.deleteMany({ where: { pesertaUjianId: { in: pesertaIds } } });
            await prisma.pesertaUjian.deleteMany({ where: { ujianId: u.id } });
          }
          await prisma.ujianKelas.deleteMany({ where: { ujianId: u.id } });
          await prisma.ujian.delete({ where: { id: u.id } });
        }

        await prisma.guruMataPelajaran.deleteMany({ where: { mataPelajaranId: targetId } });
        await prisma.mataPelajaran.delete({ where: { id: targetId } });
      }

      return NextResponse.json({ success: true, message: `Berhasil menghapus permanen ${ids.length} topik.` });
    }

    // Kosongkan Recycle Bin (Empty Trash)
    if (action === 'EMPTY_TRASH_MAPEL' || action === 'EMPTY_TRASH_TOPIK') {
      const deletedTopikList = await prisma.mataPelajaran.findMany({
        where: { status: 'TERHAPUS' },
        select: { id: true },
      });
      const ids = deletedTopikList.map((t) => t.id);

      for (const targetId of ids) {
        const soalList = await prisma.soal.findMany({ where: { mataPelajaranId: targetId }, select: { id: true } });
        const soalIds = soalList.map((s) => s.id);
        if (soalIds.length > 0) {
          await prisma.jawabanPeserta.deleteMany({ where: { soalId: { in: soalIds } } });
          await prisma.opsiJawaban.deleteMany({ where: { soalId: { in: soalIds } } });
          await prisma.soal.deleteMany({ where: { mataPelajaranId: targetId } });
        }

        const ujianList = await prisma.ujian.findMany({ where: { mataPelajaranId: targetId }, select: { id: true } });
        for (const u of ujianList) {
          const peserta = await prisma.pesertaUjian.findMany({ where: { ujianId: u.id }, select: { id: true } });
          const pesertaIds = peserta.map((p) => p.id);
          if (pesertaIds.length > 0) {
            await prisma.jawabanPeserta.deleteMany({ where: { pesertaUjianId: { in: pesertaIds } } });
            await prisma.logAktivitasUjian.deleteMany({ where: { pesertaUjianId: { in: pesertaIds } } });
            await prisma.pesertaUjian.deleteMany({ where: { ujianId: u.id } });
          }
          await prisma.ujianKelas.deleteMany({ where: { ujianId: u.id } });
          await prisma.ujian.delete({ where: { id: u.id } });
        }

        await prisma.guruMataPelajaran.deleteMany({ where: { mataPelajaranId: targetId } });
        await prisma.mataPelajaran.delete({ where: { id: targetId } });
      }

      return NextResponse.json({ success: true, message: `Recycle Bin berhasil dikosongkan (${ids.length} topik dihapus permanen).` });
    }

    // --- 4. CRUD GURU ---
    if (action === 'CREATE_GURU') {
      const { username, password, name, nip, mataPelajaranId } = body;
      const cleanUsername = (username || '').trim();
      if (!cleanUsername || !name?.trim()) {
        return NextResponse.json({ success: false, message: 'Username dan Nama Guru wajib diisi.' }, { status: 400 });
      }
      const existingGuru = await prisma.user.findUnique({ where: { username: cleanUsername } });
      if (existingGuru) {
        return NextResponse.json({ success: false, message: `Username "${cleanUsername}" sudah digunakan.` }, { status: 400 });
      }
      const hashedPassword = await bcrypt.hash(password || '123456', 10);
      const newGuru = await prisma.user.create({
        data: {
          username: cleanUsername,
          password: hashedPassword,
          name: name.trim(),
          role: 'GURU',
          nip: nip?.trim() || null,
          mataPelajaran: mataPelajaranId
            ? { create: { mataPelajaranId } }
            : undefined,
        },
      });
      return NextResponse.json({ success: true, message: 'Guru berhasil ditambahkan', data: newGuru });
    }

    // --- 5. CRUD TES / UJIAN (MENGACU LANGSUNG KE TOPIK / MAPEL) ---
    if (action === 'CREATE_UJIAN') {
      const {
        kodeUjian,
        judul,
        deskripsi,
        mataPelajaranId,
        bankSoalId, // backward-compatibility
        durasiMenit,
        minSoal,
        maxSoal,
        minJawaban,
        waktuMulai,
        waktuSelesai,
        lockBrowser,
        modePenilaian,
        acakSoal,
        acakOpsi,
        tampilkanHasil,
        token,
        kelasIds,
      } = body;

      const targetMapelId = mataPelajaranId || bankSoalId;
      if (!targetMapelId) {
        return NextResponse.json({ success: false, message: 'Pilih Topik / Mata Pelajaran untuk tes ini' }, { status: 400 });
      }
      if (!judul || !String(judul).trim()) {
        return NextResponse.json({ success: false, message: 'Judul tes wajib diisi' }, { status: 400 });
      }
      const safeKodeUjian = (kodeUjian && String(kodeUjian).trim()) || `TES-${Date.now().toString().slice(-6)}`;

      const durasiNum = durasiMenit === undefined || durasiMenit === '' ? 90 : Number(durasiMenit);
      if (!Number.isFinite(durasiNum) || durasiNum <= 0 || durasiNum > 1440) {
        return NextResponse.json({ success: false, message: 'Durasi ujian harus antara 1 sampai 1440 menit.' }, { status: 400 });
      }

      const parsedMinSoal = minSoal !== undefined && minSoal !== '' && minSoal !== null ? parseInt(String(minSoal), 10) : null;
      const parsedMaxSoal = maxSoal !== undefined && maxSoal !== '' && maxSoal !== null ? parseInt(String(maxSoal), 10) : null;
      const parsedMinJawaban =
        minJawaban !== undefined && minJawaban !== '' && minJawaban !== null && String(minJawaban).trim() !== '0'
          ? parseInt(String(minJawaban), 10)
          : null;

      const quotaError = await validateExamQuestionQuotas(targetMapelId, parsedMinSoal, parsedMaxSoal, parsedMinJawaban);
      if (quotaError) {
        return NextResponse.json({ success: false, message: quotaError }, { status: 400 });
      }

      const startDt = waktuMulai ? parseExamScheduleDate(waktuMulai) : new Date();
      const endDt = waktuSelesai
        ? parseExamScheduleDate(waktuSelesai)
        : new Date((startDt?.getTime() || Date.now()) + 24 * 60 * 60 * 1000);

      if (!startDt || !endDt) {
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
      if (rentangMenit < durasiNum) {
        return NextResponse.json({
          success: false,
          message: `Waktu tidak sinkron! Rentang jadwal ujian (${rentangMenit} menit) lebih kecil dari durasi pengerjaan yang ditentukan (${durasiNum} menit). Jadwal selesai minimal harus ${durasiNum} menit setelah waktu mulai.`,
        }, { status: 400 });
      }

      const generatedToken = (token || generateRandomToken()).toUpperCase().trim();

      const newUjian = await prisma.ujian.create({
        data: {
          kodeUjian: safeKodeUjian,
          judul: String(judul).trim(),
          deskripsi: deskripsi?.trim() || null,
          mataPelajaranId: targetMapelId,
          durasiMenit: durasiNum,
          minSoal: parsedMinSoal,
          maxSoal: parsedMaxSoal,
          minJawaban: parsedMinJawaban,
          waktuMulai: startDt,
          waktuSelesai: endDt,
          lockBrowser: lockBrowser !== false,
          modePenilaian: modePenilaian === 'SKALA_100' ? 'SKALA_100' : 'POIN_SOAL',
          acakSoal: acakSoal !== false,
          acakOpsi: acakOpsi !== false,
          tampilkanHasil: tampilkanHasil === true,
          token: generatedToken,
          status: 'DIJADWALKAN',
          ...(kelasIds && Array.isArray(kelasIds) && kelasIds.length > 0
            ? {
                ujianKelas: {
                  create: kelasIds.map((kId: string) => ({ kelasId: kId })),
                },
              }
            : {}),
        } as any,
      });

      // Daftarkan siswa dari group/kelas terkait secara otomatis
      if (kelasIds && Array.isArray(kelasIds) && kelasIds.length > 0) {
        const uniqueKelasIds = Array.from(new Set(kelasIds.filter(Boolean)));
        const siswaInKelas = await prisma.user.findMany({
          where: { role: 'SISWA', kelasId: { in: uniqueKelasIds } },
        });

        if (siswaInKelas.length > 0) {
          const uniqueSiswaMap = new Map();
          siswaInKelas.forEach((s) => uniqueSiswaMap.set(s.id, s));
          const uniqueSiswa = Array.from(uniqueSiswaMap.values());

          await prisma.pesertaUjian.createMany({
            data: uniqueSiswa.map((s) => ({
              ujianId: newUjian.id,
              siswaId: s.id,
              status: 'BELUM_MULAI',
              sisaDetik: durasiNum * 60,
            })),
            skipDuplicates: true,
          });
        }
      }

      invalidateExamScheduleCaches(newUjian.id);

      return NextResponse.json({
        success: true,
        message: 'Tes baru berhasil dibuat dan didistribusikan ke peserta!',
        data: newUjian,
      });
    }

    if (action === 'UPDATE_UJIAN') {
      const {
        ujianId,
        kodeUjian,
        judul,
        deskripsi,
        mataPelajaranId,
        bankSoalId,
        durasiMenit,
        minSoal,
        maxSoal,
        minJawaban,
        waktuMulai,
        waktuSelesai,
        lockBrowser,
        modePenilaian,
        acakSoal,
        acakOpsi,
        tampilkanHasil,
        token,
        status,
        kelasIds,
      } = body;

      const targetMapelId = mataPelajaranId || bankSoalId;

      const existingUjian = await prisma.ujian.findUnique({ where: { id: ujianId } });
      if (!existingUjian) {
        return NextResponse.json({ success: false, message: 'Data ujian tidak ditemukan.' }, { status: 404 });
      }

      const finalDurasi = durasiMenit !== undefined && durasiMenit !== '' ? Number(durasiMenit) : existingUjian.durasiMenit;
      const finalWaktuMulai = waktuMulai ? parseExamScheduleDate(waktuMulai) : existingUjian.waktuMulai;
      const finalWaktuSelesai = waktuSelesai ? parseExamScheduleDate(waktuSelesai) : existingUjian.waktuSelesai;

      if (!Number.isFinite(finalDurasi) || finalDurasi <= 0 || finalDurasi > 1440) {
        return NextResponse.json({ success: false, message: 'Durasi ujian harus antara 1 sampai 1440 menit.' }, { status: 400 });
      }

      const nextMinSoal = minSoal !== undefined ? (minSoal !== '' && minSoal !== null ? parseInt(String(minSoal), 10) : null) : existingUjian.minSoal;
      const nextMaxSoal = maxSoal !== undefined ? (maxSoal !== '' && maxSoal !== null ? parseInt(String(maxSoal), 10) : null) : existingUjian.maxSoal;
      const nextMinJawaban =
        minJawaban !== undefined
          ? (minJawaban !== '' && minJawaban !== null && String(minJawaban).trim() !== '0' ? parseInt(String(minJawaban), 10) : null)
          : existingUjian.minJawaban;

      const effectiveMapelId = targetMapelId || existingUjian.mataPelajaranId;
      const quotaError = await validateExamQuestionQuotas(effectiveMapelId, nextMinSoal, nextMaxSoal, nextMinJawaban);
      if (quotaError) {
        return NextResponse.json({ success: false, message: quotaError }, { status: 400 });
      }

      if (finalWaktuMulai && finalWaktuSelesai) {
        if (isNaN(finalWaktuMulai.getTime()) || isNaN(finalWaktuSelesai.getTime())) {
          return NextResponse.json({ success: false, message: 'Format waktu mulai atau selesai tidak valid.' }, { status: 400 });
        }
        if (finalWaktuSelesai <= finalWaktuMulai) {
          return NextResponse.json({ success: false, message: 'Jadwal waktu selesai harus setelah waktu mulai.' }, { status: 400 });
        }
        const rentangMenit = Math.floor((finalWaktuSelesai.getTime() - finalWaktuMulai.getTime()) / (1000 * 60));
        if (rentangMenit > 1440) {
          return NextResponse.json({
            success: false,
            message: 'Jadwal pengerjaan tidak boleh lebih dari 1 hari (maksimal 24 jam).',
          }, { status: 400 });
        }
        if (rentangMenit < finalDurasi) {
          return NextResponse.json({
            success: false,
            message: `Waktu tidak sinkron! Rentang jadwal ujian (${rentangMenit} menit) lebih kecil dari durasi pengerjaan yang ditentukan (${finalDurasi} menit). Jadwal selesai minimal harus ${finalDurasi} menit setelah waktu mulai.`,
          }, { status: 400 });
        }
      }

      const updated = await prisma.ujian.update({
        where: { id: ujianId },
        data: {
          kodeUjian: kodeUjian?.trim(),
          judul: judul?.trim(),
          deskripsi: deskripsi !== undefined ? (deskripsi?.trim() || null) : undefined,
          mataPelajaranId: targetMapelId || undefined,
          durasiMenit: durasiMenit !== undefined && durasiMenit !== '' ? finalDurasi : undefined,
          minSoal: minSoal !== undefined ? nextMinSoal : undefined,
          maxSoal: maxSoal !== undefined ? nextMaxSoal : undefined,
          minJawaban: minJawaban !== undefined ? nextMinJawaban : undefined,
          waktuMulai: waktuMulai ? finalWaktuMulai ?? undefined : undefined,
          waktuSelesai: waktuSelesai ? finalWaktuSelesai ?? undefined : undefined,
          lockBrowser: lockBrowser !== undefined ? lockBrowser : undefined,
          modePenilaian: modePenilaian !== undefined ? (modePenilaian === 'SKALA_100' ? 'SKALA_100' : 'POIN_SOAL') : undefined,
          acakSoal: acakSoal !== undefined ? acakSoal : undefined,
          acakOpsi: acakOpsi !== undefined ? acakOpsi : undefined,
          tampilkanHasil: tampilkanHasil !== undefined ? tampilkanHasil : undefined,
          token: token ? token.toUpperCase().trim() : undefined,
          status: status || undefined,
        } as any,
      });

      // Jika durasiMenit diubah oleh Admin/Guru, sinkronkan sisaDetik untuk peserta yang BELUM_MULAI
      if (durasiMenit && Number(durasiMenit) !== existingUjian.durasiMenit) {
        await prisma.pesertaUjian.updateMany({
          where: { ujianId, status: 'BELUM_MULAI' },
          data: { sisaDetik: Number(durasiMenit) * 60 },
        });
      }

      if (kelasIds && Array.isArray(kelasIds)) {
        await prisma.ujianKelas.deleteMany({ where: { ujianId } });
        const uniqueKelasIds = Array.from(new Set(kelasIds.filter(Boolean)));
        if (uniqueKelasIds.length > 0) {
          await prisma.ujianKelas.createMany({
            data: uniqueKelasIds.map((kId: string) => ({ ujianId, kelasId: kId })),
            skipDuplicates: true,
          });
          const siswaInKelas = await prisma.user.findMany({
            where: { role: 'SISWA', kelasId: { in: uniqueKelasIds } },
          });
          if (siswaInKelas.length > 0) {
            // Ambil semua siswaId yang sudah memiliki record pesertaUjian di ujian ini
            const existingPeserta = await prisma.pesertaUjian.findMany({
              where: { ujianId },
              select: { siswaId: true },
            });
            const existingSiswaIdSet = new Set(existingPeserta.map((p) => p.siswaId));

            // Filter hanya siswa yang benar-benar belum terdaftar
            const uniqueNewSiswaMap = new Map();
            for (const s of siswaInKelas) {
              if (!existingSiswaIdSet.has(s.id)) {
                uniqueNewSiswaMap.set(s.id, s);
              }
            }
            const newSiswaList = Array.from(uniqueNewSiswaMap.values());

            if (newSiswaList.length > 0) {
              await prisma.pesertaUjian.createMany({
                data: newSiswaList.map((s) => ({
                  ujianId,
                  siswaId: s.id,
                  status: 'BELUM_MULAI',
                  sisaDetik: (updated.durasiMenit || 90) * 60,
                })),
                skipDuplicates: true,
              });
            }
          }
        }
      }

      invalidateExamScheduleCaches(ujianId);

      return NextResponse.json({
        success: true,
        message: 'Pengaturan Tes berhasil diperbarui!',
        data: updated,
      });
    }

    if (action === 'DELETE_UJIAN') {
      const { ujianId } = body;
      if (!ujianId || typeof ujianId !== 'string') {
        return NextResponse.json({ success: false, message: 'ID Ujian wajib disertakan.' }, { status: 400 });
      }
      const peserta = await prisma.pesertaUjian.findMany({ where: { ujianId }, select: { id: true } });
      const pesertaIds = peserta.map((p) => p.id);

      const deleteOps: any[] = [];
      if (pesertaIds.length > 0) {
        deleteOps.push(prisma.jawabanPeserta.deleteMany({ where: { pesertaUjianId: { in: pesertaIds } } }));
        deleteOps.push(prisma.logAktivitasUjian.deleteMany({ where: { pesertaUjianId: { in: pesertaIds } } }));
        deleteOps.push(prisma.pesertaUjian.deleteMany({ where: { ujianId } }));
      }
      deleteOps.push(prisma.ujianKelas.deleteMany({ where: { ujianId } }));
      deleteOps.push(prisma.ujian.delete({ where: { id: ujianId } }));

      await prisma.$transaction(deleteOps);
      invalidateExamScheduleCaches(ujianId);

      return NextResponse.json({
        success: true,
        message: 'Data Tes berhasil dihapus permanen',
      });
    }

    if (action === 'ARCHIVE_UJIAN') {
      const { ujianId, status = 'NONAKTIF' } = body;
      if (!ujianId || typeof ujianId !== 'string') {
        return NextResponse.json({ success: false, message: 'ID Ujian wajib disertakan.' }, { status: 400 });
      }
      const updated = await prisma.ujian.update({
        where: { id: ujianId },
        data: { status: status as any },
      });
      invalidateExamScheduleCaches(ujianId);
      return NextResponse.json({
        success: true,
        message: 'Jadwal tes berhasil diarsipkan. Data pengerjaan dan nilai peserta tetap aman.',
        data: updated,
      });
    }

    if (action === 'UNARCHIVE_UJIAN') {
      const { ujianId } = body;
      if (!ujianId || typeof ujianId !== 'string') {
        return NextResponse.json({ success: false, message: 'ID Ujian wajib disertakan.' }, { status: 400 });
      }
      const updated = await prisma.ujian.update({
        where: { id: ujianId },
        data: { status: 'DIJADWALKAN' },
      });
      invalidateExamScheduleCaches(ujianId);
      return NextResponse.json({
        success: true,
        message: 'Jadwal tes berhasil diaktifkan kembali.',
        data: updated,
      });
    }

    if (action === 'BULK_ARCHIVE_UJIAN') {
      const { ids } = body;
      if (!Array.isArray(ids) || ids.length === 0) {
        return NextResponse.json({ success: false, message: 'Daftar ID Tes tidak boleh kosong' }, { status: 400 });
      }

      await prisma.ujian.updateMany({
        where: { id: { in: ids } },
        data: { status: 'NONAKTIF' },
      });
      invalidateExamScheduleCaches();

      return NextResponse.json({
        success: true,
        message: `Berhasil mengarsipkan ${ids.length} jadwal tes terpilih.`,
      });
    }

    if (action === 'BULK_UNARCHIVE_UJIAN') {
      const { ids } = body;
      if (!Array.isArray(ids) || ids.length === 0) {
        return NextResponse.json({ success: false, message: 'Daftar ID Tes tidak boleh kosong' }, { status: 400 });
      }

      await prisma.ujian.updateMany({
        where: { id: { in: ids } },
        data: { status: 'DIJADWALKAN' },
      });
      invalidateExamScheduleCaches();

      return NextResponse.json({
        success: true,
        message: `Berhasil mengaktifkan kembali ${ids.length} jadwal tes terpilih.`,
      });
    }

    if (action === 'GENERATE_TOKEN_UJIAN' || action === 'UPDATE_TOKEN_UJIAN') {
      const { token, length = 6, ujianId } = body;
      const nextToken =
        action === 'UPDATE_TOKEN_UJIAN'
          ? String(token || '').trim().toUpperCase()
          : generateRandomToken(Math.min(8, Math.max(4, Number(length) || 6)));

      if (!nextToken || nextToken.length < 4) {
        return NextResponse.json(
          { success: false, message: 'Token ujian minimal 4 karakter.' },
          { status: 400 }
        );
      }

      if (ujianId && typeof ujianId === 'string') {
        await prisma.ujian.update({
          where: { id: ujianId },
          data: { token: nextToken },
        });
        invalidateExamScheduleCaches(ujianId);
      } else {
        await prisma.ujian.updateMany({
          where: { status: { not: 'NONAKTIF' } },
          data: { token: nextToken },
        });
        invalidateExamScheduleCaches();
      }

      return NextResponse.json({
        success: true,
        token: nextToken,
        message: `Token ujian berhasil diperbarui menjadi '${nextToken}'.`,
      });
    }

    // --- 6. RESET PASSWORD & STATUS PESERTA ---
    if (action === 'RESET_PASSWORD') {
      const { userId, id, newPassword } = body;
      const targetId = userId || id;
      if (!targetId || typeof targetId !== 'string') {
        return NextResponse.json({ success: false, message: 'ID pengguna wajib disertakan.' }, { status: 400 });
      }
      const targetUser = await prisma.user.findUnique({
        where: { id: targetId },
        select: { id: true, role: true },
      });
      if (!targetUser) {
        return NextResponse.json({ success: false, message: 'Pengguna tidak ditemukan.' }, { status: 404 });
      }
      // Validasi hierarki RBAC agar GURU/PROKTOR tidak bisa mereset ADMIN/SUPERADMIN
      if (!['SUPERADMIN', 'ADMIN'].includes(user.role) && targetUser.role !== 'SISWA') {
        return NextResponse.json(
          { success: false, message: 'Forbidden: Anda hanya diperbolehkan mereset kata sandi akun SISWA.' },
          { status: 403 }
        );
      }
      if (user.role === 'ADMIN' && targetUser.role === 'SUPERADMIN') {
        return NextResponse.json(
          { success: false, message: 'Forbidden: Admin tidak dapat mereset kata sandi Superadmin.' },
          { status: 403 }
        );
      }
      const pass = (newPassword || '123456').trim();
      const defaultPassword = await bcrypt.hash(pass, 10);
      await prisma.user.update({
        where: { id: targetId },
        data: { password: defaultPassword, plainPassword: pass },
      });
      return NextResponse.json({
        success: true,
        message: `Password user berhasil direset ke '${pass}'`,
      });
    }

    if (action === 'RESET_PESERTA_UJIAN') {
      const { pesertaUjianId } = body;
      if (!pesertaUjianId || typeof pesertaUjianId !== 'string') {
        return NextResponse.json({ success: false, message: 'ID peserta ujian wajib disertakan.' }, { status: 400 });
      }
      const existingPu = await prisma.pesertaUjian.findUnique({
        where: { id: pesertaUjianId },
        include: { ujian: { select: { durasiMenit: true } } },
      });
      if (!existingPu) {
        return NextResponse.json({ success: false, message: 'Data peserta ujian tidak ditemukan.' }, { status: 404 });
      }
      await prisma.$transaction([
        prisma.jawabanPeserta.deleteMany({ where: { pesertaUjianId } }),
        prisma.logAktivitasUjian.deleteMany({
          where: {
            pesertaUjianId,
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
        }),
        prisma.pesertaUjian.update({
          where: { id: pesertaUjianId },
          data: {
            status: 'BELUM_MULAI',
            waktuMulai: null,
            waktuSelesai: null,
            sisaDetik: (existingPu.ujian?.durasiMenit || 90) * 60,
            urutanSoalIds: null,
            nilaiPG: 0,
            nilaiEsai: 0,
            nilaiTotal: 0,
            isKoreksiSelesai: false,
          },
        }),
      ]);
      return NextResponse.json({
        success: true,
        message: 'Status ujian peserta berhasil direset ke awal (Belum Mulai).',
      });
    }

    // --- 7. MANAJEMEN HAK AKSES PENGGUNA (SUPER ADMIN) ---
    if (action === 'CREATE_USER') {
      const { username, password, name, role, nip, ruangUjian, sesiUjian, jenisKelamin } = body;
      const cleanUsername = username?.trim();
      if (!cleanUsername) {
        return NextResponse.json({ success: false, message: 'Username wajib diisi' }, { status: 400 });
      }

      const allowedRoles = ['SUPERADMIN', 'ADMIN', 'GURU', 'PROKTOR'];
      const targetRole = role || 'ADMIN';
      if (!allowedRoles.includes(targetRole)) {
        return NextResponse.json({
          success: false,
          message: 'Role tidak valid untuk menu Hak Akses. Pengelolaan data peserta (siswa) dilakukan melalui menu Data Peserta.',
        }, { status: 400 });
      }

      if ((targetRole === 'SUPERADMIN' || targetRole === 'ADMIN') && user.role !== 'SUPERADMIN') {
        return NextResponse.json({ success: false, message: 'Hanya Super Admin yang berhak membuat akun Super Admin atau Admin' }, { status: 403 });
      }

      const existing = await prisma.user.findUnique({ where: { username: cleanUsername } });
      if (existing) {
        return NextResponse.json({ success: false, message: `Username '${cleanUsername}' sudah digunakan!` }, { status: 400 });
      }

      const hashedPassword = await bcrypt.hash(password || '123456', 10);
      const newUser = await prisma.user.create({
        data: {
          username: cleanUsername,
          password: hashedPassword,
          name: name?.trim() || cleanUsername,
          role: targetRole,
          nip: nip?.trim() || null,
          ruangUjian: ruangUjian?.trim() || null,
          sesiUjian: sesiUjian ? Number(sesiUjian) : 1,
          jenisKelamin: jenisKelamin || null,
        },
      });

      return NextResponse.json({
        success: true,
        message: `Pengguna '${newUser.name}' (${newUser.role}) berhasil ditambahkan!`,
        data: newUser,
      });
    }

    if (action === 'UPDATE_USER') {
      const { userId, id, username, password, name, role, nip, ruangUjian, sesiUjian, jenisKelamin } = body;
      const targetUserId = userId || id;
      if (!targetUserId) {
        return NextResponse.json({ success: false, message: 'User ID wajib disertakan' }, { status: 400 });
      }

      const targetUser = await prisma.user.findUnique({ where: { id: targetUserId } });
      if (!targetUser) {
        return NextResponse.json({ success: false, message: 'Pengguna tidak ditemukan' }, { status: 404 });
      }

      const allowedRoles = ['SUPERADMIN', 'ADMIN', 'GURU', 'PROKTOR'];
      if (role && !allowedRoles.includes(role)) {
        return NextResponse.json({
          success: false,
          message: 'Role tidak valid untuk menu Hak Akses. Pengelolaan data peserta (siswa) dilakukan melalui menu Data Peserta.',
        }, { status: 400 });
      }

      if ((targetUser.role === 'SUPERADMIN' || role === 'SUPERADMIN' || role === 'ADMIN') && user.role !== 'SUPERADMIN') {
        return NextResponse.json({ success: false, message: 'Hanya Super Admin yang berhak mengubah hak akses Admin/Super Admin' }, { status: 403 });
      }

      const nextUsername = username?.trim() || targetUser.username;
      if (nextUsername !== targetUser.username) {
        const dup = await prisma.user.findFirst({ where: { username: nextUsername, NOT: { id: targetUserId } } });
        if (dup) {
          return NextResponse.json({ success: false, message: `Username '${nextUsername}' sudah digunakan!` }, { status: 400 });
        }
      }

      const updateData: any = {
        username: nextUsername,
        name: name?.trim() || targetUser.name,
        role: role || targetUser.role,
        nip: nip !== undefined ? (nip?.trim() || null) : targetUser.nip,
        ruangUjian: ruangUjian !== undefined ? (ruangUjian?.trim() || null) : targetUser.ruangUjian,
        sesiUjian: sesiUjian ? Number(sesiUjian) : targetUser.sesiUjian,
        jenisKelamin: jenisKelamin || targetUser.jenisKelamin,
      };

      if (password && password.trim()) {
        updateData.password = await bcrypt.hash(password.trim(), 10);
      }

      const updated = await prisma.user.update({
        where: { id: targetUserId },
        data: updateData,
      });

      return NextResponse.json({
        success: true,
        message: `Data dan hak akses pengguna '${updated.name}' (${updated.role}) berhasil diperbarui!`,
        data: updated,
      });
    }

    if (action === 'DELETE_USER') {
      const { userId, id } = body;
      const targetUserId = userId || id;
      if (!targetUserId) {
        return NextResponse.json({ success: false, message: 'User ID wajib disertakan' }, { status: 400 });
      }

      if (targetUserId === user.userId) {
        return NextResponse.json({ success: false, message: 'Anda tidak dapat menghapus akun Anda sendiri yang sedang digunakan!' }, { status: 400 });
      }

      const targetUser = await prisma.user.findUnique({ where: { id: targetUserId } });
      if (!targetUser) {
        return NextResponse.json({ success: false, message: 'Pengguna tidak ditemukan' }, { status: 404 });
      }

      if (targetUser.role === 'SUPERADMIN' && user.role !== 'SUPERADMIN') {
        return NextResponse.json({ success: false, message: 'Hanya Super Admin yang berhak menghapus akun Super Admin' }, { status: 403 });
      }

      await prisma.jawabanPeserta.deleteMany({ where: { pesertaUjian: { siswaId: targetUserId } } });
      await prisma.pesertaUjian.deleteMany({ where: { siswaId: targetUserId } });
      await prisma.guruKelas.deleteMany({ where: { guruId: targetUserId } });
      await prisma.guruMataPelajaran.deleteMany({ where: { guruId: targetUserId } });
      await prisma.logAktivitasUjian.deleteMany({ where: { userId: targetUserId } });
      await prisma.user.delete({ where: { id: targetUserId } });

      return NextResponse.json({
        success: true,
        message: `Pengguna '${targetUser.name}' (${targetUser.role}) berhasil dihapus dari sistem!`,
      });
    }

    return NextResponse.json({ success: false, message: 'Action tidak dikenal' }, { status: 400 });
  } catch (error: any) {
    console.error('Admin POST API error:', error);
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}
