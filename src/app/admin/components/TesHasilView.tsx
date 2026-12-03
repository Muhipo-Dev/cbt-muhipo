'use client'

import React, { useState, useEffect } from 'react'
import { RotateCcw, Search, Award, Download, FileSpreadsheet, ArrowUpDown } from 'lucide-react'
import {
  exportRekapHasilToExcel,
  formatDateTimeId,
  formatDurationBetween,
} from '@/lib/rekap-export'
import { MultiTesExportPanel } from './MultiTesExportPanel'

interface TesHasilViewProps {
  ujianList: any[]
  showNotification: (title: string, message: string, type?: any) => void
  showConfirm: (title: string, message: string, onConfirm: () => void) => void
}

type SortOption =
  | 'NILAI_DESC'
  | 'NILAI_ASC'
  | 'KELAS_ASC'
  | 'KELAS_DESC'
  | 'NAMA_ASC'
  | 'NAMA_DESC'
  | 'NOMOR_ASC'

export function TesHasilView({
  ujianList,
  showNotification,
  showConfirm,
}: TesHasilViewProps) {
  const [filterStatusTes, setFilterStatusTes] = useState<'ALL' | 'AKTIF' | 'ARSIP'>('ALL')
  const [selectedUjianId, setSelectedUjianId] = useState(ujianList[0]?.id || '')
  const [data, setData] = useState<any>(null)
  const [loading, setLoading] = useState(false)
  const [regrading, setRegrading] = useState(false)
  const [search, setSearch] = useState('')
  const [filterKelas, setFilterKelas] = useState('ALL')
  const [sortBy, setSortBy] = useState<SortOption>('NILAI_DESC')

  const aktifCount = ujianList.filter((u) => u.status !== 'NONAKTIF').length
  const arsipCount = ujianList.filter((u) => u.status === 'NONAKTIF').length

  const filteredUjianList = ujianList.filter((u) => {
    if (filterStatusTes === 'AKTIF') return u.status !== 'NONAKTIF'
    if (filterStatusTes === 'ARSIP') return u.status === 'NONAKTIF'
    return true
  })

  const fetchHasil = async (ujianId: string) => {
    try {
      setLoading(true)
      const res = await fetch(`/api/guru/koreksi?ujianId=${ujianId}`)
      const json = await res.json()
      if (json.success) {
        setData(json.data)
      }
    } catch (err: any) {
      console.error('Fetch hasil error:', err)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (filteredUjianList.length === 0) {
      if (selectedUjianId !== '') setSelectedUjianId('')
      setData(null)
      return
    }
    if (!selectedUjianId || !filteredUjianList.some((u) => u.id === selectedUjianId)) {
      setSelectedUjianId(filteredUjianList[0].id)
    }
  }, [filteredUjianList, selectedUjianId])

  useEffect(() => {
    if (selectedUjianId) {
      fetchHasil(selectedUjianId)
    } else {
      setData(null)
    }
  }, [selectedUjianId])

  // Hitung Ulang Nilai Massal oleh Admin (tanpa menghapus jawaban siswa)
  const handleRecalculateUjian = () => {
    if (!selectedUjianId || regrading) return
    const currentUjian = data?.activeUjian || ujianList.find((u: any) => u.id === selectedUjianId)
    showConfirm(
      'Hitung Ulang Nilai Ujian',
      `Hitung ulang nilai seluruh peserta pada "${currentUjian?.judul || 'ujian ini'}" sesuai kunci jawaban terbaru? Jawaban siswa tidak akan dihapus.`,
      async () => {
        try {
          setRegrading(true)
          const res = await fetch('/api/guru/koreksi', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'AUTO_GRADE_UJIAN',
              ujianId: selectedUjianId,
            }),
          })
          const json = await res.json()
          if (json.success) {
            showNotification(
              'Hitung Ulang Berhasil',
              json.message || `Nilai ${json.gradedCount || 0} peserta berhasil dihitung ulang.`,
              'success'
            )
            await fetchHasil(selectedUjianId)
          } else {
            showNotification('Gagal', json.message || 'Gagal menghitung ulang nilai.', 'error')
          }
        } catch (err: any) {
          showNotification('Gagal', 'Terjadi kesalahan: ' + err.message, 'error')
        } finally {
          setRegrading(false)
        }
      }
    )
  }

  // Backup Hasil Tes (JSON)
  const handleBackupHasilJson = async () => {
    try {
      showNotification('Memproses', 'Menyiapkan cadangan hasil ujian & jawaban siswa...', 'info')
      const param = selectedUjianId ? `?type=hasil_tes&ujianId=${selectedUjianId}` : '?type=hasil_tes'
      const res = await fetch(`/api/admin/backup${param}`)
      if (!res.ok) throw new Error('Gagal mengunduh backup hasil')

      const blob = await res.blob()
      const url = window.URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      const dateStr = new Date().toISOString().slice(0, 10)
      const currentUjian = ujianList.find((u: any) => u.id === selectedUjianId)
      const safeKode = (currentUjian?.kodeUjian || 'TES').replace(/[^a-zA-Z0-9_-]/g, '_')
      a.download = `CBT_MUHIPO_HASIL_${safeKode}_${dateStr}.json`
      document.body.appendChild(a)
      a.click()
      a.remove()
      window.URL.revokeObjectURL(url)

      showNotification('Berhasil', 'File cadangan hasil tes (.json) berhasil diunduh.', 'success')
    } catch (err: any) {
      showNotification('Gagal', 'Gagal backup: ' + err.message, 'error')
    }
  }

  // Ekspor Hasil Tes ke Excel (.xlsx)
  const handleExportExcel = async () => {
    if (!filtered.length) {
      showNotification('Informasi', 'Belum ada data hasil tes untuk diekspor.', 'info')
      return
    }

    try {
      const currentUjian = data?.activeUjian || ujianList.find((u: any) => u.id === selectedUjianId)
      await exportRekapHasilToExcel({
        rows: filtered,
        activeUjian: currentUjian,
        filterKelas,
        sheetName: 'Hasil_Tes',
        filePrefix: 'Hasil_Tes',
      })
      showNotification('Berhasil', 'Hasil tes berhasil diekspor ke Excel.', 'success')
    } catch (err: any) {
      showNotification('Gagal', 'Gagal mengekspor Excel: ' + (err?.message || 'Error'), 'error')
    }
  }

  const handleResetPeserta = (p: any) => {
    showConfirm(
      'Reset Status Ujian Peserta?',
      `Apakah Anda yakin ingin mereset ujian ${p.siswa?.name}? Status ujian akan kembali ke "BELUM MULAI" dan jawaban sebelumnya akan dikosongkan agar siswa dapat mengulang dari awal.`,
      async () => {
        try {
          const res = await fetch('/api/admin', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'RESET_PESERTA_UJIAN',
              pesertaUjianId: p.id,
            }),
          })
          const json = await res.json()
          if (json.success) {
            showNotification('Berhasil Direset', json.message || 'Status pengerjaan siswa berhasil direset.', 'success')
            fetchHasil(selectedUjianId)
          } else {
            showNotification('Gagal', json.message || 'Gagal mereset status peserta', 'error')
          }
        } catch (err: any) {
          showNotification('Error', 'Gagal: ' + err.message, 'error')
        }
      }
    )
  }

  // Get distinct classes in results
  const kelasOptions = Array.from(
    new Set((data?.hasilList || []).map((h: any) => h.siswa?.kelas?.nama).filter(Boolean))
  ).sort()

  const filtered = (data?.hasilList || []).filter((h: any) => {
    const q = search.toLowerCase().trim()
    const matchSearch =
      !q ||
      h.siswa?.name?.toLowerCase().includes(q) ||
      h.siswa?.username?.toLowerCase().includes(q) ||
      h.siswa?.nomorPeserta?.toLowerCase().includes(q) ||
      h.siswa?.kelas?.nama?.toLowerCase().includes(q)

    const matchKelas = filterKelas === 'ALL' || (h.siswa?.kelas?.nama || h.kelas) === filterKelas
    return matchSearch && matchKelas
  }).sort((a: any, b: any) => {
    const nilaiA = Number(a.nilaiTotal ?? 0)
    const nilaiB = Number(b.nilaiTotal ?? 0)
    const noA = String(a.siswa?.nomorPeserta || a.siswa?.username || '')
    const noB = String(b.siswa?.nomorPeserta || b.siswa?.username || '')
    const namaA = String(a.siswa?.name || '')
    const namaB = String(b.siswa?.name || '')
    const kelasA = String(a.siswa?.kelas?.nama || a.kelas || '')
    const kelasB = String(b.siswa?.kelas?.nama || b.kelas || '')

    if (sortBy === 'NILAI_DESC') {
      if (nilaiB !== nilaiA) return nilaiB - nilaiA
      return noA.localeCompare(noB, 'id', { numeric: true, sensitivity: 'base' })
    }
    if (sortBy === 'NILAI_ASC') {
      if (nilaiA !== nilaiB) return nilaiA - nilaiB
      return noA.localeCompare(noB, 'id', { numeric: true, sensitivity: 'base' })
    }
    if (sortBy === 'KELAS_ASC') {
      const cmp = kelasA.localeCompare(kelasB, 'id', { numeric: true, sensitivity: 'base' })
      if (cmp !== 0) return cmp
      return namaA.localeCompare(namaB, 'id', { sensitivity: 'base' })
    }
    if (sortBy === 'KELAS_DESC') {
      const cmp = kelasB.localeCompare(kelasA, 'id', { numeric: true, sensitivity: 'base' })
      if (cmp !== 0) return cmp
      return namaA.localeCompare(namaB, 'id', { sensitivity: 'base' })
    }
    if (sortBy === 'NAMA_ASC') {
      return namaA.localeCompare(namaB, 'id', { sensitivity: 'base' })
    }
    if (sortBy === 'NAMA_DESC') {
      return namaB.localeCompare(namaA, 'id', { sensitivity: 'base' })
    }
    return noA.localeCompare(noB, 'id', { numeric: true, sensitivity: 'base' })
  })

  return (
    <div className="space-y-4">
      {/* Header & Selector */}
      <div className="bg-white/85 dark:bg-slate-900/80 border border-slate-200/80 dark:border-white/10 rounded-2xl p-5 shadow-xs backdrop-blur-xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-white flex items-center gap-2">
            <Award className="w-5 h-5 text-blue-500" />
            <span>Hasil & Lembar Pengerjaan Tes Peserta</span>
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Daftar perolehan nilai, status pengerjaan ujian, dan opsi reset pengerjaan per siswa.
          </p>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <button
            type="button"
            onClick={handleRecalculateUjian}
            disabled={regrading || !selectedUjianId}
            data-ai-action="recalculate-ujian"
            title="Hitung ulang nilai seluruh peserta sesuai kunci jawaban terbaru tanpa menghapus jawaban"
            className="min-h-[44px] px-3.5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-bold text-xs shadow-sm flex items-center gap-1.5 transition cursor-pointer touch-manipulation active:scale-[0.98]"
          >
            <RotateCcw className={`w-4 h-4 ${regrading ? 'animate-spin' : ''}`} />
            <span>{regrading ? 'Menghitung Ulang...' : 'Hitung Ulang Nilai'}</span>
          </button>

          <button
            type="button"
            onClick={handleExportExcel}
            title="Ekspor rincian hasil tes peserta ke file Excel (.xlsx)"
            className="min-h-[44px] px-3.5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-sm flex items-center gap-1.5 transition cursor-pointer touch-manipulation active:scale-[0.98]"
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>Ekspor Excel</span>
          </button>

          <button
            type="button"
            onClick={handleBackupHasilJson}
            title="Cadangkan seluruh lembar pengerjaan & hasil tes ini ke format JSON"
            className="min-h-[44px] px-3.5 py-2.5 rounded-xl bg-teal-50 hover:bg-teal-100 dark:bg-teal-950/40 dark:hover:bg-teal-900/50 text-teal-700 dark:text-teal-300 font-bold text-xs border border-teal-200 dark:border-teal-800 flex items-center gap-1.5 transition cursor-pointer touch-manipulation active:scale-[0.98]"
          >
            <Download className="w-4 h-4" />
            <span>Backup Hasil (.JSON)</span>
          </button>

          <select
            aria-label="Filter Status Tes (Aktif atau Arsip)"
            data-ai-field="filter-status-tes-hasil"
            value={filterStatusTes}
            onChange={(e) => setFilterStatusTes(e.target.value as 'ALL' | 'AKTIF' | 'ARSIP')}
            className="min-h-[44px] px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-600 text-base sm:text-xs font-bold text-slate-900 dark:text-white focus:outline-none focus:border-blue-500 cursor-pointer"
          >
            <option value="ALL">Semua Tes ({ujianList.length})</option>
            <option value="AKTIF">Tes Aktif ({aktifCount})</option>
            <option value="ARSIP">Tes Arsip ({arsipCount})</option>
          </select>

          <select
            aria-label="Pilih Jadwal Tes"
            value={selectedUjianId}
            onChange={(e) => setSelectedUjianId(e.target.value)}
            className="min-h-[44px] px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-600 text-base sm:text-xs font-bold text-slate-900 dark:text-white focus:outline-none focus:border-blue-500 cursor-pointer"
          >
            {filteredUjianList.length === 0 ? (
              <option value="">Tidak ada tes pada kategori ini</option>
            ) : (
              filteredUjianList.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.status === 'NONAKTIF' ? `[Arsip] ${u.judul}` : u.judul}
                </option>
              ))
            )}
          </select>
        </div>
      </div>

      <MultiTesExportPanel
        ujianList={filteredUjianList}
        filterKelas={filterKelas}
        showNotification={showNotification}
      />

      {/* Filter, Sort & Search Bar */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
        <div className="relative sm:col-span-2">
          <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari nama siswa, username, atau group..."
            className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-white/90 dark:bg-slate-900/90 border border-slate-200/80 dark:border-white/10 text-base sm:text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:border-blue-500"
          />
        </div>

        <div>
          <select
            aria-label="Filter Group atau Kelas"
            value={filterKelas}
            onChange={(e) => setFilterKelas(e.target.value)}
            className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-white/90 dark:bg-slate-900/90 border border-slate-200/80 dark:border-white/10 text-base sm:text-xs font-semibold text-slate-900 dark:text-white focus:outline-none focus:border-blue-500 cursor-pointer"
          >
            <option value="ALL">Semua Group / Kelas</option>
            {kelasOptions.map((k: any) => (
              <option key={k} value={k}>
                Group: {k}
              </option>
            ))}
          </select>
        </div>

        <div>
          <select
            aria-label="Urutkan Hasil Tes"
            data-ai-field="sort-hasil-tes"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortOption)}
            className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-white/90 dark:bg-slate-900/90 border border-slate-200/80 dark:border-white/10 text-base sm:text-xs font-semibold text-slate-900 dark:text-white focus:outline-none focus:border-blue-500 cursor-pointer"
          >
            <option value="NILAI_DESC">Urutkan: Poin Tertinggi → Terendah</option>
            <option value="NILAI_ASC">Urutkan: Poin Terendah → Tertinggi</option>
            <option value="KELAS_ASC">Urutkan: Kelas (A–Z)</option>
            <option value="KELAS_DESC">Urutkan: Kelas (Z–A)</option>
            <option value="NAMA_ASC">Urutkan: Alfabet Nama (A–Z)</option>
            <option value="NAMA_DESC">Urutkan: Alfabet Nama (Z–A)</option>
            <option value="NOMOR_ASC">Urutkan: Nomor Peserta (A–Z)</option>
          </select>
        </div>
      </div>

      {/* Table */}
      <div className="bg-white/85 dark:bg-slate-900/80 border border-slate-200/80 dark:border-white/10 rounded-2xl overflow-hidden shadow-sm backdrop-blur-xl">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs text-slate-700 dark:text-slate-300">
            <thead className="bg-slate-100/90 dark:bg-slate-950/90 text-slate-600 dark:text-slate-400 border-b border-slate-200 dark:border-white/10 font-bold uppercase tracking-wider text-[11px]">
              <tr>
                <th className="py-3.5 px-4">Nomor Peserta</th>
                <th className="py-3.5 px-4">Nama Peserta</th>
                <th className="py-3.5 px-4">Kelas</th>
                <th className="py-3.5 px-4">Waktu Masuk</th>
                <th className="py-3.5 px-4">Waktu Selesai</th>
                <th className="py-3.5 px-4">Durasi</th>
                <th className="py-3.5 px-4 text-center">Benar / Salah / Kosong</th>
                <th className="py-3.5 px-4 text-center">Poin PG</th>
                <th className="py-3.5 px-4 text-center">Poin Esai</th>
                <th className="py-3.5 px-4 text-center">
                  <button
                    type="button"
                    onClick={() => setSortBy((prev) => (prev === 'NILAI_DESC' ? 'NILAI_ASC' : 'NILAI_DESC'))}
                    className="inline-flex items-center gap-1 font-bold uppercase tracking-wider hover:text-blue-600 dark:hover:text-blue-400 transition cursor-pointer touch-manipulation"
                    title="Klik untuk mengurutkan berdasarkan Poin Total"
                  >
                    <span>Poin Total</span>
                    <ArrowUpDown className="w-3.5 h-3.5" />
                  </button>
                </th>
                <th className="py-3.5 px-4 text-center">Status Pengerjaan</th>
                <th className="py-3.5 px-4 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/60 dark:divide-white/5">
              {loading ? (
                <tr>
                  <td colSpan={12} className="text-center py-12 text-slate-400">
                    Memuat hasil tes...
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={12} className="text-center py-12 text-slate-400">
                    Tidak ada data pengerjaan peserta yang ditemukan.
                  </td>
                </tr>
              ) : (
                filtered.map((p: any) => (
                  <tr key={p.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition">
                    <td className="py-3.5 px-4 font-mono font-bold text-blue-600 dark:text-blue-400">
                      {p.siswa?.nomorPeserta || p.siswa?.username || '-'}
                    </td>
                    <td className="py-3.5 px-4 font-bold text-slate-900 dark:text-white">
                      {p.siswa?.name || '-'}
                    </td>
                    <td className="py-3.5 px-4 text-slate-600 dark:text-slate-300">
                      {p.siswa?.kelas?.nama || '-'}
                    </td>
                    <td className="py-3.5 px-4 text-[11px] font-mono text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {formatDateTimeId(p.waktuMulai)}
                    </td>
                    <td className="py-3.5 px-4 text-[11px] font-mono text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {formatDateTimeId(p.waktuSelesai)}
                    </td>
                    <td className="py-3.5 px-4 text-[11px] font-semibold text-slate-700 dark:text-slate-200 whitespace-nowrap">
                      {formatDurationBetween(p.waktuMulai, p.waktuSelesai)}
                    </td>
                    <td className="py-3.5 px-4 text-center whitespace-nowrap">
                      <div className="inline-flex items-center gap-1 text-[11px] font-mono font-bold">
                        <span title="Benar" className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                          B:{p.jumlahBenar ?? 0}
                        </span>
                        {(p.jumlahSebagian ?? 0) > 0 && (
                          <span title="Benar Sebagian" className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300">
                            P:{p.jumlahSebagian}
                          </span>
                        )}
                        <span title="Salah" className="px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-700 dark:text-rose-300">
                          S:{p.jumlahSalah ?? 0}
                        </span>
                        <span title="Kosong / Tidak Dijawab" className="px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                          K:{p.jumlahKosong ?? 0}
                        </span>
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-center font-bold text-slate-700 dark:text-slate-300">
                      {p.nilaiPG ?? 0}
                    </td>
                    <td className="py-3.5 px-4 text-center font-bold text-slate-700 dark:text-slate-300">
                      {p.nilaiEsai ?? 0}
                    </td>
                    <td className="py-3.5 px-4 text-center">
                      <span className="font-mono font-black text-sm text-blue-600 dark:text-blue-400">
                        {p.nilaiTotal ?? 0}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-center">
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[10px] font-extrabold border ${
                          p.status === 'SELESAI'
                            ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30'
                            : p.status === 'SEDANG_MENGERJAKAN'
                            ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30'
                            : 'bg-slate-100 text-slate-500 dark:bg-slate-800'
                        }`}
                      >
                        {p.status}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => handleResetPeserta(p)}
                        className="min-h-[44px] px-2.5 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-800 text-[11px] font-bold hover:bg-rose-100 transition cursor-pointer touch-manipulation flex items-center gap-1 ml-auto"
                        title="Reset status ujian siswa"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Reset Ujian</span>
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
