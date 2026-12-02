'use client'

import React, { useState, useEffect } from 'react'
import {
  Home,
  ChevronRight,
  Edit,
  Trash2,
  RefreshCw,
  Plus,
  Volume2,
  FileSpreadsheet,
  Download,
  ArrowRight,
} from 'lucide-react'
import { MathRenderer } from '@/components/MathRenderer'

interface ModulDaftarViewProps {
  mapelList: any[]
  bankSoalList?: any[] // Alias kompatibilitas
  modulList?: any[]
  selectedMapelId?: string
  onSelectMapel?: (id: string) => void
  onNavigateToTopik?: () => void
  onNavigateToEditor?: (id?: string, soalId?: string) => void
  onNavigateToImport?: () => void
  onRefresh: () => void
  showNotification: (title: string, message: string, type?: any) => void
  showConfirm?: (title: string, message: string, onConfirm: () => void) => void
}

export function ModulDaftarView({
  mapelList,
  bankSoalList,
  modulList = [],
  selectedMapelId: initialSelectedMapelId,
  onSelectMapel,
  onNavigateToTopik,
  onNavigateToEditor,
  onNavigateToImport,
  onRefresh,
  showNotification,
  showConfirm,
}: ModulDaftarViewProps) {
  const items = (mapelList && mapelList.length > 0 ? mapelList : bankSoalList || []).filter(
    (m: any) => m.status !== 'TERHAPUS'
  )

  // Ambil list modul unik
  const rawModulNames = Array.from(
    new Set([
      'SEMUA',
      'Default',
      ...(modulList || []).map((m: any) => m.nama),
      ...(items || []).map((m: any) => m.namaModul || m.modul?.nama).filter(Boolean),
    ])
  )

  const [selectedModul, setSelectedModul] = useState<string>('SEMUA')

  // Topik yang difilter berdasarkan modul terpilih
  const filteredMapelByModul = items.filter((m: any) => {
    if (selectedModul === 'SEMUA') return true
    const itemModul = m.namaModul || m.modul?.nama || 'Default'
    return itemModul.toLowerCase() === selectedModul.toLowerCase()
  })

  const [selectedMapelId, setSelectedMapelId] = useState(
    initialSelectedMapelId || filteredMapelByModul[0]?.id || items[0]?.id || ''
  )
  const [mapelData, setMapelData] = useState<any>(null)
  const [loading, setLoading] = useState(false)

  // Search & Pagination
  const [searchQuery, setSearchQuery] = useState('')
  const [filterTipeSoal, setFilterTipeSoal] = useState('SEMUA')
  const [entriesPerPage, setEntriesPerPage] = useState(10)
  const [currentPage, setCurrentPage] = useState(1)

  // Sync initialSelectedMapelId if changed
  useEffect(() => {
    if (initialSelectedMapelId && initialSelectedMapelId !== selectedMapelId) {
      setSelectedMapelId(initialSelectedMapelId)
    } else if (!selectedMapelId && filteredMapelByModul.length > 0) {
      setSelectedMapelId(filteredMapelByModul[0].id)
    }
  }, [initialSelectedMapelId, items])

  // Sync when modul changes
  useEffect(() => {
    if (filteredMapelByModul.length > 0) {
      const exists = filteredMapelByModul.some((m) => m.id === selectedMapelId)
      if (!exists) {
        setSelectedMapelId(filteredMapelByModul[0].id)
        if (onSelectMapel) onSelectMapel(filteredMapelByModul[0].id)
      }
    }
  }, [selectedModul])

  // Fetch Topic Detail
  useEffect(() => {
    if (selectedMapelId) {
      fetchMapelDetail(selectedMapelId)
    } else if (filteredMapelByModul.length > 0) {
      setSelectedMapelId(filteredMapelByModul[0].id)
    }
  }, [selectedMapelId])

  const fetchMapelDetail = async (id: string) => {
    try {
      setLoading(true)
      const res = await fetch(`/api/guru/soal?mataPelajaranId=${id}`)
      const json = await res.json()
      if (json.success) {
        setMapelData(json.data)
      }
    } catch (err: any) {
      console.error('Fetch mapel detail error:', err)
    } finally {
      setLoading(false)
    }
  }

  const currentTopic = items.find((it) => it.id === selectedMapelId) || mapelData || null
  const totalSoalCount = mapelData?.soalList?.length ?? currentTopic?._count?.soalList ?? currentTopic?.soalList?.length ?? 0
  const topicDisplayName = currentTopic?.nama
    ? `${currentTopic.nama} [${totalSoalCount}]`
    : ''

  // Buka editor Input Soal penuh (sama persis dengan ModulSoalView) dalam mode Edit
  const handleEditInFullEditor = (soal: any) => {
    if (onNavigateToEditor) {
      onNavigateToEditor(selectedMapelId, soal.id)
    }
  }

  // Delete Single Soal
  const handleDeleteSoal = (soalId: string) => {
    const doDelete = async () => {
      try {
        const res = await fetch('/api/guru/soal', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'DELETE_SOAL', soalId, mataPelajaranId: selectedMapelId }),
        })
        const json = await res.json()
        if (json.success) {
          showNotification('Berhasil', 'Butir soal berhasil dihapus', 'success')
          fetchMapelDetail(selectedMapelId)
          onRefresh()
        } else {
          showNotification('Gagal', json.message || 'Gagal menghapus butir soal', 'error')
        }
      } catch (err: any) {
        showNotification('Error', 'Gagal: ' + err.message, 'error')
      }
    }

    if (showConfirm) {
      showConfirm(
        'Hapus Butir Soal?',
        'Apakah Anda yakin ingin menghapus butir soal ini beserta kunci jawabannya?',
        doDelete
      )
    } else if (confirm('Apakah Anda yakin ingin menghapus butir soal ini?')) {
      doDelete()
    }
  }

  // Backup Soal Topik Ini (JSON)
  const handleBackupTopicSoal = async () => {
    if (!selectedMapelId) {
      showNotification('Peringatan', 'Pilih topik terlebih dahulu', 'warning')
      return
    }
    try {
      showNotification('Memproses', 'Menyiapkan cadangan soal topik ini...', 'info')
      const res = await fetch(`/api/admin/backup?type=soal_topik&topikId=${selectedMapelId}`)
      if (!res.ok) throw new Error('Gagal mengunduh backup soal')
      const blob = await res.blob()
      const url = window.URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      const dateStr = new Date().toISOString().slice(0, 10)
      const currentTopic = items.find((m: any) => m.id === selectedMapelId)
      const safeName = (currentTopic?.nama || 'TOPIK').replace(/[^a-zA-Z0-9_-]/g, '_')
      a.download = `CBT_MUHIPO_SOAL_${safeName}_${dateStr}.json`
      document.body.appendChild(a)
      a.click()
      a.remove()
      window.URL.revokeObjectURL(url)
      showNotification('Berhasil', 'File cadangan topik & butir soal berhasil diunduh.', 'success')
    } catch (err: any) {
      showNotification('Gagal', 'Gagal backup: ' + err.message, 'error')
    }
  }

  // Format Tipe Soal Text
  const formatTipeLabel = (tipe: string) => {
    switch (tipe) {
      case 'PG':
        return 'Pilihan Ganda'
      case 'PG_KOMPLEKS':
        return 'Pilihan Ganda Kompleks'
      case 'ISIAN':
        return 'Isian Singkat'
      case 'ESAI':
        return 'Esai / Uraian'
      case 'BENAR_SALAH':
        return 'Benar / Salah'
      case 'BENAR_SALAH_KOMPLEKS':
        return 'Benar / Salah Kompleks'
      case 'MENJODOHKAN':
        return 'Menjodohkan'
      default:
        return tipe
    }
  }

  // Filter & Pagination
  const allSoal = [...(mapelData?.soalList || [])].sort((a: any, b: any) => (a.nomorUrut || 0) - (b.nomorUrut || 0))
  const filteredSoal = allSoal.filter((s: any) => {
    const matchesType = filterTipeSoal === 'SEMUA' || s.tipeSoal === filterTipeSoal
    if (!searchQuery.trim()) return matchesType
    const q = searchQuery.toLowerCase().trim()
    const plainPertanyaan = String(s.pertanyaan || '').replace(/<[^>]+>/g, ' ').toLowerCase()
    const opsiText = Array.isArray(s.opsiJawaban)
      ? s.opsiJawaban.map((o: any) => String(o.konten || '').replace(/<[^>]+>/g, ' ')).join(' ').toLowerCase()
      : ''
    const kunciText = String(s.kunciJawabanTeks || '').toLowerCase()
    const matchesSearch = plainPertanyaan.includes(q) || opsiText.includes(q) || kunciText.includes(q)
    return matchesType && matchesSearch
  })
  const totalPages = Math.max(1, Math.ceil(filteredSoal.length / entriesPerPage))
  const paginatedSoal = filteredSoal.slice((currentPage - 1) * entriesPerPage, currentPage * entriesPerPage)

  return (
    <div className="w-full space-y-4 font-sans text-slate-800 dark:text-slate-100">
      {/* 1. Header Page Title & Breadcrumb */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-200 dark:border-white/10 pb-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-normal text-slate-900 dark:text-white flex items-center gap-2">
            Daftar Soal
            <span className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 font-normal">
              Daftar butir soal dan kunci jawaban berdasarkan Topik Mata Pelajaran
            </span>
          </h1>
        </div>
        <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
          <Home className="w-3.5 h-3.5 text-slate-400" />
          <span>Home</span>
          <ChevronRight className="w-3 h-3 text-slate-400" />
          <span className="font-semibold text-slate-700 dark:text-slate-200">Daftar Soal</span>
        </div>
      </div>

      {/* 2. CARD 1: PILIH MODUL & TOPIK */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-white/10 rounded-md shadow-xs overflow-hidden">
        <div className="px-4 py-2.5 bg-slate-50/70 dark:bg-slate-800/60 border-b border-slate-200/80 dark:border-white/10 flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-800 dark:text-white">Pilih Modul & Topik Mapel</h2>
          {onNavigateToTopik && (
            <button
              type="button"
              onClick={onNavigateToTopik}
              className="text-xs text-blue-600 dark:text-blue-400 hover:underline flex items-center gap-1 cursor-pointer font-medium"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Kelola & Tambah Modul / Topik</span>
            </button>
          )}
        </div>
        <div className="p-4 sm:p-5 space-y-3.5">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
            {/* 1. Pilih Modul */}
            <div className="md:col-span-4 flex flex-col sm:flex-row md:flex-col gap-1.5">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                1. Pilih Modul:
              </label>
              <select
                value={selectedModul}
                onChange={(e) => {
                  setSelectedModul(e.target.value)
                  setCurrentPage(1)
                }}
                className="w-full px-3 py-2 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-white/20 text-xs font-bold text-slate-900 dark:text-white focus:outline-none focus:border-blue-500 shadow-xs"
              >
                {rawModulNames.map((modName) => (
                  <option key={modName} value={modName}>
                    {modName === 'SEMUA' ? '-- Semua Modul --' : `Modul: ${modName}`}
                  </option>
                ))}
              </select>
            </div>

            {/* 2. Pilih Topik dalam Modul */}
            <div className="md:col-span-8 flex flex-col gap-1.5">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                2. Pilih Topik Mata Pelajaran ({filteredMapelByModul.length}):
              </label>
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <select
                  value={selectedMapelId}
                  onChange={(e) => {
                    setSelectedMapelId(e.target.value)
                    if (onSelectMapel) onSelectMapel(e.target.value)
                    setCurrentPage(1)
                  }}
                  className="flex-1 px-3 py-2 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-white/20 text-xs font-bold text-slate-900 dark:text-white focus:outline-none focus:border-blue-500 shadow-xs"
                >
                  {filteredMapelByModul.length === 0 && <option value="">(Belum ada topik pada modul ini)</option>}
                  {filteredMapelByModul.map((bs) => {
                    const soalCount = bs._count?.soalList ?? bs.soalList?.length ?? 0
                    const itemModul = bs.namaModul || bs.modul?.nama || 'Default'
                    const isArchived = bs.status === 'NONAKTIF'
                    return (
                      <option key={bs.id} value={bs.id}>
                        {isArchived ? '[ARSIP] ' : ''}{bs.nama} [{itemModul}] [{soalCount} Soal]
                      </option>
                    )
                  })}
                </select>

                <div className="flex items-center gap-2 shrink-0">
                  {onNavigateToEditor && (
                    <button
                      type="button"
                      onClick={() => onNavigateToEditor(selectedMapelId)}
                      className="px-3.5 py-2 rounded bg-[#337ab7] hover:bg-[#286090] text-white font-bold text-xs transition flex items-center gap-1.5 cursor-pointer shadow-xs"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Input Soal</span>
                    </button>
                  )}
                  {onNavigateToImport && (
                    <button
                      type="button"
                      onClick={onNavigateToImport}
                      className="px-3 py-2 rounded border border-slate-300 dark:border-white/15 bg-white dark:bg-slate-800 hover:bg-slate-50 text-slate-700 dark:text-slate-200 text-xs font-medium flex items-center gap-1.5 cursor-pointer"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
                      <span>Import</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Pilih <strong>Modul</strong> dan <strong>Topik Mapel</strong> untuk mengelola butir-butir soal di dalamnya. Untuk membuat topik atau modul baru, klik <strong>Kelola & Tambah Modul / Topik</strong>.
          </p>
        </div>
      </div>

      {/* 3. CARD 2: DAFTAR SOAL [NAMA TOPIK] */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-white/10 rounded-md shadow-xs overflow-hidden">
        <div className="px-4 py-2.5 bg-slate-50/70 dark:bg-slate-800/60 border-b border-slate-200/80 dark:border-white/10 flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-800 dark:text-white flex items-center gap-2">
            <span>{topicDisplayName ? `Daftar Soal: ${topicDisplayName}` : 'Daftar Butir Soal'}</span>
          </h2>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={handleBackupTopicSoal}
              className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-1 cursor-pointer font-bold"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Backup Soal Topik (.JSON)</span>
            </button>
          </div>
        </div>

        <div className="p-4 sm:p-5 space-y-3">
          {/* Table Top Controls */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-600 dark:text-slate-300">
            <div className="flex items-center gap-1.5">
              <span>Show</span>
              <select
                value={entriesPerPage}
                onChange={(e) => {
                  setEntriesPerPage(Number(e.target.value))
                  setCurrentPage(1)
                }}
                className="px-2 py-1 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-white/20 text-xs focus:outline-none focus:border-blue-500"
              >
                <option value={10}>10</option>
                <option value={25}>25</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
              <span>entries</span>
            </div>

            <div className="flex flex-wrap items-center gap-3 self-end sm:self-auto">
              <div className="flex items-center gap-1.5">
                <span>Filter Jenis:</span>
                <select
                  value={filterTipeSoal}
                  onChange={(e) => {
                    setFilterTipeSoal(e.target.value)
                    setCurrentPage(1)
                  }}
                  className="px-2 py-1 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-white/20 text-xs focus:outline-none focus:border-blue-500 font-medium cursor-pointer"
                >
                  <option value="SEMUA">Semua Jenis ({allSoal.length})</option>
                  <option value="PG">Pilihan Ganda ({allSoal.filter((s: any) => s.tipeSoal === 'PG').length})</option>
                  <option value="PG_KOMPLEKS">PG Kompleks ({allSoal.filter((s: any) => s.tipeSoal === 'PG_KOMPLEKS').length})</option>
                  <option value="BENAR_SALAH">Benar / Salah ({allSoal.filter((s: any) => s.tipeSoal === 'BENAR_SALAH').length})</option>
                  <option value="BENAR_SALAH_KOMPLEKS">Benar / Salah Kompleks ({allSoal.filter((s: any) => s.tipeSoal === 'BENAR_SALAH_KOMPLEKS').length})</option>
                  <option value="MENJODOHKAN">Menjodohkan ({allSoal.filter((s: any) => s.tipeSoal === 'MENJODOHKAN').length})</option>
                  <option value="ISIAN">Isian Singkat ({allSoal.filter((s: any) => s.tipeSoal === 'ISIAN').length})</option>
                  <option value="ESAI">Essay / Uraian ({allSoal.filter((s: any) => s.tipeSoal === 'ESAI').length})</option>
                </select>
              </div>

              <div className="flex items-center gap-1.5">
                <span>Search:</span>
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value)
                    setCurrentPage(1)
                  }}
                  placeholder="Cari teks soal..."
                  className="px-2.5 py-1 rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-white/20 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
                />
              </div>
            </div>
          </div>

          {/* Table */}
          <div className="overflow-x-auto border border-slate-200 dark:border-white/10 rounded">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-100/90 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold border-b border-slate-200 dark:border-white/10">
                  <th className="py-2.5 px-3 w-12 text-center">No. â‡…</th>
                  <th className="py-2.5 px-3 w-32">Tipe Soal</th>
                  <th className="py-2.5 px-3">Soal</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-white/5">
                {loading ? (
                  <tr>
                    <td colSpan={3} className="py-8 text-center text-slate-400">
                      <RefreshCw className="w-5 h-5 animate-spin mx-auto mb-1 text-blue-500" />
                      <span>Memuat daftar butir soal...</span>
                    </td>
                  </tr>
                ) : paginatedSoal.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="py-8 text-center text-slate-400">
                      <div className="space-y-2">
                        <p>{searchQuery ? 'Tidak ada soal yang cocok dengan pencarian.' : 'Belum ada soal pada topik ini.'}</p>
                        {onNavigateToEditor && (
                          <button
                            type="button"
                            onClick={() => onNavigateToEditor(selectedMapelId)}
                            className="px-3.5 py-1.5 rounded bg-blue-600 text-white font-medium text-xs hover:bg-blue-700"
                          >
                            + Tambah Butir Soal Sekarang
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ) : (
                  paginatedSoal.map((soal: any, idx: number) => {
                    const rowNumber = (currentPage - 1) * entriesPerPage + idx + 1
                    const hasAudio = Boolean(soal.mediaAudio)
                    const opsi = soal.opsiJawaban || []

                    return (
                      <tr
                        key={soal.id}
                        className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition"
                      >
                        <td className="py-3 px-3 align-top text-center font-medium text-slate-500 dark:text-slate-400">
                          {rowNumber}
                        </td>
                        <td className="py-3 px-3 align-top">
                          <div className="font-semibold text-slate-700 dark:text-slate-300">
                            {formatTipeLabel(soal.tipeSoal)}
                          </div>
                        </td>
                        <td className="py-3 px-3 align-top space-y-3">
                          {/* Question Header with Edit / Delete Soal Link */}
                          <div className="flex items-start justify-between gap-4">
                            <div className="flex-1 space-y-2">
                              {/* Audio Player if present */}
                              {hasAudio && (
                                <div className="p-2 rounded bg-purple-50 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-800 flex items-center gap-2 max-w-sm">
                                  <Volume2 className="w-4 h-4 text-purple-600 shrink-0" />
                                  <audio controls className="h-7 w-full">
                                    <source src={soal.mediaAudio} />
                                  </audio>
                                </div>
                              )}

                              {/* Question Rich Text / KaTeX Render */}
                              <div className="prose prose-sm dark:prose-invert max-w-none text-xs leading-relaxed text-slate-900 dark:text-white">
                                <MathRenderer content={soal.pertanyaan} />
                              </div>
                            </div>

                            {/* Action Buttons on top right of question */}
                            <div className="flex items-center gap-2 shrink-0 pt-0.5">
                              <button
                                type="button"
                                onClick={() => handleEditInFullEditor(soal)}
                                className="text-xs text-blue-600 dark:text-blue-400 hover:underline flex items-center gap-1 font-medium cursor-pointer touch-manipulation"
                              >
                                <Edit className="w-3 h-3" />
                                <span>Edit Soal</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteSoal(soal.id)}
                                title="Hapus Soal"
                                className="text-xs text-rose-500 hover:text-rose-700 p-1 cursor-pointer touch-manipulation"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>

                          {/* Options / Answers List */}
                          {['PG', 'PG_KOMPLEKS', 'BENAR_SALAH', 'BENAR_SALAH_KOMPLEKS'].includes(soal.tipeSoal) && opsi.length > 0 && (
                            <div className="space-y-1.5 pt-2 border-t border-slate-100 dark:border-white/5">
                              {opsi.map((o: any, oIdx: number) => (
                                <div
                                  key={o.id || oIdx}
                                  className="flex items-start justify-between gap-3 text-xs text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/50 p-1 rounded"
                                >
                                  <div className="flex items-start gap-4 flex-1">
                                    <span className="w-4 font-mono text-slate-400 shrink-0">{oIdx + 1}.</span>
                                    <span
                                      className={`w-14 font-bold shrink-0 ${
                                        o.isBenar
                                          ? 'text-emerald-600 dark:text-emerald-400 font-extrabold'
                                          : 'text-slate-500'
                                      }`}
                                    >
                                      {o.isBenar ? 'Benar' : 'Salah'}
                                    </span>
                                    <div className="flex-1">
                                      <MathRenderer content={o.konten} />
                                    </div>
                                  </div>

                                  <button
                                    type="button"
                                    onClick={() => handleEditInFullEditor(soal)}
                                    className="text-[11px] text-blue-600 dark:text-blue-400 hover:underline flex items-center gap-1 font-medium shrink-0 cursor-pointer touch-manipulation"
                                  >
                                    <Edit className="w-2.5 h-2.5" />
                                    <span>Edit Jawaban</span>
                                  </button>
                                </div>
                              ))}
                            </div>
                          )}

                          {/* Menjodohkan Pairs */}
                          {soal.tipeSoal === 'MENJODOHKAN' && (() => {
                            let pairs: { left: string; right: string }[] = []
                            try {
                              if (soal.matchingData) {
                                pairs = typeof soal.matchingData === 'string' ? JSON.parse(soal.matchingData) : soal.matchingData
                              }
                            } catch {
                              pairs = []
                            }
                            return (
                              <div className="space-y-1.5 pt-2 border-t border-slate-100 dark:border-white/5 text-xs">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-bold text-slate-600 dark:text-slate-400">
                                    Pasangan Menjodohkan ({Array.isArray(pairs) ? pairs.length : 0}):
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => handleEditInFullEditor(soal)}
                                    className="text-[11px] text-blue-600 dark:text-blue-400 hover:underline flex items-center gap-1 font-medium shrink-0 cursor-pointer touch-manipulation"
                                  >
                                    <Edit className="w-2.5 h-2.5" />
                                    <span>Edit Jawaban</span>
                                  </button>
                                </div>
                                {Array.isArray(pairs) && pairs.length > 0 ? (
                                  <div className="space-y-1">
                                    {pairs.map((p, pIdx) => (
                                      <div
                                        key={pIdx}
                                        className="flex flex-wrap items-center gap-2 p-1.5 rounded bg-slate-50 dark:bg-slate-800/50 text-slate-700 dark:text-slate-300"
                                      >
                                        <span className="font-mono text-slate-400">{pIdx + 1}.</span>
                                        <div className="flex-1 min-w-[120px]">
                                          <MathRenderer content={p.left || ''} />
                                        </div>
                                        <ArrowRight className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                                        <div className="flex-1 min-w-[120px]">
                                          <MathRenderer content={p.right || ''} />
                                        </div>
                                      </div>
                                    ))}
                                  </div>
                                ) : (
                                  <p className="text-slate-400 italic">(Pasangan belum diatur)</p>
                                )}
                              </div>
                            )
                          })()}

                          {/* Isian / Esai Key */}
                          {['ISIAN', 'ESAI'].includes(soal.tipeSoal) && (
                            <div className="flex items-start justify-between gap-3 pt-2 border-t border-slate-100 dark:border-white/5 text-xs">
                              <div className="space-y-0.5">
                                <span className="font-bold text-slate-600 dark:text-slate-400">
                                  {soal.tipeSoal === 'ISIAN' ? 'Kunci Isian Singkat:' : 'Rubrik Esai:'}
                                </span>
                                <p className="text-slate-800 dark:text-slate-200">
                                  {soal.kunciJawabanTeks || '(Belum diatur)'}
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={() => handleEditInFullEditor(soal)}
                                className="text-[11px] text-blue-600 dark:text-blue-400 hover:underline flex items-center gap-1 font-medium shrink-0 cursor-pointer touch-manipulation"
                              >
                                <Edit className="w-2.5 h-2.5" />
                                <span>Edit Jawaban</span>
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    )
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Table Footer: Pagination */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-500 dark:text-slate-400 pt-2">
            <div>
              Showing {filteredSoal.length === 0 ? 0 : (currentPage - 1) * entriesPerPage + 1} to{' '}
              {Math.min(currentPage * entriesPerPage, filteredSoal.length)} of {filteredSoal.length} entries
            </div>

            <div className="flex items-center gap-1 self-end sm:self-auto">
              <button
                type="button"
                disabled={currentPage <= 1}
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                className="px-2.5 py-1 rounded border border-slate-300 dark:border-white/10 bg-white dark:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-50"
              >
                Previous
              </button>

              {Array.from({ length: totalPages }).map((_, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => setCurrentPage(i + 1)}
                  className={`w-7 h-7 rounded text-xs font-bold border transition ${
                    currentPage === i + 1
                      ? 'bg-[#337ab7] text-white border-[#2e6da4]'
                      : 'border-slate-300 dark:border-white/10 bg-white dark:bg-slate-800 hover:bg-slate-50'
                  }`}
                >
                  {i + 1}
                </button>
              ))}

              <button
                type="button"
                disabled={currentPage >= totalPages}
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                className="px-2.5 py-1 rounded border border-slate-300 dark:border-white/10 bg-white dark:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-50"
              >
                Next
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
