'use client'

import React, { useState } from 'react'
import {
  Plus,
  Edit,
  Trash2,
  Calendar,
  Search,
  Clock,
  Archive,
  ArchiveRestore,
  Users,
  Download,
  FileSpreadsheet,
} from 'lucide-react'
import * as XLSX from 'xlsx'

interface TesDaftarViewProps {
  jadwalList: any[]
  mapelList?: any[]
  bankSoalList?: any[] // Alias kompatibilitas
  kelasList: any[]
  onNavigateToTambah: () => void
  onRefresh: () => void
  showNotification: (title: string, message: string, type?: any) => void
  showConfirm: (title: string, message: string, onConfirm: () => void) => void
}

const formatLocalDatetime = (date: Date = new Date()) => {
  const pad = (n: number) => n.toString().padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function TesDaftarView({
  jadwalList,
  mapelList,
  bankSoalList,
  kelasList,
  onNavigateToTambah,
  onRefresh,
  showNotification,
  showConfirm,
}: TesDaftarViewProps) {
  const itemsMapel = (mapelList && mapelList.length > 0 ? mapelList : (bankSoalList || [])).filter(
    (m: any) => m.status !== 'TERHAPUS'
  )
  const [search, setSearch] = useState('')
  const [filterStatus, setFilterStatus] = useState('ALL')
  const generateJudulTes = (mapelItem: any) => {
    if (!mapelItem) return ''
    const modulName = (mapelItem.namaModul || mapelItem.modul?.nama || 'Ujian CBT').trim()
    const cleanModul = modulName.toLowerCase() === 'default' ? 'Penilaian' : modulName
    const mapelName = (mapelItem.nama || 'Mata Pelajaran').trim()
    const tingkatStr = mapelItem.tingkat ? `Kelas ${mapelItem.tingkat}` : ''
    return [cleanModul, mapelName, tingkatStr].filter(Boolean).join(' - ')
  }

  const [filterModul, setFilterModul] = useState('SEMUA')
  const [filterTanggal, setFilterTanggal] = useState('')
  const [sortBy, setSortBy] = useState<
    'TERBARU' | 'TERLAMA' | 'TANGGAL_DESC' | 'TANGGAL_ASC' | 'JAM_ASC' | 'JAM_DESC' | 'JUDUL_ASC' | 'JUDUL_DESC'
  >('TERBARU')
  const [entriesPerPage, setEntriesPerPage] = useState(12)
  const [currentPage, setCurrentPage] = useState(1)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [showEditModal, setShowEditModal] = useState(false)
  const [editingUjian, setEditingUjian] = useState<any>(null)
  const [editForm, setEditForm] = useState({
    ujianId: '',
    kodeUjian: '',
    judul: '',
    deskripsi: '',
    mataPelajaranId: '',
    durasiMenit: 90,
    minSoal: '' as string | number,
    maxSoal: '' as string | number,
    minJawaban: '' as string | number,
    waktuMulai: '',
    waktuSelesai: '',
    lockBrowser: true,
    modePenilaian: 'POIN_SOAL',
    acakSoal: true,
    acakOpsi: true,
    tampilkanHasil: false,
    status: 'DIJADWALKAN',
    kelasIds: [] as string[],
  })
  const [saving, setSaving] = useState(false)

  const handleOpenEdit = (u: any) => {
    setEditingUjian(u)
    setEditForm({
      ujianId: u.id,
      kodeUjian: u.kodeUjian,
      judul: u.judul,
      deskripsi: u.deskripsi || '',
      mataPelajaranId: u.mataPelajaranId || u.bankSoalId,
      durasiMenit: u.durasiMenit,
      minSoal: u.minSoal ?? '',
      maxSoal: u.maxSoal ?? '',
      minJawaban: u.minJawaban ?? '',
      waktuMulai: u.waktuMulai ? formatLocalDatetime(new Date(u.waktuMulai)) : '',
      waktuSelesai: u.waktuSelesai ? formatLocalDatetime(new Date(u.waktuSelesai)) : '',
      lockBrowser: u.lockBrowser !== false,
      modePenilaian: u.modePenilaian === 'POIN_SOAL' ? 'POIN_SOAL' : 'SKALA_100',
      acakSoal: u.acakSoal !== false,
      acakOpsi: u.acakOpsi !== false,
      tampilkanHasil: u.tampilkanHasil === true,
      status: u.status,
      kelasIds: u.ujianKelas ? u.ujianKelas.map((uk: any) => uk.kelasId) : [],
    })
    setShowEditModal(true)
  }

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault()

    if (editForm.waktuMulai && editForm.waktuSelesai) {
      const startDt = new Date(editForm.waktuMulai)
      const endDt = new Date(editForm.waktuSelesai)
      const durasiNum = Number(editForm.durasiMenit) || 90

      if (durasiNum <= 0) {
        showNotification('Peringatan', 'Durasi pengerjaan harus lebih besar dari 0 menit.', 'warning')
        return
      }

      if (endDt <= startDt) {
        showNotification('Waktu Tidak Sinkron', 'Jadwal waktu selesai harus setelah waktu mulai.', 'warning')
        return
      }

      const rentangMenit = Math.floor((endDt.getTime() - startDt.getTime()) / (1000 * 60))
      if (rentangMenit > 1440) {
        showNotification(
          'Waktu Tidak Sinkron',
          'Jadwal pengerjaan tidak boleh lebih dari 1 hari (maksimal 24 jam).',
          'warning'
        )
        return
      }
      if (rentangMenit < durasiNum) {
        showNotification(
          'Waktu Tidak Sinkron',
          `Rentang waktu ujian (${rentangMenit} menit) lebih kecil dari durasi pengerjaan (${durasiNum} menit). Jadwal selesai minimal harus ${durasiNum} menit setelah waktu mulai.`,
          'warning'
        )
        return
      }
    }

    const parsedMinSoal = editForm.minSoal !== '' && editForm.minSoal !== null ? parseInt(String(editForm.minSoal), 10) : null
    const parsedMaxSoal = editForm.maxSoal !== '' && editForm.maxSoal !== null ? parseInt(String(editForm.maxSoal), 10) : null
    const parsedMinJawaban =
      editForm.minJawaban !== '' && editForm.minJawaban !== null && String(editForm.minJawaban).trim() !== '0'
        ? parseInt(String(editForm.minJawaban), 10)
        : null

    if (
      (parsedMinSoal !== null && (!Number.isFinite(parsedMinSoal) || parsedMinSoal < 1)) ||
      (parsedMaxSoal !== null && (!Number.isFinite(parsedMaxSoal) || parsedMaxSoal < 1)) ||
      (parsedMinJawaban !== null && (!Number.isFinite(parsedMinJawaban) || parsedMinJawaban < 1))
    ) {
      showNotification('Kuota Tidak Valid', 'Kuota soal (min/max) dan minimal wajib dijawab harus bernilai minimal 1.', 'warning')
      return
    }
    if (parsedMinSoal !== null && parsedMaxSoal !== null && parsedMinSoal > parsedMaxSoal) {
      showNotification(
        'Kuota Soal Tidak Sinkron',
        `Minimal soal ditampilkan (${parsedMinSoal}) tidak boleh lebih besar daripada maksimal soal ditampilkan (${parsedMaxSoal}).`,
        'warning'
      )
      return
    }
    if (parsedMinJawaban !== null && parsedMaxSoal !== null && parsedMinJawaban > parsedMaxSoal) {
      showNotification(
        'Minimal Wajib Dijawab Tidak Valid',
        `Minimal wajib dijawab (${parsedMinJawaban}) tidak boleh lebih tinggi daripada maksimal soal ditampilkan (${parsedMaxSoal}).`,
        'warning'
      )
      return
    }
    if (parsedMinJawaban !== null && parsedMinSoal !== null && parsedMinJawaban > parsedMinSoal) {
      showNotification(
        'Minimal Wajib Dijawab Tidak Valid',
        `Minimal wajib dijawab (${parsedMinJawaban}) tidak boleh lebih tinggi daripada minimal soal ditampilkan (${parsedMinSoal}).`,
        'warning'
      )
      return
    }
    const selectedMapel = itemsMapel.find((b) => b.id === editForm.mataPelajaranId)
    const totalSoalTopik = selectedMapel?._count?.soalList ?? 0
    if (parsedMinJawaban !== null && totalSoalTopik > 0 && parsedMinJawaban > totalSoalTopik) {
      showNotification(
        'Minimal Wajib Dijawab Melebihi Bank Soal',
        `Minimal wajib dijawab (${parsedMinJawaban}) tidak boleh melebihi jumlah soal yang tersedia pada topik ini (${totalSoalTopik} soal).`,
        'warning'
      )
      return
    }

    try {
      setSaving(true)
      const payloadWaktuMulai = editForm.waktuMulai ? new Date(editForm.waktuMulai).toISOString() : undefined
      const payloadWaktuSelesai = editForm.waktuSelesai ? new Date(editForm.waktuSelesai).toISOString() : undefined
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'UPDATE_UJIAN',
          ...editForm,
          waktuMulai: payloadWaktuMulai,
          waktuSelesai: payloadWaktuSelesai,
        }),
      })
      const json = await res.json()
      if (json.success) {
        showNotification('Berhasil', 'Pengaturan tes berhasil diperbarui!', 'success')
        setShowEditModal(false)
        onRefresh()
      } else {
        showNotification('Gagal', json.message || 'Gagal update tes', 'error')
      }
    } catch (err: any) {
      showNotification('Error', 'Gagal update: ' + err.message, 'error')
    } finally {
      setSaving(false)
    }
  }

  const handleArchive = (ujian: any) => {
    const isArchived = ujian.status === 'NONAKTIF'
    const action = isArchived ? 'UNARCHIVE_UJIAN' : 'ARCHIVE_UJIAN'
    const title = isArchived ? 'Aktifkan Kembali Tes?' : 'Arsipkan Jadwal Tes?'
    const message = isArchived
      ? `Aktifkan kembali tes "${ujian.judul}"? Tes akan kembali dijadwalkan untuk siswa.`
      : `Arsipkan tes "${ujian.judul}"? Jadwal tes akan dipindahkan ke arsip, namun data nilai dan jawaban peserta tetap aman.`

    showConfirm(title, message, async () => {
      try {
        const res = await fetch('/api/admin', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action, ujianId: ujian.id }),
        })
        const json = await res.json()
        if (json.success) {
          showNotification('Berhasil', json.message || 'Status tes berhasil diubah.', 'success')
          onRefresh()
        } else {
          showNotification('Gagal', json.message || 'Gagal mengubah status tes.', 'error')
        }
      } catch (err: any) {
        showNotification('Error', 'Gagal: ' + err.message, 'error')
      }
    })
  }

  const handleDelete = (ujian: any) => {
    showConfirm(
      'Hapus Jadwal Tes?',
      `PERINGATAN: Apakah Anda yakin ingin menghapus tes "${ujian.judul}"? Seluruh jawaban dan riwayat pengerjaan siswa untuk tes ini akan terhapus permanen.`,
      async () => {
        try {
          const res = await fetch('/api/admin', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'DELETE_UJIAN', ujianId: ujian.id }),
          })
          const json = await res.json()
          if (json.success) {
            showNotification('Berhasil', 'Jadwal tes berhasil dihapus', 'success')
            onRefresh()
          } else {
            showNotification('Gagal', json.message || 'Gagal menghapus tes', 'error')
          }
        } catch (err: any) {
          showNotification('Error', 'Gagal menghapus: ' + err.message, 'error')
        }
      }
    )
  }

  // Toggle selection for a row
  const toggleSelectRow = (id: string) => {
    if (selectedIds.includes(id)) {
      setSelectedIds(selectedIds.filter((item) => item !== id))
    } else {
      setSelectedIds([...selectedIds, id])
    }
  }

  // Select all or deselect all
  const handleToggleSelectAll = () => {
    if (selectedIds.length === filtered.length) {
      setSelectedIds([])
    } else {
      setSelectedIds(filtered.map((item) => item.id))
    }
  }

  // Bulk Archive Tests
  const handleBulkArchive = () => {
    if (selectedIds.length === 0) {
      showNotification('Peringatan', 'Pilih minimal 1 jadwal tes untuk diarsipkan', 'warning')
      return
    }

    showConfirm(
      'Arsipkan Jadwal Tes Terpilih?',
      `Apakah Anda yakin ingin mengarsipkan ${selectedIds.length} tes terpilih? Data nilai peserta tetap tersimpan rapi.`,
      async () => {
        try {
          const res = await fetch('/api/admin', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'BULK_ARCHIVE_UJIAN', ids: selectedIds }),
          })
          const json = await res.json()
          if (json.success) {
            showNotification('Berhasil', json.message || 'Jadwal tes terpilih berhasil diarsipkan', 'success')
            setSelectedIds([])
            onRefresh()
          } else {
            showNotification('Gagal', json.message || 'Gagal mengarsipkan tes', 'error')
          }
        } catch (err: any) {
          showNotification('Error', 'Gagal: ' + err.message, 'error')
        }
      }
    )
  }

  // Bulk Unarchive Tests
  const handleBulkUnarchive = () => {
    if (selectedIds.length === 0) {
      showNotification('Peringatan', 'Pilih minimal 1 jadwal tes untuk diaktifkan kembali', 'warning')
      return
    }

    showConfirm(
      'Aktifkan Kembali Jadwal Tes Terpilih?',
      `Apakah Anda yakin ingin mengaktifkan kembali ${selectedIds.length} tes terpilih?`,
      async () => {
        try {
          const res = await fetch('/api/admin', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'BULK_UNARCHIVE_UJIAN', ids: selectedIds }),
          })
          const json = await res.json()
          if (json.success) {
            showNotification('Berhasil', json.message || 'Jadwal tes terpilih berhasil diaktifkan kembali', 'success')
            setSelectedIds([])
            onRefresh()
          } else {
            showNotification('Gagal', json.message || 'Gagal mengaktifkan tes', 'error')
          }
        } catch (err: any) {
          showNotification('Error', 'Gagal: ' + err.message, 'error')
        }
      }
    )
  }

  // Bulk Delete Tests
  const handleBulkDelete = () => {
    if (selectedIds.length === 0) {
      showNotification('Peringatan', 'Pilih minimal 1 jadwal tes untuk dihapus', 'warning')
      return
    }

    showConfirm(
      'Hapus Jadwal Tes Terpilih?',
      `PERINGATAN: Apakah Anda yakin ingin menghapus ${selectedIds.length} jadwal tes terpilih secara permanen beserta seluruh jawaban siswa?`,
      async () => {
        try {
          for (const uId of selectedIds) {
            await fetch('/api/admin', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'DELETE_UJIAN', ujianId: uId }),
            })
          }
          showNotification('Berhasil', `Berhasil menghapus ${selectedIds.length} jadwal tes.`, 'success')
          setSelectedIds([])
          onRefresh()
        } catch (err: any) {
          showNotification('Error', 'Gagal menghapus: ' + err.message, 'error')
        }
      }
    )
  }

  // 1. Backup Jadwal Tes (JSON)
  const handleBackupJadwalJson = async () => {
    try {
      showNotification('Memproses', 'Menyiapkan cadangan jadwal tes (.json)...', 'info')
      const res = await fetch('/api/admin/backup?type=jadwal_tes')
      if (!res.ok) throw new Error('Gagal mengunduh backup jadwal')

      const blob = await res.blob()
      const url = window.URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      const dateStr = new Date().toISOString().slice(0, 10)
      a.download = `CBT_MUHIPO_JADWAL_TES_${dateStr}.json`
      document.body.appendChild(a)
      a.click()
      a.remove()
      window.URL.revokeObjectURL(url)

      showNotification('Berhasil', 'File cadangan jadwal tes (.json) berhasil diunduh.', 'success')
    } catch (err: any) {
      showNotification('Gagal', 'Gagal backup jadwal: ' + err.message, 'error')
    }
  }

  // 2. Ekspor Jadwal Tes ke Excel (.XLSX)
  const handleExportJadwalExcel = () => {
    if (!filtered || filtered.length === 0) {
      showNotification('Peringatan', 'Tidak ada jadwal tes untuk diekspor', 'warning')
      return
    }

    const rows = filtered.map((u: any, idx: number) => ({
      No: idx + 1,
      'Kode Ujian': u.kodeUjian,
      'Judul Ujian': u.judul,
      'Topik / Mapel': u.mataPelajaran?.nama || u.bankSoal?.nama || '-',
      'Durasi (Menit)': u.durasiMenit,
      Token: u.token || '-',
      'Waktu Mulai': u.waktuMulai ? new Date(u.waktuMulai).toLocaleString('id-ID') : '-',
      'Waktu Selesai': u.waktuSelesai ? new Date(u.waktuSelesai).toLocaleString('id-ID') : '-',
      'Alokasi Kelas': u.ujianKelas ? u.ujianKelas.map((uk: any) => uk.kelas?.nama).filter(Boolean).join(', ') : 'Semua',
      'Acak Soal': u.acakSoal ? 'Ya' : 'Tidak',
      'Acak Opsi': u.acakOpsi ? 'Ya' : 'Tidak',
      'Lock Browser': u.lockBrowser ? 'Aktif' : 'Nonaktif',
      'Tampilkan Nilai': u.tampilkanHasil ? 'Ya' : 'Tidak',
      Status: u.status,
    }))

    const worksheet = XLSX.utils.json_to_sheet(rows)
    const workbook = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Jadwal_Tes')
    const dateStr = new Date().toISOString().slice(0, 10)
    XLSX.writeFile(workbook, `Jadwal_Tes_CBT_${dateStr}.xlsx`)
    showNotification('Berhasil', `Berhasil mengekspor ${rows.length} jadwal tes ke Excel.`, 'success')
  }

  const rawModulNames = Array.from(
    new Set([
      'SEMUA',
      ...(itemsMapel || []).map((m: any) => m.namaModul || m.modul?.nama).filter(Boolean),
    ])
  )

  const filtered = (jadwalList || []).filter((u) => {
    const mapelName = u.mataPelajaran?.nama || u.bankSoal?.nama || ''
    const modulName = u.mataPelajaran?.namaModul || u.mataPelajaran?.modul?.nama || ''
    const matchSearch =
      u.judul?.toLowerCase().includes(search.toLowerCase()) ||
      u.kodeUjian?.toLowerCase().includes(search.toLowerCase()) ||
      mapelName.toLowerCase().includes(search.toLowerCase()) ||
      modulName.toLowerCase().includes(search.toLowerCase())

    let matchStatus = true
    if (filterStatus === 'AKTIF') {
      matchStatus = u.status !== 'NONAKTIF'
    } else if (filterStatus === 'NONAKTIF') {
      matchStatus = u.status === 'NONAKTIF'
    } else if (filterStatus !== 'ALL') {
      matchStatus = u.status === filterStatus
    }

    let matchModul = true
    if (filterModul !== 'SEMUA') {
      matchModul = modulName.toLowerCase() === filterModul.toLowerCase()
    }

    let matchTanggal = true
    if (filterTanggal) {
      const startDt = u.waktuMulai ? new Date(u.waktuMulai) : null
      if (!startDt || isNaN(startDt.getTime())) {
        matchTanggal = false
      } else {
        const y = startDt.getFullYear()
        const m = String(startDt.getMonth() + 1).padStart(2, '0')
        const d = String(startDt.getDate()).padStart(2, '0')
        matchTanggal = `${y}-${m}-${d}` === filterTanggal
      }
    }

    return matchSearch && matchStatus && matchModul && matchTanggal
  }).sort((a: any, b: any) => {
    const createdA = a.createdAt ? new Date(a.createdAt).getTime() : (a.waktuMulai ? new Date(a.waktuMulai).getTime() : 0)
    const createdB = b.createdAt ? new Date(b.createdAt).getTime() : (b.waktuMulai ? new Date(b.waktuMulai).getTime() : 0)
    const startDtA = a.waktuMulai ? new Date(a.waktuMulai) : null
    const startDtB = b.waktuMulai ? new Date(b.waktuMulai) : null
    const startA = startDtA && !isNaN(startDtA.getTime()) ? startDtA.getTime() : createdA
    const startB = startDtB && !isNaN(startDtB.getTime()) ? startDtB.getTime() : createdB

    if (sortBy === 'TERBARU') return createdB - createdA
    if (sortBy === 'TERLAMA') return createdA - createdB
    if (sortBy === 'TANGGAL_DESC') return startB - startA
    if (sortBy === 'TANGGAL_ASC') return startA - startB
    if (sortBy === 'JAM_ASC' || sortBy === 'JAM_DESC') {
      const minsA = startDtA && !isNaN(startDtA.getTime()) ? startDtA.getHours() * 60 + startDtA.getMinutes() : 0
      const minsB = startDtB && !isNaN(startDtB.getTime()) ? startDtB.getHours() * 60 + startDtB.getMinutes() : 0
      if (minsA !== minsB) return sortBy === 'JAM_ASC' ? minsA - minsB : minsB - minsA
      return startA - startB
    }
    if (sortBy === 'JUDUL_ASC') {
      return String(a.judul || '').localeCompare(String(b.judul || ''), 'id', { numeric: true, sensitivity: 'base' })
    }
    if (sortBy === 'JUDUL_DESC') {
      return String(b.judul || '').localeCompare(String(a.judul || ''), 'id', { numeric: true, sensitivity: 'base' })
    }
    return startA - startB
  })

  // Pagination calculation
  const totalPages = Math.ceil(filtered.length / (entriesPerPage === 999 ? (filtered.length || 1) : entriesPerPage)) || 1
  const paginatedList = entriesPerPage === 999
    ? filtered
    : filtered.slice((currentPage - 1) * entriesPerPage, currentPage * entriesPerPage)

  return (
    <div className="space-y-4">
      {/* Header & Button Tambah */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white/85 dark:bg-slate-900/80 border border-slate-200/80 dark:border-white/10 rounded-2xl p-4 sm:p-5 backdrop-blur-xl shadow-xs">
        <div>
          <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-white flex items-center gap-2">
            <Calendar className="w-5 h-5 text-blue-500" />
            <span>Daftar Jadwal & Arsip Tes Ujian</span>
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Daftar seluruh pelaksanaan tes CBT aktif maupun riwayat arsip tes berdasarkan Topik Mapel.
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto flex-wrap">
          <button
            type="button"
            onClick={handleBackupJadwalJson}
            title="Cadangkan seluruh jadwal tes ke file JSON"
            className="px-3 py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 dark:bg-indigo-950/40 dark:hover:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300 font-bold text-xs border border-indigo-200 dark:border-indigo-800 flex items-center gap-1.5 transition cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Backup Jadwal (.JSON)</span>
          </button>

          <button
            type="button"
            onClick={handleExportJadwalExcel}
            title="Ekspor seluruh jadwal tes ke Excel"
            className="px-3 py-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/40 dark:hover:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300 font-bold text-xs border border-emerald-200 dark:border-emerald-800 flex items-center gap-1.5 transition cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>Ekspor Excel</span>
          </button>

          <button
            type="button"
            onClick={onNavigateToTambah}
            className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs flex items-center gap-1.5 shadow-md shadow-blue-600/30 transition cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Tambah Jadwal Tes</span>
          </button>
        </div>
      </div>

      {/* Filter, Sort & Search */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 sm:p-4 shadow-2xs space-y-3">
        {/* Quick Tab Aktif vs Arsip (Seragam Dashboard Peserta) */}
        <div className="flex items-center gap-1.5 overflow-x-auto custom-scrollbar pb-0.5">
          {(
            [
              {
                id: 'AKTIF',
                label: 'Tes Aktif',
                count: (jadwalList || []).filter((u) => u.status !== 'NONAKTIF').length,
              },
              {
                id: 'ALL',
                label: 'Semua',
                count: (jadwalList || []).length,
              },
              {
                id: 'NONAKTIF',
                label: 'Arsip Tes',
                count: (jadwalList || []).filter((u) => u.status === 'NONAKTIF').length,
              },
            ] as const
          ).map((tab) => {
            const isActive = filterStatus === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setFilterStatus(tab.id)
                  setCurrentPage(1)
                }}
                className={`min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap inline-flex items-center gap-1.5 transition cursor-pointer touch-manipulation ${
                  isActive
                    ? 'bg-slate-900 dark:bg-blue-600 text-white'
                    : 'bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`px-1.5 py-0.2 rounded text-[10px] font-mono font-bold ${
                    isActive
                      ? 'bg-white/20 text-white'
                      : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {tab.count}
                </span>
              </button>
            )
          })}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
          <div className="relative sm:col-span-2 lg:col-span-2">
            <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value)
                setCurrentPage(1)
              }}
              placeholder="Cari judul tes ujian, kode, atau topik mapel..."
              className="w-full min-h-[44px] pl-10 pr-4 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-base sm:text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:border-blue-500"
            />
          </div>

          <div>
            <select
              aria-label="Filter Modul"
              value={filterModul}
              onChange={(e) => {
                setFilterModul(e.target.value)
                setCurrentPage(1)
              }}
              className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-base sm:text-xs font-semibold text-slate-900 dark:text-white focus:outline-none focus:border-blue-500 cursor-pointer"
            >
              <option value="SEMUA">Semua Modul Kategori</option>
              {rawModulNames.filter(m => m !== 'SEMUA').map((m) => (
                <option key={m} value={m}>
                  Modul: {m}
                </option>
              ))}
            </select>
          </div>

          <div>
            <select
              aria-label="Filter Status"
              value={filterStatus}
              onChange={(e) => {
                setFilterStatus(e.target.value)
                setCurrentPage(1)
              }}
              className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-base sm:text-xs font-semibold text-slate-900 dark:text-white focus:outline-none focus:border-blue-500 cursor-pointer"
            >
              <option value="ALL">Semua Status</option>
              <option value="AKTIF">Hanya Jadwal Aktif</option>
              <option value="DIJADWALKAN">Dijadwalkan</option>
              <option value="SEDANG_BERJALAN">Sedang Berjalan</option>
              <option value="NONAKTIF">Diarsipkan (Nonaktif)</option>
            </select>
          </div>

          <div className="relative flex items-center gap-1">
            <input
              type="date"
              aria-label="Filter Tanggal Pelaksanaan Jadwal Tes"
              data-ai-field="filter-tanggal-jadwal-tes"
              value={filterTanggal}
              onChange={(e) => {
                setFilterTanggal(e.target.value)
                setCurrentPage(1)
              }}
              title="Saring jadwal berdasarkan tanggal pelaksanaan"
              className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-base sm:text-xs font-semibold text-slate-900 dark:text-white focus:outline-none focus:border-blue-500 cursor-pointer"
            />
            {filterTanggal && (
              <button
                type="button"
                onClick={() => {
                  setFilterTanggal('')
                  setCurrentPage(1)
                }}
                aria-label="Reset filter tanggal"
                title="Hapus filter tanggal"
                className="min-h-[44px] min-w-[44px] px-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-200 text-xs font-bold border border-slate-200 dark:border-slate-600 transition cursor-pointer shrink-0 touch-manipulation"
              >
                ×
              </button>
            )}
          </div>

          <div>
            <select
              aria-label="Urutkan Jadwal Tes"
              data-ai-field="sort-jadwal-tes"
              value={sortBy}
              onChange={(e) => {
                setSortBy(
                  e.target.value as
                    | 'TERBARU'
                    | 'TERLAMA'
                    | 'TANGGAL_DESC'
                    | 'TANGGAL_ASC'
                    | 'JAM_ASC'
                    | 'JAM_DESC'
                    | 'JUDUL_ASC'
                    | 'JUDUL_DESC'
                )
                setCurrentPage(1)
              }}
              className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-base sm:text-xs font-semibold text-slate-900 dark:text-white focus:outline-none focus:border-blue-500 cursor-pointer"
            >
              <option value="TERBARU">Urutkan: Dibuat Terbaru</option>
              <option value="TERLAMA">Urutkan: Dibuat Terlama</option>
              <option value="TANGGAL_ASC">Tanggal & Jam: Terdekat → Terjauh</option>
              <option value="TANGGAL_DESC">Tanggal & Jam: Terjauh → Terdekat</option>
              <option value="JAM_ASC">Jam Pelaksanaan: Pagi → Sore</option>
              <option value="JAM_DESC">Jam Pelaksanaan: Sore → Pagi</option>
              <option value="JUDUL_ASC">Judul Tes: A–Z</option>
              <option value="JUDUL_DESC">Judul Tes: Z–A</option>
            </select>
          </div>
        </div>

        <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 pt-1 border-t border-slate-100 dark:border-slate-800/80">
          <label className="inline-flex items-center gap-2 cursor-pointer select-none font-semibold text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              checked={selectedIds.length === filtered.length && filtered.length > 0}
              onChange={handleToggleSelectAll}
              className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer w-4 h-4"
            />
            <span>Pilih Semua ({filtered.length} jadwal tes)</span>
          </label>
          <span className="text-[11px]">
            Menampilkan <b className="text-slate-900 dark:text-white">{paginatedList.length}</b> dari <b>{filtered.length}</b>
          </span>
        </div>
      </div>

      {/* Card Grid Daftar Tes (Gaya Seragam Dashboard Peserta dengan Tombol Aksi Admin/Superadmin) */}
      {paginatedList.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl py-14 px-6 text-center text-slate-400 font-medium text-xs">
          Tidak ada jadwal tes yang sesuai filter.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
          {paginatedList.map((u) => {
            const mapelObj = u.mataPelajaran || u.bankSoal
            const isArchived = u.status === 'NONAKTIF'
            const isSelected = selectedIds.includes(u.id)
            const startDt = u.waktuMulai ? new Date(u.waktuMulai) : null
            const endDt = u.waktuSelesai ? new Date(u.waktuSelesai) : null

            return (
              <div
                key={u.id}
                className={`bg-white dark:bg-slate-900 border rounded-xl p-4 flex flex-col justify-between gap-3 transition shadow-2xs hover:shadow-sm ${
                  isSelected
                    ? 'border-blue-500 ring-1 ring-blue-500/30 bg-blue-50/20 dark:bg-blue-950/20'
                    : 'border-slate-200 dark:border-slate-800'
                } ${isArchived ? 'opacity-80' : ''}`}
              >
                <div className="space-y-2.5">
                  {/* Top Row: Checkbox + Kode + Status */}
                  <div className="flex items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-2 cursor-pointer min-w-0">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleSelectRow(u.id)}
                        className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer w-4 h-4 shrink-0"
                      />
                      <span className="font-mono text-[11px] font-bold text-slate-500 dark:text-slate-400 truncate">
                        {u.kodeUjian}
                      </span>
                    </label>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase border shrink-0 ${
                        isArchived
                          ? 'bg-slate-500/10 text-slate-500 border-slate-500/20'
                          : u.status === 'SEDANG_BERJALAN'
                          ? 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20'
                          : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20'
                      }`}
                    >
                      {isArchived ? 'Arsip' : u.status}
                    </span>
                  </div>

                  {/* Judul & Mapel */}
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white leading-snug line-clamp-2">
                      {u.judul}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                      {mapelObj?.nama || '-'}
                    </p>
                  </div>

                  {/* Badges */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                        u.modePenilaian === 'POIN_SOAL'
                          ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200/60 dark:border-emerald-800/40'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200/80 dark:border-white/10'
                      }`}
                    >
                      {u.modePenilaian === 'POIN_SOAL' ? 'Poin Soal' : 'Skala 100'}
                    </span>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-500/10 text-blue-600 dark:text-blue-400 border border-blue-500/20 inline-flex items-center gap-1">
                      <Users className="w-3 h-3" />
                      {u._count?.pesertaUjian ?? 0} Siswa
                    </span>
                    {u.maxSoal ? (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400 border border-indigo-200/60 dark:border-indigo-800/40">
                        Kuota: {u.minSoal && u.minSoal !== u.maxSoal ? `${u.minSoal}-${u.maxSoal}` : u.maxSoal} Soal
                      </span>
                    ) : null}
                  </div>

                  {/* Jadwal & Durasi */}
                  <div className="pt-2 border-t border-slate-100 dark:border-slate-800/80 space-y-1 text-[11px] text-slate-600 dark:text-slate-300">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400">
                        <Calendar className="w-3.5 h-3.5" />
                        {startDt ? startDt.toLocaleDateString('id-ID', { dateStyle: 'medium' }) : '-'}
                      </span>
                      <span className="font-bold text-slate-800 dark:text-slate-200 inline-flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5 text-blue-500" />
                        {u.durasiMenit} Menit
                      </span>
                    </div>
                    <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                      {startDt ? startDt.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) : '--:--'}
                      {' – '}
                      {endDt ? endDt.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) : '--:--'} WIB
                    </div>
                  </div>
                </div>

                {/* Action Buttons Admin/Superadmin */}
                <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800/80 grid grid-cols-3 gap-1.5">
                  <button
                    type="button"
                    data-ai-action="edit-ujian"
                    data-ai-ujian-id={u.id}
                    onClick={() => handleOpenEdit(u)}
                    className="min-h-[40px] px-2 py-1.5 rounded-lg bg-blue-50 dark:bg-blue-950/40 hover:bg-blue-100 dark:hover:bg-blue-900/50 text-blue-700 dark:text-blue-300 border border-blue-200/80 dark:border-blue-800/60 text-[11px] font-bold flex items-center justify-center gap-1 transition cursor-pointer touch-manipulation"
                    title="Edit Pengaturan Tes"
                  >
                    <Edit className="w-3.5 h-3.5 shrink-0" />
                    <span>Edit</span>
                  </button>
                  <button
                    type="button"
                    data-ai-action="archive-ujian"
                    data-ai-ujian-id={u.id}
                    onClick={() => handleArchive(u)}
                    className="min-h-[40px] px-2 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/50 text-amber-700 dark:text-amber-300 border border-amber-200/80 dark:border-amber-800/60 text-[11px] font-bold flex items-center justify-center gap-1 transition cursor-pointer touch-manipulation"
                    title={isArchived ? 'Aktifkan Kembali Tes' : 'Arsipkan Tes'}
                  >
                    {isArchived ? <ArchiveRestore className="w-3.5 h-3.5 shrink-0" /> : <Archive className="w-3.5 h-3.5 shrink-0" />}
                    <span>{isArchived ? 'Aktifkan' : 'Arsip'}</span>
                  </button>
                  <button
                    type="button"
                    data-ai-action="delete-ujian"
                    data-ai-ujian-id={u.id}
                    onClick={() => handleDelete(u)}
                    className="min-h-[40px] px-2 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900/50 text-rose-700 dark:text-rose-300 border border-rose-200/80 dark:border-rose-800/60 text-[11px] font-bold flex items-center justify-center gap-1 transition cursor-pointer touch-manipulation"
                    title="Hapus Tes Permanen"
                  >
                    <Trash2 className="w-3.5 h-3.5 shrink-0" />
                    <span>Hapus</span>
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* Bottom Pagination & Bulk Actions */}
      <div className="bg-white/85 dark:bg-slate-900/80 border border-slate-200/80 dark:border-white/10 rounded-2xl overflow-hidden shadow-sm backdrop-blur-xl">
        <div className="p-3 bg-slate-50/80 dark:bg-slate-950/60 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={handleBulkDelete}
              disabled={selectedIds.length === 0}
              className="px-3.5 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-semibold text-xs transition cursor-pointer disabled:opacity-40"
            >
              Hapus ({selectedIds.length}) Terpilih
            </button>

            <button
              type="button"
              onClick={handleBulkArchive}
              disabled={selectedIds.length === 0}
              className="px-3.5 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-semibold text-xs transition cursor-pointer disabled:opacity-40 flex items-center gap-1"
            >
              <Archive className="w-3.5 h-3.5" />
              <span>Arsipkan ({selectedIds.length}) Terpilih</span>
            </button>

            <button
              type="button"
              onClick={handleBulkUnarchive}
              disabled={selectedIds.length === 0}
              className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs transition cursor-pointer disabled:opacity-40 flex items-center gap-1"
            >
              <ArchiveRestore className="w-3.5 h-3.5" />
              <span>Aktifkan ({selectedIds.length}) Terpilih</span>
            </button>

            <button
              type="button"
              onClick={handleToggleSelectAll}
              className="px-3.5 py-1.5 rounded-xl border border-slate-300 dark:border-white/15 bg-white dark:bg-slate-800 hover:bg-slate-50 text-slate-700 dark:text-slate-200 font-medium cursor-pointer"
            >
              {selectedIds.length === filtered.length && filtered.length > 0
                ? 'Batal Pilih Semua'
                : 'Pilih Semua'}
            </button>
          </div>

          {/* Pagination Controls */}
          <div className="flex items-center gap-2">
            <span className="text-slate-500 dark:text-slate-400 text-xs">
              Menampilkan {paginatedList.length} dari {filtered.length} tes (Halaman {currentPage} / {totalPages})
            </span>

            <select
              value={entriesPerPage}
              onChange={(e) => {
                setEntriesPerPage(Number(e.target.value))
                setCurrentPage(1)
              }}
              className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer"
            >
              <option value={10}>10 / hal</option>
              <option value={25}>25 / hal</option>
              <option value={50}>50 / hal</option>
              <option value={100}>100 / hal</option>
              <option value={999}>Semua</option>
            </select>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                disabled={currentPage === 1}
                className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30 disabled:pointer-events-none transition cursor-pointer"
              >
                Prev
              </button>
              <button
                type="button"
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                disabled={currentPage === totalPages}
                className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30 disabled:pointer-events-none transition cursor-pointer"
              >
                Next
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Modal Edit Tes */}
      {showEditModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-in fade-in">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-white/10 rounded-2xl p-6 w-full max-w-2xl shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto custom-scrollbar">
            <h3 className="font-extrabold text-base text-slate-900 dark:text-white">
              Edit Pengaturan Tes Ujian
            </h3>

            <form onSubmit={handleSaveEdit} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Topik / Mata Pelajaran *
                  </label>
                    <select
                    required
                    value={editForm.mataPelajaranId}
                    onChange={(e) => {
                      const target = itemsMapel.find((b) => b.id === e.target.value)
                      setEditForm({
                        ...editForm,
                        mataPelajaranId: e.target.value,
                        judul: generateJudulTes(target) || editForm.judul,
                        durasiMenit: target?.durasiMenit || editForm.durasiMenit,
                      })
                    }}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-white/10 text-xs font-bold text-slate-900 dark:text-white focus:outline-none focus:border-blue-500 cursor-pointer"
                  >
                    {itemsMapel.map((bs) => (
                      <option key={bs.id} value={bs.id}>
                        {bs.nama}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                      Judul Tes *
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        const target = itemsMapel.find((b) => b.id === editForm.mataPelajaranId)
                        if (target) {
                          setEditForm({ ...editForm, judul: generateJudulTes(target) })
                        }
                      }}
                      className="text-[10px] text-blue-600 dark:text-blue-400 hover:underline font-semibold cursor-pointer"
                    >
                      Generate Otomatis
                    </button>
                  </div>
                  <input
                    type="text"
                    required
                    value={editForm.judul}
                    onChange={(e) => setEditForm({ ...editForm, judul: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-white/10 text-xs font-bold text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Durasi (Menit) *
                  </label>
                  <input
                    type="number"
                    required
                    readOnly
                    value={editForm.durasiMenit}
                    className="w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-white/10 text-xs font-bold text-slate-600 dark:text-slate-300 cursor-not-allowed focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Waktu Mulai *
                  </label>
                  <input
                    type="datetime-local"
                    step="60"
                    required
                    value={editForm.waktuMulai}
                    onChange={(e) => {
                      const newMulai = e.target.value
                      let newDurasi = editForm.durasiMenit
                      if (newMulai && editForm.waktuSelesai) {
                        const s = new Date(newMulai)
                        const end = new Date(editForm.waktuSelesai)
                        if (!isNaN(s.getTime()) && !isNaN(end.getTime()) && end > s) {
                          newDurasi = Math.max(1, Math.floor((end.getTime() - s.getTime()) / (1000 * 60)))
                        }
                      }
                      setEditForm({ ...editForm, waktuMulai: newMulai, durasiMenit: newDurasi })
                    }}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-white/10 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Waktu Selesai *
                  </label>
                  <input
                    type="datetime-local"
                    step="60"
                    required
                    min={editForm.waktuMulai || undefined}
                    value={editForm.waktuSelesai}
                    onChange={(e) => {
                      const newSelesai = e.target.value
                      let newDurasi = editForm.durasiMenit
                      if (editForm.waktuMulai && newSelesai) {
                        const s = new Date(editForm.waktuMulai)
                        const end = new Date(newSelesai)
                        if (!isNaN(s.getTime()) && !isNaN(end.getTime()) && end > s) {
                          newDurasi = Math.max(1, Math.floor((end.getTime() - s.getTime()) / (1000 * 60)))
                        }
                      }
                      setEditForm({ ...editForm, waktuSelesai: newSelesai, durasiMenit: newDurasi })
                    }}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-white/10 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
                  />
                </div>
              </div>

              {/* Kuota Butir Soal per Siswa & Kunci Minimal Jawaban */}
              <div className="p-3 rounded-xl bg-blue-50/60 dark:bg-blue-950/20 border border-blue-100 dark:border-blue-900/30 space-y-3">
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-bold text-blue-950 dark:text-blue-300">
                    Distribusi & Kuota Butir Soal per Siswa (Opsional)
                  </label>
                  <span className="text-[10px] text-blue-600 dark:text-blue-400 font-semibold bg-blue-100/70 dark:bg-blue-900/40 px-2 py-0.5 rounded-md">
                    Fisher-Yates Shuffle
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label htmlFor="edit-tes-min-soal" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Min. Soal Ditampilkan
                    </label>
                    <input
                      id="edit-tes-min-soal"
                      data-ai-field="editMinSoal"
                      type="number"
                      min={1}
                      value={editForm.minSoal}
                      onChange={(e) => setEditForm({ ...editForm, minSoal: e.target.value })}
                      placeholder="Semua soal"
                      className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-white/10 text-base sm:text-xs text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
                    />
                  </div>

                  <div>
                    <label htmlFor="edit-tes-max-soal" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Maks. Soal Ditampilkan
                    </label>
                    <input
                      id="edit-tes-max-soal"
                      data-ai-field="editMaxSoal"
                      type="number"
                      min={1}
                      value={editForm.maxSoal}
                      onChange={(e) => setEditForm({ ...editForm, maxSoal: e.target.value })}
                      placeholder="Semua soal"
                      className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-white/10 text-base sm:text-xs text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
                    />
                  </div>

                  <div>
                    <label htmlFor="edit-tes-min-jawaban" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Min. Wajib Dijawab
                    </label>
                    <input
                      id="edit-tes-min-jawaban"
                      data-ai-field="editMinJawaban"
                      type="number"
                      min={0}
                      value={editForm.minJawaban}
                      onChange={(e) => setEditForm({ ...editForm, minJawaban: e.target.value })}
                      placeholder="Bebas submit"
                      className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-white/10 text-base sm:text-xs text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
                    />
                  </div>
                </div>

                <p className="text-[10.5px] text-slate-500 dark:text-slate-400 leading-relaxed bg-white/60 dark:bg-slate-900/60 p-2.5 rounded-xl border border-blue-100/60 dark:border-white/5">
                  💡 <b>Petunjuk Singkat:</b> Kosongkan jika seluruh soal ditampilkan dan bebas dikumpulkan kapan saja. Jika <b>Min. Wajib Dijawab</b> diisi (misal: <i>25</i>), siswa wajib menjawab minimal 25 butir soal sebelum diperbolehkan menyelesaikan ujian. <span className="font-semibold text-blue-700 dark:text-blue-300">Catatan: Jumlah Min. Wajib Dijawab tidak boleh lebih dari Maks. Soal Ditampilkan (maupun Min. Soal Ditampilkan / total soal topik).</span>
                </p>
              </div>

              {/* Jenis Penilaian */}
              <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-white/5 space-y-2">
                <label htmlFor="edit-tes-mode-penilaian" className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                  Jenis Penilaian:
                </label>
                <select
                  id="edit-tes-mode-penilaian"
                  data-ai-field="editModePenilaian"
                  value={editForm.modePenilaian}
                  onChange={(e) => setEditForm({ ...editForm, modePenilaian: e.target.value })}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-white/10 text-base sm:text-xs font-bold text-slate-900 dark:text-white focus:outline-none focus:border-blue-500 cursor-pointer"
                >
                  <option value="SKALA_100">Skala 100 (Semua soal dinilai hingga total 100)</option>
                  <option value="POIN_SOAL">Poin Soal (PG, Kompleks & Menjodohkan = 1 poin; Isian/Esai = 0 & dapat dilewati)</option>
                </select>
              </div>

              {/* Opsi Pengerjaan & Keamanan Anti-Cheat */}
              <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-white/5 space-y-2">
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                  Opsi Pengerjaan & Keamanan Anti-Cheat:
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <label className="flex items-center gap-2 cursor-pointer text-slate-800 dark:text-slate-200">
                    <input
                      type="checkbox"
                      checked={editForm.acakSoal}
                      onChange={(e) => setEditForm({ ...editForm, acakSoal: e.target.checked })}
                      className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-4 h-4"
                    />
                    <span>Acak Butir Soal</span>
                  </label>

                  <label className="flex items-center gap-2 cursor-pointer text-slate-800 dark:text-slate-200">
                    <input
                      type="checkbox"
                      checked={editForm.acakOpsi}
                      onChange={(e) => setEditForm({ ...editForm, acakOpsi: e.target.checked })}
                      className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-4 h-4"
                    />
                    <span>Acak Opsi Pilihan</span>
                  </label>

                  <label className="flex items-center gap-2 cursor-pointer text-slate-800 dark:text-slate-200">
                    <input
                      type="checkbox"
                      checked={editForm.lockBrowser}
                      onChange={(e) => setEditForm({ ...editForm, lockBrowser: e.target.checked })}
                      className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-4 h-4"
                    />
                    <span>Lockdown Browser</span>
                  </label>

                  <label className="flex items-center gap-2 cursor-pointer text-slate-800 dark:text-slate-200">
                    <input
                      type="checkbox"
                      checked={editForm.tampilkanHasil}
                      onChange={(e) => setEditForm({ ...editForm, tampilkanHasil: e.target.checked })}
                      className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-4 h-4"
                    />
                    <span>Tampilkan Nilai ke Siswa</span>
                  </label>
                </div>
              </div>

              {/* Pemilihan Group / Kelas Peserta */}
              {kelasList && kelasList.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                      Group / Kelas yang Mengikuti ({editForm.kelasIds.length} Dipilih)
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        if (editForm.kelasIds.length === kelasList.length) {
                          setEditForm({ ...editForm, kelasIds: [] })
                        } else {
                          setEditForm({ ...editForm, kelasIds: kelasList.map((k) => k.id) })
                        }
                      }}
                      className="text-[11px] font-bold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      {editForm.kelasIds.length === kelasList.length ? 'Batalkan Semua' : 'Pilih Semua Group'}
                    </button>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-36 overflow-y-auto p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-white/10 custom-scrollbar">
                    {kelasList.map((k) => {
                      const isSelected = editForm.kelasIds.includes(k.id)
                      return (
                        <label
                          key={k.id}
                          className={`flex items-center gap-2 p-2 rounded-lg border text-xs cursor-pointer transition ${
                            isSelected
                              ? 'bg-blue-50/80 dark:bg-blue-950/40 border-blue-400 text-blue-900 dark:text-blue-200 font-bold'
                              : 'border-slate-200 dark:border-white/5 text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => {
                              if (isSelected) {
                                setEditForm({
                                  ...editForm,
                                  kelasIds: editForm.kelasIds.filter((id: string) => id !== k.id),
                                })
                              } else {
                                setEditForm({
                                  ...editForm,
                                  kelasIds: [...editForm.kelasIds, k.id],
                                })
                              }
                            }}
                            className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-3.5 h-3.5"
                          />
                          <span className="truncate">{k.nama}</span>
                        </label>
                      )
                    })}
                  </div>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200 dark:border-white/10">
                <button
                  type="button"
                  onClick={() => setShowEditModal(false)}
                  className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
                >
                  Batal
                </button>
                <button
                  id="btn-simpan-edit-tes"
                  data-ai-action="submit-update-ujian"
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs shadow-md transition cursor-pointer disabled:opacity-50 touch-manipulation"
                >
                  {saving ? 'Menyimpan...' : 'Simpan Perubahan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
