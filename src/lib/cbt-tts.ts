/**
 * CBT MUHIPO — Indonesian Text-to-Speech (TTS) Accessibility Engine
 *
 * Fitur:
 * - Memilih suara Bahasa Indonesia terbaik (Google Bahasa Indonesia, Microsoft Gadis/Ardi, Damayanti, id-ID)
 * - Mengonversi HTML, simbol matematika LaTeX/KaTeX, pecahan, akar, pangkat, dan Unicode ke pengucapan Bahasa Indonesia alami
 * - Memecah naskah panjang menjadi potongan kalimat (sentence chunking) untuk mencegah bug terputus 15 detik di Chrome
 * - Tanpa konflik dengan pemutar audio soal (<audio>), peringatan keamanan (cbtSecurityAudio), maupun Windows Narrator/NVDA
 */

export type TtsRateOption = 0.8 | 1.0 | 1.25 | 1.5;

export interface TtsSpeakCallbacks {
  onStart?: () => void;
  onEnd?: () => void;
  onError?: () => void;
}

export interface TtsQuestionPayload {
  nomor: number;
  totalSoal: number;
  tipeSoal: string;
  pertanyaan: string;
  hasGambar?: boolean;
  hasAudio?: boolean;
  opsiJawaban?: Array<{
    id: string;
    label: string;
    konten: string;
    gambar?: string;
  }>;
  matchingData?: string;
  jawabanDipilih?: string;
  raguRagu?: boolean;
}

const SUPERSCRIPT_MAP: Record<string, string> = {
  '⁰': '0',
  '¹': '1',
  '²': '2',
  '³': '3',
  '⁴': '4',
  '⁵': '5',
  '⁶': '6',
  '⁷': '7',
  '⁸': '8',
  '⁹': '9',
  '⁺': ' plus ',
  '⁻': ' minus ',
  'ⁿ': 'n',
};

const SUBSCRIPT_MAP: Record<string, string> = {
  '₀': '0',
  '₁': '1',
  '₂': '2',
  '₃': '3',
  '₄': '4',
  '₅': '5',
  '₆': '6',
  '₇': '7',
  '₈': '8',
  '₉': '9',
};

/**
 * Mengonversi konten soal HTML + LaTeX/KaTeX + simbol matematika menjadi teks Bahasa Indonesia
 * yang natural saat dibacakan oleh Web Speech API.
 */
export function convertExamContentToIndonesianSpeech(raw: string): string {
  if (!raw) return '';

  let s = raw;

  // 1. Tangani tag media HTML terlebih dahulu sebelum tag dihapus
  s = s.replace(/<img[^>]*alt=["']([^"']+)["'][^>]*>/gi, (_, alt: string) => {
    const cleanAlt = alt.trim();
    return cleanAlt && cleanAlt.toLowerCase() !== 'gambar' ? ` (Gambar: ${cleanAlt}) ` : ' (terdapat gambar) ';
  });
  s = s.replace(/<img[^>]*>/gi, ' (terdapat gambar) ');
  s = s.replace(/<audio[^>]*>[\s\S]*?<\/audio>/gi, ' (terdapat audio soal) ');
  s = s.replace(/<video[^>]*>[\s\S]*?<\/video>/gi, ' (terdapat video) ');
  s = s.replace(/<br\s*\/?>/gi, '. ');
  s = s.replace(/<\/(p|div|li|tr|h[1-6])>/gi, '. ');
  s = s.replace(/<\/(td|th)>/gi, ', ');

  // 2. Hapus sisa tag HTML
  s = s.replace(/<[^>]+>/g, ' ');

  // 3. Decode entitas HTML umum
  s = s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&radic;|&#8730;|&#x221a;/gi, '√')
    .replace(/&plusmn;|&#177;/gi, '±')
    .replace(/&times;/gi, '×')
    .replace(/&divide;/gi, '÷')
    .replace(/&le;/gi, '≤')
    .replace(/&ge;/gi, '≥')
    .replace(/&ne;/gi, '≠')
    .replace(/&deg;/gi, '°');

  // 4. Hapus delimiter LaTeX ($$, $, \(, \), \[, \])
  s = s
    .replace(/\$\$/g, ' ')
    .replace(/\$/g, ' ')
    .replace(/\\\[|\\\]|\\\(|\\\)/g, ' ');

  // 5. Konversi struktur LaTeX ke Bahasa Indonesia
  // Pecahan: \frac{a}{b}, \dfrac{a}{b}, \tfrac{a}{b}, \cfrac{a}{b}
  for (let pass = 0; pass < 3; pass++) {
    s = s.replace(/\\(?:d|t|c)?frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g, ' pecahan $1 per $2 ');
  }

  // Akar pangkat-n & akar kuadrat: \sqrt[n]{x}, \sqrt{x}, ³√8, ∛8, ∜16
  s = s.replace(/\\sqrt\s*\[([^\]]+)\]\s*\{([^{}]+)\}/g, ' akar pangkat $1 dari $2 ');
  s = s.replace(/\\sqrt\s*\{([^{}]+)\}/g, ' akar kuadrat dari $1 ');
  s = s.replace(/([²³⁴⁵⁶⁷⁸⁹ⁿ]+)\s*√\s*\{?([^}\s]+)\}?/g, (_, sup: string, val: string) => {
    const idx = Array.from(sup)
      .map((ch) => SUPERSCRIPT_MAP[ch] || ch)
      .join('');
    return ` akar pangkat ${idx} dari ${val} `;
  });
  s = s.replace(/∛\s*(\d+|[a-zA-Z]+)/g, ' akar pangkat 3 dari $1 ');
  s = s.replace(/∜\s*(\d+|[a-zA-Z]+)/g, ' akar pangkat 4 dari $1 ');
  s = s.replace(/√\s*\[([^\]]+)\]\s*\{?([^}\s]+)\}?/g, ' akar pangkat $1 dari $2 ');
  s = s.replace(/√\s*\(([^)]+)\)/g, ' akar kuadrat dari $1 ');
  s = s.replace(/√\s*([0-9a-zA-Z.,]+)/g, ' akar kuadrat dari $1 ');

  // Pangkat LaTeX: x^{2}, x^2
  s = s.replace(/\^\s*\{([^{}]+)\}/g, ' pangkat $1 ');
  s = s.replace(/\^\s*([0-9a-zA-Z+\-]+)/g, ' pangkat $1 ');

  // Indeks bawah LaTeX: x_{1}, x_1
  s = s.replace(/_\s*\{([^{}]+)\}/g, ' indeks $1 ');
  s = s.replace(/_\s*([0-9a-zA-Z]+)/g, ' indeks $1 ');

  // Operator & simbol LaTeX
  s = s
    .replace(/\\times\b/g, ' dikali ')
    .replace(/\\cdot\b/g, ' dikali ')
    .replace(/\\div\b/g, ' dibagi ')
    .replace(/\\pm\b/g, ' plus minus ')
    .replace(/\\le\b|\\leq\b/g, ' kurang dari atau sama dengan ')
    .replace(/\\ge\b|\\geq\b/g, ' lebih dari atau sama dengan ')
    .replace(/\\ne\b|\\neq\b/g, ' tidak sama dengan ')
    .replace(/\\approx\b/g, ' kira-kira sama dengan ')
    .replace(/\\infty\b/g, ' tak hingga ')
    .replace(/\\pi\b/g, ' pi ')
    .replace(/\\alpha\b/g, ' alfa ')
    .replace(/\\beta\b/g, ' beta ')
    .replace(/\\gamma\b/g, ' gama ')
    .replace(/\\delta\b/g, ' delta ')
    .replace(/\\theta\b/g, ' teta ')
    .replace(/\\sigma\b/g, ' sigma ')
    .replace(/\\omega\b/g, ' omega ')
    .replace(/\\sum\b/g, ' sigma jumlah ')
    .replace(/\\int\b/g, ' integral ')
    .replace(/\\lim\b/g, ' limit ')
    .replace(/\\sin\b/g, ' sinus ')
    .replace(/\\cos\b/g, ' kosinus ')
    .replace(/\\tan\b/g, ' tangen ')
    .replace(/\\log\b/g, ' logaritma ')
    .replace(/\\left|\\right|\\,|\\;|\\:|\\!/g, ' ')
    .replace(/\\[a-zA-Z]+/g, ' ')
    .replace(/[{}]/g, ' ');

  // 6. Konversi simbol Unicode matematika
  s = s.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻ⁿ]+/g, (match) => {
    const converted = Array.from(match)
      .map((ch) => SUPERSCRIPT_MAP[ch] || ch)
      .join('');
    return ` pangkat ${converted} `;
  });

  s = s.replace(/[₀₁₂₃₄₅₆₇₈₉]+/g, (match) => {
    const converted = Array.from(match)
      .map((ch) => SUBSCRIPT_MAP[ch] || ch)
      .join('');
    return ` indeks ${converted} `;
  });

  s = s
    .replace(/×/g, ' dikali ')
    .replace(/÷/g, ' dibagi ')
    .replace(/±/g, ' plus minus ')
    .replace(/≤/g, ' kurang dari atau sama dengan ')
    .replace(/≥/g, ' lebih dari atau sama dengan ')
    .replace(/≠/g, ' tidak sama dengan ')
    .replace(/≈/g, ' kira-kira sama dengan ')
    .replace(/°/g, ' derajat ')
    .replace(/π/g, ' pi ')
    .replace(/∞/g, ' tak hingga ')
    .replace(/%/g, ' persen ')
    .replace(/\s*=\s*/g, ' sama dengan ')
    .replace(/\s*\+\s*/g, ' ditambah ')
    .replace(/(\d|[a-zA-Z)])\s*[−–-]\s*(\d|[a-zA-Z(])/g, '$1 dikurangi $2')
    .replace(/\s*<\s*/g, ' kurang dari ')
    .replace(/\s*>\s*/g, ' lebih dari ');

  // Rapikan spasi & titik ganda
  s = s
    .replace(/\s+/g, ' ')
    .replace(/(\.\s*){2,}/g, '. ')
    .trim();

  return s;
}

/**
 * Memecah teks panjang menjadi potongan kalimat <= ~190 karakter agar
 * Chrome Web Speech API tidak terputus setelah 15 detik.
 */
function splitIntoSpeechChunks(text: string, maxLen = 190): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];

  const sentences = clean.split(/(?<=[.!?])\s+/);
  const chunks: string[] = [];
  let buffer = '';

  for (const sentence of sentences) {
    if (!sentence) continue;
    if ((buffer + ' ' + sentence).trim().length <= maxLen) {
      buffer = (buffer + ' ' + sentence).trim();
    } else {
      if (buffer) chunks.push(buffer);
      if (sentence.length <= maxLen) {
        buffer = sentence;
      } else {
        // Pecah kalimat super panjang pada koma atau spasi
        const words = sentence.split(/\s+/);
        let sub = '';
        for (const w of words) {
          if ((sub + ' ' + w).trim().length <= maxLen) {
            sub = (sub + ' ' + w).trim();
          } else {
            if (sub) chunks.push(sub);
            sub = w;
          }
        }
        buffer = sub;
      }
    }
  }
  if (buffer) chunks.push(buffer);
  return chunks;
}

/**
 * Membangun naskah bacaan Bahasa Indonesia lengkap untuk semua tipe soal CBT
 */
export function buildSoalSpeechText(
  payload: TtsQuestionPayload,
  mode: 'full' | 'question' | 'options' = 'full'
): string {
  const parts: string[] = [];
  const tipeLabelMap: Record<string, string> = {
    PG: 'Pilihan Ganda',
    PG_KOMPLEKS: 'Pilihan Ganda Kompleks',
    BENAR_SALAH: 'Benar atau Salah',
    BENAR_SALAH_KOMPLEKS: 'Benar atau Salah Majemuk',
    MENJODOHKAN: 'Menjodohkan',
    ISIAN: 'Isian Singkat',
    ESAI: 'Uraian Esai',
  };

  const tipeLabel = tipeLabelMap[payload.tipeSoal] || payload.tipeSoal.replace(/_/g, ' ');

  if (mode === 'full' || mode === 'question') {
    parts.push(`Soal nomor ${payload.nomor} dari ${payload.totalSoal}, tipe ${tipeLabel}.`);
    if (payload.raguRagu) {
      parts.push('Soal ini sedang ditandai ragu-ragu.');
    }
    if (payload.hasAudio) {
      parts.push('Soal ini memiliki pemutar audio listening.');
    }
    if (payload.hasGambar) {
      parts.push('Soal ini menyertakan gambar.');
    }
    const qText = convertExamContentToIndonesianSpeech(payload.pertanyaan);
    if (qText) {
      parts.push(qText.endsWith('.') || qText.endsWith('?') || qText.endsWith('!') ? qText : `${qText}.`);
    }
  }

  if (mode === 'full' || mode === 'options') {
    const opsi = payload.opsiJawaban || [];

    if (payload.tipeSoal === 'PG' || payload.tipeSoal === 'BENAR_SALAH') {
      if (opsi.length > 0) {
        parts.push('Pilihan jawaban:');
        for (const item of opsi) {
          const optText = convertExamContentToIndonesianSpeech(item.konten);
          const selectedTag = payload.jawabanDipilih === item.id ? ' (sedang dipilih)' : '';
          const imgTag = item.gambar ? ' (memiliki gambar)' : '';
          parts.push(`Opsi ${item.label}: ${optText || 'gambar'}${imgTag}${selectedTag}.`);
        }
      }
    } else if (payload.tipeSoal === 'PG_KOMPLEKS') {
      let chosenIds: string[] = [];
      try {
        if (payload.jawabanDipilih) chosenIds = JSON.parse(payload.jawabanDipilih);
      } catch {
        chosenIds = [];
      }
      parts.push('Pilihan ganda kompleks, pilih satu atau lebih jawaban yang benar:');
      for (const item of opsi) {
        const optText = convertExamContentToIndonesianSpeech(item.konten);
        const checkedTag = chosenIds.includes(item.id) ? ' (sudah dicentang)' : '';
        parts.push(`Opsi ${item.label}: ${optText || 'gambar'}${checkedTag}.`);
      }
    } else if (payload.tipeSoal === 'BENAR_SALAH_KOMPLEKS') {
      let chosenMap: Record<string, string> = {};
      try {
        if (payload.jawabanDipilih) chosenMap = JSON.parse(payload.jawabanDipilih);
      } catch {
        chosenMap = {};
      }
      parts.push('Tentukan Benar atau Salah untuk setiap pernyataan berikut:');
      opsi.forEach((item, idx) => {
        const stText = convertExamContentToIndonesianSpeech(item.konten);
        const val = chosenMap[item.id];
        const statusTag = val ? ` (jawaban saat ini: ${val.toLowerCase()})` : ' (belum dijawab)';
        parts.push(`Pernyataan ${item.label || idx + 1}: ${stText}${statusTag}.`);
      });
    } else if (payload.tipeSoal === 'MENJODOHKAN') {
      let leftItems: string[] = [];
      let rightOpts: string[] = [];
      let chosenMatches: Record<string, string> = {};
      try {
        if (payload.matchingData) {
          const parsed = JSON.parse(payload.matchingData);
          if (Array.isArray(parsed)) {
            leftItems = parsed.map((p: any) => String(p?.left ?? '')).filter(Boolean);
            rightOpts = Array.from(new Set(parsed.map((p: any) => String(p?.right ?? '').trim()).filter(Boolean))).sort();
          } else if (parsed && typeof parsed === 'object') {
            leftItems = Array.isArray(parsed.leftItems) ? parsed.leftItems : [];
            rightOpts = Array.isArray(parsed.rightOptions) ? parsed.rightOptions : [];
          }
        }
        if (payload.jawabanDipilih) chosenMatches = JSON.parse(payload.jawabanDipilih);
      } catch {
        leftItems = [];
        rightOpts = [];
      }
      if (leftItems.length > 0) {
        parts.push('Pasangkan pernyataan berikut:');
        leftItems.forEach((leftLabel, idx) => {
          const leftText = convertExamContentToIndonesianSpeech(leftLabel);
          const matched = chosenMatches[leftLabel];
          const matchTag = matched
            ? ` dipasangkan dengan ${convertExamContentToIndonesianSpeech(matched)}`
            : ' belum dipasangkan';
          parts.push(`Nomor ${idx + 1}: ${leftText}, ${matchTag}.`);
        });
        if (rightOpts.length > 0) {
          parts.push(
            `Pilihan pasangan yang tersedia: ${rightOpts
              .map((r) => convertExamContentToIndonesianSpeech(r))
              .join(', ')}.`
          );
        }
      }
    } else if (payload.tipeSoal === 'ISIAN' || payload.tipeSoal === 'ESAI') {
      const currentAns = (payload.jawabanDipilih || '').trim();
      if (currentAns) {
        parts.push(`Jawaban Anda saat ini: ${currentAns}.`);
      } else {
        parts.push('Kolom jawaban saat ini masih kosong. Silakan ketik jawaban Anda.');
      }
    }
  }

  return parts.join(' ');
}

/**
 * Memilih suara TTS WANITA Bahasa Indonesia ASLI (native id-ID) terbaik lintas platform:
 * - Windows / Edge: Microsoft Gadis Online (Natural) / Microsoft Gadis
 * - Chrome / Android: Google Bahasa Indonesia, Android TTS female (id-id-x-idc / id-id-x-idf / id-id-x-dfz)
 * - Apple iOS / iPadOS / macOS: Damayanti
 *
 * PENTING:
 * - Tidak pernah memilih suara non-Indonesia (en-US/en-GB) agar tidak berlogat asing/terjemahan.
 * - Suara pria (Andika, Ardi, id-id-x-ide/idd) diposisikan sebagai cadangan terakhir hanya jika tidak ada suara wanita Indonesia.
 * - Jika `preferLocalOnly` aktif (offline/LAN tanpa internet), hanya memilih suara Indonesia lokal (`localService === true`).
 */
export function selectBestIndonesianFemaleVoice(preferLocalOnly = false): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  try {
    const voices = window.speechSynthesis.getVoices() || [];
    if (voices.length === 0) return null;

    const isNativeIndonesian = (v: SpeechSynthesisVoice): boolean => {
      const lang = (v.lang || '').toLowerCase().replace('_', '-');
      const name = (v.name || '').toLowerCase();
      return (
        lang === 'id' ||
        lang.startsWith('id-') ||
        lang.startsWith('in-id') ||
        name.includes('indonesia') ||
        /\b(gadis|damayanti|andika|ardi)\b/i.test(name)
      );
    };

    const isOfflineLocal = (v: SpeechSynthesisVoice): boolean => {
      if (!v.localService) return false;
      const name = (v.name || '').toLowerCase();
      return !/\bonline\b|\bcloud\b|\bnetwork\b/i.test(name);
    };

    const isOfflineBrowser = typeof navigator !== 'undefined' && navigator.onLine === false;
    const indoVoices = voices.filter(isNativeIndonesian);
    if (indoVoices.length === 0) return null;

    const candidates =
      preferLocalOnly || isOfflineBrowser
        ? indoVoices.filter(isOfflineLocal)
        : indoVoices;

    if (candidates.length === 0) return null;

    const scoreVoice = (v: SpeechSynthesisVoice): number => {
      const name = (v.name || '').toLowerCase();
      const lang = (v.lang || '').toLowerCase().replace('_', '-');
      let score = 0;

      // Prioritas utama: Suara WANITA Bahasa Indonesia asli
      const isFemaleIndo =
        /\b(gadis|damayanti|female|wanita|perempuan|siti|ayu|putri|intan)\b/i.test(name) ||
        /google\s+bahasa\s+indonesia/i.test(name) ||
        /id-id-x-(idc|idf|dfz)/i.test(name);

      // Deteksi suara PRIA Indonesia agar tidak terpilih selama masih ada suara wanita
      const isMaleIndo =
        /\b(andika|ardi|male|pria|laki)\b/i.test(name) ||
        /id-id-x-(ide|idd)/i.test(name);

      if (isFemaleIndo) score += 100;
      if (isMaleIndo) score -= 80;

      // Kualitas suara natural/neural & merek native Indonesia
      if (/natural|neural/i.test(name)) score += 25;
      if (/google\s+bahasa\s+indonesia/i.test(name)) score += 20;
      if (/gadis|damayanti/i.test(name)) score += 20;
      if (isOfflineLocal(v)) score += 15;
      if (lang === 'id-id') score += 10;

      return score;
    };

    const sorted = [...candidates].sort((a, b) => scoreVoice(b) - scoreVoice(a));
    return sorted[0] || null;
  } catch {
    return null;
  }
}

class CBTIndonesianTTS {
  private cachedVoice: SpeechSynthesisVoice | null = null;
  private isSpeakingNow = false;
  private sessionToken = 0;
  private activeUtterance: SpeechSynthesisUtterance | null = null;
  private startWatchdogTimer: ReturnType<typeof setTimeout> | null = null;
  // Otomatis beralih ke local-only jika voice cloud gagal/timeout di jaringan LAN offline
  private forceLocalOnly = false;

  constructor() {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      // Pre-warm daftar suara Wanita Bahasa Indonesia asli sejak awal
      this.resolveIndonesianVoice();
      if (typeof window.speechSynthesis.addEventListener === 'function') {
        window.speechSynthesis.addEventListener('voiceschanged', () => {
          this.cachedVoice = null;
          this.resolveIndonesianVoice();
        });
      }
    }
  }

  public isSupported(): boolean {
    return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
  }

  public getIsSpeaking(): boolean {
    return this.isSpeakingNow;
  }

  public getVoiceInfo(): { voiceName: string | null; lang: string; isOfflineLocal: boolean } {
    const v = this.resolveIndonesianVoice();
    return {
      voiceName: v?.name || null,
      lang: v?.lang || 'id-ID',
      isOfflineLocal: v ? Boolean(v.localService) : true,
    };
  }

  private resolveIndonesianVoice(strictLocal = this.forceLocalOnly): SpeechSynthesisVoice | null {
    if (!this.isSupported()) return null;
    const selected = selectBestIndonesianFemaleVoice(strictLocal);
    if (selected) {
      this.cachedVoice = selected;
      return selected;
    }
    return null;
  }

  private clearStartWatchdog(): void {
    if (this.startWatchdogTimer) {
      clearTimeout(this.startWatchdogTimer);
      this.startWatchdogTimer = null;
    }
  }

  public stop(): void {
    this.sessionToken += 1;
    this.isSpeakingNow = false;
    this.activeUtterance = null;
    this.clearStartWatchdog();
    if (!this.isSupported()) return;
    try {
      window.speechSynthesis.cancel();
    } catch {
      // silent
    }
  }

  public speak(text: string, rate: number = 1.0, callbacks?: TtsSpeakCallbacks): void {
    if (!this.isSupported() || !text.trim()) {
      callbacks?.onEnd?.();
      return;
    }

    this.stop();
    const myToken = this.sessionToken;
    const chunks = splitIntoSpeechChunks(text);
    if (chunks.length === 0) {
      callbacks?.onEnd?.();
      return;
    }

    const synth = window.speechSynthesis;
    const clampedRate = Math.min(1.8, Math.max(0.6, rate));
    const voice = this.resolveIndonesianVoice();

    // Daftarkan listener onvoiceschanged bila voices belum termuat
    if (!voice && typeof synth.addEventListener === 'function') {
      const onVoices = () => {
        this.resolveIndonesianVoice();
      };
      synth.addEventListener('voiceschanged', onVoices, { once: true });
    }

    let idx = 0;
    let retriedChunkWithOsDefault = false;
    this.isSpeakingNow = true;
    callbacks?.onStart?.();

    const speakNext = (forceOsDefaultVoice = false) => {
      if (this.sessionToken !== myToken) return;
      this.clearStartWatchdog();

      if (idx >= chunks.length) {
        this.isSpeakingNow = false;
        this.activeUtterance = null;
        callbacks?.onEnd?.();
        return;
      }

      try {
        if (synth.paused) {
          synth.resume();
        }
        const utterance = new SpeechSynthesisUtterance(chunks[idx]);
        utterance.lang = 'id-ID';
        utterance.rate = clampedRate;
        utterance.pitch = 1.0;
        utterance.volume = 1.0;

        const resolved = forceOsDefaultVoice
          ? this.resolveIndonesianVoice(true)
          : this.resolveIndonesianVoice(this.forceLocalOnly);
        if (resolved) {
          utterance.voice = resolved;
          utterance.lang = resolved.lang || 'id-ID';
        }

        let hasStarted = false;
        utterance.onstart = () => {
          hasStarted = true;
          this.clearStartWatchdog();
        };

        utterance.onend = () => {
          if (this.sessionToken !== myToken) return;
          this.clearStartWatchdog();
          retriedChunkWithOsDefault = false;
          idx += 1;
          speakNext(false);
        };

        utterance.onerror = (ev) => {
          if (this.sessionToken !== myToken) return;
          this.clearStartWatchdog();
          const errType = (ev as SpeechSynthesisErrorEvent)?.error;

          if (errType === 'interrupted' || errType === 'canceled') {
            this.isSpeakingNow = false;
            this.activeUtterance = null;
            callbacks?.onEnd?.();
            return;
          }

          // Auto-fallback offline: jika voice tertentu gagal (network/synthesis-unavailable),
          // coba ulang 1x dengan OS default local synthesizer (voice = null, lang = 'id-ID')!
          if (!retriedChunkWithOsDefault && !forceOsDefaultVoice) {
            retriedChunkWithOsDefault = true;
            this.forceLocalOnly = true;
            this.cachedVoice = null;
            try {
              synth.cancel();
            } catch {}
            setTimeout(() => speakNext(true), 80);
            return;
          }

          this.isSpeakingNow = false;
          this.activeUtterance = null;
          callbacks?.onError?.();
        };

        this.activeUtterance = utterance;
        synth.speak(utterance);

        // Watchdog anti-hang offline: jika voice tidak mulai dalam 2.5 detik, otomatis fallback ke OS local default
        if (!forceOsDefaultVoice && !retriedChunkWithOsDefault) {
          this.startWatchdogTimer = setTimeout(() => {
            if (this.sessionToken !== myToken || hasStarted) return;
            retriedChunkWithOsDefault = true;
            this.forceLocalOnly = true;
            this.cachedVoice = null;
            try {
              synth.cancel();
            } catch {}
            setTimeout(() => speakNext(true), 80);
          }, 2500);
        }
      } catch {
        this.clearStartWatchdog();
        this.isSpeakingNow = false;
        this.activeUtterance = null;
        callbacks?.onError?.();
      }
    };

    // Sedikit jeda setelah cancel() untuk mencegah bug Chrome tidak memulai utterance baru
    setTimeout(() => speakNext(false), 60);
  }
}

export const cbtIndonesianTTS = new CBTIndonesianTTS();

