import { prisma } from '@/lib/prisma';

export const MAX_ADMIN_AUDIT_LOGS = 1500;
export const ADMIN_AUDIT_ROLES = ['SUPERADMIN', 'ADMIN', 'GURU', 'PROKTOR'] as const;

export interface AuditActor {
  id?: string;
  userId?: string;
  name?: string;
  username?: string;
  role?: string;
}

export interface AuditPreContext {
  targetLabel?: string;
  count?: number;
}

/**
 * Mengambil nama/label target dari database SEBELUM aksi dieksekusi
 * (terutama untuk aksi DELETE, RESTORE, ARCHIVE, UPDATE yang hanya mengirim ID).
 * Dibungkus penuh dalam try/catch agar tidak pernah menghambat proses utama.
 */
export async function resolveAuditPreContext(action: string, body: any): Promise<AuditPreContext> {
  if (!action || !body) return {};
  try {
    const act = action.toUpperCase();

    // 1. Topik / Mata Pelajaran tunggal
    if (
      act.includes('_MAPEL') ||
      act.includes('_TOPIK') ||
      act.includes('_BANK_SOAL')
    ) {
      if (act.startsWith('EMPTY_TRASH')) {
        const trashed = await prisma.mataPelajaran.findMany({
          where: { status: 'TERHAPUS' },
          select: { nama: true, kode: true },
        });
        return {
          count: trashed.length,
          targetLabel: trashed.map((t) => `"${t.nama}" (${t.kode})`).slice(0, 6).join(', '),
        };
      }

      if (act.startsWith('BULK_') && Array.isArray(body.ids) && body.ids.length > 0) {
        const items = await prisma.mataPelajaran.findMany({
          where: { id: { in: body.ids } },
          select: { nama: true, kode: true },
        });
        return {
          count: items.length,
          targetLabel: items.map((t) => `"${t.nama}" (${t.kode})`).slice(0, 6).join(', '),
        };
      }

      const targetId = body.id || body.bankSoalId || body.mataPelajaranId;
      if (targetId) {
        const mp = await prisma.mataPelajaran.findUnique({
          where: { id: targetId },
          select: { nama: true, kode: true, namaModul: true },
        });
        if (mp) {
          return {
            targetLabel: `"${mp.nama}" (${mp.kode}${mp.namaModul ? ` • Modul ${mp.namaModul}` : ''})`,
          };
        }
      }
      if (body.nama) {
        return {
          targetLabel: `"${body.nama}"${body.kode ? ` (${body.kode})` : ''}`,
        };
      }
    }

    // 2. Modul
    if (act.includes('_MODUL')) {
      const targetId = body.id || body.modulId;
      if (targetId) {
        const m = await prisma.modul.findUnique({
          where: { id: targetId },
          select: { nama: true },
        });
        if (m) return { targetLabel: `"${m.nama}"` };
      }
      if (body.nama) return { targetLabel: `"${body.nama}"` };
    }

    // 3. Kelas / Group
    if (act.includes('_KELAS')) {
      const targetId = body.id || body.kelasId;
      if (targetId) {
        const k = await prisma.kelas.findUnique({
          where: { id: targetId },
          select: { nama: true },
        });
        if (k) return { targetLabel: `"${k.nama}"` };
      }
      if (body.nama) return { targetLabel: `"${body.nama}"` };
    }

    // 4. Ujian / Jadwal Tes
    if (act.includes('_UJIAN') && act !== 'RESET_PESERTA_UJIAN') {
      if (act.startsWith('BULK_') && Array.isArray(body.ids) && body.ids.length > 0) {
        const items = await prisma.ujian.findMany({
          where: { id: { in: body.ids } },
          select: { judul: true, kodeUjian: true },
        });
        return {
          count: items.length,
          targetLabel: items.map((u) => `"${u.judul}" (${u.kodeUjian})`).slice(0, 5).join(', '),
        };
      }
      const targetId = body.ujianId || body.id;
      if (targetId) {
        const u = await prisma.ujian.findUnique({
          where: { id: targetId },
          select: { judul: true, kodeUjian: true },
        });
        if (u) return { targetLabel: `"${u.judul}" (${u.kodeUjian})` };
      }
      if (body.judul) {
        return { targetLabel: `"${body.judul}"${body.kodeUjian ? ` (${body.kodeUjian})` : ''}` };
      }
    }

    // 5. Soal (CREATE_SOAL, UPDATE_SOAL, SAVE_SOAL, DELETE_SOAL, IMPORT_SOAL)
    if (act.includes('_SOAL') && !act.includes('_BANK_SOAL') && act !== 'RESET_DATA_SOAL') {
      const soalId = body.soalId || body.id;
      if (soalId && (act === 'DELETE_SOAL' || act === 'UPDATE_SOAL' || act === 'SAVE_SOAL')) {
        const s = await prisma.soal.findUnique({
          where: { id: soalId },
          select: { nomorUrut: true, tipeSoal: true, mataPelajaran: { select: { nama: true, kode: true } } },
        });
        if (s) {
          return {
            targetLabel: `Soal #${s.nomorUrut} (${s.tipeSoal}) pada topik "${s.mataPelajaran?.nama || '-'}" (${s.mataPelajaran?.kode || '-'})`,
          };
        }
      }
      const mpId = body.mataPelajaranId || body.bankSoalId;
      if (mpId) {
        const mp = await prisma.mataPelajaran.findFirst({
          where: { OR: [{ id: mpId }, { kode: mpId }] },
          select: { nama: true, kode: true },
        });
        if (mp) {
          return {
            targetLabel: `topik "${mp.nama}" (${mp.kode})`,
          };
        }
      }
    }

    // 6. Siswa / User / Guru / Password
    if (
      act.includes('_SISWA') ||
      act.includes('_USER') ||
      act.includes('_GURU') ||
      act === 'RESET_PASSWORD'
    ) {
      if (act === 'BULK_DELETE_SISWA' && Array.isArray(body.ids)) {
        return { count: body.ids.length, targetLabel: `${body.ids.length} akun peserta terpilih` };
      }
      const targetId = body.userId || body.id || body.siswaId;
      if (targetId) {
        const u = await prisma.user.findUnique({
          where: { id: targetId },
          select: { name: true, username: true, role: true },
        });
        if (u) {
          return { targetLabel: `"${u.name}" (@${u.username} • ${u.role})` };
        }
      }
      if (body.name || body.username) {
        return {
          targetLabel: `"${body.name || body.username}"${body.username ? ` (@${body.username})` : ''}${body.role ? ` • ${body.role}` : ''}`,
        };
      }
    }
  } catch {
    // Abaikan error lookup pre-context
  }
  return {};
}

/**
 * Membangun kalimat deskripsi audit Bahasa Indonesia yang jelas dan informatif.
 */
function buildAuditDetailSentence(
  actor: AuditActor,
  action: string,
  body: any,
  pre: AuditPreContext,
  extraDetail?: string
): string {
  const actorTag = `${actor.name || 'Admin'} (@${actor.username || 'admin'} • ${actor.role || 'ADMIN'})`;
  const target =
    pre.targetLabel ||
    (body?.nama ? `"${body.nama}"` : '') ||
    (body?.judul ? `"${body.judul}"` : '') ||
    (body?.name ? `"${body.name}"` : '') ||
    'data terpilih';

  if (extraDetail) {
    return `${actorTag} ${extraDetail}`;
  }

  const act = (action || '').toUpperCase();

  switch (act) {
    // --- Topik / Mata Pelajaran / Recycle Bin ---
    case 'CREATE_MAPEL':
    case 'CREATE_TOPIK':
    case 'CREATE_BANK_SOAL':
      return `${actorTag} membuat topik baru ${target}.`;
    case 'UPDATE_MAPEL':
    case 'UPDATE_TOPIK':
    case 'UPDATE_BANK_SOAL':
      return `${actorTag} mengubah konfigurasi topik ${target}.`;
    case 'ARCHIVE_MAPEL':
    case 'ARCHIVE_TOPIK':
    case 'ARCHIVE_BANK_SOAL':
      return `${actorTag} mengarsipkan topik ${target}.`;
    case 'UNARCHIVE_MAPEL':
    case 'UNARCHIVE_TOPIK':
    case 'UNARCHIVE_BANK_SOAL':
      return `${actorTag} mengaktifkan kembali topik arsip ${target}.`;
    case 'BULK_ARCHIVE_MAPEL':
    case 'BULK_ARCHIVE_TOPIK':
      return `${actorTag} mengarsipkan ${pre.count || body?.ids?.length || 0} topik (${target}).`;
    case 'BULK_UNARCHIVE_MAPEL':
    case 'BULK_UNARCHIVE_TOPIK':
      return `${actorTag} memulihkan dari arsip ${pre.count || body?.ids?.length || 0} topik (${target}).`;
    case 'DELETE_MAPEL':
    case 'DELETE_TOPIK':
    case 'DELETE_BANK_SOAL':
      return `${actorTag} memindahkan topik ${target} ke Recycle Bin.`;
    case 'BULK_DELETE_MAPEL':
    case 'BULK_DELETE_TOPIK':
      return `${actorTag} memindahkan ${pre.count || body?.ids?.length || 0} topik (${target}) ke Recycle Bin.`;
    case 'RESTORE_MAPEL':
    case 'RESTORE_TOPIK':
      return `${actorTag} memulihkan topik ${target} dari Recycle Bin.`;
    case 'BULK_RESTORE_MAPEL':
    case 'BULK_RESTORE_TOPIK':
      return `${actorTag} memulihkan ${pre.count || body?.ids?.length || 0} topik (${target}) dari Recycle Bin.`;
    case 'PERMANENT_DELETE_MAPEL':
    case 'PERMANENT_DELETE_TOPIK':
      return `${actorTag} menghapus permanen topik ${target} dari Recycle Bin.`;
    case 'BULK_PERMANENT_DELETE_MAPEL':
    case 'BULK_PERMANENT_DELETE_TOPIK':
      return `${actorTag} menghapus permanen ${pre.count || body?.ids?.length || 0} topik (${target}) dari Recycle Bin.`;
    case 'EMPTY_TRASH_MAPEL':
    case 'EMPTY_TRASH_TOPIK':
      return `${actorTag} mengosongkan Recycle Bin (${pre.count || 0} topik dihapus permanen: ${target}).`;

    // --- Modul ---
    case 'CREATE_MODUL':
      return `${actorTag} membuat modul baru ${target}.`;
    case 'UPDATE_MODUL':
      return `${actorTag} memperbarui modul ${target}.`;
    case 'DELETE_MODUL':
      return `${actorTag} menghapus modul ${target}.`;

    // --- Butir Soal ---
    case 'CREATE_SOAL':
      return `${actorTag} menambahkan butir soal baru pada ${target}.`;
    case 'UPDATE_SOAL':
      return `${actorTag} memperbarui ${target}.`;
    case 'SAVE_SOAL':
      return body?.id || body?.soalId
        ? `${actorTag} memperbarui ${target}.`
        : `${actorTag} menambahkan butir soal baru pada ${target}.`;
    case 'DELETE_SOAL':
      return `${actorTag} menghapus ${target}.`;
    case 'IMPORT_SOAL':
    case 'IMPORT_AI_SOAL':
    case 'BULK_CREATE_SOAL':
      return `${actorTag} mengimpor butir soal ke ${target}.`;
    case 'KIRIM_KE_KELAS':
      return `${actorTag} mendistribusikan jadwal tes dari ${target}.`;

    // --- Jadwal Ujian / Tes ---
    case 'CREATE_UJIAN':
      return `${actorTag} membuat jadwal ujian baru ${target}.`;
    case 'UPDATE_UJIAN':
      return `${actorTag} memperbarui jadwal ujian ${target}.`;
    case 'DELETE_UJIAN':
      return `${actorTag} menghapus jadwal ujian ${target}.`;
    case 'ARCHIVE_UJIAN':
      return `${actorTag} mengarsipkan jadwal ujian ${target}.`;
    case 'UNARCHIVE_UJIAN':
      return `${actorTag} mengaktifkan kembali jadwal ujian ${target}.`;
    case 'BULK_ARCHIVE_UJIAN':
      return `${actorTag} mengarsipkan ${pre.count || body?.ids?.length || 0} jadwal ujian (${target}).`;
    case 'BULK_UNARCHIVE_UJIAN':
      return `${actorTag} mengaktifkan kembali ${pre.count || body?.ids?.length || 0} jadwal ujian (${target}).`;
    case 'RESET_PESERTA_UJIAN':
      return `${actorTag} mereset data pengerjaan peserta pada ujian.`;

    // --- Peserta & Kelas ---
    case 'CREATE_SISWA':
      return `${actorTag} menambahkan akun peserta baru ${target}.`;
    case 'UPDATE_SISWA':
      return `${actorTag} memperbarui data peserta ${target}.`;
    case 'DELETE_SISWA':
      return `${actorTag} menghapus akun peserta ${target}.`;
    case 'BULK_DELETE_SISWA':
      return `${actorTag} menghapus ${pre.count || body?.ids?.length || 0} akun peserta terpilih.`;
    case 'DELETE_ALL_SISWA':
      return `${actorTag} menghapus seluruh akun peserta.`;
    case 'IMPORT_PESERTA_EXCEL':
      return `${actorTag} mengimpor data peserta (${Array.isArray(body?.rows) ? body.rows.length : 'massal'} baris).`;
    case 'CREATE_KELAS':
      return `${actorTag} membuat kelas/group baru ${target}.`;
    case 'UPDATE_KELAS':
      return `${actorTag} memperbarui kelas/group ${target}.`;
    case 'DELETE_KELAS':
      return `${actorTag} menghapus kelas/group ${target}.`;

    // --- Pengguna / Hak Akses ---
    case 'CREATE_USER':
    case 'CREATE_GURU':
      return `${actorTag} membuat akun pengguna baru ${target}.`;
    case 'UPDATE_USER':
      return `${actorTag} memperbarui akun pengguna ${target}.`;
    case 'DELETE_USER':
      return `${actorTag} menghapus akun pengguna ${target}.`;
    case 'RESET_PASSWORD':
      return `${actorTag} mereset kata sandi akun ${target}.`;

    // --- File Manager, Pengaturan, Backup, Koreksi ---
    case 'UPLOAD_MEDIA_FILE':
      return `${actorTag} mengunggah file media ${target} ke File Manager.`;
    case 'DELETE_MEDIA_FILE':
      return `${actorTag} menghapus file media ${target} dari File Manager.`;
    case 'UPDATE_PENGATURAN':
      return `${actorTag} memperbarui Pengaturan Sistem CBT.`;
    case 'RESTORE_DATABASE_JSON':
      return `${actorTag} melakukan pemulihan (Restore) database dari file cadangan JSON.`;
    case 'RESET_HASIL_UJIAN':
      return `${actorTag} mereset seluruh hasil pengerjaan ujian.`;
    case 'RESET_DATA_SISWA':
      return `${actorTag} mereset seluruh data peserta & kelas.`;
    case 'RESET_DATA_SOAL':
      return `${actorTag} mereset seluruh bank soal & topik.`;
    case 'FACTORY_RESET':
      return `${actorTag} menjalankan Factory Reset database sistem CBT.`;
    case 'SAVE_KOREKSI_ESAI':
    case 'AUTO_EVALUATE_ALL':
      return `${actorTag} menyimpan hasil koreksi nilai esai/isian singkat.`;
    case 'UPDATE_WAITING_ROOM_CONFIG':
      return `${actorTag} memperbarui konfigurasi Waiting Room / kapasitas antrean sistem.`;
    case 'DOWNLOAD_BACKUP_JSON':
      return `${actorTag} mengunduh cadangan (Backup) database format JSON.`;
    case 'DOWNLOAD_BACKUP_SQL':
      return `${actorTag} mengunduh cadangan (Backup) database format SQL.`;
    case 'RESTORE_DATABASE_SQL':
      return `${actorTag} melakukan pemulihan (Restore) database dari file SQL.`;
    case 'LOGOUT':
      return `${actorTag} keluar (logout) dari sistem CBT MUHIPO.`;
    case 'TRACK_ADMIN_NAV':
      return `${actorTag} membuka menu/halaman ${body?.tabLabel || body?.tab || 'Admin'}.`;

    default:
      return `${actorTag} menjalankan aksi admin [${act}] pada ${target}.`;
  }
}

/**
 * Menjaga jumlah catatan log aktivitas admin agar tidak melebihi MAX_ADMIN_AUDIT_LOGS (1500).
 * Menghapus log admin paling lama secara otomatis tanpa menyentuh log ujian siswa.
 */
export async function pruneAdminAuditLogs(maxLogs = MAX_ADMIN_AUDIT_LOGS): Promise<number> {
  try {
    const adminWhere = {
      pesertaUjianId: null,
      user: {
        role: { in: [...ADMIN_AUDIT_ROLES] },
      },
    };
    const total = await prisma.logAktivitasUjian.count({ where: adminWhere });
    if (total <= maxLogs) return 0;

    const excessCount = total - maxLogs;
    const oldest = await prisma.logAktivitasUjian.findMany({
      where: adminWhere,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: excessCount,
      select: { id: true },
    });

    if (oldest.length === 0) return 0;
    const deleted = await prisma.logAktivitasUjian.deleteMany({
      where: { id: { in: oldest.map((o) => o.id) } },
    });
    return deleted.count;
  } catch (err) {
    console.warn('Prune admin audit logs warning:', err);
    return 0;
  }
}

/**
 * Mencatat audit log aktivitas Admin/Guru/Proktor ke tabel LogAktivitasUjian
 * dengan pesertaUjianId = null agar TIDAK pernah berkonflik dengan log pelanggaran siswa.
 * Otomatis memangkas log terlama bila melebihi batas maksimal 1500 log.
 */
export async function recordAdminAuditLog(params: {
  user: AuditActor | null | undefined;
  action: string;
  body?: any;
  preContext?: AuditPreContext;
  extraDetail?: string;
}): Promise<void> {
  const { user, action, body, preContext = {}, extraDetail } = params;
  const actorId = user?.userId || user?.id;
  if (!actorId || !action) return;
  const cleanAction = action.toUpperCase().trim();
  // Hanya catat aktivitas Tambah, Ubah, Hapus, dan Login (abaikan navigasi menu, logout, dan pembersihan log)
  if (
    cleanAction === 'CLEAR_OLD_AUDIT_LOGS' ||
    cleanAction === 'TRACK_ADMIN_NAV' ||
    cleanAction === 'LOGOUT'
  ) {
    return;
  }

  try {
    const detail = buildAuditDetailSentence(user!, cleanAction, body, preContext, extraDetail);

    await prisma.logAktivitasUjian.create({
      data: {
        userId: actorId,
        pesertaUjianId: null,
        aktivitas: `ADMIN_AUDIT:${cleanAction}`,
        detail,
      },
    });

    // Jaga batas maksimal 1500 log admin secara otomatis
    await pruneAdminAuditLogs(MAX_ADMIN_AUDIT_LOGS);
  } catch (err) {
    // Non-blocking: jangan pernah gagalkan request utama bila pencatatan log gagal
    console.warn('Admin audit log warning:', err);
  }
}
