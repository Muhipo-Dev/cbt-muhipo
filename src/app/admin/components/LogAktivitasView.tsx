'use client'

import React, { useEffect, useState, useMemo, useCallback } from 'react'
import {
  History,
  Search,
  RefreshCw,
  Trash2,
  PlusCircle,
  Edit3,
  Archive,
  RotateCcw,
  LogIn,
  ShieldCheck,
  Clock,
  User,
  Filter,
} from 'lucide-react'

interface AuditLogItem {
  id: string
  aktivitas: string
  detail: string | null
  createdAt: string
  user?: {
    id: string
    name: string
    username: string
    role: string
  } | null
}

interface LogAktivitasViewProps {
  currentUser: any
  initialLogs?: AuditLogItem[]
  showNotification: (title: string, message: string, type?: any) => void
  showConfirm: (
    title: string,
    message: string,
    onConfirm: () => void,
    type?: any,
    confirmText?: string,
    cancelText?: string
  ) => void
}

type LogCategoryFilter = 'ALL' | 'CREATE' | 'UPDATE' | 'DELETE' | 'RESTORE_ARCHIVE' | 'LOGIN_ACCESS'

function classifyLogCategory(aktivitas: string): {
  category: LogCategoryFilter
  label: string
  badgeClass: string
  Icon: any
} {
  const act = (aktivitas || '').toUpperCase().replace(/^ADMIN_AUDIT:/, '')

  if (
    act.includes('PERMANENT_DELETE') ||
    act.includes('EMPTY_TRASH') ||
    act.includes('FACTORY_RESET') ||
    act.startsWith('RESET_DATA') ||
    act.startsWith('RESET_HASIL')
  ) {
    return {
      category: 'DELETE',
      label: 'Hapus Permanen',
      badgeClass:
        'bg-rose-100 text-rose-800 border-rose-300 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800',
      Icon: Trash2,
    }
  }

  if (act.includes('DELETE')) {
    const isSoftTopik = act.includes('MAPEL') || act.includes('TOPIK') || act.includes('BANK_SOAL')
    return {
      category: 'DELETE',
      label: isSoftTopik ? 'Ke Recycle Bin' : 'Hapus Data',
      badgeClass:
        'bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800',
      Icon: Trash2,
    }
  }

  if (act.includes('RESTORE') || act.includes('UNARCHIVE')) {
    return {
      category: 'RESTORE_ARCHIVE',
      label: 'Pulihkan Data',
      badgeClass:
        'bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800',
      Icon: RotateCcw,
    }
  }

  if (act.includes('ARCHIVE')) {
    return {
      category: 'RESTORE_ARCHIVE',
      label: 'Arsipkan',
      badgeClass:
        'bg-purple-100 text-purple-800 border-purple-300 dark:bg-purple-950/60 dark:text-purple-300 dark:border-purple-800',
      Icon: Archive,
    }
  }

  if (
    act.includes('CREATE') ||
    act.includes('IMPORT') ||
    act.includes('UPLOAD') ||
    act === 'KIRIM_KE_KELAS'
  ) {
    return {
      category: 'CREATE',
      label: act.includes('IMPORT') ? 'Import Data' : 'Buat / Tambah',
      badgeClass:
        'bg-blue-100 text-blue-800 border-blue-300 dark:bg-blue-950/60 dark:text-blue-300 dark:border-blue-800',
      Icon: PlusCircle,
    }
  }

  if (
    act.includes('UPDATE') ||
    act.includes('SAVE') ||
    act.includes('RESET_PASSWORD') ||
    act.includes('RESET_PESERTA') ||
    act.includes('KOREKSI')
  ) {
    return {
      category: 'UPDATE',
      label: 'Ubah / Edit',
      badgeClass:
        'bg-cyan-100 text-cyan-800 border-cyan-300 dark:bg-cyan-950/60 dark:text-cyan-300 dark:border-cyan-800',
      Icon: Edit3,
    }
  }

  if (act === 'LOGIN' || act === 'LOGOUT' || act === 'TRACK_ADMIN_NAV') {
    return {
      category: 'LOGIN_ACCESS',
      label: act === 'LOGOUT' ? 'Logout Sistem' : act === 'TRACK_ADMIN_NAV' ? 'Navigasi Admin' : 'Login Sistem',
      badgeClass:
        'bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
      Icon: LogIn,
    }
  }

  return {
    category: 'UPDATE',
    label: act.replace(/_/g, ' ') || 'Aktivitas',
    badgeClass:
      'bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
    Icon: ShieldCheck,
  }
}

export function LogAktivitasView({
  currentUser,
  initialLogs = [],
  showNotification,
  showConfirm,
}: LogAktivitasViewProps) {
  const [logs, setLogs] = useState<AuditLogItem[]>(initialLogs)
  const [totalCount, setTotalCount] = useState<number>(initialLogs.length)
  const [maxLimit, setMaxLimit] = useState<number>(1500)
  const [loading, setLoading] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [categoryFilter, setCategoryFilter] = useState<LogCategoryFilter>('ALL')
  const [limit, setLimit] = useState<number>(250)

  const fetchAuditLogs = useCallback(async (takeLimit = limit) => {
    setLoading(true)
    try {
      const res = await fetch(`/api/admin?tab=logs&limit=${takeLimit}&_t=${Date.now()}`, {
        cache: 'no-store',
      })
      const json = await res.json()
      if (json.success && Array.isArray(json.data)) {
        setLogs(json.data)
        if (typeof json.totalCount === 'number') setTotalCount(json.totalCount)
        if (typeof json.maxLimit === 'number') setMaxLimit(json.maxLimit)
      }
    } catch {
      // silent
    } finally {
      setLoading(false)
    }
  }, [limit])

  useEffect(() => {
    fetchAuditLogs(limit)
  }, [fetchAuditLogs, limit])

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return logs.filter((item) => {
      // Pastikan log milik akun SISWA tidak pernah ditampilkan di Log Aktivitas Admin
      if (item.user?.role === 'SISWA') return false
      const meta = classifyLogCategory(item.aktivitas)
      if (categoryFilter !== 'ALL' && meta.category !== categoryFilter) {
        return false
      }
      if (!q) return true
      const detailStr = (item.detail || '').toLowerCase()
      const actStr = (item.aktivitas || '').toLowerCase()
      const userName = (item.user?.name || '').toLowerCase()
      const userLogin = (item.user?.username || '').toLowerCase()
      const userRole = (item.user?.role || '').toLowerCase()
      return (
        detailStr.includes(q) ||
        actStr.includes(q) ||
        userName.includes(q) ||
        userLogin.includes(q) ||
        userRole.includes(q)
      )
    })
  }, [logs, searchQuery, categoryFilter])

  const handleClearOldLogs = () => {
    showConfirm(
      'Bersihkan Log Sistem Lama (> 30 Hari)',
      'Apakah Anda yakin ingin menghapus catatan log sistem admin yang berusia lebih dari 30 hari? Log 30 hari terakhir tetap disimpan dengan aman.',
      async () => {
        try {
          const res = await fetch('/api/admin', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'CLEAR_OLD_AUDIT_LOGS', days: 30 }),
          })
          const json = await res.json()
          if (json.success) {
            showNotification('Berhasil', json.message || 'Log lama berhasil dibersihkan.', 'success')
            fetchAuditLogs(limit)
          } else {
            showNotification('Gagal', json.message || 'Gagal membersihkan log.', 'error')
          }
        } catch {
          showNotification('Error', 'Terjadi kesalahan saat membersihkan log.', 'error')
        }
      },
      'warning',
      'Ya, Bersihkan'
    )
  }

  const formatDateTimeWIB = (iso: string) => {
    try {
      const d = new Date(iso)
      return d.toLocaleString('id-ID', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
        timeZone: 'Asia/Jakarta',
      })
    } catch {
      return iso
    }
  }

  return (
    <div className="space-y-4">
      {/* Header & Penjelasan */}
      <div className="bg-white/95 dark:bg-slate-900/95 border border-slate-200/90 dark:border-slate-800 rounded-xl sm:rounded-2xl p-4 sm:p-5 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
              <History className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0" />
              <span>Log Aktivitas &amp; Audit Sistem Admin</span>
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Mencatat secara otomatis siapa yang membuat, mengubah, mengimpor, memindahkan ke Recycle Bin, memulihkan, atau menghapus data di area Admin &amp; Guru.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => fetchAuditLogs(limit)}
              disabled={loading}
              className="min-h-[44px] px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 transition cursor-pointer touch-manipulation active:scale-95"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Segarkan Log</span>
            </button>

            {currentUser?.role === 'SUPERADMIN' && (
              <button
                type="button"
                onClick={handleClearOldLogs}
                className="min-h-[44px] px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-slate-700 dark:text-slate-200 hover:text-rose-600 border border-slate-200 dark:border-slate-700 text-xs font-bold flex items-center gap-1.5 transition cursor-pointer touch-manipulation active:scale-95"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Bersihkan &gt; 30 Hari</span>
              </button>
            )}
          </div>
        </div>

        {/* Filter & Search Bar */}
        <div className="mt-4 pt-4 border-t border-slate-200/80 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari nama pengguna, topik (mis. INFORMATIKA), ujian, atau jenis aksi..."
              className="w-full min-h-[44px] pl-10 pr-4 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-base sm:text-xs text-slate-900 dark:text-white focus:outline-none focus:border-blue-600"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'ALL', label: 'Semua' },
                { id: 'CREATE', label: 'Buat / Import' },
                { id: 'UPDATE', label: 'Ubah / Edit' },
                { id: 'DELETE', label: 'Hapus / Recycle Bin' },
                { id: 'RESTORE_ARCHIVE', label: 'Pulihkan / Arsip' },
                { id: 'LOGIN_ACCESS', label: 'Login' },
              ] as Array<{ id: LogCategoryFilter; label: string }>
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setCategoryFilter(f.id)}
                className={`min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-bold border transition cursor-pointer touch-manipulation ${
                  categoryFilter === f.id
                    ? 'bg-blue-600 border-blue-600 text-white'
                    : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {f.label}
              </button>
            ))}

            <select
              aria-label="Jumlah maksimal log ditampilkan"
              value={limit}
              onChange={(e) => setLimit(Number(e.target.value))}
              className="min-h-[38px] px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-base sm:text-xs font-bold text-slate-700 dark:text-slate-200"
            >
              <option value={100}>100 Log</option>
              <option value={250}>250 Log</option>
              <option value={500}>500 Log</option>
              <option value={1000}>1000 Log</option>
              <option value={1500}>1500 Log (Maks)</option>
            </select>
          </div>
        </div>
      </div>

      {/* Daftar Tabel Log Aktivitas */}
      <div className="bg-white/95 dark:bg-slate-900/95 border border-slate-200/90 dark:border-slate-800 rounded-xl sm:rounded-2xl overflow-hidden shadow-xs">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
          <span className="font-semibold flex items-center gap-1.5">
            <Filter className="w-3.5 h-3.5 text-blue-600" />
            <span>
              Menampilkan {filteredLogs.length} dari {totalCount} log tersimpan (Batas maks. {maxLimit} log)
            </span>
          </span>
          <span className="font-mono text-[11px]">Zona Waktu: WIB (Asia/Jakarta)</span>
        </div>

        {loading && logs.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
            Memuat riwayat log aktivitas sistem...
          </div>
        ) : filteredLogs.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
            Belum ada catatan aktivitas yang sesuai dengan filter pencarian.
          </div>
        ) : (
          <div className="divide-y divide-slate-200/80 dark:divide-slate-800 max-h-[68dvh] overflow-y-auto custom-scrollbar overscroll-contain">
            {filteredLogs.map((item) => {
              const meta = classifyLogCategory(item.aktivitas)
              const Icon = meta.Icon
              const cleanCode = (item.aktivitas || '').replace(/^ADMIN_AUDIT:/, '')

              return (
                <div
                  key={item.id}
                  className="p-3.5 sm:px-5 sm:py-3.5 hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                >
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <div
                      className={`mt-0.5 p-2 rounded-lg border shrink-0 ${meta.badgeClass}`}
                    >
                      <Icon className="w-4 h-4" />
                    </div>

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${meta.badgeClass}`}
                        >
                          {meta.label}
                        </span>
                        <span className="text-[10px] font-mono text-slate-400 dark:text-slate-500">
                          [{cleanCode}]
                        </span>
                        {item.user && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded-md">
                            <User className="w-3 h-3 text-blue-600 dark:text-blue-400" />
                            <span>{item.user.name}</span>
                            <span className="text-slate-400 font-normal">(@{item.user.username})</span>
                            <span className="text-[10px] text-blue-600 dark:text-blue-400 uppercase">
                              • {item.user.role}
                            </span>
                          </span>
                        )}
                      </div>

                      <p className="text-xs sm:text-sm text-slate-800 dark:text-slate-100 font-medium break-words leading-relaxed">
                        {item.detail || cleanCode}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 text-[11px] font-mono text-slate-500 dark:text-slate-400 shrink-0 self-end sm:self-center">
                    <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <span>{formatDateTimeWIB(item.createdAt)} WIB</span>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

