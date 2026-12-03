'use client'

import React, { useState, useEffect } from 'react'
import { Download, FileSpreadsheet, CheckCircle2, AlertTriangle, Search, Award, TrendingUp, BarChart2 } from 'lucide-react'
import {
  exportRekapHasilToExcel,
  formatDateTimeId,
  formatDurationBetween,
} from '@/lib/rekap-export'
import { MultiTesExportPanel } from './MultiTesExportPanel'

interface TesRekapViewProps {
  ujianList: any[]
  showNotification: (title: string, message: string, type?: any) => void
}

type RekapSortOption =
  | 'NOMOR_ASC'
  | 'NAMA_ASC'
  | 'NAMA_DESC'
  | 'KELAS_ASC'
  | 'KELAS_DESC'
  | 'NILAI_DESC'
  | 'NILAI_ASC'

export function TesRekapView({
  ujianList,
  showNotification,
}: TesRekapViewProps) {
  const [filterStatusTes, setFilterStatusTes] = useState<'ALL' | 'AKTIF' | 'ARSIP'>('ALL')
  const [selectedUjianId, setSelectedUjianId] = useState(ujianList[0]?.id || '')
  const [data, setData] = useState<any>(null)
  const [loading, setLoading] = useState(false)
  const [search, setSearch] = useState('')
  const [selectedKelas, setSelectedKelas] = useState('ALL')
  const [sortBy, setSortBy] = useState<RekapSortOption>('NOMOR_ASC')

  const aktifCount = ujianList.filter((u) => u.status !== 'NONAKTIF').length
  const arsipCount = ujianList.filter((u) => u.status === 'NONAKTIF').length

  const filteredUjianList = ujianList.filter((u) => {
    if (filterStatusTes === 'AKTIF') return u.status !== 'NONAKTIF'
    if (filterStatusTes === 'ARSIP') return u.status === 'NONAKTIF'
    return true
  })

  const fetchRekap = async (ujianId: string) => {
    try {
      setLoading(true)
      const res = await fetch(`/api/guru/koreksi?ujianId=${ujianId}`)
      const json = await res.json()
      if (json.success) {
        setData(json.data)
      }
    } catch (err: any) {
      console.error('Fetch rekap error:', err)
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
      fetchRekap(selectedUjianId)
    } else {
      setData(null)
    }
  }, [selectedUjianId])

  const kkm = Number(data?.activeUjian?.mataPelajaran?.kkm ?? data?.activeUjian?.bankSoal?.kkm ?? 75.0)

  const kelasOptions = Array.from(
    new Set((data?.hasilList || []).map((h: any) => h.siswa?.kelas?.nama).filter(Boolean))
  ).sort()

  const filtered = (data?.hasilList || []).filter((h: any) => {
    const q = search.toLowerCase().trim()
    const matchSearch =
      !q ||
      h.siswa?.name?.toLowerCase().includes(q) ||
      h.siswa?.nomorPeserta?.toLowerCase().includes(q) ||
      h.siswa?.username?.toLowerCase().includes(q)

    const matchKelas = selectedKelas === 'ALL' || h.siswa?.kelas?.nama === selectedKelas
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

  // Statistics calculation
  const totalStudents = filtered.length
  const totalScores = filtered.map((h: any) => Number(h.nilaiTotal) || 0)
  const highestScore = totalScores.length > 0 ? Math.max(...totalScores) : 0
  const lowestScore = totalScores.length > 0 ? Math.min(...totalScores) : 0
  const avgScore = totalScores.length > 0 ? (totalScores.reduce((a: number, b: number) => a + b, 0) / totalScores.length).toFixed(1) : 0
  const passedCount = filtered.filter((h: any) => (Number(h.nilaiTotal) || 0) >= kkm).length
  const passPercentage = totalStudents > 0 ? Math.round((passedCount / totalStudents) * 100) : 0

  const handleExportExcel = async () => {
    if (!filtered.length) {
      showNotification('Informasi', 'Belum ada data nilai untuk diekspor.', 'info')
      return
    }

    try {
      const currentUjian = data?.activeUjian || ujianList.find((u: any) => u.id === selectedUjianId)
      await exportRekapHasilToExcel({
        rows: filtered,
        activeUjian: currentUjian,
        filterKelas: selectedKelas,
        sheetName: 'Rekap_Nilai',
        filePrefix: 'Rekap_Tes',
      })
      showNotification('Berhasil', 'Rekap nilai berhasil diekspor ke Excel.', 'success')
    } catch (err: any) {
      showNotification('Gagal', 'Gagal mengekspor Excel: ' + (err?.message || 'Error'), 'error')
    }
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

  return (
    <div className="space-y-4">
      {/* Header & Selector */}
      <div className="bg-white/85 dark:bg-slate-900/80 border border-slate-200/80 dark:border-white/10 rounded-2xl p-5 shadow-xs backdrop-blur-xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-white flex items-center gap-2">
            <FileSpreadsheet className="w-5 h-5 text-emerald-500" />
            <span>Rekapitulasi Nilai & Laporan Hasil Tes</span>
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Laporan statistik perolehan nilai, persentase ketuntasan KKM, dan ekspor lembar rekap Excel.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <select
            aria-label="Filter Status Tes (Aktif atau Arsip)"
            data-ai-field="filter-status-tes-rekap"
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

          <button
            type="button"
            onClick={handleBackupHasilJson}
            title="Cadangkan detail hasil tes ini ke format JSON"
            className="min-h-[44px] px-3.5 py-2.5 rounded-xl bg-teal-50 hover:bg-teal-100 dark:bg-teal-950/40 dark:hover:bg-teal-900/50 text-teal-700 dark:text-teal-300 font-bold text-xs border border-teal-200 dark:border-teal-800 flex items-center gap-1.5 transition cursor-pointer touch-manipulation"
          >
            <Download className="w-4 h-4" />
            <span>Backup JSON</span>
          </button>

          <button
            type="button"
            onClick={handleExportExcel}
            className="min-h-[44px] px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs flex items-center gap-2 shadow-md shadow-emerald-600/30 transition cursor-pointer shrink-0 touch-manipulation"
          >
            <Download className="w-4 h-4" />
            <span>Unduh Rekap Excel</span>
          </button>
        </div>
      </div>

      <MultiTesExportPanel
        ujianList={filteredUjianList}
        filterKelas={selectedKelas}
        showNotification={showNotification}
      />

      {/* Metric Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3.5">
        <div className="p-4 rounded-2xl bg-white/90 dark:bg-slate-900/85 border border-slate-200/80 dark:border-white/10 shadow-xs backdrop-blur-md">
          <div className="flex items-center justify-between text-xs text-slate-500 font-semibold">
            <span>Rata-Rata Nilai</span>
            <TrendingUp className="w-4 h-4 text-blue-500" />
          </div>
          <div className="mt-2 text-2xl font-black text-blue-600 dark:text-blue-400">{avgScore}</div>
          <span className="text-[10px] text-slate-400 font-semibold">Total {totalStudents} Peserta</span>
        </div>

        <div className="p-4 rounded-2xl bg-white/90 dark:bg-slate-900/85 border border-slate-200/80 dark:border-white/10 shadow-xs backdrop-blur-md">
          <div className="flex items-center justify-between text-xs text-slate-500 font-semibold">
            <span>Nilai Tertinggi</span>
            <Award className="w-4 h-4 text-emerald-500" />
          </div>
          <div className="mt-2 text-2xl font-black text-emerald-600 dark:text-emerald-400">{highestScore}</div>
          <span className="text-[10px] text-slate-400 font-semibold">Nilai Terendah: {lowestScore}</span>
        </div>

        <div className="p-4 rounded-2xl bg-white/90 dark:bg-slate-900/85 border border-slate-200/80 dark:border-white/10 shadow-xs backdrop-blur-md">
          <div className="flex items-center justify-between text-xs text-slate-500 font-semibold">
            <span>Total Peserta</span>
            <CheckCircle2 className="w-4 h-4 text-purple-500" />
          </div>
          <div className="mt-2 text-2xl font-black text-purple-600 dark:text-purple-400">
            {totalStudents} <span className="text-xs text-slate-400 font-semibold">Siswa</span>
          </div>
          <span className="text-[10px] text-slate-400 font-semibold">Telah Mengerjakan Tes</span>
        </div>
      </div>

      {/* Filter, Sort & Search */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
        <div className="relative sm:col-span-2">
          <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari siswa atau username..."
            className="w-full min-h-[44px] pl-10 pr-4 py-2.5 rounded-xl bg-white/90 dark:bg-slate-900/90 border border-slate-200/80 dark:border-white/10 text-base sm:text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:border-blue-500"
          />
        </div>

        <div>
          <select
            aria-label="Filter Kelas Rekap"
            value={selectedKelas}
            onChange={(e) => setSelectedKelas(e.target.value)}
            className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-white/90 dark:bg-slate-900/90 border border-slate-200/80 dark:border-white/10 text-base sm:text-xs font-semibold text-slate-900 dark:text-white focus:outline-none focus:border-blue-500 cursor-pointer"
          >
            <option value="ALL">Semua Kelas ({data?.hasilList?.length || 0})</option>
            {kelasOptions.map((k: any) => (
              <option key={k} value={k}>
                Kelas {k} ({data?.hasilList?.filter((p: any) => p.siswa?.kelas?.nama === k).length || 0})
              </option>
            ))}
          </select>
        </div>

        <div>
          <select
            aria-label="Urutkan Rekap Hasil Tes"
            data-ai-field="sort-rekap-hasil-tes"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as RekapSortOption)}
            className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-white/90 dark:bg-slate-900/90 border border-slate-200/80 dark:border-white/10 text-base sm:text-xs font-semibold text-slate-900 dark:text-white focus:outline-none focus:border-blue-500 cursor-pointer"
          >
            <option value="NOMOR_ASC">Urutkan: Nomor Peserta (A–Z)</option>
            <option value="KELAS_ASC">Urutkan: Kelas (A–Z)</option>
            <option value="KELAS_DESC">Urutkan: Kelas (Z–A)</option>
            <option value="NAMA_ASC">Urutkan: Alfabet Nama (A–Z)</option>
            <option value="NAMA_DESC">Urutkan: Alfabet Nama (Z–A)</option>
            <option value="NILAI_DESC">Urutkan: Poin Tertinggi → Terendah</option>
            <option value="NILAI_ASC">Urutkan: Poin Terendah → Tertinggi</option>
          </select>
        </div>
      </div>

      {/* Table */}
      <div className="bg-white/85 dark:bg-slate-900/80 border border-slate-200/80 dark:border-white/10 rounded-2xl overflow-hidden shadow-sm backdrop-blur-xl">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs text-slate-700 dark:text-slate-300">
            <thead className="bg-slate-100/90 dark:bg-slate-950/90 text-slate-600 dark:text-slate-400 border-b border-slate-200 dark:border-white/10 font-bold uppercase tracking-wider text-[11px]">
              <tr>
                <th className="py-3.5 px-4">No</th>
                <th className="py-3.5 px-4">Nomor Peserta</th>
                <th className="py-3.5 px-4">Nama Lengkap Siswa</th>
                <th className="py-3.5 px-4">Kelas</th>
                <th className="py-3.5 px-4">Waktu Masuk</th>
                <th className="py-3.5 px-4">Waktu Selesai</th>
                <th className="py-3.5 px-4">Durasi</th>
                <th className="py-3.5 px-4 text-center">Benar / Salah / Kosong</th>
                <th className="py-3.5 px-4 text-center">Poin PG</th>
                <th className="py-3.5 px-4 text-center">Poin Esai</th>
                <th className="py-3.5 px-4 text-center">Poin Total</th>
                <th className="py-3.5 px-4 text-center">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/60 dark:divide-white/5">
              {loading ? (
                <tr>
                  <td colSpan={12} className="text-center py-12 text-slate-400">
                    Memuat rekapitulasi nilai...
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={12} className="text-center py-12 text-slate-400">
                    Tidak ada data nilai peserta untuk filter ini.
                  </td>
                </tr>
              ) : (
                filtered.map((p: any, idx: number) => {
                  return (
                    <tr key={p.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition">
                      <td className="py-3.5 px-4 font-medium text-slate-400">{idx + 1}</td>
                      <td className="py-3.5 px-4 font-mono font-bold text-blue-600 dark:text-blue-400">
                        {p.siswa?.nomorPeserta || p.siswa?.username || '-'}
                      </td>
                      <td className="py-3.5 px-4 font-bold text-slate-900 dark:text-white">
                        {p.siswa?.name || '-'}
                      </td>
                      <td className="py-3.5 px-4 font-semibold text-slate-600 dark:text-slate-300">
                        {p.kelas || p.siswa?.kelas?.nama || '-'}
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
                      <td className="py-3.5 px-4 text-center font-mono font-bold text-emerald-600 dark:text-emerald-400">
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
                        <span className="px-2.5 py-1 rounded-full text-[10.5px] font-bold bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800">
                          {p.status || 'SELESAI'}
                        </span>
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
