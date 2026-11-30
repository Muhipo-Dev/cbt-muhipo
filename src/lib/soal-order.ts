export interface OrderableSoalItem {
  id: string;
  tipeSoal?: string | null;
  nomorUrut?: number | null;
  createdAt?: Date | string | null;
}

const NON_SHUFFLED_SOAL_TYPES = new Set(['ISIAN', 'ESAI', 'ESSAY', 'ISIAN_SINGKAT']);

/**
 * Menentukan apakah butir soal termasuk tipe Isian / Esai yang TIDAK boleh diacak
 * dan harus selalu tetap berurutan sesuai nomor urut input awal hingga akhir.
 */
export function isNonShuffledEssayType(tipeSoal?: string | null): boolean {
  if (!tipeSoal) return false;
  return NON_SHUFFLED_SOAL_TYPES.has(String(tipeSoal).trim().toUpperCase());
}

function compareByOriginalOrder(a: OrderableSoalItem, b: OrderableSoalItem): number {
  const numA = typeof a.nomorUrut === 'number' ? a.nomorUrut : Number.MAX_SAFE_INTEGER;
  const numB = typeof b.nomorUrut === 'number' ? b.nomorUrut : Number.MAX_SAFE_INTEGER;
  if (numA !== numB) return numA - numB;

  const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
  const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
  if (timeA !== timeB) return timeA - timeB;

  return a.id.localeCompare(b.id);
}

function fisherYatesShuffle<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Membentuk daftar urutan ID soal untuk peserta ujian:
 * - Soal pilihan (PG, PG_KOMPLEKS, BENAR_SALAH, MENJODOHKAN) diacak bila `acakSoal` aktif
 *   atau ada pembatasan kuota `minSoal`/`maxSoal`.
 * - Soal ISIAN dan ESAI TIDAK pernah diacak; selalu diurutkan dari nomor urut awal hingga akhir
 *   dan ditempatkan berurutan setelah soal pilihan.
 * - Jika `acakSoal === false` dan tidak ada pembatasan kuota, seluruh soal mengikuti urutan asli.
 */
export function buildStudentSoalOrder(params: {
  soalList: OrderableSoalItem[];
  acakSoal: boolean;
  minSoal?: number | null;
  maxSoal?: number | null;
}): string[] {
  const { soalList, acakSoal } = params;
  const sortedAll = [...soalList].sort(compareByOriginalOrder);
  const totalTersedia = sortedAll.length;
  if (totalTersedia === 0) return [];

  let minLimit = params.minSoal && params.minSoal > 0 ? Number(params.minSoal) : null;
  let maxLimit = params.maxSoal && params.maxSoal > 0 ? Number(params.maxSoal) : null;

  if (minLimit && maxLimit && minLimit > maxLimit) {
    const temp = minLimit;
    minLimit = maxLimit;
    maxLimit = temp;
  }

  let targetCount = totalTersedia;
  if (maxLimit) {
    if (minLimit && minLimit < maxLimit) {
      targetCount = Math.floor(Math.random() * (maxLimit - minLimit + 1)) + minLimit;
    } else {
      targetCount = maxLimit;
    }
    targetCount = Math.min(targetCount, totalTersedia);
  } else if (minLimit) {
    targetCount = Math.min(minLimit, totalTersedia);
  }

  const shouldShuffleChoice = Boolean(acakSoal || maxLimit || minLimit);

  // Jika tidak diacak dan tidak ada pembatasan kuota, pertahankan urutan asli 100%
  if (!shouldShuffleChoice) {
    return sortedAll.map((s) => s.id);
  }

  const choiceSoal: OrderableSoalItem[] = [];
  const essaySoal: OrderableSoalItem[] = [];

  for (const soal of sortedAll) {
    if (isNonShuffledEssayType(soal.tipeSoal)) {
      essaySoal.push(soal);
    } else {
      choiceSoal.push(soal);
    }
  }

  const shuffledChoice = fisherYatesShuffle(choiceSoal);

  // Jika targetCount membatasi total soal, tetap pertahankan soal ISIAN/ESAI secara berurutan
  if (targetCount < totalTersedia) {
    if (essaySoal.length >= targetCount) {
      return essaySoal.slice(0, targetCount).map((s) => s.id);
    }
    const choiceQuota = targetCount - essaySoal.length;
    return [
      ...shuffledChoice.slice(0, choiceQuota).map((s) => s.id),
      ...essaySoal.map((s) => s.id),
    ];
  }

  return [
    ...shuffledChoice.map((s) => s.id),
    ...essaySoal.map((s) => s.id),
  ];
}

