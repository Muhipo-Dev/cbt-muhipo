/**
 * CBT Security & Cross-Platform Anti-Cheat Engine
 * Dukungan Lintas Platform & Browser:
 * - Desktop: Chrome, Firefox (Mozilla), Brave, Edge, Safari (macOS)
 * - Mobile & Tablet: Android (Chrome, Brave, Firefox, Exambro WebView), iOS/iPadOS (Safari, Chrome for iOS, SEB)
 */

export interface DeviceSecurityInfo {
  isIOS: boolean;
  isAndroid: boolean;
  isMobile: boolean;
  isTablet: boolean;
  isSafari: boolean;
  isFirefox: boolean;
  isBrave: boolean;
  isExambroOrSEB: boolean;
  hasDisplayMedia: boolean;
  hasFullscreen: boolean;
  deviceName: string;
}

export function detectDeviceSecurityInfo(): DeviceSecurityInfo {
  if (typeof window === 'undefined') {
    return {
      isIOS: false,
      isAndroid: false,
      isMobile: false,
      isTablet: false,
      isSafari: false,
      isFirefox: false,
      isBrave: false,
      isExambroOrSEB: false,
      hasDisplayMedia: false,
      hasFullscreen: false,
      deviceName: 'Server Environment',
    };
  }

  const ua = navigator.userAgent || navigator.vendor || (window as any).opera || '';
  const isIPadOS = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  const isIOS = /iPad|iPhone|iPod/.test(ua) || isIPadOS;
  const isAndroid = /Android/i.test(ua);
  const isTablet = /Tablet|iPad/i.test(ua) || isIPadOS || (isAndroid && !/Mobile/i.test(ua));
  const isMobile = (/Mobi|Android/i.test(ua) || isIOS) && !isTablet;

  const isFirefox = /Firefox|FxiOS/i.test(ua);
  const isSafari = /Safari/i.test(ua) && !/Chrome|CriOS|FxiOS|EdgiOS|Brave/i.test(ua);
  const isBrave = Boolean((navigator as any).brave && typeof (navigator as any).brave.isBrave === 'function');

  const w: any = window;
  const isExambroOrSEB = Boolean(
    /SEB|SafeExamBrowser|Exambro|ExamBrowser|CBTExambro|Examora|FlyExam|CandyExambro|MuhipoExambro/i.test(ua) ||
      w.Exambro ||
      w.Android ||
      w.cbtBridge ||
      w.SafeExamBrowser
  );

  const hasDisplayMedia = Boolean(
    navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function'
  );

  // Deteksi Fullscreen API:
  // Di iPhone (iOS Safari / Chrome iOS), Apple tidak menyediakan requestFullscreen pada elemen HTML biasa.
  // Di iPadOS Safari modern, Android Chrome, dan Desktop, kita cek dukungan nyata pada documentElement.
  const doc: any = typeof document !== 'undefined' ? document : {};
  const docEl: any = doc.documentElement || {};
  const canElementRequestFs = Boolean(
    docEl.requestFullscreen ||
      docEl.webkitRequestFullscreen ||
      docEl.mozRequestFullScreen ||
      docEl.msRequestFullscreen
  );
  const hasNativeFullscreen = Boolean(
    canElementRequestFs &&
      (doc.fullscreenEnabled ||
        doc.webkitFullscreenEnabled ||
        doc.mozFullScreenEnabled ||
        doc.msFullscreenEnabled)
  );

  // Pada iPhone (isIOS && !isTablet) serta aplikasi Exambro/SEB yang sudah berjalan dalam native Kiosk Mode penuh,
  // jangan memaksa HTML Fullscreen overlay yang dapat terputus ketika keyboard virtual on-screen muncul.
  const isIPhone = isIOS && !isTablet;
  const hasFullscreen = Boolean(hasNativeFullscreen && !isIPhone && !isExambroOrSEB);

  let deviceName = 'Desktop PC / Laptop';
  if (isIOS) {
    deviceName = isTablet ? 'Apple iPad (iPadOS)' : 'Apple iPhone (iOS)';
  } else if (isAndroid) {
    deviceName = isTablet ? 'Android Tablet' : 'Android Smartphone';
  } else if (/Macintosh|Mac OS X/i.test(ua)) {
    deviceName = 'Apple Mac / MacBook (macOS)';
  }

  return {
    isIOS,
    isAndroid,
    isMobile,
    isTablet,
    isSafari,
    isFirefox,
    isBrave,
    isExambroOrSEB,
    hasDisplayMedia,
    hasFullscreen,
    deviceName,
  };
}

/**
 * Screen Wake Lock Manager (Mencegah layar smartphone mati otomatis / terkunci saat membaca soal panjang)
 * Didukung di Chrome Android, Safari iOS 16.4+, Chrome/Edge Desktop.
 */
class CBTWakeLockManager {
  private sentinel: any = null;

  public async requestWakeLock(): Promise<boolean> {
    if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return false;
    try {
      if (this.sentinel && !this.sentinel.released) return true;
      this.sentinel = await (navigator as any).wakeLock.request('screen');
      return true;
    } catch {
      return false;
    }
  }

  public async releaseWakeLock(): Promise<void> {
    try {
      if (this.sentinel) {
        await this.sentinel.release();
        this.sentinel = null;
      }
    } catch {
      this.sentinel = null;
    }
  }
}

export const cbtWakeLock = new CBTWakeLockManager();

class CBTSecurityAudio {
  private audioCtx: AudioContext | null = null;
  private isUnlocked = false;
  private speechUnlocked = false;
  private cachedIndonesianVoice: SpeechSynthesisVoice | null = null;
  private activeUtterance: SpeechSynthesisUtterance | null = null;

  /**
   * Memilih suara Bahasa Indonesia OFFLINE LOKAL (localService === true) sebagai prioritas utama
   * agar peringatan suara keamanan tetap 100% bekerja di LAN sekolah tanpa koneksi internet!
   */
  private resolveBestIndonesianVoice(): SpeechSynthesisVoice | null {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
    try {
      const voices = window.speechSynthesis.getVoices() || [];
      if (voices.length === 0) return this.cachedIndonesianVoice;

      const isIdVoice = (v: SpeechSynthesisVoice) => {
        const lang = (v.lang || '').toLowerCase();
        const name = (v.name || '').toLowerCase();
        return lang.startsWith('id') || lang.startsWith('in-id') || name.includes('indonesia');
      };
      const isOfflineLocal = (v: SpeechSynthesisVoice) =>
        Boolean(v.localService) && !/\bonline\b|\bcloud\b|\bnetwork\b/i.test(v.name || '');

      const localIdVoices = voices.filter((v) => isIdVoice(v) && isOfflineLocal(v));
      if (localIdVoices.length > 0) {
        const preferredLocal =
          localIdVoices.find((v) => /andika|damayanti|gadis|ardi|local|samsung/i.test(v.name)) ||
          localIdVoices[0];
        this.cachedIndonesianVoice = preferredLocal;
        return preferredLocal;
      }

      // Jika tidak ada suara id-ID lokal, jangan paksa voice cloud (yang akan gagal/hang di LAN offline)
      return null;
    } catch {}
    return this.cachedIndonesianVoice;
  }

  /**
   * Unlock AudioContext & Web Speech API pada ketukan pertama peserta (Kompatibel iOS Safari & Chrome Android Autoplay Policy)
   */
  public unlockAudio() {
    if (typeof window === 'undefined') return;
    try {
      const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;

      if (!this.audioCtx && AudioContextClass) {
        this.audioCtx = new AudioContextClass();
      }

      if (this.audioCtx && this.audioCtx.state === 'suspended') {
        this.audioCtx.resume().catch(() => {});
      }

      // Mainkan silent oscillator sekejap agar policy Web Audio iOS/Safari/Android ter-unlock
      if (this.audioCtx && !this.isUnlocked) {
        const buffer = this.audioCtx.createBuffer(1, 1, 22050);
        const source = this.audioCtx.createBufferSource();
        source.buffer = buffer;
        source.connect(this.audioCtx.destination);
        source.start(0);
        this.isUnlocked = true;
      }

      // Inisialisasi & unlock antrean Web Speech API di iOS Safari & Chrome Mobile
      if ('speechSynthesis' in window) {
        this.resolveBestIndonesianVoice();
        if (typeof window.speechSynthesis.onvoiceschanged !== 'function') {
          window.speechSynthesis.onvoiceschanged = () => {
            this.resolveBestIndonesianVoice();
          };
        }
        if (!this.speechUnlocked) {
          const primer = new SpeechSynthesisUtterance(' ');
          primer.volume = 0;
          primer.lang = 'id-ID';
          window.speechSynthesis.speak(primer);
          this.speechUnlocked = true;
        }
      }
    } catch (e) {
      console.warn('Audio unlock error:', e);
    }
  }

  /**
   * Nada Alarm Peringatan Pelanggaran Volume Tinggi (Diputar Paksa Keras agar Terdengar Pengawas + Getar Haptic)
   */
  public playWarningBuzzer() {
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate([300, 100, 300, 100, 450]);
      }
      this.unlockAudio();
      if (!this.audioCtx) return;

      if (this.audioCtx.state === 'suspended') {
        this.audioCtx.resume().catch(() => {});
      }

      const now = this.audioCtx.currentTime;

      // Gunakan DynamicsCompressor agar volume maksimal (gain 1.0) terdengar sangat nyaring & jelas tanpa distorsi pecah
      const masterGain = this.audioCtx.createGain();
      masterGain.gain.setValueAtTime(1.0, now);

      const compressor = this.audioCtx.createDynamicsCompressor();
      compressor.threshold.setValueAtTime(-6, now);
      compressor.knee.setValueAtTime(12, now);
      compressor.ratio.setValueAtTime(12, now);
      compressor.attack.setValueAtTime(0.003, now);
      compressor.release.setValueAtTime(0.15, now);

      masterGain.connect(compressor);
      compressor.connect(this.audioCtx.destination);

      // 3 siklus sirine peringatan tegas & nyaring (frekuensi tinggi 980Hz - 1480Hz) agar langsung terdengar pengawas ruangan
      [
        { offset: 0, freqStart: 1320, freqEnd: 980, dur: 0.28 },
        { offset: 0.34, freqStart: 1480, freqEnd: 1046.5, dur: 0.28 },
        { offset: 0.68, freqStart: 1320, freqEnd: 880, dur: 0.36 },
      ].forEach(({ offset, freqStart, freqEnd, dur }) => {
        const oscMain = this.audioCtx!.createOscillator();
        const oscSub = this.audioCtx!.createOscillator();
        const gain = this.audioCtx!.createGain();

        oscMain.type = 'sawtooth';
        oscSub.type = 'square';

        oscMain.frequency.setValueAtTime(freqStart, now + offset);
        oscMain.frequency.linearRampToValueAtTime(freqEnd, now + offset + dur);

        oscSub.frequency.setValueAtTime(freqStart * 0.5, now + offset);
        oscSub.frequency.linearRampToValueAtTime(freqEnd * 0.5, now + offset + dur);

        gain.gain.setValueAtTime(0.01, now + offset);
        gain.gain.linearRampToValueAtTime(1.0, now + offset + 0.02);
        gain.gain.setValueAtTime(1.0, now + offset + dur - 0.04);
        gain.gain.exponentialRampToValueAtTime(0.01, now + offset + dur);

        oscMain.connect(gain);
        oscSub.connect(gain);
        gain.connect(masterGain);

        oscMain.start(now + offset);
        oscSub.start(now + offset);
        oscMain.stop(now + offset + dur + 0.02);
        oscSub.stop(now + offset + dur + 0.02);
      });
    } catch (e) {
      console.warn('Audio buzzer warning error:', e);
    }
  }

  /**
   * Nada Chime Akademik Saat Ujian Berhasil Dikumpulkan (Harmoni C5 - E5 - G5 - C6)
   */
  public playCompletionChime() {
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate([60, 40, 90]);
      }
      this.unlockAudio();
      if (!this.audioCtx) return;

      if (this.audioCtx.state === 'suspended') {
        this.audioCtx.resume().catch(() => {});
      }

      const now = this.audioCtx.currentTime;
      const notes = [
        { freq: 523.25, offset: 0, dur: 0.16 },
        { freq: 659.25, offset: 0.12, dur: 0.16 },
        { freq: 783.99, offset: 0.24, dur: 0.2 },
        { freq: 1046.5, offset: 0.38, dur: 0.36 },
      ];

      notes.forEach(({ freq, offset, dur }) => {
        const osc = this.audioCtx!.createOscillator();
        const gain = this.audioCtx!.createGain();

        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + offset);

        gain.gain.setValueAtTime(0.001, now + offset);
        gain.gain.linearRampToValueAtTime(0.24, now + offset + 0.025);
        gain.gain.exponentialRampToValueAtTime(0.001, now + offset + dur);

        osc.connect(gain);
        gain.connect(this.audioCtx!.destination);

        osc.start(now + offset);
        osc.stop(now + offset + dur + 0.02);
      });
    } catch (e) {
      console.warn('Completion chime error:', e);
    }
  }

  /**
   * Helper internal pengucapan Bahasa Indonesia baku & artikulatif untuk siswa SMA
   */
  private speakUtterance(text: string, rate = 0.96, pitch = 1.0) {
    if (typeof window === 'undefined' || !('speechSynthesis' in window) || !text) return;

    try {
      const synth = window.speechSynthesis;
      if (synth.speaking || synth.pending) {
        synth.cancel();
      }
      if (synth.paused) {
        synth.resume();
      }

      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'id-ID';
      utterance.rate = rate;
      utterance.pitch = pitch;
      utterance.volume = 1.0;

      const idVoice = this.resolveBestIndonesianVoice();
      if (idVoice) {
        utterance.voice = idVoice;
      }

      // Simpan referensi pada properti class agar tidak terhapus Garbage Collector browser di tengah kalimat
      this.activeUtterance = utterance;
      utterance.onend = () => {
        if (this.activeUtterance === utterance) {
          this.activeUtterance = null;
        }
      };
      utterance.onerror = () => {
        if (this.activeUtterance === utterance) {
          this.activeUtterance = null;
        }
      };

      // Beri jeda mikro 40ms pasca synth.cancel() agar mesin TTS Android/Windows tidak menelan kata pertama
      setTimeout(() => {
        try {
          window.speechSynthesis.speak(utterance);
        } catch {}
      }, 40);
    } catch (e) {
      console.warn('Speech synthesis error:', e);
    }
  }

  /**
   * Suara Peringatan Pelanggaran Bahasa Indonesia Institusional (Baku, Sopan, Berwibawa untuk Siswa SMA)
   */
  public speakWarning(
    text = 'Perhatian. Sistem mendeteksi Anda meninggalkan lembar ujian. Mohon tetap berada pada halaman ujian demi menjaga integritas akademik.'
  ) {
    this.speakUtterance(text, 0.96, 0.98);
  }

  /**
   * Suara Konfirmasi Penyelesaian Ujian (Nada Chime + Pesan Suara Apresiatif Institusional)
   */
  public speakSuccess(
    text = 'Pelaksanaan ujian telah selesai dan seluruh jawaban Anda berhasil tersimpan. Terima kasih atas kejujuran dan ketertiban Anda.'
  ) {
    this.playCompletionChime();
    setTimeout(() => {
      this.speakUtterance(text, 0.95, 1.0);
    }, 460);
  }

  /**
   * Peringatan Lengkap Pelanggaran (Nada Alarm Volume Tinggi + Pesan Suara Institusional)
   */
  public triggerFullWarning(pesanVoice?: string) {
    this.playWarningBuzzer();
    setTimeout(() => {
      this.speakWarning(pesanVoice);
    }, 1050);
  }
}

export const cbtSecurityAudio = new CBTSecurityAudio();

/**
 * Helper Universal Request Fullscreen Cross-Browser (Safari webkit, Firefox moz, Chrome/Edge)
 * PENTING: Gunakan document.documentElement secara default agar portal modal (seperti ImageZoomModal di body)
 * tetap terlihat saat mode layar penuh aktif!
 */
export async function requestUniversalFullscreen(element?: HTMLElement): Promise<boolean> {
  if (typeof document === 'undefined') return false;
  const target: any = element || document.documentElement;

  try {
    if (target.requestFullscreen) {
      await target.requestFullscreen({ navigationUI: 'hide' } as any).catch(async () => {
        await target.requestFullscreen();
      });
      enableChromeKeyboardLock();
      return true;
    } else if (target.webkitRequestFullscreen) {
      await target.webkitRequestFullscreen();
      return true;
    } else if (target.mozRequestFullScreen) {
      await target.mozRequestFullScreen();
      return true;
    } else if (target.msRequestFullscreen) {
      await target.msRequestFullscreen();
      return true;
    }
  } catch (err) {
    console.warn('Fullscreen request bypassed or denied:', err);
  }
  return false;
}

/**
 * Mengunci tombol keluar fullscreen (Escape, F11) menggunakan Chrome Keyboard Lock API.
 * PENTING (Aksesibilitas Tuna Netra):
 * Jangan mengunci Tab, AltLeft/AltRight, maupun MetaLeft/MetaRight agar navigasi keyboard
 * serta fitur bawaan Windows (Narrator: Win+Ctrl+Enter, Magnifier: Win++/-, High Contrast)
 * dan screen reader (NVDA, JAWS, ChromeVox) tetap berfungsi penuh.
 */
export async function enableChromeKeyboardLock(): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  try {
    const nav: any = navigator;
    if (nav.keyboard && typeof nav.keyboard.lock === 'function') {
      await nav.keyboard.lock(['Escape', 'F11']);
      return true;
    }
  } catch {
    // silent on mobile browsers where Keyboard Lock API is unsupported
  }
  return false;
}

/**
 * Melepaskan Chrome Keyboard Lock
 */
export function unlockChromeKeyboardLock(): void {
  if (typeof window === 'undefined') return;
  try {
    const nav: any = navigator;
    if (nav.keyboard && typeof nav.keyboard.unlock === 'function') {
      nav.keyboard.unlock();
    }
  } catch {
    // silent
  }
}

/**
 * Helper Universal Exit Fullscreen
 */
export async function exitUniversalFullscreen(): Promise<void> {
  unlockChromeKeyboardLock();
  cbtWakeLock.releaseWakeLock();
  if (typeof document === 'undefined') return;
  const doc: any = document;

  try {
    if (isCurrentlyFullscreen()) {
      if (doc.exitFullscreen) {
        await doc.exitFullscreen();
      } else if (doc.webkitExitFullscreen) {
        await doc.webkitExitFullscreen();
      } else if (doc.mozCancelFullScreen) {
        await doc.mozCancelFullScreen();
      } else if (doc.msExitFullscreen) {
        await doc.msExitFullscreen();
      }
    }
  } catch {
    // silent
  }
}

/**
 * Periksa apakah saat ini dalam mode fullscreen
 */
export function isCurrentlyFullscreen(): boolean {
  if (typeof document === 'undefined') return false;
  const doc: any = document;
  return Boolean(
    doc.fullscreenElement ||
      doc.webkitFullscreenElement ||
      doc.webkitCurrentFullScreenElement ||
      doc.mozFullScreenElement ||
      doc.msFullscreenElement
  );
}

/**
 * Periksa apakah elemen fokus aktif saat ini adalah kolom input jawaban (ISIAN / ESAI / SELECT)
 * Digunakan agar kemunculan keyboard virtual di HP Android/iOS tidak memicu false-positive keluar Fullscreen,
 * serta mengizinkan peserta mengedit teks jawabannya sendiri tanpa memicu sanksi pelanggaran.
 */
export function isEditableExamInput(el: EventTarget | Element | null): boolean {
  if (!el || !(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

/**
 * Mencegah tombol kombinasi keyboard berbahaya selama ujian (Windows & macOS Command key & Bluetooth Keyboard)
 */
export function setupExamKeyboardLockdown(
  onViolation?: (keyCombo: string) => void,
  onBeforeReload?: () => void
) {
  if (typeof window === 'undefined') return () => {};

  const handleKeyDown = (e: KeyboardEvent) => {
    const isCmd = e.metaKey;
    const isCtrl = e.ctrlKey;
    const isAlt = e.altKey;

    // 0. Izinkan eksplisit navigasi aksesibilitas, Screen Reader, Windows Narrator, Magnifier, & Chrome Accessibility:
    //    - Zoom standar (Ctrl/Cmd + +/-/0)
    //    - Navigasi keyboard & screen reader (Tab, Panah, Space, Enter, Home/End/PageUp/Down, CapsLock, Insert, F7 Caret Browsing)
    //    - Windows Narrator (Win+Ctrl+Enter, CapsLock/Insert + tombol), Windows Magnifier (Win++/-/=/Esc),
    //      Windows Accessibility/High Contrast/Color Filters (Win+U, Win+Ctrl+C, Win+Ctrl+N, Win+Ctrl+M, Alt+Shift+PrintScreen),
    //      ChromeVox (Ctrl+Alt+Z), serta tombol Ctrl tunggal (menghentikan suara NVDA/JAWS/Narrator).
    if (
      ((isCtrl || isCmd) && ['+', '-', '=', '_', '0'].includes(e.key)) ||
      e.key === 'F7' ||
      e.key === 'CapsLock' ||
      e.key === 'Insert' ||
      e.key === 'Tab' ||
      (isCtrl && isAlt && e.key.toLowerCase() === 'z') ||
      (isCmd && isCtrl && ['Enter', 'c', 'C', 'n', 'N', 'm', 'M'].includes(e.key)) ||
      (isCmd && ['+', '-', '=', '_', 'Escape', 'u', 'U'].includes(e.key)) ||
      (isAlt && e.shiftKey && (e.key === 'PrintScreen' || e.code === 'PrintScreen'))
    ) {
      return;
    }

    // 0b. Izinkan penuh Full Refresh & Hard Refresh (F5, Ctrl/Shift+F5, Ctrl/Cmd+R, Ctrl/Cmd+Shift+R)
    //     TANPA diblokir dan TANPA dianggap sebagai pelanggaran!
    if (
      e.key === 'F5' ||
      e.code === 'F5' ||
      ((isCtrl || isCmd) && (e.key.toLowerCase() === 'r' || e.code === 'KeyR'))
    ) {
      onBeforeReload?.();
      // Biarkan peramban menjalankan full refresh / hard refresh secara alami tanpa preventDefault
      return;
    }

    // 1. F12 (Inspect Element), F11 (Fullscreen override), Escape
    if (
      e.key === 'F12' ||
      e.key === 'F11' ||
      e.key === 'Escape' ||
      e.code === 'Escape'
    ) {
      // Jika sedang membuka modal internal (zoom gambar, daftar soal, konfirmasi selesai), Escape menutup modal tanpa sanksi
      if (
        (e.key === 'Escape' || e.code === 'Escape') &&
        (document.getElementById('cbt-image-zoom-lightbox') ||
          document.querySelector('[data-cbt-dismissible-modal="true"]'))
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      onViolation?.(`Penggunaan tombol ${e.key} dibatasi karena sesi ujian berada dalam mode layar penuh terkunci.`);
      return false;
    }

    // 2. Tab Navigation & Close Tab Shortcuts
    if (
      (isCtrl || isCmd) &&
      ['w', 'W', 't', 'T', 'n', 'N', 'q', 'Q', 'h', 'H', 'l', 'L'].includes(e.key)
    ) {
      e.preventDefault();
      e.stopPropagation();
      onViolation?.(`Pintasan perpindahan tab (${isCmd ? 'Cmd' : 'Ctrl'}+${e.key.toUpperCase()}) tidak diizinkan selama pelaksanaan ujian.`);
      return false;
    }

    // 3. Alt+Tab / Alt+F4 / Alt+Left / Alt+Right
    if (isAlt && ['ArrowLeft', 'ArrowRight', 'F4', 'Home'].includes(e.key)) {
      e.preventDefault();
      e.stopPropagation();
      onViolation?.(`Kombinasi navigasi sistem (Alt+${e.key}) tidak diizinkan selama ujian berlangsung.`);
      return false;
    }

    // 4. DevTools Shortcuts
    if (
      ((isCtrl || isCmd) && e.shiftKey && ['I', 'J', 'C', 'i', 'j', 'c'].includes(e.key)) ||
      (isCmd && e.altKey && ['i', 'j', 'c', 'I', 'J', 'C'].includes(e.key))
    ) {
      e.preventDefault();
      e.stopPropagation();
      onViolation?.('Akses fitur inspeksi peramban tidak diizinkan selama pelaksanaan ujian.');
      return false;
    }

    // 5. View Source / Print / Save / Find
    if (
      ((isCtrl || isCmd) && ['u', 'U', 'p', 'P', 's', 'S', 'f', 'F', 'g', 'G'].includes(e.key)) ||
      (isCmd && e.altKey && ['u', 'U'].includes(e.key))
    ) {
      e.preventDefault();
      e.stopPropagation();
      onViolation?.(`Pintasan peramban (${isCmd ? 'Cmd' : 'Ctrl'}+${e.key.toUpperCase()}) dinonaktifkan selama sesi ujian.`);
      return false;
    }

    // 5b. Anti-Screenshot Shortcuts (PrintScreen, Win+Shift+S, Cmd+Shift+3/4/5)
    if (
      e.key === 'PrintScreen' ||
      e.code === 'PrintScreen' ||
      e.keyCode === 44 ||
      ((isCmd || isCtrl) && e.shiftKey && ['3', '4', '5', 's', 'S'].includes(e.key)) ||
      (isCmd && isCtrl && e.shiftKey && ['3', '4', '5'].includes(e.key))
    ) {
      e.preventDefault();
      e.stopPropagation();
      if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        try {
          navigator.clipboard.writeText('');
        } catch {}
      }
      onViolation?.('Pengambilan tangkapan layar maupun perekaman layar tidak diperkenankan selama ujian berlangsung.');
      return false;
    }

    // 6. Clipboard & Selection Protection (Blokir TOTAL Cut, Copy, Paste, Select All di seluruh halaman ujian!)
    if ((isCtrl || isCmd) && ['c', 'v', 'a', 'x', 'C', 'V', 'A', 'X'].includes(e.key)) {
      e.preventDefault();
      e.stopPropagation();
      const actionName =
        e.key.toLowerCase() === 'a'
          ? 'pilih semua teks'
          : e.key.toLowerCase() === 'c'
          ? 'salin teks'
          : e.key.toLowerCase() === 'x'
          ? 'potong teks'
          : 'tempel teks';
      onViolation?.(`Fitur ${actionName} dinonaktifkan demi menjaga kejujuran akademik.`);
      return false;
    }

    // 7. Tombol Meta / Windows tunggal tidak lagi langsung dianggap pelanggaran
    //    agar pengguna tuna netra tetap dapat menekan pintasan Windows Narrator (Win+Ctrl+Enter),
    //    Magnifier (Win++/-), maupun Ease of Access (Win+U).
    //    Perpindahan jendela/aplikasi nyata tetap diawasi oleh visibilitychange & window blur.
  };

  window.addEventListener('keydown', handleKeyDown, { capture: true });

  return () => {
    window.removeEventListener('keydown', handleKeyDown, { capture: true });
  };
}

/**
 * Mengunci History Browser (History Trap) agar tombol Back / Gesture Swipe Back HP Android & iOS Safari dicegah total
 */
export function setupBrowserNavigationLock(onBackAttempt?: () => void) {
  if (typeof window === 'undefined') return () => {};

  // Dorong 2 lapis buffer history agar swipe-back cepat di Chrome Android / Safari iOS tidak langsung keluar halaman
  try {
    window.history.pushState({ cbtLocked: 1 }, '', window.location.href);
    window.history.pushState({ cbtLocked: 2 }, '', window.location.href);
  } catch {}

  const handlePopState = () => {
    try {
      window.history.pushState({ cbtLocked: 2 }, '', window.location.href);
    } catch {}
    onBackAttempt?.();
  };

  window.addEventListener('popstate', handlePopState);

  return () => {
    window.removeEventListener('popstate', handlePopState);
  };
}

/**
 * Deteksi Split-Screen / Multi-Window / Floating Pop-Up Window pada Smartphone & Tablet (Android Chrome & iPadOS Safari)
 * Membedakan perubahan ukuran layar akibat keyboard virtual on-screen vs pembagian layar curang (Split-Screen).
 */
export function isMobileSplitScreenDetected(): boolean {
  if (typeof window === 'undefined' || !window.screen) return false;
  const dev = detectDeviceSecurityInfo();
  if (!dev.isMobile && !dev.isTablet) return false;

  // Jangan anggap split-screen jika pengguna sedang mengetik di input/textarea (keyboard on-screen mengecilkan innerHeight)
  if (typeof document !== 'undefined' && isEditableExamInput(document.activeElement)) {
    return false;
  }

  // PENTING: Jangan pernah salah menganggap gesture Cubit Layar / Pinch-to-Zoom (visualViewport.scale > 1) sebagai Split-Screen!
  const vv = window.visualViewport;
  const zoomScale = vv?.scale || 1;
  if (zoomScale > 1.04) {
    return false;
  }

  const screenW = window.screen.availWidth || window.screen.width || 0;
  const screenH = window.screen.availHeight || window.screen.height || 0;
  if (!screenW || !screenH) return false;

  const effectiveWinW = vv ? vv.width * zoomScale : window.outerWidth || window.innerWidth;
  const effectiveWinH = vv ? vv.height * zoomScale : window.innerHeight;

  // Di ponsel portrait: jika lebar jendela menyusut drastis (< 72% lebar fisik layar) -> Floating Window / Pop-up View
  // Di ponsel portrait tanpa keyboard aktif: jika tinggi viewport menyusut drastis (< 50% tinggi layar) -> Split Screen atas-bawah
  const widthRatio = effectiveWinW / screenW;
  const heightRatio = effectiveWinH / screenH;

  if (widthRatio < 0.72) return true;
  if (dev.isMobile && heightRatio < 0.50) return true;

  return false;
}

/**
 * Anti-Screenshot & Screen-Recording Protection Engine
 */
export function setupAntiScreenshotAndRecording(onViolation?: (detail: string) => void) {
  if (typeof window === 'undefined') return () => {};

  let originalGetDisplayMedia: any = null;
  if (navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function') {
    originalGetDisplayMedia = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getDisplayMedia = async () => {
      onViolation?.('Upaya perekaman atau pembagian layar terdeteksi dan dicegah oleh sistem pengawasan.');
      throw new DOMException('Screen recording and screen capture are strictly forbidden during exam.', 'NotAllowedError');
    };
  }

  const handlePrintScreen = (e: KeyboardEvent) => {
    // Izinkan Alt+Shift+PrintScreen (pintasan bawaan Windows High Contrast Mode untuk aksesibilitas)
    if (e.altKey && e.shiftKey) return;
    if (e.key === 'PrintScreen' || e.code === 'PrintScreen' || e.keyCode === 44) {
      e.preventDefault();
      e.stopPropagation();
      if (navigator.clipboard && navigator.clipboard.writeText) {
        try {
          navigator.clipboard.writeText('');
        } catch {}
      }
      onViolation?.('Pengambilan tangkapan layar tidak diperkenankan selama pelaksanaan ujian.');
    }
  };

  window.addEventListener('keydown', handlePrintScreen, { capture: true });
  window.addEventListener('keyup', handlePrintScreen, { capture: true });

  return () => {
    if (originalGetDisplayMedia && navigator.mediaDevices) {
      navigator.mediaDevices.getDisplayMedia = originalGetDisplayMedia;
    }
    window.removeEventListener('keydown', handlePrintScreen, { capture: true });
    window.removeEventListener('keyup', handlePrintScreen, { capture: true });
  };
}
