'use client'

import React, { useState } from 'react'
import { Plus, Save } from 'lucide-react'

interface TesTambahViewProps {
  mapelList?: any[]
  bankSoalList?: any[] // Alias kompatibilitas
  kelasList: any[]
  onSuccess: () => void
  showNotification: (title: string, message: string, type?: any) => void
}

const formatLocalDatetime = (date: Date = new Date()) => {
  const pad = (n: number) => n.toString().padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function TesTambahView({
  mapelList,
  bankSoalList,
  kelasList,
  onSuccess,
  showNotification,
}: TesTambahViewProps) {
  const rawItems = (mapelList && mapelList.length > 0 ? mapelList : (bankSoalList || [])).filter(
    (m: any) => m.status !== 'TERHAPUS'
  )
  // Urutkan topik aktif di atas dan tandai yang terarsip
  const items = [...rawItems].sort((a, b) => {
    if (a.status === 'NONAKTIF' && b.status !== 'NONAKTIF') return 1
    if (a.status !== 'NONAKTIF' && b.status === 'NONAKTIF') return -1
    return (a.nama || '').localeCompare(b.nama || '')
  })
  const generateJudulTes = (mapelItem: any) => {
    if (!mapelItem) return ''
    const modulName = (mapelItem.namaModul || mapelItem.modul?.nama || 'Ujian CBT').trim()
    const cleanModul = modulName.toLowerCase() === 'default' ? 'Penilaian' : modulName
    const mapelName = (mapelItem.nama || 'Mata Pelajaran').trim()
    const tingkatStr = mapelItem.tingkat ? `Kelas ${mapelItem.tingkat}` : ''
    return [cleanModul, mapelName, tingkatStr].filter(Boolean).join(' - ')
  }

  const defaultSelectedItem = items.find((it) => it.status !== 'NONAKTIF') || items[0]
  const defaultSelectedId = defaultSelectedItem?.id || ''
  const now = new Date()
  const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59)
  const defaultEnd = endOfToday > now ? endOfToday : new Date(now.getTime() + 60 * 60 * 1000)
  const initialDurasi = Math.max(1, Math.floor((defaultEnd.getTime() - now.getTime()) / (1000 * 60)))

  const [form, setForm] = useState({
    kodeUjian: `TES-${Date.now().toString().slice(-4)}`,
    judul: generateJudulTes(defaultSelectedItem),
    deskripsi: '',
    mataPelajaranId: defaultSelectedId,
    durasiMenit: initialDurasi,
    minSoal: '' as string | number,
    maxSoal: '' as string | number,
    minJawaban: '' as string | number,
    waktuMulai: formatLocalDatetime(now),
    waktuSelesai: formatLocalDatetime(defaultEnd),
    acakSoal: true,
    acakOpsi: true,
    tampilkanHasil: false,
    lockBrowser: true,
    modePenilaian: 'POIN_SOAL',
    kelasIds: [] as string[],
  })
  const [saving, setSaving] = useState(false)

  const handleSelectAllKelas = () => {
    if (form.kelasIds.length === kelasList.length) {
      setForm({ ...form, kelasIds: [] })
    } else {
      setForm({ ...form, kelasIds: kelasList.map((k) => k.id) })
    }
  }

  const handleToggleKelas = (kelasId: string) => {
    if (form.kelasIds.includes(kelasId)) {
      setForm({ ...form, kelasIds: form.kelasIds.filter((id) => id !== kelasId) })
    } else {
      setForm({ ...form, kelasIds: [...form.kelasIds, kelasId] })
    }
  }

  const handleSaveTes = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!form.judul || !form.mataPelajaranId) {
      showNotification('Peringatan', 'Judul Tes dan Topik / Mata Pelajaran wajib diisi', 'warning')
      return
    }
    if (form.kelasIds.length === 0) {
      showNotification('Peringatan', 'Pilih minimal satu Group / Kelas peserta yang berhak mengikuti tes ini.', 'warning')
      return
    }

    if (form.waktuMulai && form.waktuSelesai) {
      const startDt = new Date(form.waktuMulai)
      const endDt = new Date(form.waktuSelesai)
      const durasiNum = Number(form.durasiMenit) || 90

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

    const parsedMinSoal = form.minSoal !== '' && form.minSoal !== null ? parseInt(String(form.minSoal), 10) : null
    const parsedMaxSoal = form.maxSoal !== '' && form.maxSoal !== null ? parseInt(String(form.maxSoal), 10) : null
    const parsedMinJawaban =
      form.minJawaban !== '' && form.minJawaban !== null && String(form.minJawaban).trim() !== '0'
        ? parseInt(String(form.minJawaban), 10)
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
    const selectedMapel = items.find((b) => b.id === form.mataPelajaranId)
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
      const finalKode = form.kodeUjian || `TES-${Date.now().toString().slice(-6)}`
      const payloadWaktuMulai = form.waktuMulai ? new Date(form.waktuMulai).toISOString() : undefined
      const payloadWaktuSelesai = form.waktuSelesai ? new Date(form.waktuSelesai).toISOString() : undefined
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'CREATE_UJIAN',
          ...form,
          waktuMulai: payloadWaktuMulai,
          waktuSelesai: payloadWaktuSelesai,
          kodeUjian: finalKode,
        }),
      })

      const json = await res.json()
      if (json.success) {
        showNotification('Berhasil', 'Jadwal Tes baru berhasil dibuat dan didistribusikan ke peserta!', 'success')
        onSuccess()
      } else {
        showNotification('Gagal', json.message || 'Gagal membuat jadwal tes', 'error')
      }
    } catch (err: any) {
      showNotification('Error', 'Gagal membuat tes: ' + err.message, 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="bg-white/85 dark:bg-slate-900/80 border border-slate-200/80 dark:border-white/10 rounded-2xl p-5 sm:p-6 shadow-sm backdrop-blur-xl space-y-5">
      <div className="border-b border-slate-200/80 dark:border-white/10 pb-4">
        <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-white flex items-center gap-2">
          <Plus className="w-5 h-5 text-blue-500" />
          <span>Tambah & Terbitkan Jadwal Tes Baru</span>
        </h2>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
          Formulir pembuatan tes ujian CBT berdasarkan Topik / Mata Pelajaran.
        </p>
      </div>

      <form onSubmit={handleSaveTes} className="space-y-5">
        {/* Identitas Tes */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
              Pilih Topik / Mata Pelajaran *
            </label>
            <select
              id="select-tes-topik"
              data-ai-field="mataPelajaranId"
              required
              value={form.mataPelajaranId}
              onChange={(e) => {
                const target = items.find((b) => b.id === e.target.value)
                setForm({
                  ...form,
                  mataPelajaranId: e.target.value,
                  judul: generateJudulTes(target),
                  durasiMenit: target?.durasiMenit || 90,
                })
              }}
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-white/10 text-base sm:text-xs font-bold text-slate-900 dark:text-white focus:outline-none focus:border-blue-500 cursor-pointer"
            >
              {items.map((bs) => {
                const isArchived = bs.status === 'NONAKTIF'
                return (
                  <option key={bs.id} value={bs.id}>
                    {isArchived ? '[ARSIP] ' : ''}{bs.nama} - {bs._count?.soalList ?? 0} Butir Soal (Kls {bs.tingkat || 10})
                  </option>
                )
              })}
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
              Judul Lengkap Tes Ujian *
            </label>
            <input
              id="input-tes-judul"
              data-ai-field="judul"
              type="text"
              required
              value={form.judul}
              onChange={(e) => setForm({ ...form, judul: e.target.value })}
              placeholder="Contoh: Penilaian Akhir Semester Ganjil - Matematika Wajib Kelas X"
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-white/10 text-base sm:text-xs font-bold text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
            />
          </div>
        </div>

        {/* Waktu & Durasi */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
              Durasi Pengerjaan (Menit) *
            </label>
            <input
              id="input-tes-durasi"
              data-ai-field="durasiMenit"
              type="number"
              required
              readOnly
              value={form.durasiMenit}
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-white/10 text-base sm:text-xs font-bold text-slate-600 dark:text-slate-300 cursor-not-allowed focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
              Jadwal Waktu Mulai *
            </label>
            <input
              id="input-tes-waktu-mulai"
              data-ai-field="waktuMulai"
              type="datetime-local"
              step="60"
              required
              value={form.waktuMulai}
              onChange={(e) => {
                const newMulai = e.target.value
                let newDurasi = form.durasiMenit
                if (newMulai && form.waktuSelesai) {
                  const s = new Date(newMulai)
                  const end = new Date(form.waktuSelesai)
                  if (!isNaN(s.getTime()) && !isNaN(end.getTime()) && end > s) {
                    newDurasi = Math.max(1, Math.floor((end.getTime() - s.getTime()) / (1000 * 60)))
                  }
                }
                setForm({ ...form, waktuMulai: newMulai, durasiMenit: newDurasi })
              }}
              className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-white/10 text-base sm:text-xs font-medium text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
              Jadwal Waktu Selesai *
            </label>
            <input
              id="input-tes-waktu-selesai"
              data-ai-field="waktuSelesai"
              type="datetime-local"
              step="60"
              required
              min={form.waktuMulai || undefined}
              value={form.waktuSelesai}
              onChange={(e) => {
                const newSelesai = e.target.value
                let newDurasi = form.durasiMenit
                if (form.waktuMulai && newSelesai) {
                  const s = new Date(form.waktuMulai)
                  const end = new Date(newSelesai)
                  if (!isNaN(s.getTime()) && !isNaN(end.getTime()) && end > s) {
                    newDurasi = Math.max(1, Math.floor((end.getTime() - s.getTime()) / (1000 * 60)))
                  }
                }
                setForm({ ...form, waktuSelesai: newSelesai, durasiMenit: newDurasi })
              }}
              className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-white/10 text-base sm:text-xs font-medium text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
            />
          </div>
        </div>

        {/* Kuota Butir Soal per Siswa & Syarat Minimal Jawaban */}
        <div className="p-4 rounded-2xl bg-blue-50/60 dark:bg-blue-950/20 border border-blue-100 dark:border-blue-900/30 space-y-3">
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
              <label htmlFor="tes-min-soal" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Min. Soal Ditampilkan
              </label>
              <input
                id="tes-min-soal"
                data-ai-field="minSoal"
                type="number"
                min={1}
                value={form.minSoal}
                onChange={(e) => setForm({ ...form, minSoal: e.target.value })}
                placeholder="Semua soal"
                className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-white/10 text-base sm:text-xs text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
              />
            </div>

            <div>
              <label htmlFor="tes-max-soal" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Maks. Soal Ditampilkan
              </label>
              <input
                id="tes-max-soal"
                data-ai-field="maxSoal"
                type="number"
                min={1}
                value={form.maxSoal}
                onChange={(e) => setForm({ ...form, maxSoal: e.target.value })}
                placeholder="Semua soal"
                className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-white/10 text-base sm:text-xs text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
              />
            </div>

            <div>
              <label htmlFor="tes-min-jawaban" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Min. Wajib Dijawab
              </label>
              <input
                id="tes-min-jawaban"
                data-ai-field="minJawaban"
                type="number"
                min={0}
                value={form.minJawaban}
                onChange={(e) => setForm({ ...form, minJawaban: e.target.value })}
                placeholder="Bebas submit"
                className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-white/10 text-base sm:text-xs text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
              />
            </div>
          </div>

          <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed bg-white/60 dark:bg-slate-900/60 p-2.5 rounded-xl border border-blue-100/60 dark:border-white/5">
            💡 <b>Petunjuk Singkat:</b> Kosongkan jika seluruh soal ditampilkan dan bebas dikumpulkan kapan saja. Jika <b>Min. Wajib Dijawab</b> diisi (misal: <i>25</i>), siswa wajib menjawab minimal 25 butir soal sebelum diperbolehkan menyelesaikan ujian. <span className="font-semibold text-blue-700 dark:text-blue-300">Catatan: Jumlah Min. Wajib Dijawab tidak boleh lebih dari Maks. Soal Ditampilkan (maupun Min. Soal Ditampilkan / total soal topik).</span>
          </p>
        </div>

        {/* Jenis Penilaian */}
        <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-white/5 space-y-2">
          <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
            Jenis Penilaian:
          </label>
          <select
            id="select-tes-mode-penilaian"
            data-ai-field="modePenilaian"
            value={form.modePenilaian}
            onChange={(e) => setForm({ ...form, modePenilaian: e.target.value })}
            className="w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-white/10 text-base sm:text-xs font-bold text-slate-900 dark:text-white focus:outline-none focus:border-blue-500 cursor-pointer"
          >
            <option value="SKALA_100">Skala 100 (Semua soal dinilai hingga total 100)</option>
            <option value="POIN_SOAL">Poin Soal (PG, Kompleks & Menjodohkan = 1 poin; Isian/Esai = 0 & dapat dilewati)</option>
          </select>
        </div>

        {/* Parameter Pengerjaan & Anti-Cheat */}
        <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-white/5 space-y-2">
          <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
            Opsi Pengerjaan & Keamanan Anti-Cheat:
          </label>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <label className="flex items-center gap-2 cursor-pointer text-slate-800 dark:text-slate-200">
              <input
                type="checkbox"
                checked={form.acakSoal}
                onChange={(e) => setForm({ ...form, acakSoal: e.target.checked })}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-4 h-4"
              />
              <span>Acak Butir Soal</span>
            </label>

            <label className="flex items-center gap-2 cursor-pointer text-slate-800 dark:text-slate-200">
              <input
                type="checkbox"
                checked={form.acakOpsi}
                onChange={(e) => setForm({ ...form, acakOpsi: e.target.checked })}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-4 h-4"
              />
              <span>Acak Opsi Pilihan</span>
            </label>

            <label className="flex items-center gap-2 cursor-pointer text-slate-800 dark:text-slate-200">
              <input
                type="checkbox"
                checked={form.lockBrowser}
                onChange={(e) => setForm({ ...form, lockBrowser: e.target.checked })}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-4 h-4"
              />
              <span>Lockdown Browser</span>
            </label>

            <label className="flex items-center gap-2 cursor-pointer text-slate-800 dark:text-slate-200">
              <input
                type="checkbox"
                checked={form.tampilkanHasil}
                onChange={(e) => setForm({ ...form, tampilkanHasil: e.target.checked })}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-4 h-4"
              />
              <span>Tampilkan Nilai ke Siswa</span>
            </label>
          </div>
        </div>

        {/* Pemilihan Group Peserta */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
              Pilih Group / Kelas yang Mengikuti Tes * ({form.kelasIds.length} Dipilih)
            </label>
            <button
              id="btn-select-all-kelas"
              data-ai-action="select-all-kelas"
              type="button"
              onClick={handleSelectAllKelas}
              className="text-xs font-bold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer touch-manipulation"
            >
              {form.kelasIds.length === kelasList.length ? 'Batal Pilih Semua' : 'Pilih Semua Group'}
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5 max-h-48 overflow-y-auto p-3 rounded-2xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-white/5">
            {kelasList.map((k) => {
              const isSelected = form.kelasIds.includes(k.id)
              return (
                <button
                  type="button"
                  key={k.id}
                  data-ai-kelas-id={k.id}
                  data-ai-kelas-nama={k.nama}
                  aria-pressed={isSelected}
                  onClick={() => handleToggleKelas(k.id)}
                  className={`min-h-[44px] p-2.5 rounded-xl border flex items-center gap-2 transition cursor-pointer text-xs font-semibold text-left touch-manipulation ${
                    isSelected
                      ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                      : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-white/10 hover:border-blue-400'
                  }`}
                >
                  <span className="truncate">{k.nama}</span>
                </button>
              )
            })}
          </div>
        </div>

        {/* Submit */}
        <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200/80 dark:border-white/10">
          <button
            id="btn-simpan-tes"
            data-ai-action="submit-create-ujian"
            type="submit"
            disabled={saving}
            className="px-6 py-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs shadow-lg shadow-blue-600/30 transition cursor-pointer flex items-center gap-2 disabled:opacity-50"
          >
            <Save className="w-4 h-4" />
            <span>{saving ? 'Menerbitkan Tes...' : 'Simpan & Terbitkan Jadwal Tes'}</span>
          </button>
        </div>
      </form>
    </div>
  )
}
