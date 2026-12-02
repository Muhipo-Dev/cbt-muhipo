'use client';

import React, { useEffect, useState, useRef, useCallback, use } from 'react';
import { useRouter } from 'next/navigation';
import { MathRenderer } from '@/components/MathRenderer';
import { ThemeToggle } from '@/components/ThemeToggle';
import {
  Clock,
  ChevronLeft,
  ChevronRight,
  BookmarkCheck,
  CheckCircle2,
  AlertTriangle,
  Volume2,
  VolumeX,
  Square,
  Headphones,
  Maximize2,
  Minimize2,
  Grid,
  ShieldAlert,
  Send,
  Database,
  HardDriveDownload,
  Type,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Contrast,
  RefreshCw,
  WifiOff,
} from 'lucide-react';
import confetti from 'canvas-confetti';

import {
  cbtSecurityAudio,
  cbtWakeLock,
  setupExamKeyboardLockdown,
  setupBrowserNavigationLock,
  setupAntiScreenshotAndRecording,
  requestUniversalFullscreen,
  exitUniversalFullscreen,
  isCurrentlyFullscreen,
  detectDeviceSecurityInfo,
  enableChromeKeyboardLock,
  isEditableExamInput,
  isMobileSplitScreenDetected,
} from '@/lib/cbt-security';
import { SecurityLockModal } from '@/components/SecurityLockModal';
import {
  cbtIndonesianTTS,
  buildSoalSpeechText,
  TtsRateOption,
} from '@/lib/cbt-tts';
import {
  saveAnswerToIndexedDB,
  markAnswersAsSynced,
  getAllCachedAnswersFromIndexedDB,
  saveExamSessionToIndexedDB,
  getExamSessionFromIndexedDB,
  syncPendingAnswersToServer,
  exportExamAnswersBackupJSON,
} from '@/lib/cbt-indexeddb';
import {
  extractExamImageUrls,
  prefetchExamImagesLightweight,
  attachOfflineImageFallback,
} from '@/lib/cbt-image-cache';
import {
  detectExambroApp,
  saveAnswerToAndroidExambro,
  fetchAnswersFromAndroidExambro,
  registerGlobalExambroBridge,
  enforceExambroKioskSecurity,
  releaseExambroKioskSecurity,
  registerKioskExitAlertHandler,
} from '@/lib/cbt-exambro-bridge';

interface OpsiJawaban {
  id: string;
  label: string;
  konten: string;
  gambar?: string;
}

interface SoalItem {
  id: string;
  nomorUrutTampil: number;
  tipeSoal: 'PG' | 'PG_KOMPLEKS' | 'BENAR_SALAH' | 'BENAR_SALAH_KOMPLEKS' | 'MENJODOHKAN' | 'ISIAN' | 'ESAI';
  pertanyaan: string;
  mediaAudio?: string;
  mediaGambar?: string;
  bobot: number;
  opsiJawaban: OpsiJawaban[];
  matchingData?: string;
}

interface JawabanState {
  jawabanDipilih: string; // ID Opsi / Array ID JSON / Teks
  raguRagu: boolean;
}

type FontScaleSize = 'small' | 'normal' | 'large' | 'xlarge';

export default function LembarUjianPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const resolvedParams = use(params);
  const ujianId = resolvedParams.id;
  const router = useRouter();

  const [loading, setLoading] = useState(true);
  const [ujianInfo, setUjianInfo] = useState<any>(null);
  const [pesertaUjianId, setPesertaUjianId] = useState<string | null>(null);
  const [soalList, setSoalList] = useState<SoalItem[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [jawabanMap, setJawabanMap] = useState<Record<string, JawabanState>>({});
  const [sisaDetik, setSisaDetik] = useState(0);

  // Security Lock & State
  const [isSecurityUnlocked, setIsSecurityUnlocked] = useState(false);
  const [violationCount, setViolationCount] = useState(0);
  const [cooldownRemaining, setCooldownRemaining] = useState(0);
  const [isSplitScreenBlocked, setIsSplitScreenBlocked] = useState(false);

  // UI state (termasuk 4 tingkat Font Size: Kecil, Sedang, Besar, Ekstra Besar untuk aksesibilitas smartphone)
  const [showNavGrid, setShowNavGrid] = useState(false);
  const [fontSize, setFontSize] = useState<FontScaleSize>('normal');
  const [showSubmitModal, setShowSubmitModal] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [syncStatus, setSyncStatus] = useState<'idle' | 'saving' | 'saved' | 'offline_saved' | 'error'>('saved');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isPrivacyObscured, setIsPrivacyObscured] = useState(false);
  const [cheatWarning, setCheatWarning] = useState<string | null>(null);
  const [systemNoticeModal, setSystemNoticeModal] = useState<{
    variant: 'completed' | 'locked' | 'error';
    title: string;
    subtitle: string;
    scoreText?: string;
    redirectTo?: string;
  } | null>(null);
  const [isExambro, setIsExambro] = useState(false);
  const [isSEB, setIsSEB] = useState(false);
  const [isKeyboardTyping, setIsKeyboardTyping] = useState(false);
  const [wasExitedForKeyboard, setWasExitedForKeyboard] = useState(false);
  const [highContrast, setHighContrast] = useState(false);
  const [isRefreshingSoal, setIsRefreshingSoal] = useState(false);
  const [refreshNotice, setRefreshNotice] = useState<string | null>(null);
  const [periodicSyncConnectionAlert, setPeriodicSyncConnectionAlert] = useState(false);
  const [isOffline, setIsOffline] = useState(false);
  const lastMatchingInteractRef = useRef<number>(0);
  const isRefreshingSoalRef = useRef<boolean>(false);
  const isManualReloadingRef = useRef<boolean>(false);
  const isPageUnloadingRef = useRef<boolean>(false);
  const offlineReconnectGraceUntilRef = useRef<number>(0);

  // Kiosk 2-Finger Pinch-to-Zoom ("Cubit Layar") State — memastikan cubit layar & zoom tetap berfungsi 100%
  // meskipun Chromium Fullscreen API mengunci visualViewport.scale bawaan browser di mode layar penuh!
  const [examZoomScale, setExamZoomScale] = useState<number>(1);
  const examZoomScaleRef = useRef<number>(1);
  examZoomScaleRef.current = examZoomScale;
  const questionStageRef = useRef<HTMLDivElement | null>(null);
  const questionHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const [srAnnouncement, setSrAnnouncement] = useState<string>('');

  // Mode Text-to-Speech (TTS) Bahasa Indonesia (Opt-in agar tidak bentrok dengan Windows Narrator / NVDA)
  const [ttsSupported, setTtsSupported] = useState(false);
  const [ttsModeEnabled, setTtsModeEnabled] = useState(false);
  const [ttsAutoRead, setTtsAutoRead] = useState(true);
  const [ttsRate, setTtsRate] = useState<TtsRateOption>(1.0);
  const [isTtsSpeaking, setIsTtsSpeaking] = useState(false);
  const ttsModeEnabledRef = useRef(false);
  const ttsRateRef = useRef<TtsRateOption>(1.0);
  const lastAutoReadIndexRef = useRef<number | null>(null);
  const pinchStartDistRef = useRef<number | null>(null);
  const pinchStartScaleRef = useRef<number>(1);
  const isMultiTouchPinchingRef = useRef<boolean>(false);

  const timerRef = useRef<NodeJS.Timeout | null>(null);
  const cooldownTimerRef = useRef<NodeJS.Timeout | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const textDebounceRef = useRef<Record<string, NodeJS.Timeout>>({});
  const isSubmittedRef = useRef<boolean>(false);
  const securityUnlockedAtRef = useRef<number | null>(null);
  const lastViolationTimeRef = useRef<number>(0);

  // Drift-proof deadline timestamp (ms lokal client yang dikalibrasi terhadap sisa waktu server)
  const deadlineLocalMsRef = useRef<number | null>(null);
  const sisaDetikRef = useRef<number>(0);
  const jawabanMapRef = useRef<Record<string, JawabanState>>({});
  const ujianInfoRef = useRef<any>(null);

  useEffect(() => {
    sisaDetikRef.current = sisaDetik;
  }, [sisaDetik]);

  useEffect(() => {
    jawabanMapRef.current = jawabanMap;
  }, [jawabanMap]);

  useEffect(() => {
    ujianInfoRef.current = ujianInfo;
  }, [ujianInfo]);

  // Prefetch ringan gambar soal ke Cache API (ukuran ringan, maks konkurensi 2, ramah perangkat low-end)
  useEffect(() => {
    if (!soalList.length) return;
    const urls = extractExamImageUrls(soalList);
    if (!urls.length) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void prefetchExamImagesLightweight(urls, controller.signal);
    }, 600);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [soalList]);

  // Fallback otomatis gambar soal & opsi dari cache lokal saat koneksi terputus
  useEffect(() => {
    return attachOfflineImageFallback(questionStageRef.current);
  }, [currentIndex, isOffline, soalList]);

  // Simpan & pulihkan preferensi ukuran font & Mode TTS Bahasa Indonesia peserta di localStorage
  useEffect(() => {
    setTtsSupported(cbtIndonesianTTS.isSupported());
    try {
      const savedFont = localStorage.getItem('cbt_exam_font_scale') as FontScaleSize | null;
      if (savedFont && ['small', 'normal', 'large', 'xlarge'].includes(savedFont)) {
        setFontSize(savedFont);
      }
      const savedTts = localStorage.getItem('cbt_exam_tts_enabled');
      if (savedTts === 'true') {
        setTtsModeEnabled(true);
        ttsModeEnabledRef.current = true;
      }
      const savedAuto = localStorage.getItem('cbt_exam_tts_autoread');
      if (savedAuto === 'false') {
        setTtsAutoRead(false);
      }
      const savedRate = Number(localStorage.getItem('cbt_exam_tts_rate'));
      if (savedRate === 0.8 || savedRate === 1.0 || savedRate === 1.25 || savedRate === 1.5) {
        setTtsRate(savedRate);
        ttsRateRef.current = savedRate;
      }
    } catch {}
    return () => {
      cbtIndonesianTTS.stop();
    };
  }, []);

  useEffect(() => {
    ttsModeEnabledRef.current = ttsModeEnabled;
  }, [ttsModeEnabled]);

  useEffect(() => {
    ttsRateRef.current = ttsRate;
  }, [ttsRate]);

  const stopTts = useCallback(() => {
    cbtIndonesianTTS.stop();
    setIsTtsSpeaking(false);
  }, []);

  const speakCurrentQuestion = useCallback(
    (mode: 'full' | 'question' | 'options' = 'full') => {
      const soal = soalList[currentIndex];
      if (!soal || !cbtIndonesianTTS.isSupported()) return;
      // Jeda audio listening soal bila sedang diputar agar tidak bertumpuk dengan suara TTS
      if (audioRef.current && !audioRef.current.paused) {
        try {
          audioRef.current.pause();
        } catch {}
      }
      const j = jawabanMapRef.current[soal.id] || { jawabanDipilih: '', raguRagu: false };
      const text = buildSoalSpeechText(
        {
          nomor: currentIndex + 1,
          totalSoal: soalList.length,
          tipeSoal: soal.tipeSoal,
          pertanyaan: soal.pertanyaan,
          hasGambar: Boolean(soal.mediaGambar),
          hasAudio: Boolean(soal.mediaAudio),
          opsiJawaban: soal.opsiJawaban,
          matchingData: soal.matchingData,
          jawabanDipilih: j.jawabanDipilih,
          raguRagu: j.raguRagu,
        },
        mode
      );
      cbtIndonesianTTS.speak(text, ttsRateRef.current, {
        onStart: () => setIsTtsSpeaking(true),
        onEnd: () => setIsTtsSpeaking(false),
        onError: () => setIsTtsSpeaking(false),
      });
    },
    [soalList, currentIndex]
  );

  const speakRemainingTime = useCallback(() => {
    if (!cbtIndonesianTTS.isSupported()) return;
    const total = sisaDetikRef.current;
    const jam = Math.floor(total / 3600);
    const menit = Math.floor((total % 3600) / 60);
    const detik = total % 60;
    const parts: string[] = [];
    if (jam > 0) parts.push(`${jam} jam`);
    if (menit > 0) parts.push(`${menit} menit`);
    if (detik > 0 || parts.length === 0) parts.push(`${detik} detik`);
    cbtIndonesianTTS.speak(`Sisa waktu ujian Anda adalah ${parts.join(' ')}.`, ttsRateRef.current, {
      onStart: () => setIsTtsSpeaking(true),
      onEnd: () => setIsTtsSpeaking(false),
      onError: () => setIsTtsSpeaking(false),
    });
  }, []);

  const toggleTtsMode = useCallback(() => {
    const next = !ttsModeEnabled;
    setTtsModeEnabled(next);
    ttsModeEnabledRef.current = next;
    try {
      localStorage.setItem('cbt_exam_tts_enabled', String(next));
    } catch {}
    if (!next) {
      stopTts();
      lastAutoReadIndexRef.current = null;
      setSrAnnouncement('Mode suara Bahasa Indonesia dinonaktifkan.');
    } else {
      // Tandai nomor soal saat ini agar auto-read tidak langsung memotong pengumuman aktivasi Mode Suara
      lastAutoReadIndexRef.current = currentIndex;
      setSrAnnouncement('Mode suara Bahasa Indonesia aktif. Gunakan Alt B untuk membacakan soal dan Alt S untuk berhenti.');
      cbtIndonesianTTS.speak(
        'Mode suara Bahasa Indonesia aktif. Tekan Alt B untuk membacakan soal dan opsi, atau Alt S untuk menghentikan suara.',
        ttsRateRef.current,
        {
          onStart: () => setIsTtsSpeaking(true),
          onEnd: () => setIsTtsSpeaking(false),
          onError: () => setIsTtsSpeaking(false),
        }
      );
    }
  }, [ttsModeEnabled, stopTts, currentIndex]);

  const handleChangeTtsRate = useCallback((nextRate: TtsRateOption) => {
    setTtsRate(nextRate);
    ttsRateRef.current = nextRate;
    try {
      localStorage.setItem('cbt_exam_tts_rate', String(nextRate));
    } catch {}
    if (ttsModeEnabledRef.current) {
      cbtIndonesianTTS.speak(`Kecepatan suara diatur ke ${nextRate} kali.`, nextRate, {
        onStart: () => setIsTtsSpeaking(true),
        onEnd: () => setIsTtsSpeaking(false),
        onError: () => setIsTtsSpeaking(false),
      });
    }
  }, []);

  const toggleTtsAutoRead = useCallback(() => {
    setTtsAutoRead((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('cbt_exam_tts_autoread', String(next));
      } catch {}
      setSrAnnouncement(next ? 'Baca otomatis saat pindah soal aktif.' : 'Baca otomatis saat pindah soal nonaktif.');
      return next;
    });
  }, []);

  // Auto-baca soal HANYA ketika nomor soal benar-benar berpindah (tidak terpicu ulang saat menutup modal/toggle)
  useEffect(() => {
    if (!ttsModeEnabled || !ttsAutoRead || loading || !isSecurityUnlocked || soalList.length === 0) return;
    if (showSubmitModal || showNavGrid || systemNoticeModal) return;
    if (lastAutoReadIndexRef.current === currentIndex) return;
    lastAutoReadIndexRef.current = currentIndex;
    const timer = setTimeout(() => {
      speakCurrentQuestion('full');
    }, 240);
    return () => {
      clearTimeout(timer);
    };
  }, [currentIndex, ttsModeEnabled, ttsAutoRead, loading, isSecurityUnlocked, soalList.length, showSubmitModal, showNavGrid, systemNoticeModal, speakCurrentQuestion]);

  // Pintasan keyboard Mode TTS (Alt+B: Baca Soal, Alt+S: Stop, Alt+O: Baca Opsi, Alt+W: Baca Waktu)
  // Nonaktif saat mengetik di kolom Isian/Esai agar tidak mengganggu pengetikan siswa
  useEffect(() => {
    if (!ttsModeEnabled || loading) return;
    const onTtsShortcut = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      if (isEditableExamInput(document.activeElement)) return;
      const key = e.key.toLowerCase();
      if (key === 'b') {
        e.preventDefault();
        speakCurrentQuestion('full');
      } else if (key === 's') {
        e.preventDefault();
        stopTts();
      } else if (key === 'o') {
        e.preventDefault();
        speakCurrentQuestion('options');
      } else if (key === 'w') {
        e.preventDefault();
        speakRemainingTime();
      }
    };
    window.addEventListener('keydown', onTtsShortcut);
    return () => window.removeEventListener('keydown', onTtsShortcut);
  }, [ttsModeEnabled, loading, speakCurrentQuestion, stopTts, speakRemainingTime]);

  const handleChangeFontSize = (nextSize: FontScaleSize) => {
    setFontSize(nextSize);
    try {
      localStorage.setItem('cbt_exam_font_scale', nextSize);
    } catch {}
  };

  const cycleMobileFontSize = () => {
    const order: FontScaleSize[] = ['small', 'normal', 'large', 'xlarge'];
    const nextIdx = (order.indexOf(fontSize) + 1) % order.length;
    handleChangeFontSize(order[nextIdx]);
  };

  const clampExamZoom = (val: number) => Math.min(3.0, Math.max(1.0, Math.round(val * 100) / 100));

  const adjustExamZoom = (delta: number) => {
    setExamZoomScale((prev) => clampExamZoom(prev + delta));
  };

  const resetExamZoom = () => {
    setExamZoomScale(1);
  };

  // Pulihkan Kiosk Fullscreen secara mulus pada sentuhan tombol berikutnya jika sempat keluar akibat keyboard virtual Android
  const ensureKioskFullscreenOnGesture = useCallback(() => {
    if (isSubmittedRef.current || ujianInfoRef.current?.lockBrowser === false) return;
    const dev = detectDeviceSecurityInfo();
    if (dev.hasFullscreen && !isCurrentlyFullscreen() && !isEditableExamInput(document.activeElement)) {
      requestUniversalFullscreen(document.documentElement)
        .then(() => {
          setIsFullscreen(isCurrentlyFullscreen());
          setWasExitedForKeyboard(false);
        })
        .catch(() => {});
    }
  }, []);

  // Navigasi ke nomor soal tertentu + Smooth Scroll ke atas kartu soal + Fokus otomatis untuk Screen Reader (Narrator/NVDA/TalkBack)
  const navigateToQuestion = useCallback((targetIndex: number) => {
    ensureKioskFullscreenOnGesture();
    stopTts();
    const bounded = Math.max(0, Math.min(soalList.length - 1, targetIndex));
    setCurrentIndex(bounded);
    const targetSoal = soalList[bounded];
    if (targetSoal) {
      setSrAnnouncement(
        `Soal nomor ${bounded + 1} dari ${soalList.length}, tipe ${targetSoal.tipeSoal.replace(/_/g, ' ')}.`
      );
    }
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      requestAnimationFrame(() => {
        questionHeadingRef.current?.focus({ preventScroll: true });
      });
    }
  }, [soalList, ensureKioskFullscreenOnGesture, stopTts]);

  // Tutup modal Daftar Soal / Konfirmasi Selesai dengan tombol Escape (ramah keyboard & screen reader)
  useEffect(() => {
    if (!showNavGrid && !showSubmitModal) return;
    const onModalEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.code === 'Escape') {
        if (showNavGrid) setShowNavGrid(false);
        if (showSubmitModal) setShowSubmitModal(false);
      }
    };
    window.addEventListener('keydown', onModalEscape);
    return () => window.removeEventListener('keydown', onModalEscape);
  }, [showNavGrid, showSubmitModal]);

  // 1. Inisialisasi Android Exambro Native Bridge & Fetch Soal dengan Dukungan Fallback IndexedDB
  useEffect(() => {
    const exambroInfo = detectExambroApp();
    setIsExambro(exambroInfo.isExambro);
    setIsSEB(exambroInfo.isSEB);

    registerGlobalExambroBridge({
      onRestoreAnswers: (restoredAnswers) => {
        setJawabanMap((prev) => ({
          ...prev,
          ...restoredAnswers,
        }));
      },
    });

    const unregisterKioskExitAlert = registerKioskExitAlertHandler((reason) => {
      if (isSubmittedRef.current) return;
      window.dispatchEvent(
        new CustomEvent('cbt-security-violation', {
          detail: {
            type: 'KIOSK_EXIT_ATTEMPT',
            message: reason || 'Percobaan keluar dari aplikasi Kiosk terdeteksi',
          },
        })
      );
    });

    fetchUjianData();
    return () => {
      unregisterKioskExitAlert();
      if (timerRef.current) clearInterval(timerRef.current);
      if (cooldownTimerRef.current) clearInterval(cooldownTimerRef.current);
      cbtWakeLock.releaseWakeLock();
    };
  }, [ujianId]);

  // Background Auto-Sync & Server Time Heartbeat:
  // 1. Mengirim jawaban tertunda dari IndexedDB ke Server CBT saat koneksi pulih (tiap 8 detik)
  // 2. Mengambil sisaDetik otoritatif dari server (tiap 30 detik) agar jika Proktor menambah waktu (ADD_TIME)
  //    atau mengunci ujian (LOCK_EXAM), smartphone peserta langsung sinkron secara otomatis!
  useEffect(() => {
    if (!ujianId || loading) return;

    const attemptAutoSync = async () => {
      if (isSubmittedRef.current) return;
      try {
        const res = await syncPendingAnswersToServer(ujianId, sisaDetikRef.current);
        if (res.success && res.syncedCount > 0) {
          setSyncStatus('saved');
          setPeriodicSyncConnectionAlert(false);
        }
      } catch {
        // silent sync retry
      }
    };

    const syncServerClockAndStatus = async () => {
      if (isSubmittedRef.current) return;
      try {
        const res = await fetch(`/api/siswa/ujian/${ujianId}/jawaban`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ heartbeatOnly: true }),
        });
        const json = await res.json();
        if (res.status === 403 && json.isLocked) {
          isSubmittedRef.current = true;
          cbtIndonesianTTS.stop();
          setIsTtsSpeaking(false);
          await exitUniversalFullscreen();
          releaseExambroKioskSecurity();
          cbtSecurityAudio.triggerFullWarning(
            'Perhatian. Sesi ujian Anda telah ditangguhkan oleh Pengawas Ruang. Silakan melapor kepada Pengawas Ruang dengan tertib.'
          );
          setSystemNoticeModal({
            variant: 'locked',
            title: 'Sesi Ujian Ditangguhkan',
            subtitle:
              json.message ||
              'Akses pengerjaan ujian Anda telah dikunci sementara oleh Pengawas Ruang. Silakan melapor kepada Pengawas Ruang dengan tertib untuk verifikasi lebih lanjut.',
            redirectTo: '/siswa',
          });
          return;
        }
        if ((res.status === 400 && json.isFinished) || (res.status === 409 && json.isResetLogin)) {
          isSubmittedRef.current = true;
          await exitUniversalFullscreen();
          releaseExambroKioskSecurity();
          if (res.status === 400 && json.isFinished) {
            cbtSecurityAudio.speakSuccess(
              'Sesi ujian Anda telah diselesaikan oleh Pengawas Ruang dan seluruh jawaban yang terisi berhasil diamankan.'
            );
          }
          setSystemNoticeModal({
            variant: res.status === 400 && json.isFinished ? 'completed' : 'locked',
            title: res.status === 400 && json.isFinished ? 'Sesi Ujian Telah Diselesaikan' : 'Pembaruan Sesi Perangkat',
            subtitle:
              json.message ||
              'Status sesi ujian Anda telah diperbarui oleh Pengawas Ruang. Silakan kembali ke halaman daftar ujian.',
            redirectTo: '/siswa',
          });
          return;
        }
        if (res.ok && json.success && typeof json.sisaDetik === 'number') {
          deadlineLocalMsRef.current = Date.now() + json.sisaDetik * 1000;
          setSisaDetik(json.sisaDetik);
        }
      } catch {
        // offline - tetap mengandalkan deadlineLocalMsRef lokal tanpa gangguan
      }
    };

    const silentPeriodicFullSync = async () => {
      if (isSubmittedRef.current) return;
      const currentMap = jawabanMapRef.current;
      const batchJawaban = Object.entries(currentMap)
        .filter(([, val]) => Boolean(val && (val.jawabanDipilih || val.raguRagu)))
        .map(([soalId, val]) => ({
          soalId,
          jawabanDipilih: val.jawabanDipilih ?? '',
          raguRagu: Boolean(val.raguRagu),
        }));

      if (batchJawaban.length === 0) return;

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setPeriodicSyncConnectionAlert(true);
        return;
      }

      try {
        const res = await fetch(`/api/siswa/ujian/${ujianId}/jawaban`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            batchJawaban,
            sisaDetik: sisaDetikRef.current,
          }),
        });

        if (res.ok) {
          const json = await res.json().catch(() => null);
          if (json?.success) {
            setPeriodicSyncConnectionAlert(false);
            void markAnswersAsSynced(
              ujianId,
              batchJawaban.map((item) => item.soalId)
            );
            return;
          }
        }
        // Hanya beri tahu peserta jika pengiriman 15 menitan gagal karena gangguan koneksi/server
        if (res.status >= 500 || res.status === 0) {
          setPeriodicSyncConnectionAlert(true);
        }
      } catch {
        // Koneksi terputus saat pengiriman 15 menit -> minta peserta menghubungkan kembali WiFi/jaringan
        setPeriodicSyncConnectionAlert(true);
      }
    };

    const handleOffline = () => {
      setIsOffline(true);
      setSyncStatus('offline_saved');
    };

    const handleOnline = () => {
      setIsOffline(false);
      setPeriodicSyncConnectionAlert(false);
      // Beri masa tenggang 15 detik saat peserta menghubungkan ulang jaringan agar tidak dianggap pelanggaran
      offlineReconnectGraceUntilRef.current = Date.now() + 15000;
      attemptAutoSync();
      silentPeriodicFullSync();
      syncServerClockAndStatus();
    };

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setIsOffline(true);
      setSyncStatus('offline_saved');
    }

    const syncInterval = setInterval(attemptAutoSync, 8000);
    const heartbeatInterval = setInterval(syncServerClockAndStatus, 30000);
    const silentFifteenMinSyncInterval = setInterval(silentPeriodicFullSync, 15 * 60 * 1000);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);

    return () => {
      clearInterval(syncInterval);
      clearInterval(heartbeatInterval);
      clearInterval(silentFifteenMinSyncInterval);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, [ujianId, loading, router]);

  const fetchUjianData = async () => {
    try {
      setLoading(true);
      const t0 = Date.now();
      const res = await fetch(`/api/siswa/ujian/${ujianId}/mulai`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const t1 = Date.now();

      const data = await res.json();
      if (!res.ok || !data.success) {
        // Jika ditolak karena belum mulai, waktu habis, selesai, atau terkunci (status 400/403), jangan buka dari cache offline!
        if (res.status === 400 || res.status === 403 || res.status === 401) {
          alert(data.message || 'Tidak dapat membuka lembar ujian.');
          router.push('/siswa');
          return;
        }

        // Hanya gunakan fallback IndexedDB apabila server benar-benar down (5xx / gangguan jaringan)
        const cachedSession = await getExamSessionFromIndexedDB(ujianId);
        if (cachedSession && cachedSession.soalList?.length) {
          setUjianInfo(cachedSession.ujianInfo);
          setPesertaUjianId(cachedSession.pesertaUjianId || null);
          setSoalList(cachedSession.soalList);
          const fallbackDetik = cachedSession.ujianInfo?.sisaWaktuDetik || 1800;
          deadlineLocalMsRef.current = Date.now() + fallbackDetik * 1000;
          setSisaDetik(fallbackDetik);

          const cachedAnswers = await getAllCachedAnswersFromIndexedDB(ujianId);
          const map: Record<string, JawabanState> = {};
          cachedSession.soalList.forEach((s: SoalItem) => {
            map[s.id] = {
              jawabanDipilih: cachedAnswers[s.id]?.jawabanDipilih || '',
              raguRagu: cachedAnswers[s.id]?.raguRagu || false,
            };
          });
          setJawabanMap(map);
          setSyncStatus('offline_saved');
          return;
        }

        alert(data.message || 'Gagal memuat ujian');
        router.push('/siswa');
        return;
      }

      const initialSisaDetik = Math.max(0, Number(data.data.ujian.sisaWaktuDetik) || 0);
      // Kompensasi setengah RTT jaringan agar hitung mundur presisi terhadap server
      const rttHalfMs = Math.min(2000, Math.floor((t1 - t0) / 2));
      deadlineLocalMsRef.current = Date.now() + Math.max(0, initialSisaDetik * 1000 - rttHalfMs);

      setUjianInfo(data.data.ujian);
      setPesertaUjianId(data.data.pesertaUjianId);
      setSoalList(data.data.soalList);
      setSisaDetik(initialSisaDetik);
      if (typeof data.data.totalPelanggaran === 'number') {
        setViolationCount(data.data.totalPelanggaran);
      }

      if (data.data.ujian.lockBrowser === false) {
        setIsSecurityUnlocked(true);
        setIsFullscreen(true);
      } else {
        setIsSecurityUnlocked(false);
      }

      // Cek apakah perangkat dipakai bergantian oleh peserta berbeda pada ujianId yang sama (anti kontaminasi cache antar sesi)
      const prevCachedSession = await getExamSessionFromIndexedDB(ujianId);
      const isSamePesertaCache =
        !prevCachedSession?.pesertaUjianId ||
        prevCachedSession.pesertaUjianId === data.data.pesertaUjianId;

      await saveExamSessionToIndexedDB(ujianId, {
        pesertaUjianId: data.data.pesertaUjianId,
        ujianInfo: data.data.ujian,
        soalList: data.data.soalList,
      });

      const localCachedAnswers = isSamePesertaCache
        ? await getAllCachedAnswersFromIndexedDB(ujianId)
        : {};
      const nativeExambroAnswers = isSamePesertaCache
        ? await fetchAnswersFromAndroidExambro(ujianId)
        : null;

      const map: Record<string, JawabanState> = {};
      data.data.soalList.forEach((s: SoalItem) => {
        map[s.id] = { jawabanDipilih: '', raguRagu: false };
      });

      data.data.jawabanTersimpan?.forEach((j: any) => {
        map[j.soalId] = {
          jawabanDipilih: j.jawabanDipilih || '',
          raguRagu: Boolean(j.raguRagu),
        };
        saveAnswerToIndexedDB({
          ujianId,
          soalId: j.soalId,
          jawabanDipilih: j.jawabanDipilih || '',
          raguRagu: Boolean(j.raguRagu),
          syncedToServer: true,
        });
      });

      Object.keys(localCachedAnswers).forEach((soalId) => {
        const local = localCachedAnswers[soalId];
        if (local && !local.syncedToServer && local.jawabanDipilih) {
          map[soalId] = {
            jawabanDipilih: local.jawabanDipilih,
            raguRagu: local.raguRagu,
          };
        }
      });

      if (nativeExambroAnswers && typeof nativeExambroAnswers === 'object') {
        Object.keys(nativeExambroAnswers).forEach((soalId) => {
          const nativeItem = (nativeExambroAnswers as any)[soalId];
          if (nativeItem?.jawabanDipilih && !map[soalId]?.jawabanDipilih) {
            map[soalId] = {
              jawabanDipilih: nativeItem.jawabanDipilih,
              raguRagu: Boolean(nativeItem.raguRagu),
            };
          }
        });
      }

      setJawabanMap(map);
      syncPendingAnswersToServer(ujianId, initialSisaDetik);
    } catch (err) {
      console.error('Koneksi server terganggu, mencoba pulihkan dari IndexedDB:', err);
      const cachedSession = await getExamSessionFromIndexedDB(ujianId);
      if (cachedSession && cachedSession.soalList?.length) {
        setUjianInfo(cachedSession.ujianInfo);
        if (cachedSession.ujianInfo?.lockBrowser === false) {
          setIsSecurityUnlocked(true);
          setIsFullscreen(true);
        } else {
          setIsSecurityUnlocked(false);
        }
        setPesertaUjianId(cachedSession.pesertaUjianId || null);
        setSoalList(cachedSession.soalList);
        const fallbackDetik = cachedSession.ujianInfo?.sisaWaktuDetik || 1800;
        deadlineLocalMsRef.current = Date.now() + fallbackDetik * 1000;
        setSisaDetik(fallbackDetik);

        const cachedAnswers = await getAllCachedAnswersFromIndexedDB(ujianId);
        const map: Record<string, JawabanState> = {};
        cachedSession.soalList.forEach((s: SoalItem) => {
          map[s.id] = {
            jawabanDipilih: cachedAnswers[s.id]?.jawabanDipilih || '',
            raguRagu: cachedAnswers[s.id]?.raguRagu || false,
          };
        });
        setJawabanMap(map);
        setSyncStatus('offline_saved');
      } else {
        router.push('/siswa');
      }
    } finally {
      setLoading(false);
    }
  };

  // Aktivasi Protokol Keamanan Kiosk (Fullscreen + WakeLock + Audio Alarms)
  const handleActivateSecurity = async (): Promise<boolean> => {
    try {
      cbtSecurityAudio.unlockAudio();
      cbtWakeLock.requestWakeLock().catch(() => {});

      const devInfo = detectDeviceSecurityInfo();

      if (devInfo.hasFullscreen) {
        try {
          if (!isCurrentlyFullscreen()) {
            await requestUniversalFullscreen(document.documentElement);
          }
          setIsFullscreen(isCurrentlyFullscreen());
        } catch (fsErr) {
          console.warn('Fullscreen request non-fatal:', fsErr);
          setIsFullscreen(true);
        }
      } else {
        // iPhone / iOS Safari / Exambro Native Kiosk: langsung berjalan dalam viewport penuh
        setIsFullscreen(true);
      }

      enforceExambroKioskSecurity();

      securityUnlockedAtRef.current = Date.now();
      setIsSecurityUnlocked(true);
      setCooldownRemaining(5);

      if (cooldownTimerRef.current) clearInterval(cooldownTimerRef.current);
      cooldownTimerRef.current = setInterval(() => {
        setCooldownRemaining((prev) => {
          if (prev <= 1) {
            clearInterval(cooldownTimerRef.current!);
            return 0;
          }
          return prev - 1;
        });
      }, 1000);

      return true;
    } catch (e: any) {
      console.warn('Aktivasi keamanan non-blocking:', e);
      setIsSecurityUnlocked(true);
      setIsFullscreen(true);
      return true;
    }
  };

  // Helper pengecekan apakah sebuah butir soal sudah terisi lengkap
  const isSoalAnswered = useCallback((soal: SoalItem | undefined, val?: string) => {
    if (!val) return false;
    const t = val.trim();
    if (!t || t === '[]' || t === '{}') return false;
    if (soal?.tipeSoal === 'MENJODOHKAN' && soal.matchingData) {
      try {
        const parsedMatching = JSON.parse(soal.matchingData);
        const expectedCount = Array.isArray(parsedMatching)
          ? parsedMatching.length
          : Array.isArray(parsedMatching?.leftItems)
          ? parsedMatching.leftItems.length
          : 0;
        const answeredMap = JSON.parse(t);
        if (expectedCount > 0 && typeof answeredMap === 'object' && answeredMap !== null) {
          return Object.keys(answeredMap).filter((k) => Boolean(answeredMap[k])).length >= expectedCount;
        }
      } catch {}
    }
    if (soal?.tipeSoal === 'BENAR_SALAH_KOMPLEKS' && Array.isArray(soal.opsiJawaban) && soal.opsiJawaban.length > 0) {
      try {
        const answeredMap = JSON.parse(t);
        if (typeof answeredMap === 'object' && answeredMap !== null && !Array.isArray(answeredMap)) {
          return soal.opsiJawaban.every((o) => {
            const v = String(answeredMap[o.id] ?? '').trim().toUpperCase();
            return v === 'BENAR' || v === 'SALAH';
          });
        }
      } catch {
        return false;
      }
    }
    return true;
  }, []);

  // Submit / Selesai Ujian (Didefinisikan dengan useCallback stabil untuk dipanggil dari Timer maupun Tombol Submit)
  const handleSelesaiUjian = useCallback(async (isAuto = false) => {
    if (isSubmittedRef.current) return;
    cbtIndonesianTTS.stop();
    setIsTtsSpeaking(false);

    Object.keys(textDebounceRef.current).forEach((sid) => {
      if (textDebounceRef.current[sid]) {
        clearTimeout(textDebounceRef.current[sid]);
        delete textDebounceRef.current[sid];
      }
    });

    const currentMap = jawabanMapRef.current;
    const currentUjian = ujianInfoRef.current;
    const answeredCount = soalList.filter((s) => isSoalAnswered(s, currentMap[s.id]?.jawabanDipilih)).length;
    const requiredCount =
      currentUjian?.minJawaban && Number(currentUjian.minJawaban) > 0
        ? Math.min(soalList.length, Number(currentUjian.minJawaban))
        : soalList.length;

    if (!isAuto && answeredCount < requiredCount) {
      const firstUnansweredIdx = soalList.findIndex((s) => !isSoalAnswered(s, currentMap[s.id]?.jawabanDipilih));
      const remainingUnanswered = requiredCount - answeredCount;
      cbtSecurityAudio.playWarningBuzzer();
      cbtSecurityAudio.speakWarning(
        `Mohon perhatian. Masih terdapat ${remainingUnanswered} butir soal yang belum terjawab. Silakan lengkapi seluruh jawaban terlebih dahulu sebelum mengumpulkan ujian.`
      );
      setCheatWarning(
        `Pemberitahuan Akademik: Masih terdapat ${remainingUnanswered} butir soal yang belum terjawab. Mohon lengkapi seluruh soal terlebih dahulu sebelum menyelesaikan ujian.`
      );
      setShowSubmitModal(false);
      if (firstUnansweredIdx >= 0) {
        navigateToQuestion(firstUnansweredIdx);
      }
      return;
    }

    setSubmitting(true);
    isSubmittedRef.current = true;
    try {
      for (const [sid, jState] of Object.entries(currentMap)) {
        if (jState.jawabanDipilih) {
          saveAnswerToIndexedDB({
            ujianId,
            soalId: sid,
            jawabanDipilih: jState.jawabanDipilih,
            raguRagu: jState.raguRagu,
            sisaDetik: sisaDetikRef.current,
            syncedToServer: false,
          });
        }
      }

      await syncPendingAnswersToServer(ujianId, sisaDetikRef.current);

      const res = await fetch(`/api/siswa/ujian/${ujianId}/selesai`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isAuto, jawabanMap: currentMap }),
      });
      const data = await res.json();

      if (!data.success) {
        isSubmittedRef.current = false;
        setSystemNoticeModal({
          variant: 'error',
          title: 'Pengumpulan Jawaban Belum Berhasil',
          subtitle: data.message || 'Terjadi kendala saat menyimpan pengumpulan jawaban. Silakan periksa kelengkapan soal dan coba kembali.',
        });
        setSubmitting(false);
        return;
      }

      setShowSubmitModal(false);
      setIsSecurityUnlocked(false);
      await exitUniversalFullscreen();
      setIsFullscreen(false);
      releaseExambroKioskSecurity();

      if (isAuto) {
        cbtSecurityAudio.speakSuccess(
          'Waktu pengerjaan ujian telah berakhir. Seluruh jawaban Anda telah dikumpulkan dan disimpan secara otomatis oleh sistem. Terima kasih atas partisipasi dan kejujuran Anda.'
        );
      } else {
        cbtSecurityAudio.speakSuccess(
          'Pelaksanaan ujian telah selesai dan seluruh jawaban Anda berhasil tersimpan. Terima kasih atas kejujuran dan ketertiban Anda dalam mengikuti ujian ini.'
        );
      }

      try {
        const isLowEnd =
          typeof document !== 'undefined' && document.documentElement.classList.contains('low-end-webview');
        if (!isLowEnd && typeof confetti === 'function') {
          confetti({
            particleCount: 45,
            spread: 55,
            origin: { y: 0.6 },
          });
        }
      } catch {}

      const tampilkanHasil = data?.data?.tampilkanHasil === true;
      const nilaiTotal = data?.data?.nilaiTotal ?? data?.data?.nilaiPG;

      setSystemNoticeModal({
        variant: 'completed',
        title: isAuto
          ? 'Waktu Ujian Berakhir — Jawaban Tersimpan Otomatis'
          : 'Pelaksanaan Ujian Selesai',
        subtitle: isAuto
          ? 'Batas waktu pengerjaan telah berakhir. Seluruh jawaban Anda telah direkam dan disimpan secara otomatis ke server sekolah. Terima kasih atas kejujuran dan ketertiban Anda.'
          : 'Seluruh jawaban ujian Anda telah berhasil direkam dan disimpan dengan aman pada sistem sekolah. Terima kasih telah mengikuti ujian dengan jujur dan tertib.',
        scoreText: tampilkanHasil && nilaiTotal !== undefined ? `${nilaiTotal} / 100` : undefined,
        redirectTo: '/siswa',
      });
    } catch {
      isSubmittedRef.current = false;
      setSystemNoticeModal({
        variant: 'error',
        title: 'Gangguan Koneksi Jaringan Saat Pengumpulan',
        subtitle:
          'Koneksi ke server sekolah sedang mengalami gangguan sementara. Seluruh jawaban Anda tetap tersimpan aman pada perangkat ini. Silakan laporkan kepada Pengawas Ruang atau unduh Cadangan Jawaban.',
      });
    } finally {
      setSubmitting(false);
    }
  }, [ujianId, router, soalList, isSoalAnswered, navigateToQuestion]);

  // 2. Drift-Proof Countdown Timer Real-time (Berbasis Timestamp Absolut — Kebal Throttling Tab/Layar Mati di Chrome Android & Safari iOS!)
  useEffect(() => {
    if (loading || !ujianInfo) return;

    const tick = () => {
      if (isSubmittedRef.current) return;
      if (deadlineLocalMsRef.current === null) return;

      const remainingSec = Math.max(
        0,
        Math.ceil((deadlineLocalMsRef.current - Date.now()) / 1000)
      );
      setSisaDetik(remainingSec);

      if (remainingSec <= 0) {
        if (timerRef.current) clearInterval(timerRef.current);
        // Tambahkan jitter acak 0-2.5 detik saat auto-submit serentak agar 790 perangkat tidak menghantam server di milidetik yang persis sama
        const jitterMs = Math.floor(Math.random() * 2500);
        setTimeout(() => {
          handleSelesaiUjian(true);
        }, jitterMs);
      }
    };

    tick();
    timerRef.current = setInterval(tick, 1000);

    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [loading, ujianInfo, handleSelesaiUjian]);

  // Pantau fokus pada input jawaban (ISIAN / ESAI / SELECT) agar keyboard virtual HP tidak disalahartikan sebagai keluar Fullscreen
  useEffect(() => {
    const onFocusIn = (e: FocusEvent) => {
      if (isEditableExamInput(e.target)) {
        setIsKeyboardTyping(true);
      }
    };
    const onFocusOut = () => {
      setTimeout(() => {
        if (typeof document !== 'undefined' && !isEditableExamInput(document.activeElement)) {
          setIsKeyboardTyping(false);
        }
      }, 250);
    };

    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
    };
  }, []);

  // Mesin Cubit Layar 2 Jari (Kiosk Pinch-to-Zoom) & Trackpad Pinch di Halaman Ujian:
  // Saat browser berada di Fullscreen API (Chrome Android / Tablet / Desktop), Chromium mematikan zoom bawaan visualViewport.
  // Listener ini memastikan gesture cubit 2 jari ("cubit layar") tetap memperbesar/memperkecil soal & opsi (100% - 300%)
  // tanpa mengganggu scroll 1 jari maupun ketukan tombol touchscreen!
  // Sinkronisasi Mode Kontras Tinggi Opt-In Khusus Navbar Ujian
  // Di Windows 7 (.win7-lite), JANGAN pernah aktifkan otomatis — default selalu Light Mode / Dark Mode normal
  useEffect(() => {
    try {
      const isWin7Lite = document.documentElement.classList.contains('win7-lite');
      const savedHc = !isWin7Lite && localStorage.getItem('cbt-exam-high-contrast') === 'true';
      setHighContrast(savedHc);
      if (savedHc) {
        document.documentElement.classList.add('cbt-high-contrast');
      } else {
        document.documentElement.classList.remove('cbt-high-contrast');
      }
    } catch {}
    return () => {
      document.documentElement.classList.remove('cbt-high-contrast');
    };
  }, []);

  const toggleHighContrast = useCallback(() => {
    setHighContrast((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('cbt-exam-high-contrast', String(next));
      } catch {}
      if (next) {
        document.documentElement.classList.add('cbt-high-contrast');
      } else {
        document.documentElement.classList.remove('cbt-high-contrast');
      }
      return next;
    });
  }, []);

  // Fungsi Refresh Soal Aman (Bebas Pelanggaran & Bebas Pemblokiran, bisa dipicu via tombol Refresh atau F5 / Ctrl+R)
  const handleRefreshSoal = useCallback(async () => {
    if (isRefreshingSoalRef.current || isSubmittedRef.current) return;
    isRefreshingSoalRef.current = true;
    setIsRefreshingSoal(true);
    setRefreshNotice(null);

    try {
      // 1. Kirim dulu semua jawaban tertunda di cache perangkat ke server
      await syncPendingAnswersToServer(ujianId, sisaDetikRef.current).catch(() => {});

      // 2. Ambil ulang data soal & sisa waktu terbaru dari server tanpa keluar dari halaman ujian
      const t0 = Date.now();
      const res = await fetch(`/api/siswa/ujian/${ujianId}/mulai`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const t1 = Date.now();
      if (res.ok) {
        const data = await res.json();
        if (data.success && data.data?.soalList?.length) {
          const nextDetik = Math.max(0, Number(data.data.ujian?.sisaWaktuDetik) || sisaDetikRef.current);
          const rttHalfMs = Math.min(2000, Math.floor((t1 - t0) / 2));
          deadlineLocalMsRef.current = Date.now() + Math.max(0, nextDetik * 1000 - rttHalfMs);
          setSisaDetik(nextDetik);
          setSoalList(data.data.soalList);
          setSyncStatus('saved');
          setIsOffline(false);
          setRefreshNotice('Soal & jawaban berhasil dimuat ulang.');
        }
      } else {
        setRefreshNotice('Soal diperbarui dari cache perangkat (sedang offline).');
      }
    } catch {
      setSyncStatus('offline_saved');
      setIsOffline(true);
      setRefreshNotice('Koneksi terputus. Soal ditampilkan dari cache perangkat.');
    } finally {
      setIsRefreshingSoal(false);
      setTimeout(() => {
        isRefreshingSoalRef.current = false;
      }, 1500);
      setTimeout(() => {
        setRefreshNotice(null);
      }, 3500);
    }
  }, [ujianId]);

  useEffect(() => {
    document.documentElement.classList.add('cbt-exam-active');
    document.body.classList.add('cbt-exam-active');
    return () => {
      document.documentElement.classList.remove('cbt-exam-active');
      document.body.classList.remove('cbt-exam-active');
    };
  }, []);

  useEffect(() => {
    const stageEl = questionStageRef.current;
    if (!stageEl || loading) return;

    const getTouchDistance = (t1: Touch, t2: Touch) =>
      Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

    // 1 jari = scroll & geser alami (native browser touch-action: pan-x pan-y)
    // 2 jari = pinch-to-zoom (berfungsi optimal baik di mode Fullscreen maupun non-Fullscreen!)
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length >= 2) {
        isMultiTouchPinchingRef.current = true;
        pinchStartDistRef.current = getTouchDistance(e.touches[0], e.touches[1]);
        pinchStartScaleRef.current = examZoomScaleRef.current;
      } else {
        isMultiTouchPinchingRef.current = false;
        pinchStartDistRef.current = null;
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length >= 2 && pinchStartDistRef.current) {
        // Cegah gesture lain hanya saat 2 jari mencubit layar untuk zoom;
        // sentuhan 1 jari tetap 100% native untuk scroll & geser!
        if (e.cancelable) e.preventDefault();
        const currentDist = getTouchDistance(e.touches[0], e.touches[1]);
        if (pinchStartDistRef.current > 10) {
          const ratio = currentDist / pinchStartDistRef.current;
          const nextScale = Math.min(3.0, Math.max(1.0, Math.round(pinchStartScaleRef.current * ratio * 100) / 100));
          examZoomScaleRef.current = nextScale;
          setExamZoomScale(nextScale);
        }
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        pinchStartDistRef.current = null;
        setTimeout(() => {
          isMultiTouchPinchingRef.current = false;
        }, 250);
      }
    };

    const onWheelZoom = (e: WheelEvent) => {
      // Dukung cubit trackpad 2 jari / Ctrl + Scroll untuk memperbesar/memperkecil tampilan soal di dalam Kiosk Fullscreen
      if (e.ctrlKey || e.metaKey) {
        if (isCurrentlyFullscreen()) {
          e.preventDefault();
          const delta = e.deltaY < 0 ? 0.12 : -0.12;
          setExamZoomScale((prev) => {
            const next = Math.min(3.0, Math.max(1.0, Math.round((prev + delta) * 100) / 100));
            examZoomScaleRef.current = next;
            return next;
          });
        }
      }
    };

    stageEl.addEventListener('touchstart', onTouchStart, { passive: true });
    stageEl.addEventListener('touchmove', onTouchMove, { passive: false });
    stageEl.addEventListener('touchend', onTouchEnd, { passive: true });
    stageEl.addEventListener('touchcancel', onTouchEnd, { passive: true });
    stageEl.addEventListener('wheel', onWheelZoom, { passive: false });

    return () => {
      stageEl.removeEventListener('touchstart', onTouchStart);
      stageEl.removeEventListener('touchmove', onTouchMove);
      stageEl.removeEventListener('touchend', onTouchEnd);
      stageEl.removeEventListener('touchcancel', onTouchEnd);
      stageEl.removeEventListener('wheel', onWheelZoom);
    };
  }, [loading]);

  // 3. Anti-Cheat Engine Lintas Platform & Pengawasan Area Terkoordinasi (Chrome Ponsel, Safari iOS, Exambro, Desktop)
  useEffect(() => {
    if (!isSecurityUnlocked || ujianInfo?.lockBrowser === false) return;

    let isHandlingViolation = false;
    let pendingViolationTimer: NodeJS.Timeout | null = null;

    const dispatchAreaViolation = (
      primaryType:
        | 'TAB_SWITCH_ALERT'
        | 'APP_SWITCH_ALERT'
        | 'FULLSCREEN_EXIT'
        | 'KEYBOARD_SHORTCUT_VIOLATION'
        | 'SECURITY_ALERT',
      detailMsg: string,
      voiceWarning: string
    ) => {
      if (isSubmittedRef.current) return;
      // Pengecualian 1: Sedang melakukan Refresh Soal, Full Refresh, Hard Refresh, atau Page Unload -> BUKAN pelanggaran
      if (
        isRefreshingSoalRef.current ||
        isManualReloadingRef.current ||
        isPageUnloadingRef.current
      ) {
        return;
      }
      // Pengecualian 2: Sedang terputus dari koneksi server atau dalam masa tenggang 15 detik menghubungkan kembali -> BUKAN pelanggaran
      if (
        (typeof navigator !== 'undefined' && !navigator.onLine) ||
        (offlineReconnectGraceUntilRef.current && Date.now() < offlineReconnectGraceUntilRef.current)
      ) {
        return;
      }
      // Pengecualian 3: Masa adaptasi 5 detik setelah masuk mode layar penuh
      if (securityUnlockedAtRef.current && Date.now() - securityUnlockedAtRef.current < 5000) {
        return;
      }

      if (isHandlingViolation) return;
      isHandlingViolation = true;

      // Hentikan TTS pembaca soal agar peringatan keamanan terdengar jernih tanpa tumpang tindih
      cbtIndonesianTTS.stop();
      setIsTtsSpeaking(false);

      triggerCheatLog(primaryType, detailMsg, voiceWarning);
      cbtSecurityAudio.triggerFullWarning(voiceWarning);
      setCheatWarning(`Peringatan Tata Tertib: ${detailMsg}`);

      if (pendingViolationTimer) clearTimeout(pendingViolationTimer);
      pendingViolationTimer = setTimeout(() => {
        isHandlingViolation = false;
      }, 1500);
    };

    // Browser History Trap (Cegah Tombol Back / Gesture Swipe-Back HP Android & Safari iOS)
    const cleanupHistoryLock = setupBrowserNavigationLock(() => {
      if (isSubmittedRef.current) return;
      // Jika modal daftar soal atau modal zoom gambar sedang terbuka, tutup saja modalnya tanpa menghitung pelanggaran!
      if (document.getElementById('cbt-image-zoom-lightbox')) {
        return;
      }
      dispatchAreaViolation(
        'KEYBOARD_SHORTCUT_VIOLATION',
        'Navigasi kembali dinonaktifkan selama pelaksanaan ujian. Mohon tetap berada pada lembar soal.',
        'Perhatian. Navigasi kembali tidak diizinkan selama pelaksanaan ujian berlangsung. Mohon tetap berada pada halaman ujian.'
      );
    });

    // Anti-Screenshot & Anti-Screen-Record Protection
    const cleanupAntiScreenshot = setupAntiScreenshotAndRecording((detail) => {
      if (isSubmittedRef.current) return;
      setIsPrivacyObscured(true);
      setTimeout(() => {
        setIsPrivacyObscured(false);
      }, 1500);
      dispatchAreaViolation(
        'KEYBOARD_SHORTCUT_VIOLATION',
        detail,
        'Perhatian. Pengambilan tangkapan layar maupun perekaman layar tidak diperkenankan demi menjaga kerahasiaan naskah ujian.'
      );
    });

    enforceExambroKioskSecurity();

    let reloadResetTimer: NodeJS.Timeout | null = null;
    let unloadResetTimer: NodeJS.Timeout | null = null;

    // BeforeUnload: tandai sedang unload/reload agar pagehide/visibilitychange/fullscreenchange
    // saat full refresh / hard refresh (F5, Ctrl+Shift+R, tombol Reload browser / Exambro)
    // berjalan langsung tanpa popup pemblokir dan TIDAK dicatat sebagai pelanggaran.
    const handleBeforeUnload = () => {
      isPageUnloadingRef.current = true;
      if (unloadResetTimer) clearTimeout(unloadResetTimer);
      unloadResetTimer = setTimeout(() => {
        isPageUnloadingRef.current = false;
      }, 5000);
    };

    // Keyboard lockdown (izinkan penuh F5, Ctrl/Shift+F5, Ctrl/Cmd+R, Ctrl/Cmd+Shift+R untuk full/hard refresh tanpa pelanggaran)
    const cleanupKeyboard = setupExamKeyboardLockdown(
      (reason) => {
        dispatchAreaViolation(
          'KEYBOARD_SHORTCUT_VIOLATION',
          reason,
          'Perhatian. Penggunaan pintasan papan ketik tersebut dibatasi selama pelaksanaan ujian.'
        );
      },
      () => {
        isManualReloadingRef.current = true;
        isPageUnloadingRef.current = true;
        if (reloadResetTimer) clearTimeout(reloadResetTimer);
        reloadResetTimer = setTimeout(() => {
          isManualReloadingRef.current = false;
          isPageUnloadingRef.current = false;
        }, 3000);
      }
    );

    // 1. Visibility Change Listener (Tab Switch / Home Button / App Switcher di Chrome Android & Safari iOS)
    const handleVisibilityChange = () => {
      if (document.hidden) {
        setIsPrivacyObscured(true);
        dispatchAreaViolation(
          'TAB_SWITCH_ALERT',
          'Peserta terdeteksi meninggalkan halaman ujian (berpindah tab atau meminimalkan peramban).',
          'Perhatian. Sistem mendeteksi Anda meninggalkan halaman ujian. Mohon segera kembali ke lembar ujian demi menjaga ketertiban dan kejujuran akademik.'
        );
      } else {
        // Saat kembali ke halaman ujian, nyalakan kembali WakeLock & hitung ulang timer seketika
        cbtWakeLock.requestWakeLock().catch(() => {});
        if (deadlineLocalMsRef.current !== null) {
          setSisaDetik(Math.max(0, Math.ceil((deadlineLocalMsRef.current - Date.now()) / 1000)));
        }
        setTimeout(() => {
          setIsPrivacyObscured(false);
        }, 450);
      }
    };

    // 2. Window Blur Listener (App Switcher / Control Center / Notification Shade / Picture-in-Picture)
    // Di Safari iOS & Chrome Android, menarik Control Center / Notification Center atau membuka Floating App
    // memicu window 'blur' tanpa selalu mengubah document.hidden menjadi true.
    // Kita beri debounce 650ms dan abaikan jika fokus sedang berada di kolom input/select internal halaman!
    let blurTimeout: NodeJS.Timeout | null = null;
    const handleWindowBlur = () => {
      if (document.hidden || isSubmittedRef.current) return;
      if (isEditableExamInput(document.activeElement)) return;
      if (Date.now() - lastMatchingInteractRef.current < 2500) return;

      if (blurTimeout) clearTimeout(blurTimeout);
      blurTimeout = setTimeout(() => {
        if (isSubmittedRef.current || document.hidden) return;
        if (isEditableExamInput(document.activeElement)) return;
        if (Date.now() - lastMatchingInteractRef.current < 2500) return;

        if (!document.hasFocus()) {
          setIsPrivacyObscured(true);
          const devInfo = detectDeviceSecurityInfo();
          dispatchAreaViolation(
            'APP_SWITCH_ALERT',
            devInfo.isMobile || devInfo.isTablet
              ? 'Halaman ujian kehilangan fokus karena membuka panel sistem atau jendela aplikasi lain.'
              : 'Halaman ujian kehilangan fokus karena berpindah ke jendela aplikasi lain.',
            'Perhatian. Mohon tidak membuka panel notifikasi atau aplikasi lain selama sesi ujian berlangsung.'
          );
        }
      }, 650);
    };

    const handleWindowFocus = () => {
      if (blurTimeout) clearTimeout(blurTimeout);
      setIsPrivacyObscured(false);
      cbtWakeLock.requestWakeLock().catch(() => {});
    };

    // 3. Page Hide Listener (Khusus Safari iOS ketika tab digeser ke background/bfcache; abaikan saat full/hard refresh)
    const handlePageHide = (e: PageTransitionEvent) => {
      if (
        isSubmittedRef.current ||
        isManualReloadingRef.current ||
        isPageUnloadingRef.current ||
        !e.persisted
      ) {
        return;
      }
      dispatchAreaViolation(
        'TAB_SWITCH_ALERT',
        'Peserta menutup atau meninggalkan tab pelaksanaan ujian.',
        'Perhatian. Mohon tidak menutup halaman ujian sebelum menyelesaikan seluruh butir soal.'
      );
    };

    // 4. Deteksi Kursor Mouse Keluar Viewport (Desktop)
    const handleMouseLeave = (e: MouseEvent) => {
      if (isSubmittedRef.current) return;
      if (securityUnlockedAtRef.current && Date.now() - securityUnlockedAtRef.current < 5000) {
        return;
      }
      if (e.clientY <= 0) {
        cbtSecurityAudio.playWarningBuzzer();
        setCheatWarning('Pemberitahuan: Kursor terdeteksi keluar dari batas area lembar ujian. Mohon tetap fokus pada layar pengerjaan.');
      }
    };

    // 5. Fullscreen Change Listener (dengan pengecualian cerdas saat keyboard virtual HP muncul untuk soal Isian/Esai!)
    const handleFullscreenChange = () => {
      const inFullscreen = isCurrentlyFullscreen();
      setIsFullscreen(inFullscreen);
      if (inFullscreen) {
        setWasExitedForKeyboard(false);
      }
      if (isSubmittedRef.current) return;

      const devInfo = detectDeviceSecurityInfo();
      // Jika di ponsel Android peserta mengetuk kolom input ISIAN/ESAI, Chrome Android otomatis keluar fullscreen sementara
      // untuk menampilkan keyboard on-screen. Jangan hukum siswa atas perilaku bawaan OS Android ini!
      if (!inFullscreen && devInfo.hasFullscreen) {
        if (
          ((devInfo.isMobile || devInfo.isTablet) && isEditableExamInput(document.activeElement)) ||
          document.activeElement?.tagName === 'SELECT'
        ) {
          setWasExitedForKeyboard(true);
          return;
        }

        setWasExitedForKeyboard(false);
        dispatchAreaViolation(
          'FULLSCREEN_EXIT',
          'Peserta keluar dari mode layar penuh sebelum ujian diselesaikan.',
          'Perhatian. Anda keluar dari mode layar penuh. Silakan ketuk tombol Masuk Layar Penuh untuk melanjutkan pengerjaan soal dengan tertib.'
        );
      }
    };

    // 6. Deteksi Split-Screen / Multi-Window / Pop-up View di Android Chrome & iPadOS Safari (Aman terhadap Pinch-Zoom!)
    let resizeCheckTimer: NodeJS.Timeout | null = null;
    const handleResizeSplitCheck = () => {
      if (isSubmittedRef.current || isMultiTouchPinchingRef.current) return;
      if (resizeCheckTimer) clearTimeout(resizeCheckTimer);
      resizeCheckTimer = setTimeout(() => {
        const splitDetected = isMobileSplitScreenDetected();
        setIsSplitScreenBlocked(splitDetected);
        if (splitDetected) {
          dispatchAreaViolation(
            'SECURITY_ALERT',
            'Terdeteksi penggunaan tampilan layar terbagi (Split-Screen) atau jendela mengambang pada perangkat.',
            'Perhatian. Penggunaan fitur layar terbagi atau jendela mengambang tidak diperkenankan selama ujian. Mohon kembalikan peramban ke tampilan layar penuh.'
          );
        }
      }, 400);
    };

    // 7. Context Menu, Copy, Cut, Paste, Drag & Selection Prevention (BLOKIR TOTAL Termasuk di Kolom Input, Tanpa Mengganggu Cubit Layar & Scroll!)
    const handleContextMenu = (e: MouseEvent | TouchEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const pType = (e as any).pointerType;
      const isTouchContext =
        isMultiTouchPinchingRef.current ||
        pType === 'touch' ||
        pType === 'pen' ||
        (pType === undefined && typeof window !== 'undefined' && 'ontouchstart' in window);
      if (!isTouchContext) {
        dispatchAreaViolation(
          'SECURITY_ALERT',
          'Upaya membuka menu klik kanan terdeteksi selama pelaksanaan ujian.',
          'Perhatian. Penggunaan menu klik kanan tidak diperkenankan selama pelaksanaan ujian.'
        );
      }
    };

    const handleCopyCutPaste = (e: ClipboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const actionName =
        e.type === 'copy' ? 'menyalin teks' : e.type === 'cut' ? 'memotong teks' : 'menempelkan teks';
      dispatchAreaViolation(
        'SECURITY_ALERT',
        `Upaya ${actionName} terdeteksi selama pelaksanaan ujian.`,
        `Perhatian. Aktivitas ${actionName} tidak diperkenankan demi menjaga kejujuran akademik.`
      );
    };

    const handleSelectStart = (e: Event) => {
      // Izinkan seleksi kursor di dalam input ISIAN/ESAI agar siswa dapat memperbaiki ketikan tanpa kendala
      // (salin/potong/tempel tetap diblokir total oleh copy/cut/paste & keyboard lockdown)
      if (isEditableExamInput(e.target)) return;
      e.preventDefault();
    };

    // 8. Kiosk Native Exit Attempt Listener (Android Exambro APK Back/Home/Unpin)
    const handleKioskSecurityViolation = (e: Event) => {
      const ce = e as CustomEvent<{ type?: string; message?: string }>;
      const msg =
        ce?.detail?.message ||
        'Percobaan keluar dari aplikasi Kiosk / Exambro terdeteksi dan dicegah oleh sistem.';
      dispatchAreaViolation(
        'APP_SWITCH_ALERT',
        msg,
        'Perhatian. Percobaan keluar dari aplikasi Kiosk tidak diperkenankan selama ujian berlangsung.'
      );
    };

    const handleDragStart = (e: DragEvent) => {
      e.preventDefault();
    };

    const handleDrop = (e: DragEvent) => {
      e.preventDefault();
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('blur', handleWindowBlur);
    window.addEventListener('focus', handleWindowFocus);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('resize', handleResizeSplitCheck);
    document.addEventListener('mouseleave', handleMouseLeave);
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('webkitfullscreenchange', handleFullscreenChange);
    document.addEventListener('mozfullscreenchange', handleFullscreenChange);
    document.addEventListener('MSFullscreenChange', handleFullscreenChange);
    window.addEventListener('contextmenu', handleContextMenu);
    window.addEventListener('copy', handleCopyCutPaste);
    window.addEventListener('cut', handleCopyCutPaste);
    window.addEventListener('paste', handleCopyCutPaste);
    window.addEventListener('cbt-security-violation', handleKioskSecurityViolation);
    document.addEventListener('selectstart', handleSelectStart);
    document.addEventListener('dragstart', handleDragStart);
    document.addEventListener('drop', handleDrop);

    // Cek awal apakah siswa membuka ujian dalam keadaan Split-Screen
    handleResizeSplitCheck();

    return () => {
      if (pendingViolationTimer) clearTimeout(pendingViolationTimer);
      if (blurTimeout) clearTimeout(blurTimeout);
      if (resizeCheckTimer) clearTimeout(resizeCheckTimer);
      if (reloadResetTimer) clearTimeout(reloadResetTimer);
      if (unloadResetTimer) clearTimeout(unloadResetTimer);
      cleanupHistoryLock();
      cleanupKeyboard();
      cleanupAntiScreenshot();
      window.removeEventListener('beforeunload', handleBeforeUnload);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('blur', handleWindowBlur);
      window.removeEventListener('focus', handleWindowFocus);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('resize', handleResizeSplitCheck);
      document.removeEventListener('mouseleave', handleMouseLeave);
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', handleFullscreenChange);
      document.removeEventListener('mozfullscreenchange', handleFullscreenChange);
      document.removeEventListener('MSFullscreenChange', handleFullscreenChange);
      window.removeEventListener('contextmenu', handleContextMenu);
      window.removeEventListener('copy', handleCopyCutPaste);
      window.removeEventListener('cut', handleCopyCutPaste);
      window.removeEventListener('paste', handleCopyCutPaste);
      window.removeEventListener('cbt-security-violation', handleKioskSecurityViolation);
      document.removeEventListener('selectstart', handleSelectStart);
      document.removeEventListener('dragstart', handleDragStart);
      document.removeEventListener('drop', handleDrop);
    };
  }, [isSecurityUnlocked, pesertaUjianId, ujianInfo]);

  const triggerCheatLog = async (aktivitas: string, detail: string, baseVoiceMsg?: string) => {
    if (
      isManualReloadingRef.current ||
      isPageUnloadingRef.current ||
      isRefreshingSoalRef.current
    ) {
      return;
    }
    if (securityUnlockedAtRef.current && Date.now() - securityUnlockedAtRef.current < 5000) {
      return;
    }

    const now = Date.now();
    if (now - lastViolationTimeRef.current < 1500) {
      return;
    }
    lastViolationTimeRef.current = now;

    try {
      const res = await fetch('/api/siswa/ujian/log', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pesertaUjianId, aktivitas, detail }),
        keepalive: true,
      });
      const resJson = await res.json();
      const currentViolation = resJson.data?.totalPelanggaran ?? 0;
      setViolationCount(currentViolation);

      if (resJson.data?.isLocked) {
        isSubmittedRef.current = true;
        setIsPrivacyObscured(true);
        await exitUniversalFullscreen();
        releaseExambroKioskSecurity();
        cbtSecurityAudio.triggerFullWarning(
          'Perhatian. Anda telah melampaui batas maksimal lima kali pelanggaran tata tertib ujian. Sesi pengerjaan Anda kini dikunci oleh sistem dan nilai telah disimpan. Silakan melapor kepada Pengawas Ruang dengan sopan dan tertib.'
        );
        setSystemNoticeModal({
          variant: 'locked',
          title: 'Sesi Ujian Terkunci Otomatis (5/5 Pelanggaran)',
          subtitle:
            'Anda telah mencapai batas maksimal 5 kali pelanggaran tata tertib keamanan ujian. Sesi pengerjaan dikunci otomatis dan nilai dari jawaban yang telah masuk telah tersimpan. Silakan melapor kepada Pengawas Ruang dengan tertib.',
          redirectTo: '/siswa',
        });
      } else if (currentViolation > 0) {
        const sisaPelanggaran = Math.max(0, 5 - currentViolation);
        setCheatWarning(
          `Catatan Pelanggaran (${currentViolation}/5): ${detail} Sisa batas toleransi ${sisaPelanggaran} kali sebelum sesi ujian dikunci otomatis.`
        );
        // Peringatan suara khusus saat mendekati ambang penguncian (pelanggaran ke-3 atau ke-4)
        if (sisaPelanggaran <= 2 && baseVoiceMsg) {
          cbtSecurityAudio.speakWarning(
            `Peringatan penting. Ini adalah catatan pelanggaran ke-${currentViolation} dari batas maksimal lima kali. Tersisa ${sisaPelanggaran} kesempatan sebelum sesi ujian Anda dikunci secara otomatis.`
          );
        }
      }
    } catch {
      // silent
    }
  };

  // 4. Autosave Jawaban ke IndexedDB Client Caching & Server Realtime
  const saveJawaban = async (soalId: string, value: string, ragu: boolean, immediate = true) => {
    setJawabanMap((prev) => ({
      ...prev,
      [soalId]: {
        jawabanDipilih: value,
        raguRagu: ragu,
      },
    }));

    saveAnswerToIndexedDB({
      ujianId,
      soalId,
      jawabanDipilih: value,
      raguRagu: ragu,
      sisaDetik: sisaDetikRef.current,
      syncedToServer: false,
    });
    saveAnswerToAndroidExambro({
      ujianId,
      soalId,
      jawabanDipilih: value,
      raguRagu: ragu,
      sisaDetik: sisaDetikRef.current,
    });

    const sendPayload = async () => {
      setSyncStatus('saving');
      try {
        const res = await fetch(`/api/siswa/ujian/${ujianId}/jawaban`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            soalId,
            jawabanDipilih: value,
            raguRagu: ragu,
          }),
        });
        const data = await res.json();
        if (res.status === 403 && data.isLocked) {
          isSubmittedRef.current = true;
          cbtIndonesianTTS.stop();
          setIsTtsSpeaking(false);
          await exitUniversalFullscreen();
          releaseExambroKioskSecurity();
          cbtSecurityAudio.triggerFullWarning(
            'Perhatian. Sesi ujian Anda telah ditangguhkan oleh Pengawas Ruang. Silakan melapor kepada Pengawas Ruang dengan tertib.'
          );
          setSystemNoticeModal({
            variant: 'locked',
            title: 'Sesi Ujian Ditangguhkan',
            subtitle:
              data.message ||
              'Akses pengerjaan ujian Anda telah dikunci sementara oleh Pengawas Ruang. Silakan melapor kepada Pengawas Ruang untuk verifikasi.',
            redirectTo: '/siswa',
          });
          return;
        }
        if ((res.status === 400 && data.isFinished) || (res.status === 409 && data.isResetLogin)) {
          isSubmittedRef.current = true;
          cbtIndonesianTTS.stop();
          setIsTtsSpeaking(false);
          await exitUniversalFullscreen();
          releaseExambroKioskSecurity();
          if (res.status === 400 && data.isFinished) {
            cbtSecurityAudio.speakSuccess(
              'Sesi ujian Anda telah diselesaikan oleh Pengawas Ruang dan seluruh jawaban yang terisi berhasil diamankan.'
            );
          }
          setSystemNoticeModal({
            variant: res.status === 400 && data.isFinished ? 'completed' : 'locked',
            title: res.status === 400 && data.isFinished ? 'Sesi Ujian Telah Diselesaikan' : 'Pembaruan Sesi Perangkat',
            subtitle:
              data.message ||
              'Status sesi ujian Anda telah diperbarui oleh Pengawas Ruang. Silakan kembali ke halaman daftar ujian.',
            redirectTo: '/siswa',
          });
          return;
        }
        if (res.ok && data.success) {
          await markAnswersAsSynced(ujianId, [soalId]);
          setSyncStatus('saved');
          // Sinkronkan sisa waktu otoritatif dari server (misal jika proktor baru menambah waktu)
          if (typeof data.sisaDetik === 'number') {
            deadlineLocalMsRef.current = Date.now() + data.sisaDetik * 1000;
            setSisaDetik(data.sisaDetik);
          }
        } else {
          setSyncStatus('offline_saved');
        }
      } catch {
        setSyncStatus('offline_saved');
      }
    };

    if (immediate) {
      if (textDebounceRef.current[soalId]) {
        clearTimeout(textDebounceRef.current[soalId]);
      }
      sendPayload();
    } else {
      if (textDebounceRef.current[soalId]) {
        clearTimeout(textDebounceRef.current[soalId]);
      }
      textDebounceRef.current[soalId] = setTimeout(() => {
        sendPayload();
      }, 450);
    }
  };

  const handleSelectOpsi = (soalId: string, opsiId: string) => {
    if (submitting || isSubmittedRef.current || isMultiTouchPinchingRef.current) return;
    ensureKioskFullscreenOnGesture();
    const curr = jawabanMap[soalId] || { jawabanDipilih: '', raguRagu: false };
    const nextVal = curr.jawabanDipilih === opsiId ? '' : opsiId;
    saveJawaban(soalId, nextVal, curr.raguRagu, true);
    if (ttsModeEnabledRef.current) {
      const soal = soalList.find((s) => s.id === soalId);
      const opt = soal?.opsiJawaban.find((o) => o.id === opsiId);
      const msg = nextVal
        ? `Opsi ${opt?.label || ''} dipilih.`
        : `Pilihan opsi ${opt?.label || ''} dibatalkan.`;
      cbtIndonesianTTS.speak(msg, ttsRateRef.current, {
        onStart: () => setIsTtsSpeaking(true),
        onEnd: () => setIsTtsSpeaking(false),
        onError: () => setIsTtsSpeaking(false),
      });
    }
  };

  const handleSelectOpsiKompleks = (soalId: string, opsiId: string) => {
    if (submitting || isSubmittedRef.current || isMultiTouchPinchingRef.current) return;
    ensureKioskFullscreenOnGesture();
    const curr = jawabanMap[soalId] || { jawabanDipilih: '', raguRagu: false };
    let currentIds: string[] = [];
    try {
      if (curr.jawabanDipilih) currentIds = JSON.parse(curr.jawabanDipilih);
    } catch {
      currentIds = [];
    }

    const isNowChecked = !currentIds.includes(opsiId);
    if (!isNowChecked) {
      currentIds = currentIds.filter((id) => id !== opsiId);
    } else {
      currentIds.push(opsiId);
    }

    saveJawaban(soalId, JSON.stringify(currentIds), curr.raguRagu, true);
    const soal = soalList.find((s) => s.id === soalId);
    const opt = soal?.opsiJawaban.find((o) => o.id === opsiId);
    const msg = isNowChecked
      ? `Opsi ${opt?.label || ''} dicentang.`
      : `Centang opsi ${opt?.label || ''} dibatalkan.`;
    setSrAnnouncement(msg);
    if (ttsModeEnabledRef.current) {
      cbtIndonesianTTS.speak(msg, ttsRateRef.current, {
        onStart: () => setIsTtsSpeaking(true),
        onEnd: () => setIsTtsSpeaking(false),
        onError: () => setIsTtsSpeaking(false),
      });
    }
  };

  const handleSelectBenarSalahKompleks = (soalId: string, opsiId: string, value: 'BENAR' | 'SALAH') => {
    if (submitting || isSubmittedRef.current || isMultiTouchPinchingRef.current) return;
    ensureKioskFullscreenOnGesture();
    const curr = jawabanMap[soalId] || { jawabanDipilih: '', raguRagu: false };
    let currentMap: Record<string, string> = {};
    try {
      if (curr.jawabanDipilih) {
        const parsed = JSON.parse(curr.jawabanDipilih);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          currentMap = parsed;
        }
      }
    } catch {
      currentMap = {};
    }

    currentMap[opsiId] = value;
    saveJawaban(soalId, JSON.stringify(currentMap), curr.raguRagu, true);
    const soal = soalList.find((s) => s.id === soalId);
    const optIdx = soal?.opsiJawaban.findIndex((o) => o.id === opsiId) ?? -1;
    const optLabel = soal?.opsiJawaban[optIdx]?.label || (optIdx >= 0 ? String(optIdx + 1) : '');
    const msg = `Pernyataan ${optLabel} dijawab ${value.toLowerCase()}.`;
    setSrAnnouncement(msg);
    if (ttsModeEnabledRef.current) {
      cbtIndonesianTTS.speak(msg, ttsRateRef.current, {
        onStart: () => setIsTtsSpeaking(true),
        onEnd: () => setIsTtsSpeaking(false),
        onError: () => setIsTtsSpeaking(false),
      });
    }
  };

  const handleToggleRagu = () => {
    if (submitting || isSubmittedRef.current) return;
    ensureKioskFullscreenOnGesture();
    const currentSoal = soalList[currentIndex];
    if (!currentSoal) return;
    const curr = jawabanMap[currentSoal.id] || { jawabanDipilih: '', raguRagu: false };
    const nextRagu = !curr.raguRagu;
    saveJawaban(currentSoal.id, curr.jawabanDipilih, nextRagu, true);
    if (ttsModeEnabledRef.current) {
      cbtIndonesianTTS.speak(
        nextRagu ? 'Soal ditandai ragu-ragu.' : 'Tanda ragu-ragu dihapus.',
        ttsRateRef.current,
        {
          onStart: () => setIsTtsSpeaking(true),
          onEnd: () => setIsTtsSpeaking(false),
          onError: () => setIsTtsSpeaking(false),
        }
      );
    }
  };

  const handleInputTeks = (soalId: string, text: string) => {
    if (submitting || isSubmittedRef.current) return;
    const curr = jawabanMap[soalId] || { jawabanDipilih: '', raguRagu: false };
    saveJawaban(soalId, text, curr.raguRagu, false);
  };

  const handleSelectMatching = (soalId: string, leftText: string, rightText: string) => {
    lastMatchingInteractRef.current = Date.now();
    if (submitting || isSubmittedRef.current) return;
    const curr = jawabanMap[soalId] || { jawabanDipilih: '', raguRagu: false };
    let mapping: Record<string, string> = {};
    try {
      if (curr.jawabanDipilih) {
        mapping = JSON.parse(curr.jawabanDipilih);
      }
    } catch {
      mapping = {};
    }

    if (rightText === '') {
      delete mapping[leftText];
    } else {
      mapping[leftText] = rightText;
    }

    saveJawaban(soalId, JSON.stringify(mapping), curr.raguRagu, true);
    const msg = rightText
      ? `Pasangan dipilih: ${rightText.replace(/<[^>]+>/g, '').slice(0, 60)}.`
      : 'Pilihan pasangan dibatalkan.';
    setSrAnnouncement(msg);
    if (ttsModeEnabledRef.current) {
      cbtIndonesianTTS.speak(msg, ttsRateRef.current, {
        onStart: () => setIsTtsSpeaking(true),
        onEnd: () => setIsTtsSpeaking(false),
        onError: () => setIsTtsSpeaking(false),
      });
    }
  };

  const handleDownloadEmergencyBackup = async () => {
    try {
      const jsonString = await exportExamAnswersBackupJSON(ujianId);
      const blob = new Blob([jsonString], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `CADANGAN_JAWABAN_CBT_${ujianInfo?.kodeUjian || 'UJIAN'}_${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch {
      alert('Gagal mengunduh cadangan jawaban.');
    }
  };

  const formatTime = (seconds: number) => {
    const safeSec = Math.max(0, Math.floor(seconds));
    const h = Math.floor(safeSec / 3600);
    const m = Math.floor((safeSec % 3600) / 60);
    const s = safeSec % 60;
    return `${h > 0 ? `${h}:` : ''}${m < 10 ? '0' : ''}${m}:${s < 10 ? '0' : ''}${s}`;
  };

  // Toggle Fullscreen Browser: Selama ujian lockBrowser aktif, hanya izinkan MASUK fullscreen (cegah keluar tak sengaja!)
  const toggleFullscreen = async () => {
    try {
      if (!isCurrentlyFullscreen()) {
        await requestUniversalFullscreen(document.documentElement);
        setIsFullscreen(isCurrentlyFullscreen());
      } else if (ujianInfo?.lockBrowser === false) {
        await exitUniversalFullscreen();
        setIsFullscreen(isCurrentlyFullscreen());
      } else {
        setCheatWarning('Mode Layar Penuh dikunci selama ujian berlangsung.');
      }
    } catch {
      setIsFullscreen(isCurrentlyFullscreen());
    }
  };

  if (loading || !soalList.length) {
    return (
      <div className="min-h-screen min-h-[100dvh] bg-slate-50 dark:bg-slate-950 flex flex-col items-center justify-center text-slate-800 dark:text-slate-100 p-4">
        <div className="w-12 h-12 border-4 border-emerald-500 border-t-transparent rounded-full animate-spin mb-4 shadow-sm" />
        <p className="text-sm font-semibold text-slate-600 dark:text-slate-300">Menyiapkan Lembar Ujian CBT...</p>
        <p className="text-xs text-slate-400 dark:text-slate-500 mt-1">Sinkronisasi waktu server & memuat butir soal</p>
      </div>
    );
  }

  const currentSoal = soalList[currentIndex];
  const currentJawaban = jawabanMap[currentSoal?.id] || { jawabanDipilih: '', raguRagu: false };

  const isPoinSoalMode = String(ujianInfo?.modePenilaian || 'SKALA_100').toUpperCase() === 'POIN_SOAL';
  const requiredSoalList = isPoinSoalMode
    ? soalList.filter((s) => {
        const tipe = String(s.tipeSoal || 'PG').toUpperCase();
        return tipe !== 'ISIAN' && tipe !== 'ESAI';
      })
    : soalList;
  const totalTerjawab = soalList.filter((s) => isSoalAnswered(s, jawabanMap[s.id]?.jawabanDipilih)).length;
  const totalTerjawabRequired = requiredSoalList.filter((s) => isSoalAnswered(s, jawabanMap[s.id]?.jawabanDipilih)).length;
  const totalWajibDijawab =
    ujianInfo?.minJawaban && Number(ujianInfo.minJawaban) > 0
      ? Math.min(requiredSoalList.length, Number(ujianInfo.minJawaban))
      : requiredSoalList.length;
  const belumDijawabCount = Math.max(0, totalWajibDijawab - totalTerjawabRequired);
  const isAllRequiredAnswered = totalTerjawabRequired >= totalWajibDijawab;
  const totalRagu = Object.values(jawabanMap).filter((j) => j.raguRagu).length;

  const questionFontClass =
    fontSize === 'small'
      ? 'text-xs sm:text-sm'
      : fontSize === 'large'
      ? 'text-base sm:text-lg'
      : fontSize === 'xlarge'
      ? 'text-lg sm:text-xl'
      : 'text-sm sm:text-base';

  const optionFontClass =
    fontSize === 'small'
      ? 'text-xs'
      : fontSize === 'large'
      ? 'text-sm sm:text-base'
      : fontSize === 'xlarge'
      ? 'text-base sm:text-lg'
      : 'text-xs sm:text-sm';

  const fontLabelMap: Record<FontScaleSize, string> = {
    small: 'A-',
    normal: 'A',
    large: 'A+',
    xlarge: 'A++',
  };

  const deviceSec = typeof window !== 'undefined' ? detectDeviceSecurityInfo() : null;
  const shouldShowFullscreenLockOverlay = Boolean(
    isSecurityUnlocked &&
      !isFullscreen &&
      !isKeyboardTyping &&
      ujianInfo?.lockBrowser !== false &&
      cooldownRemaining === 0 &&
      !isSubmittedRef.current &&
      deviceSec?.hasFullscreen
  );

  return (
    <div
      id="cbt-exam-root"
      className={`min-h-screen min-h-[100dvh] bg-slate-100 dark:bg-slate-950 text-slate-800 dark:text-slate-100 flex flex-col justify-between font-sans overflow-x-clip ${
        ujianInfo?.lockBrowser !== false ? 'cbt-exam-lockdown select-none' : 'selection:bg-blue-600 selection:text-white'
      } ${isPrivacyObscured && ujianInfo?.lockBrowser !== false ? 'cbt-privacy-shield-active' : ''}`}
    >
      {/* Privacy Shield Blindfold Overlay */}
      {isPrivacyObscured && ujianInfo?.lockBrowser !== false && !isSubmittedRef.current && (
        <div className="fixed inset-0 z-[100] bg-slate-950/95 flex flex-col items-center justify-center p-6 text-center select-none">
          <div className="w-12 h-12 rounded-lg bg-rose-500/15 border border-rose-500/50 flex items-center justify-center mb-3 text-rose-400">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <h3 className="text-base sm:text-lg font-bold text-white">
            Perlindungan Kerahasiaan Naskah Ujian Aktif
          </h3>
          <p className="text-xs text-slate-300 mt-1.5 max-w-md leading-relaxed">
            Mohon tetap berfokus pada lembar pengerjaan ujian. Perpindahan aplikasi, pembukaan panel sistem, serta tangkapan layar tidak diperkenankan demi menjaga integritas akademik.
          </p>
        </div>
      )}

      {/* Split-Screen / Floating Window Blocker Overlay (Khusus Mobile & Tablet) */}
      {isSplitScreenBlocked && ujianInfo?.lockBrowser !== false && !isSubmittedRef.current && (
        <div className="fixed inset-0 z-[95] bg-slate-950/95 flex flex-col items-center justify-center p-6 text-center select-none">
          <div className="w-12 h-12 rounded-lg bg-amber-500/15 border border-amber-500/50 flex items-center justify-center mb-3 text-amber-400">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <h3 className="text-base sm:text-lg font-bold text-white">
            Tampilan Layar Terbagi Tidak Diperkenankan
          </h3>
          <p className="text-xs text-slate-300 mt-1.5 max-w-md leading-relaxed">
            Mohon tutup aplikasi kedua atau jendela mengambang pada perangkat Anda, kemudian kembalikan peramban ke tampilan layar penuh untuk melanjutkan pengerjaan soal.
          </p>
        </div>
      )}

      {/* Modal Aktivasi Keamanan Kiosk */}
      {ujianInfo?.lockBrowser !== false && (
        <SecurityLockModal
          isOpen={!isSecurityUnlocked}
          onActivateSecurity={handleActivateSecurity}
        />
      )}

      {/* Force Fullscreen Lockdown Overlay */}
      {shouldShowFullscreenLockOverlay && (
        <div className="fixed inset-0 z-50 bg-slate-950/85 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl max-w-md w-full p-5 sm:p-6 text-left shadow-xl space-y-4">
            <div className="flex items-start gap-3 border-b border-slate-200 dark:border-slate-800 pb-3.5">
              <div
                className={`w-10 h-10 rounded-lg border flex items-center justify-center shrink-0 ${
                  wasExitedForKeyboard
                    ? 'bg-blue-50 dark:bg-blue-950/60 border-blue-200 dark:border-blue-800 text-blue-600'
                    : 'bg-rose-50 dark:bg-rose-950/60 border-rose-200 dark:border-rose-800 text-rose-600'
                }`}
              >
                {wasExitedForKeyboard ? (
                  <Maximize2 className="w-5 h-5" />
                ) : (
                  <ShieldAlert className="w-5 h-5" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <span
                  className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded border inline-block ${
                    wasExitedForKeyboard
                      ? 'text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/60 border-blue-200 dark:border-blue-800'
                      : 'text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/60 border-rose-200 dark:border-rose-800'
                  }`}
                >
                  {wasExitedForKeyboard
                    ? 'Penyesuaian Papan Ketik • Tanpa Sanksi'
                    : `Catatan Pelanggaran ${violationCount}/5`}
                </span>
                <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white mt-1">
                  Kembalikan Tampilan Layar Penuh
                </h2>
              </div>
            </div>

            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              {wasExitedForKeyboard
                ? 'Silakan ketuk tombol di bawah ini untuk mengaktifkan kembali mode layar penuh dan melanjutkan pengerjaan soal.'
                : 'Sistem mendeteksi Anda keluar dari mode layar penuh sebelum ujian berakhir. Mohon ketuk tombol di bawah ini untuk mengembalikan tampilan layar penuh dan melanjutkan pengerjaan dengan tertib.'}
            </p>

            <button
              type="button"
              onClick={async () => {
                cbtSecurityAudio.unlockAudio();
                cbtWakeLock.requestWakeLock().catch(() => {});
                await requestUniversalFullscreen(document.documentElement);
                setIsFullscreen(isCurrentlyFullscreen());
                setWasExitedForKeyboard(false);
              }}
              className={`min-h-[46px] w-full py-2.5 px-5 rounded-lg active:scale-[0.99] text-white font-semibold text-xs sm:text-sm transition flex items-center justify-center gap-2 cursor-pointer touch-manipulation ${
                wasExitedForKeyboard
                  ? 'bg-blue-600 hover:bg-blue-700'
                  : 'bg-rose-600 hover:bg-rose-700'
              }`}
            >
              <Maximize2 className="w-4 h-4" />
              <span>Masuk Layar Penuh</span>
            </button>
          </div>
        </div>
      )}

      {/* Skip Link & Live Region untuk Screen Reader (Windows Narrator, NVDA, JAWS, ChromeVox, TalkBack, VoiceOver) */}
      <a
        href="#cbt-question-heading"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[120] focus:px-4 focus:py-2 focus:rounded-lg focus:bg-blue-700 focus:text-white focus:font-bold focus:text-sm focus:shadow-lg"
      >
        Lewati ke isi soal
      </a>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {srAnnouncement}
      </div>

      {/* Sticky Header + Toolbar Navigasi CBT: Satu Kontainer Sticky Anti-Overlap & Anti-Offside di Ponsel */}
      <div className="sticky top-0 z-40 w-full">
      <header
        id="cbt-exam-header"
        className="w-full bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-2.5 sm:px-5 lg:px-6 py-1.5 sm:py-2"
      >
        <div className="max-w-5xl w-full mx-auto flex flex-col md:flex-row md:items-center md:justify-between gap-1.5 md:gap-2">
          {/* Baris 1 (Ponsel) / Kiri+Tengah (Desktop): Nomor Soal, Judul & Timer */}
          <div className="w-full md:w-auto md:flex-1 flex items-center justify-between gap-2 min-w-0">
            {/* Left: Nomor Soal Aktif & Judul */}
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <div className="flex items-center justify-center w-8 h-8 sm:w-9 sm:h-9 rounded-md bg-slate-900 dark:bg-blue-600 font-bold text-white text-xs sm:text-sm font-mono shrink-0">
                {currentIndex + 1}
              </div>
              <div className="min-w-0 flex-1">
                <h1 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">
                  {ujianInfo?.judul || 'Lembar Ujian CBT'}
                </h1>
                <div className="flex items-center gap-1.5 mt-0.5 text-[10px] sm:text-[11px] text-slate-500 dark:text-slate-400">
                  <span className="font-semibold font-mono shrink-0">
                    Soal {currentIndex + 1}/{soalList.length}
                  </span>
                  <span
                    className={`inline-block w-1.5 h-1.5 rounded-full shrink-0 ${
                      syncStatus === 'saving'
                        ? 'bg-amber-500'
                        : syncStatus === 'offline_saved' || syncStatus === 'error'
                        ? 'bg-sky-500'
                        : 'bg-emerald-500'
                    }`}
                    title={
                      syncStatus === 'saving'
                        ? 'Menyimpan jawaban...'
                        : syncStatus === 'offline_saved'
                        ? 'Tersimpan di perangkat (Offline)'
                        : 'Tersimpan di server'
                    }
                  />
                  {violationCount > 0 && (
                    <span className="text-[10px] font-bold text-rose-700 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/60 px-1.5 py-0.2 rounded border border-rose-200 dark:border-rose-800 shrink-0">
                      Pelanggaran {violationCount}/5
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Center: Realtime Countdown Timer (Tabular Nums Anti-Geser) */}
            <div className="flex items-center gap-1.5 shrink-0">
              <div
                role="timer"
                aria-label={`Sisa waktu ujian ${formatTime(sisaDetik)}`}
                className={`min-h-[38px] flex items-center gap-1.5 border px-2 sm:px-3 py-1 rounded-lg transition-colors ${
                  sisaDetik <= 300
                    ? 'bg-rose-50 dark:bg-rose-950/60 border-rose-300 dark:border-rose-800'
                    : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800'
                }`}
              >
                <Clock
                  aria-hidden="true"
                  className={`w-3.5 h-3.5 shrink-0 ${
                    sisaDetik <= 300 ? 'text-rose-600' : 'text-slate-600 dark:text-slate-400'
                  }`}
                />
                <span
                  className={`font-mono swiss-tabular-nums text-xs sm:text-sm font-bold tracking-wide ${
                    sisaDetik <= 300 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-900 dark:text-slate-100'
                  }`}
                >
                  {formatTime(sisaDetik)}
                </span>
              </div>

              <div
                className={`hidden lg:flex min-h-[38px] items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold border ${
                  syncStatus === 'saving'
                    ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                    : syncStatus === 'offline_saved' || syncStatus === 'error'
                    ? 'bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800'
                    : 'bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800'
                }`}
              >
                {syncStatus === 'offline_saved' || syncStatus === 'error' ? (
                  <Database className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                ) : (
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      syncStatus === 'saving' ? 'bg-amber-500' : 'bg-emerald-500'
                    }`}
                  />
                )}
                <span>
                  {syncStatus === 'saving'
                    ? 'Menyimpan'
                    : syncStatus === 'offline_saved' || syncStatus === 'error'
                    ? 'Offline'
                    : 'Tersimpan'}
                </span>
              </div>

              {isSEB ? (
                <span className="hidden xl:inline-flex items-center px-2 py-1 rounded-md bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 text-[10px] font-bold">
                  SEB
                </span>
              ) : isExambro ? (
                <span className="hidden xl:inline-flex items-center px-2 py-1 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 text-[10px] font-bold">
                  Exambro
                </span>
              ) : null}
            </div>
          </div>

          {/* Baris 2 (Ponsel) / Kanan (Desktop): Quick Tools Seragam 44px Anti-Offside */}
          <div className="w-full md:w-auto flex items-center justify-between md:justify-end gap-1.5 pt-1.5 md:pt-0 border-t border-slate-100 dark:border-slate-800/80 md:border-t-0 shrink-0">
            <button
              type="button"
              onClick={cycleMobileFontSize}
              className="md:hidden flex-1 min-w-[44px] min-h-[44px] px-2 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-bold flex items-center justify-center gap-1 active:scale-95 touch-manipulation"
              title="Ubah Ukuran Teks Soal"
            >
              <Type className="w-3.5 h-3.5 text-slate-600 dark:text-slate-300 shrink-0" />
              <span>{fontLabelMap[fontSize]}</span>
            </button>

            <div className="hidden md:flex items-center bg-slate-100 dark:bg-slate-950 rounded-lg p-0.5 border border-slate-200 dark:border-slate-800 text-xs">
              {(['small', 'normal', 'large', 'xlarge'] as FontScaleSize[]).map((sz) => (
                <button
                  key={sz}
                  type="button"
                  onClick={() => handleChangeFontSize(sz)}
                  className={`min-h-[32px] px-2 py-0.5 rounded-md transition font-bold cursor-pointer ${
                    fontSize === sz
                      ? 'bg-white dark:bg-slate-800 text-blue-700 dark:text-blue-400 shadow-2xs'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-white'
                  }`}
                >
                  {fontLabelMap[sz]}
                </button>
              ))}
            </div>

            <div className="flex-1 md:flex-none flex items-center justify-center">
              <ThemeToggle size="sm" />
            </div>

            {/* Tombol Aksesibilitas Kontras Tinggi (Opt-in khusus Navbar Ujian, tidak dipaksakan di Win 7/10 Chrome) */}
            <button
              type="button"
              onClick={toggleHighContrast}
              aria-pressed={highContrast}
              aria-label={highContrast ? 'Matikan Mode Kontras Tinggi' : 'Aktifkan Mode Kontras Tinggi'}
              title={highContrast ? 'Mode Kontras Tinggi Aktif (Klik untuk normal)' : 'Aktifkan Mode Kontras Tinggi untuk kenyamanan membaca'}
              className={`flex-1 md:flex-none min-h-[44px] min-w-[44px] px-2 sm:px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer shrink-0 active:scale-95 touch-manipulation ${
                highContrast
                  ? 'bg-amber-400 border-amber-500 text-slate-950 shadow-xs'
                  : 'bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
              }`}
            >
              <Contrast className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span className="hidden xl:inline">{highContrast ? 'Kontras Aktif' : 'Kontras'}</span>
            </button>

            {/* Tombol Refresh Soal Aman (Hanya memuat ulang soal tanpa mendeteksi pelanggaran) */}
            <button
              type="button"
              onClick={handleRefreshSoal}
              disabled={isRefreshingSoal}
              aria-label="Muat ulang soal (bebas pelanggaran)"
              title="Refresh Soal (F5) — Muat ulang soal & sinkronisasi jawaban tanpa pelanggaran"
              className="flex-1 md:flex-none min-h-[44px] min-w-[44px] px-2 sm:px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer shrink-0 active:scale-95 disabled:opacity-60 touch-manipulation"
            >
              <RefreshCw className={`w-4 h-4 shrink-0 ${isRefreshingSoal ? 'animate-spin text-blue-600 dark:text-blue-400' : ''}`} aria-hidden="true" />
              <span className="hidden xl:inline">{isRefreshingSoal ? 'Memuat...' : 'Refresh'}</span>
            </button>

            {ttsSupported && (
              <button
                type="button"
                onClick={toggleTtsMode}
                aria-pressed={ttsModeEnabled}
                aria-label={ttsModeEnabled ? 'Matikan Mode Suara Text-to-Speech Bahasa Indonesia' : 'Aktifkan Mode Suara Text-to-Speech Bahasa Indonesia'}
                title={ttsModeEnabled ? 'Mode Suara TTS Aktif (Klik untuk mematikan)' : 'Aktifkan Mode Suara TTS Bahasa Indonesia'}
                className={`flex-1 md:flex-none min-h-[44px] min-w-[44px] px-2 sm:px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer shrink-0 active:scale-95 touch-manipulation ${
                  ttsModeEnabled
                    ? 'bg-blue-600 border-blue-600 text-white shadow-xs'
                    : 'bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                }`}
              >
                {ttsModeEnabled ? (
                  <Volume2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                ) : (
                  <Headphones className="w-4 h-4 shrink-0" aria-hidden="true" />
                )}
                <span className="hidden lg:inline">{ttsModeEnabled ? 'TTS Aktif' : 'Mode Suara'}</span>
              </button>
            )}

            {deviceSec?.hasFullscreen && (!isFullscreen || ujianInfo?.lockBrowser === false) && (
              <button
                type="button"
                onClick={toggleFullscreen}
                className="min-w-[44px] min-h-[44px] p-2 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs hidden sm:flex items-center justify-center transition cursor-pointer touch-manipulation"
                title="Masuk Mode Layar Penuh"
              >
                {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Toolbar Navigasi Soal di Bagian Atas (Tepat di Bawah Navbar: Sebelumnya, Ragu-Ragu, Daftar Soal, Selanjutnya/Selesai) */}
      <nav
        aria-label="Navigasi Nomor Soal"
        className="cbt-exam-topbar w-full bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800 px-2.5 sm:px-5 lg:px-6 py-1.5 sm:py-2 shadow-2xs"
      >
        <div className="max-w-5xl mx-auto grid grid-cols-4 items-center gap-1.5 sm:gap-2.5">
          <button
            type="button"
            disabled={currentIndex === 0}
            onClick={() => navigateToQuestion(currentIndex - 1)}
            className="min-h-[44px] min-w-0 flex items-center justify-center gap-1 sm:gap-1.5 px-1.5 sm:px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-40 text-[11px] sm:text-sm font-semibold text-slate-800 dark:text-slate-100 transition cursor-pointer border border-slate-200 dark:border-slate-700 active:scale-[0.98] touch-manipulation"
          >
            <ChevronLeft className="w-4 h-4 shrink-0" />
            <span className="hidden sm:inline truncate">Sebelumnya</span>
            <span className="sm:hidden truncate">Prev</span>
          </button>

          <button
            type="button"
            aria-pressed={currentJawaban.raguRagu}
            onClick={handleToggleRagu}
            className={`min-h-[44px] min-w-0 flex items-center justify-center gap-1 sm:gap-1.5 px-1.5 sm:px-3 py-2 rounded-lg text-[11px] sm:text-sm font-semibold transition cursor-pointer border active:scale-[0.98] touch-manipulation ${
              currentJawaban.raguRagu
                ? 'bg-amber-500 text-white border-amber-600 shadow-xs'
                : 'bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/60 text-amber-900 dark:text-amber-200 border-amber-300 dark:border-amber-700'
            }`}
          >
            <BookmarkCheck className="w-4 h-4 shrink-0" />
            <span className="hidden sm:inline truncate">{currentJawaban.raguRagu ? 'Ragu: Ya' : 'Ragu-Ragu'}</span>
            <span className="sm:hidden truncate">{currentJawaban.raguRagu ? 'Ragu ✓' : 'Ragu'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowNavGrid(!showNavGrid)}
            className="min-h-[44px] min-w-0 flex items-center justify-center gap-1 sm:gap-1.5 px-1.5 sm:px-3 py-2 rounded-lg bg-slate-900 dark:bg-slate-700 hover:bg-slate-800 dark:hover:bg-slate-600 text-white text-[11px] sm:text-sm font-semibold transition cursor-pointer active:scale-[0.98] touch-manipulation"
          >
            <Grid className="w-4 h-4 shrink-0" />
            <span className="hidden sm:inline truncate">Daftar Soal ({totalTerjawab}/{soalList.length})</span>
            <span className="sm:hidden font-mono text-[11px]">{totalTerjawab}/{soalList.length}</span>
          </button>

          {currentIndex === soalList.length - 1 ? (
            <button
              type="button"
              onClick={() => setShowSubmitModal(true)}
              className="min-h-[44px] min-w-0 flex items-center justify-center gap-1 sm:gap-1.5 px-1.5 sm:px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-[11px] sm:text-sm font-semibold text-white transition cursor-pointer active:scale-[0.98] touch-manipulation shadow-xs"
            >
              <Send className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">Selesai</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => navigateToQuestion(currentIndex + 1)}
              className="min-h-[44px] min-w-0 flex items-center justify-center gap-1 sm:gap-1.5 px-1.5 sm:px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-[11px] sm:text-sm font-semibold text-white transition cursor-pointer active:scale-[0.98] touch-manipulation shadow-xs"
            >
              <span className="hidden sm:inline truncate">Selanjutnya</span>
              <span className="sm:hidden truncate">Lanjut</span>
              <ChevronRight className="w-4 h-4 shrink-0" />
            </button>
          )}
        </div>
      </nav>
      </div>

      {/* Banner Status Koneksi Offline (Pengecualian Pelanggaran & Cache Aman di Perangkat) */}
      {(isOffline || syncStatus === 'offline_saved') && (
        <div
          role="status"
          aria-live="polite"
          className="w-full bg-sky-50 dark:bg-sky-950/70 border-b border-sky-200 dark:border-sky-800 px-3 sm:px-5 lg:px-6 py-2 text-sky-900 dark:text-sky-100 text-xs z-20"
        >
          <div className="max-w-5xl mx-auto flex items-center justify-between gap-2.5">
            <div className="flex items-center gap-2 min-w-0">
              <WifiOff className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
              <span className="leading-snug font-medium">
                Koneksi server terputus. Jawaban Anda tetap tersimpan aman di perangkat ini dan akan dikirim otomatis saat terhubung kembali (tidak tercatat sebagai pelanggaran).
              </span>
            </div>
            <button
              type="button"
              onClick={handleRefreshSoal}
              className="min-h-[34px] text-[11px] bg-sky-600 hover:bg-sky-700 px-2.5 py-1 rounded-md text-white font-semibold transition shrink-0 cursor-pointer touch-manipulation"
            >
              Hubungkan Ulang
            </button>
          </div>
        </div>
      )}

      {/* Notifikasi Singkat Refresh Soal Berhasil */}
      {refreshNotice && (
        <div
          role="status"
          aria-live="polite"
          className="w-full bg-emerald-50 dark:bg-emerald-950/60 border-b border-emerald-200 dark:border-emerald-800 px-3 sm:px-5 lg:px-6 py-1.5 text-emerald-800 dark:text-emerald-200 text-xs z-20"
        >
          <div className="max-w-5xl mx-auto flex items-center gap-2 font-medium">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span>{refreshNotice}</span>
          </div>
        </div>
      )}

      {/* Peringatan Koneksi Khusus jika Pengiriman Jawaban Berkala 15 Menit Gagal */}
      {periodicSyncConnectionAlert && (
        <div
          role="alert"
          aria-live="assertive"
          className="w-full bg-amber-50 dark:bg-amber-950/70 border-b border-amber-300 dark:border-amber-800 px-3 sm:px-5 lg:px-6 py-2 text-amber-900 dark:text-amber-100 text-xs z-20"
        >
          <div className="max-w-5xl mx-auto flex items-center justify-between gap-2.5">
            <div className="flex items-center gap-2 font-medium">
              <WifiOff className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <span>
                Jawaban belum terkirim ke server karena koneksi terputus. Mohon hubungkan kembali koneksi WiFi / jaringan Anda (jawaban tetap aman tersimpan di perangkat).
              </span>
            </div>
            <button
              type="button"
              onClick={() => setPeriodicSyncConnectionAlert(false)}
              aria-label="Tutup peringatan koneksi"
              className="min-h-[32px] min-w-[32px] px-2 py-1 rounded text-amber-700 dark:text-amber-200 hover:bg-amber-200/60 dark:hover:bg-amber-900/60 font-bold shrink-0 cursor-pointer touch-manipulation"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* Masa Adaptasi 5 Detik Banner (Tegas & Bersih Tanpa Gradien Warna-Warni) */}
      {cooldownRemaining > 0 && (
        <div className="w-full bg-slate-900 text-white border-b border-slate-800 px-3 sm:px-5 lg:px-6 py-2 text-xs z-30">
          <div className="max-w-5xl mx-auto flex items-center gap-2.5">
            <span className="px-2 py-0.5 rounded bg-blue-600 text-white font-mono font-bold text-[11px] shrink-0">
              {cooldownRemaining}d
            </span>
            <span className="font-medium truncate">
              Masa adaptasi layar penuh aktif ({cooldownRemaining} detik bebas sanksi pelanggaran).
            </span>
          </div>
        </div>
      )}

      {/* Warning Alert Anti-Cheat (Kontras Tinggi, Jelas & Tegas untuk Siswa & Pengawas) */}
      {cheatWarning && (
        <div
          role="alert"
          aria-live="assertive"
          className="w-full bg-rose-600 dark:bg-rose-700 border-b-2 border-rose-800 px-3 sm:px-5 lg:px-6 py-2.5 text-white text-xs sm:text-sm z-20 shadow-md"
        >
          <div className="max-w-5xl mx-auto flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-lg bg-white/15 flex items-center justify-center shrink-0">
                <ShieldAlert className="w-5 h-5 text-white shrink-0" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-extrabold uppercase tracking-wide text-[11px] bg-white text-rose-700 px-2 py-0.5 rounded">
                    Peringatan Pelanggaran ({violationCount}/5)
                  </span>
                  <span className="text-[11px] text-rose-100 font-medium">
                    Maksimal 5 kali pelanggaran sebelum ujian terkunci otomatis
                  </span>
                </div>
                <p className="leading-snug font-semibold mt-0.5">{cheatWarning}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setCheatWarning(null)}
              className="min-h-[38px] text-xs bg-white hover:bg-rose-50 px-3 py-1.5 rounded-lg text-rose-700 font-bold transition shrink-0 cursor-pointer touch-manipulation"
            >
              Saya Mengerti
            </button>
          </div>
        </div>
      )}

      {/* Main Content Area: Sejajar Presisi max-w-5xl, Mendukung Touchscreen, Scroll 1 Jari & Cubit Layar 2 Jari */}
      <main
        ref={questionStageRef}
        id="cbt-question-zoom-stage"
        className="flex-1 max-w-5xl w-full mx-auto px-3 sm:px-5 lg:px-6 pt-3 sm:pt-5 pb-8 flex flex-col justify-between"
      >
        {/* Pembungkus Konten Utama agar flex justify-between tetap menjaga panel TTS + kartu soal rapat di atas dan toolbar di bawah */}
        <div className="w-full space-y-3">
        {/* Panel Kontrol Mode Text-to-Speech (TTS) Bahasa Indonesia (Opt-In, Tanpa Konflik dengan Narrator/NVDA) */}
        {ttsModeEnabled && ttsSupported && (
          <section
            aria-label="Kontrol Pembaca Suara Bahasa Indonesia"
            className="w-full max-w-full bg-blue-50/90 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/80 rounded-xl p-2.5 sm:p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              {isTtsSpeaking ? (
                <button
                  type="button"
                  onClick={stopTts}
                  className="min-h-[44px] px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold flex items-center gap-1.5 transition cursor-pointer active:scale-[0.98] touch-manipulation"
                >
                  <Square className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Hentikan Suara (Alt+S)</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => speakCurrentQuestion('full')}
                  className="min-h-[44px] px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold flex items-center gap-1.5 transition cursor-pointer active:scale-[0.98] touch-manipulation"
                >
                  <Volume2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Bacakan Soal &amp; Opsi (Alt+B)</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => speakCurrentQuestion('question')}
                className="min-h-[44px] px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 border border-blue-200 dark:border-blue-800 text-slate-800 dark:text-slate-100 font-semibold transition cursor-pointer active:scale-[0.98] touch-manipulation"
              >
                Soal Saja
              </button>

              <button
                type="button"
                onClick={() => speakCurrentQuestion('options')}
                className="min-h-[44px] px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 border border-blue-200 dark:border-blue-800 text-slate-800 dark:text-slate-100 font-semibold transition cursor-pointer active:scale-[0.98] touch-manipulation"
              >
                Opsi (Alt+O)
              </button>

              <button
                type="button"
                onClick={speakRemainingTime}
                className="min-h-[44px] px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 border border-blue-200 dark:border-blue-800 text-slate-800 dark:text-slate-100 font-semibold transition cursor-pointer active:scale-[0.98] touch-manipulation"
              >
                Waktu (Alt+W)
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <div
                role="group"
                aria-label="Kecepatan suara pembaca soal"
                className="flex items-center bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800 rounded-lg p-0.5"
              >
                {([0.8, 1.0, 1.25, 1.5] as TtsRateOption[]).map((r) => (
                  <button
                    key={r}
                    type="button"
                    aria-pressed={ttsRate === r}
                    onClick={() => handleChangeTtsRate(r)}
                    className={`min-h-[36px] min-w-[38px] px-2 py-1 rounded-md text-[11px] font-bold transition cursor-pointer touch-manipulation ${
                      ttsRate === r
                        ? 'bg-blue-600 text-white'
                        : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {r}x
                  </button>
                ))}
              </div>

              <button
                type="button"
                aria-pressed={ttsAutoRead}
                onClick={toggleTtsAutoRead}
                className={`min-h-[44px] px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold transition cursor-pointer touch-manipulation ${
                  ttsAutoRead
                    ? 'bg-emerald-600 border-emerald-600 text-white'
                    : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                }`}
              >
                {ttsAutoRead ? 'Auto-Baca: Aktif' : 'Auto-Baca: Mati'}
              </button>

              <button
                type="button"
                onClick={toggleTtsMode}
                aria-label="Tutup dan matikan Mode Suara TTS"
                className="min-h-[44px] min-w-[44px] p-2 rounded-lg bg-white dark:bg-slate-900 hover:bg-rose-50 dark:hover:bg-rose-950/40 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 flex items-center justify-center transition cursor-pointer touch-manipulation"
                title="Matikan Mode Suara TTS"
              >
                <VolumeX className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          </section>
        )}

        <div
          className={`w-full rounded-xl ${
            examZoomScale > 1.01
              ? 'overflow-x-auto overscroll-x-contain overscroll-y-auto'
              : 'overflow-visible'
          }`}
        >
          <div
            id="cbt-question-zoom-surface"
            style={examZoomScale > 1.01 ? ({ zoom: examZoomScale } as React.CSSProperties) : undefined}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 sm:p-6 shadow-2xs space-y-4 sm:space-y-5"
          >
            {/* Bar Info Tipe Soal & Kontrol Zoom */}
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-400">
              <div className="flex items-center gap-2 flex-wrap">
                <h2
                  ref={questionHeadingRef}
                  id="cbt-question-heading"
                  tabIndex={-1}
                  className="font-bold uppercase tracking-wide text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 focus:outline-none"
                >
                  Soal #{currentIndex + 1} • {currentSoal.tipeSoal.replace(/_/g, ' ')}
                </h2>
                {currentJawaban.raguRagu && (
                  <span className="font-semibold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/60 px-2.5 py-1 rounded-md border border-amber-300 dark:border-amber-800">
                    Ditandai Ragu-Ragu
                  </span>
                )}
              </div>

              {/* Kontrol Zoom Lembar Soal */}
              <div className="flex items-center gap-0.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg p-0.5">
                <button
                  type="button"
                  aria-label="Perkecil tampilan soal"
                  disabled={examZoomScale <= 1}
                  onClick={() => adjustExamZoom(-0.25)}
                  className="min-w-[30px] min-h-[30px] flex items-center justify-center rounded-md hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-35 text-slate-700 dark:text-slate-200 cursor-pointer touch-manipulation"
                  title="Perkecil Tampilan Soal"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={resetExamZoom}
                  className="min-h-[30px] px-2 font-mono font-bold text-[11px] text-slate-700 dark:text-slate-200 cursor-pointer touch-manipulation"
                  title="Cubit layar 2 jari untuk zoom, ketuk angka ini untuk reset ke 100%"
                >
                  {Math.round(examZoomScale * 100)}%
                </button>
                <button
                  type="button"
                  aria-label="Perbesar tampilan soal"
                  disabled={examZoomScale >= 3}
                  onClick={() => adjustExamZoom(0.25)}
                  className="min-w-[30px] min-h-[30px] flex items-center justify-center rounded-md hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-35 text-slate-700 dark:text-slate-200 cursor-pointer touch-manipulation"
                  title="Perbesar Tampilan Soal"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
                {examZoomScale > 1.01 && (
                  <button
                    type="button"
                    aria-label="Reset zoom ke 100%"
                    onClick={resetExamZoom}
                    className="min-w-[30px] min-h-[30px] flex items-center justify-center rounded-md bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 cursor-pointer touch-manipulation"
                    title="Reset Zoom 100%"
                  >
                    <RotateCcw className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>

            {/* Question Audio Player */}
            {currentSoal.mediaAudio && (
              <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex items-center gap-3">
                <div className="w-8 h-8 rounded-md bg-blue-600 text-white flex items-center justify-center shrink-0" aria-hidden="true">
                  <Volume2 className="w-4 h-4" />
                </div>
                <audio
                  ref={audioRef}
                  controls
                  src={currentSoal.mediaAudio}
                  onPlay={() => stopTts()}
                  aria-label={`Pemutar audio untuk soal nomor ${currentIndex + 1}`}
                  className="w-full h-9"
                />
              </div>
            )}

            {/* Question Media Gambar */}
            {currentSoal.mediaGambar && (
              <div className="bg-slate-50 dark:bg-slate-950 rounded-lg p-2.5 max-w-lg mx-auto border border-slate-200 dark:border-slate-800">
                <img
                  src={currentSoal.mediaGambar}
                  alt="Gambar Soal"
                  className="cbt-zoomable-media w-full h-auto object-contain max-h-64 sm:max-h-80 mx-auto cursor-zoom-in"
                />
                <span className="mt-1.5 flex items-center justify-center gap-1 text-[10px] text-slate-500 dark:text-slate-400 pointer-events-none">
                  <ZoomIn className="w-3 h-3" />
                  <span>Ketuk gambar untuk memperbesar detail</span>
                </span>
              </div>
            )}

            {/* Question Text with MathRenderer */}
            <div className={`text-slate-900 dark:text-slate-100 break-words leading-relaxed overflow-x-auto custom-scrollbar pb-1 ${questionFontClass}`}>
              <MathRenderer content={currentSoal.pertanyaan} />
            </div>

            {/* Opsi Jawaban: Pilihan Ganda & Benar Salah */}
            {(currentSoal.tipeSoal === 'PG' || currentSoal.tipeSoal === 'BENAR_SALAH') && (
              <div
                role="radiogroup"
                aria-label={`Pilihan jawaban soal nomor ${currentIndex + 1}`}
                className="space-y-2 pt-3 border-t border-slate-200 dark:border-slate-800"
              >
                {currentSoal.opsiJawaban.map((opsi) => {
                  const isSelected = currentJawaban.jawabanDipilih === opsi.id;

                  return (
                    <button
                      key={opsi.id}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      onClick={() => handleSelectOpsi(currentSoal.id, opsi.id)}
                      className={`min-h-[48px] w-full text-start p-3 sm:px-4 sm:py-3 rounded-lg border transition-colors flex items-start gap-3 cursor-pointer touch-manipulation active:scale-[0.995] ${
                        isSelected
                          ? 'bg-blue-50/80 dark:bg-blue-950/40 border-blue-600 dark:border-blue-500 text-slate-900 dark:text-white'
                          : 'bg-white dark:bg-slate-950/40 hover:bg-slate-50 dark:hover:bg-slate-800/50 border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200'
                      }`}
                    >
                      <div
                        className={`flex-shrink-0 w-7 h-7 sm:w-8 sm:h-8 rounded-md font-bold flex items-center justify-center text-xs sm:text-sm border transition-colors ${
                          isSelected
                            ? 'bg-blue-600 border-blue-600 text-white'
                            : 'bg-slate-50 dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        {opsi.label}
                      </div>
                      <div className={`flex-1 pt-0.5 break-words min-w-0 space-y-2 ${optionFontClass} ${isSelected ? 'font-semibold' : ''}`}>
                        <MathRenderer content={opsi.konten} />
                        {opsi.gambar && (
                          <img
                            src={opsi.gambar}
                            alt={`Gambar Opsi ${opsi.label}`}
                            className="cbt-zoomable-media max-h-44 w-auto rounded-lg object-contain cursor-zoom-in"
                          />
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Opsi Jawaban: Pilihan Ganda Kompleks */}
            {currentSoal.tipeSoal === 'PG_KOMPLEKS' && (
              <div
                role="group"
                aria-label={`Pilihan ganda kompleks soal nomor ${currentIndex + 1}`}
                className="space-y-2 pt-3 border-t border-slate-200 dark:border-slate-800"
              >
                <div className="bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 border-l-4 border-l-blue-600 text-slate-700 dark:text-slate-300 px-3 py-2 rounded-md text-xs font-medium">
                  Pilihan Ganda Kompleks: Pilih satu atau lebih jawaban yang benar.
                </div>
                {currentSoal.opsiJawaban.map((opsi) => {
                  let chosenIds: string[] = [];
                  try {
                    if (currentJawaban.jawabanDipilih) chosenIds = JSON.parse(currentJawaban.jawabanDipilih);
                  } catch {
                    chosenIds = [];
                  }
                  const isSelected = chosenIds.includes(opsi.id);

                  return (
                    <button
                      key={opsi.id}
                      type="button"
                      role="checkbox"
                      aria-checked={isSelected}
                      onClick={() => handleSelectOpsiKompleks(currentSoal.id, opsi.id)}
                      className={`min-h-[48px] w-full text-start p-3 sm:px-4 sm:py-3 rounded-lg border transition-colors flex items-start gap-3 cursor-pointer touch-manipulation active:scale-[0.995] ${
                        isSelected
                          ? 'bg-blue-50/80 dark:bg-blue-950/40 border-blue-600 dark:border-blue-500 text-slate-900 dark:text-white'
                          : 'bg-white dark:bg-slate-950/40 hover:bg-slate-50 dark:hover:bg-slate-800/50 border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200'
                      }`}
                    >
                      <div
                        className={`flex-shrink-0 w-7 h-7 sm:w-8 sm:h-8 rounded-md font-bold flex items-center justify-center text-xs sm:text-sm border transition-colors ${
                          isSelected
                            ? 'bg-blue-600 border-blue-600 text-white'
                            : 'bg-slate-50 dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        {isSelected ? '✓' : opsi.label}
                      </div>
                      <div className={`flex-1 pt-0.5 break-words min-w-0 space-y-2 ${optionFontClass} ${isSelected ? 'font-semibold' : ''}`}>
                        <MathRenderer content={opsi.konten} />
                        {opsi.gambar && (
                          <img
                            src={opsi.gambar}
                            alt={`Gambar Opsi ${opsi.label}`}
                            className="cbt-zoomable-media max-h-44 w-auto rounded-lg object-contain cursor-zoom-in"
                          />
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Opsi Jawaban: Benar / Salah Kompleks (Majemuk) */}
            {currentSoal.tipeSoal === 'BENAR_SALAH_KOMPLEKS' && (
              <div className="space-y-2.5 pt-3 border-t border-slate-200 dark:border-slate-800">
                <div className="bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 border-l-4 border-l-emerald-600 text-slate-700 dark:text-slate-300 px-3 py-2 rounded-md text-xs font-medium">
                  Benar / Salah Majemuk: Tentukan apakah setiap pernyataan berikut Benar atau Salah.
                </div>
                <div className="space-y-2">
                  {currentSoal.opsiJawaban.map((opsi, idx) => {
                    let chosenMap: Record<string, string> = {};
                    try {
                      if (currentJawaban.jawabanDipilih) {
                        const parsed = JSON.parse(currentJawaban.jawabanDipilih);
                        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                          chosenMap = parsed;
                        }
                      }
                    } catch {
                      chosenMap = {};
                    }
                    const selectedVal = chosenMap[opsi.id];

                    return (
                      <div
                        key={opsi.id}
                        className="p-3 sm:px-4 sm:py-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="flex items-start gap-3 flex-1 min-w-0">
                          <span className="flex-shrink-0 w-7 h-7 rounded-md font-bold flex items-center justify-center text-xs bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300">
                            {opsi.label || idx + 1}
                          </span>
                          <div className={`flex-1 pt-0.5 break-words min-w-0 space-y-2 ${optionFontClass}`}>
                            <MathRenderer content={opsi.konten} />
                            {opsi.gambar && (
                              <img
                                src={opsi.gambar}
                                alt={`Gambar Pernyataan ${opsi.label || idx + 1}`}
                                className="cbt-zoomable-media max-h-44 w-auto rounded-lg object-contain cursor-zoom-in"
                              />
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 flex-shrink-0 self-end sm:self-center" role="group" aria-label={`Pilihan Benar atau Salah untuk pernyataan ${opsi.label || idx + 1}`}>
                          <button
                            type="button"
                            aria-pressed={selectedVal === 'BENAR'}
                            aria-label={`Pernyataan ${opsi.label || idx + 1}: Benar`}
                            onClick={() => handleSelectBenarSalahKompleks(currentSoal.id, opsi.id, 'BENAR')}
                            className={`min-h-[44px] min-w-[76px] px-3.5 py-2 rounded-lg text-xs sm:text-sm font-bold border transition-colors cursor-pointer touch-manipulation active:scale-[0.98] ${
                              selectedVal === 'BENAR'
                                ? 'bg-emerald-600 border-emerald-600 text-white shadow-sm'
                                : 'bg-slate-50 dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/30'
                            }`}
                          >
                            Benar
                          </button>
                          <button
                            type="button"
                            aria-pressed={selectedVal === 'SALAH'}
                            aria-label={`Pernyataan ${opsi.label || idx + 1}: Salah`}
                            onClick={() => handleSelectBenarSalahKompleks(currentSoal.id, opsi.id, 'SALAH')}
                            className={`min-h-[44px] min-w-[76px] px-3.5 py-2 rounded-lg text-xs sm:text-sm font-bold border transition-colors cursor-pointer touch-manipulation active:scale-[0.98] ${
                              selectedVal === 'SALAH'
                                ? 'bg-rose-600 border-rose-600 text-white shadow-sm'
                                : 'bg-slate-50 dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-rose-50 dark:hover:bg-rose-950/30'
                            }`}
                          >
                            Salah
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Opsi Jawaban: Mencocokkan / Menjodohkan */}
            {currentSoal.tipeSoal === 'MENJODOHKAN' && (
              <div
                className="space-y-2.5 pt-3 border-t border-slate-200 dark:border-slate-800"
                onTouchStart={() => {
                  lastMatchingInteractRef.current = Date.now();
                }}
                onPointerDown={() => {
                  lastMatchingInteractRef.current = Date.now();
                }}
              >
                <div className="bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 border-l-4 border-l-blue-600 text-slate-700 dark:text-slate-300 px-3 py-2 rounded-md text-xs font-medium">
                  Pasangkan setiap pernyataan di sebelah kiri dengan pasangan yang sesuai di sebelah kanan.
                </div>

                {(() => {
                  let leftItems: string[] = [];
                  let rightOptions: string[] = [];
                  try {
                    if (currentSoal.matchingData) {
                      const parsed = JSON.parse(currentSoal.matchingData);
                      if (Array.isArray(parsed)) {
                        // Fallback kompatibilitas sesi cache lama
                        leftItems = parsed.map((p: any) => String(p?.left ?? '')).filter(Boolean);
                        rightOptions = Array.from(new Set(parsed.map((p: any) => String(p?.right ?? '').trim()).filter(Boolean))).sort();
                      } else if (parsed && typeof parsed === 'object') {
                        leftItems = Array.isArray(parsed.leftItems) ? parsed.leftItems : [];
                        rightOptions = Array.isArray(parsed.rightOptions) ? parsed.rightOptions : [];
                      }
                    }
                  } catch {
                    leftItems = [];
                    rightOptions = [];
                  }

                  if (leftItems.length === 0) {
                    return (
                      <div className="p-4 text-center text-xs text-slate-400">
                        Data pasangan soal belum diatur.
                      </div>
                    );
                  }

                  let currentMatches: Record<string, string> = {};
                  try {
                    if (currentJawaban.jawabanDipilih) {
                      currentMatches = JSON.parse(currentJawaban.jawabanDipilih);
                    }
                  } catch {
                    currentMatches = {};
                  }

                  return (
                    <div className="space-y-2">
                      {leftItems.map((leftLabel, pIdx) => {
                        const selectedRight = currentMatches[leftLabel] || '';
                        const isMatched = Boolean(selectedRight);

                        return (
                          <div
                            key={pIdx}
                            className={`p-3 rounded-lg border transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 ${
                              isMatched
                                ? 'bg-blue-50/50 dark:bg-blue-950/30 border-blue-500/60'
                                : 'bg-white dark:bg-slate-950/40 border-slate-200 dark:border-slate-800'
                            }`}
                          >
                            <div className="flex items-start gap-2.5 flex-1 min-w-0">
                              <span className="w-6 h-6 rounded bg-slate-800 dark:bg-blue-600 text-white font-bold flex items-center justify-center text-xs shrink-0 mt-0.5">
                                {pIdx + 1}
                              </span>
                              <div className={`font-medium text-slate-900 dark:text-white min-w-0 ${optionFontClass}`}>
                                <MathRenderer content={leftLabel} />
                              </div>
                            </div>

                            <div className="flex-1 sm:max-w-md w-full">
                              <div className="flex flex-wrap gap-2">
                                {rightOptions.map((opt, oIdx) => {
                                  const isSelectedOpt = selectedRight === opt;
                                  return (
                                    <button
                                      key={oIdx}
                                      type="button"
                                      onMouseDown={(e) => e.preventDefault()}
                                      onClick={() => {
                                        handleSelectMatching(
                                          currentSoal.id,
                                          leftLabel,
                                          isSelectedOpt ? '' : opt
                                        );
                                      }}
                                      aria-pressed={isSelectedOpt}
                                      aria-label={`Pernyataan ${pIdx + 1}: pasangkan dengan ${opt.replace(/<[^>]+>/g, '').trim()}`}
                                      className={`min-h-[44px] px-3 py-2 rounded-lg text-left text-sm sm:text-xs font-medium border transition active:scale-[0.98] flex items-center gap-2 focus:outline-none focus:ring-2 focus:ring-blue-500/40 ${
                                        isSelectedOpt
                                          ? 'bg-blue-600 text-white border-blue-600 font-semibold shadow-sm'
                                          : 'bg-slate-50 dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                                      }`}
                                    >
                                      <span className="min-w-0">
                                        <MathRenderer content={opt} />
                                      </span>
                                      {isSelectedOpt && <span className="text-white text-xs shrink-0">✓</span>}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })()}
              </div>
            )}

            {/* Input Jawaban: Isian Singkat */}
            {currentSoal.tipeSoal === 'ISIAN' && (
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
                <label htmlFor="cbt-isian-input" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Jawaban Singkat:
                </label>
                <input
                  id="cbt-isian-input"
                  type="text"
                  value={currentJawaban.jawabanDipilih || ''}
                  onChange={(e) => handleInputTeks(currentSoal.id, e.target.value)}
                  onCopy={(e) => e.preventDefault()}
                  onCut={(e) => e.preventDefault()}
                  onPaste={(e) => e.preventDefault()}
                  onDrop={(e) => e.preventDefault()}
                  onSelect={(e) => {
                    const inp = e.currentTarget;
                    if (inp.selectionStart !== inp.selectionEnd) {
                      inp.setSelectionRange(inp.selectionEnd, inp.selectionEnd);
                    }
                  }}
                  placeholder="Ketik jawaban singkat Anda..."
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  className="min-h-[46px] w-full px-3.5 py-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-white text-base sm:text-sm focus:bg-white dark:focus:bg-slate-900 focus:outline-none focus:border-blue-600 focus:ring-1 focus:ring-blue-600 transition"
                />
              </div>
            )}

            {/* Input Jawaban: Esai / Uraian */}
            {currentSoal.tipeSoal === 'ESAI' && (
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
                <label htmlFor="cbt-esai-input" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Uraian Jawaban:
                </label>
                <textarea
                  id="cbt-esai-input"
                  rows={5}
                  value={currentJawaban.jawabanDipilih || ''}
                  onChange={(e) => handleInputTeks(currentSoal.id, e.target.value)}
                  onCopy={(e) => e.preventDefault()}
                  onCut={(e) => e.preventDefault()}
                  onPaste={(e) => e.preventDefault()}
                  onDrop={(e) => e.preventDefault()}
                  onSelect={(e) => {
                    const ta = e.currentTarget;
                    if (ta.selectionStart !== ta.selectionEnd) {
                      ta.setSelectionRange(ta.selectionEnd, ta.selectionEnd);
                    }
                  }}
                  placeholder="Tuliskan langkah pengerjaan atau uraian jawaban secara jelas..."
                  autoCorrect="off"
                  spellCheck={false}
                  className="w-full p-3.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-white text-base sm:text-sm focus:bg-white dark:focus:bg-slate-900 focus:outline-none focus:border-blue-600 focus:ring-1 focus:ring-blue-600 transition leading-relaxed"
                />
              </div>
            )}
          </div>
        </div>
        </div>
      </main>

      {/* Grid Nomor Soal Modal (Tegas & Simetris) */}
      {showNavGrid && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="cbt-nav-grid-title"
          data-cbt-dismissible-modal="true"
          className="fixed inset-0 bg-slate-950/70 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 overscroll-contain"
          onClick={() => setShowNavGrid(false)}
        >
          <div
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-t-xl sm:rounded-xl max-w-lg w-full p-4 sm:p-5 shadow-xl space-y-4 max-h-[85dvh] flex flex-col pb-[max(1rem,env(safe-area-inset-bottom))] overscroll-contain"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3 shrink-0">
              <h3 id="cbt-nav-grid-title" className="text-sm sm:text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Grid className="w-4 h-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                <span>Daftar Nomor Soal ({totalTerjawab}/{soalList.length})</span>
              </h3>
              <button
                type="button"
                onClick={() => setShowNavGrid(false)}
                className="min-h-[36px] text-xs bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 px-3 py-1.5 rounded-lg text-slate-700 dark:text-slate-200 font-semibold cursor-pointer transition touch-manipulation"
              >
                Tutup
              </button>
            </div>

            <div className="grid grid-cols-5 sm:grid-cols-6 gap-2 overflow-y-auto overscroll-contain p-0.5 custom-scrollbar flex-1">
              {soalList.map((s, idx) => {
                const j = jawabanMap[s.id];
                const isAnswered = isSoalAnswered(s, j?.jawabanDipilih);
                const isRagu = Boolean(j?.raguRagu);
                const isCurrent = idx === currentIndex;

                let btnBg =
                  'bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800';
                if (isRagu) {
                  btnBg = 'bg-amber-500 text-white border-amber-600';
                } else if (isAnswered) {
                  btnBg = 'bg-emerald-600 text-white border-emerald-600';
                }

                return (
                  <button
                    key={s.id}
                    type="button"
                    aria-current={isCurrent ? 'step' : undefined}
                    aria-label={`Soal nomor ${idx + 1}, ${isCurrent ? 'sedang dibuka, ' : ''}${isRagu ? 'ditandai ragu-ragu' : isAnswered ? 'sudah dijawab' : 'belum dijawab'}`}
                    onClick={() => {
                      navigateToQuestion(idx);
                      setShowNavGrid(false);
                    }}
                    className={`min-h-[44px] rounded-lg flex flex-col items-center justify-center border text-xs transition cursor-pointer font-bold active:scale-95 touch-manipulation ${btnBg} ${
                      isCurrent ? 'ring-2 ring-blue-600 ring-offset-1 ring-offset-white dark:ring-offset-slate-900' : ''
                    }`}
                  >
                    <span>{idx + 1}</span>
                    {isRagu && <span className="text-[9px] font-normal leading-none">Ragu</span>}
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-3 gap-2 pt-3 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-400 shrink-0">
              <div className="flex items-center gap-1.5">
                <div className="w-3 h-3 rounded-xs bg-emerald-600 shrink-0" />
                <span className="font-medium truncate">Dijawab ({totalTerjawab})</span>
              </div>
              <div className="flex items-center gap-1.5">
                <div className="w-3 h-3 rounded-xs bg-amber-500 shrink-0" />
                <span className="font-medium truncate">Ragu ({totalRagu})</span>
              </div>
              <div className="flex items-center gap-1.5">
                <div className="w-3 h-3 rounded-xs bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 shrink-0" />
                <span className="font-medium truncate">Kosong ({soalList.length - totalTerjawab})</span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                setShowNavGrid(false);
                setShowSubmitModal(true);
              }}
              className="min-h-[44px] w-full py-2.5 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs flex items-center justify-center gap-2 cursor-pointer active:scale-[0.99] touch-manipulation shrink-0"
            >
              <Send className="w-3.5 h-3.5" />
              <span>Kumpulkan / Selesaikan Ujian</span>
            </button>
          </div>
        </div>
      )}

      {/* Confirmation Submit Modal (Tegas, Bersih, Tanpa Bentuk Melonjong Berlebihan) */}
      {showSubmitModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="cbt-submit-modal-title"
          data-cbt-dismissible-modal="true"
          className="fixed inset-0 bg-slate-950/75 z-50 flex items-center justify-center p-4 overflow-y-auto overscroll-contain"
        >
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl max-w-md w-full p-5 sm:p-6 shadow-xl space-y-4 text-left my-auto">
            <div className="flex items-start gap-3 border-b border-slate-200 dark:border-slate-800 pb-3.5">
              <div className="w-10 h-10 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0" aria-hidden="true">
                <CheckCircle2 className="w-5 h-5" />
              </div>
              <div>
                <h3 id="cbt-submit-modal-title" className="text-base sm:text-lg font-bold text-slate-900 dark:text-white">
                  Konfirmasi Pengumpulan Ujian
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Periksa ringkasan pengerjaan Anda sebelum menyelesaikan ujian.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5 p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs">
              <div>
                <span className="text-slate-500 dark:text-slate-400 block text-[11px]">Sudah Dijawab</span>
                <span className="text-sm font-bold font-mono text-slate-900 dark:text-white">
                  {totalTerjawab} / {soalList.length} Soal
                </span>
              </div>
              <div>
                <span className="text-slate-500 dark:text-slate-400 block text-[11px]">Ditandai Ragu-Ragu</span>
                <span className="text-sm font-bold font-mono text-amber-600 dark:text-amber-400">
                  {totalRagu} Soal
                </span>
              </div>
            </div>

            <div
              className={`p-3 rounded-lg border text-xs ${
                !isAllRequiredAnswered
                  ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300'
                  : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
              }`}
            >
              <div className="flex items-center gap-1.5 font-bold">
                {!isAllRequiredAnswered ? (
                  <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                )}
                <span>
                  {!isAllRequiredAnswered
                    ? `Masih Ada ${belumDijawabCount} Soal Belum Diisi`
                    : 'Seluruh Soal Telah Terisi'}
                </span>
              </div>
              <p className="mt-1 text-[11px] leading-relaxed">
                {!isAllRequiredAnswered
                  ? `Seluruh butir soal wajib diisi sebelum ujian dapat dikumpulkan. Tekan "Cek Soal Kosong" untuk melengkapinya.`
                  : 'Seluruh soal telah dijawab. Mode layar penuh akan otomatis keluar setelah jawaban dikumpulkan.'}
              </p>
            </div>

            {totalRagu > 0 && (
              <div className="text-xs text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 p-2.5 rounded-lg border border-amber-200 dark:border-amber-800 font-medium">
                Terdapat <b>{totalRagu}</b> soal yang masih berstatus Ragu-ragu.
              </div>
            )}

            <button
              type="button"
              onClick={handleDownloadEmergencyBackup}
              className="min-h-[40px] w-full py-2 px-3 rounded-lg bg-slate-50 dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-600 dark:text-slate-300 flex items-center justify-center gap-1.5 transition cursor-pointer touch-manipulation"
            >
              <HardDriveDownload className="w-3.5 h-3.5 text-slate-500" />
              <span>Unduh Cadangan Jawaban (.json)</span>
            </button>

            <div className="flex gap-2.5 pt-1">
              {!isAllRequiredAnswered ? (
                <button
                  type="button"
                  onClick={() => {
                    const firstEmptyIdx = soalList.findIndex(
                      (s) => !isSoalAnswered(s, jawabanMap[s.id]?.jawabanDipilih)
                    );
                    setShowSubmitModal(false);
                    if (firstEmptyIdx >= 0) navigateToQuestion(firstEmptyIdx);
                  }}
                  className="min-h-[44px] flex-1 py-2.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-xs font-semibold text-white transition cursor-pointer touch-manipulation"
                >
                  Cek Soal Kosong
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowSubmitModal(false)}
                  className="min-h-[44px] flex-1 py-2.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 transition cursor-pointer touch-manipulation"
                >
                  Kembali Periksa
                </button>
              )}
              <button
                type="button"
                disabled={submitting || !isAllRequiredAnswered}
                onClick={() => handleSelesaiUjian(false)}
                className="min-h-[44px] flex-1 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed text-xs font-semibold text-white transition cursor-pointer flex items-center justify-center gap-1.5 touch-manipulation"
              >
                {submitting ? 'Mengumpulkan...' : 'Kumpulkan & Keluar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Institusional Penyelesaian Ujian / Penangguhan Sesi (Tidak Memblokir Suara TTS seperti window.alert!) */}
      {systemNoticeModal && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="cbt-system-notice-title"
          className="fixed inset-0 bg-slate-950/80 z-[110] flex items-center justify-center p-4 overflow-y-auto overscroll-contain"
        >
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl max-w-md w-full p-5 sm:p-6 shadow-2xl space-y-4 text-left my-auto">
            <div className="flex items-start gap-3 border-b border-slate-200 dark:border-slate-800 pb-3.5">
              <div
                aria-hidden="true"
                className={`w-10 h-10 rounded-lg border flex items-center justify-center shrink-0 ${
                  systemNoticeModal.variant === 'completed'
                    ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-200 dark:border-emerald-800 text-emerald-600 dark:text-emerald-400'
                    : systemNoticeModal.variant === 'locked'
                    ? 'bg-rose-50 dark:bg-rose-950/60 border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400'
                    : 'bg-amber-50 dark:bg-amber-950/60 border-amber-200 dark:border-amber-800 text-amber-600 dark:text-amber-400'
                }`}
              >
                {systemNoticeModal.variant === 'completed' ? (
                  <CheckCircle2 className="w-5 h-5" />
                ) : systemNoticeModal.variant === 'locked' ? (
                  <ShieldAlert className="w-5 h-5" />
                ) : (
                  <AlertTriangle className="w-5 h-5" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
                  Pemberitahuan Resmi Sistem CBT
                </span>
                <h3 id="cbt-system-notice-title" className="text-base sm:text-lg font-bold text-slate-900 dark:text-white mt-0.5">
                  {systemNoticeModal.title}
                </h3>
              </div>
            </div>

            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {systemNoticeModal.subtitle}
            </p>

            {systemNoticeModal.scoreText && (
              <div className="p-3.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 flex items-center justify-between">
                <span className="text-xs font-semibold text-emerald-800 dark:text-emerald-300">
                  Nilai Akhir Perolehan
                </span>
                <span className="text-base font-bold font-mono text-emerald-700 dark:text-emerald-300">
                  {systemNoticeModal.scoreText}
                </span>
              </div>
            )}

            {systemNoticeModal.variant === 'error' && (
              <button
                type="button"
                onClick={handleDownloadEmergencyBackup}
                className="min-h-[42px] w-full py-2 px-3 rounded-lg bg-slate-50 dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5 transition cursor-pointer touch-manipulation"
              >
                <HardDriveDownload className="w-4 h-4 text-slate-500" />
                <span>Unduh Cadangan Jawaban (.json)</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                const dest = systemNoticeModal.redirectTo;
                setSystemNoticeModal(null);
                if (dest) {
                  router.push(dest);
                }
              }}
              className={`min-h-[44px] w-full py-2.5 px-4 rounded-lg text-white font-semibold text-xs sm:text-sm transition cursor-pointer flex items-center justify-center gap-2 active:scale-[0.99] touch-manipulation ${
                systemNoticeModal.variant === 'completed'
                  ? 'bg-emerald-600 hover:bg-emerald-700'
                  : systemNoticeModal.variant === 'locked'
                  ? 'bg-rose-600 hover:bg-rose-700'
                  : 'bg-blue-600 hover:bg-blue-700'
              }`}
            >
              <span>{systemNoticeModal.redirectTo ? 'Kembali ke Halaman Daftar Ujian' : 'Mengerti & Tutup'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
