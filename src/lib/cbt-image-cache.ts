/**
 * CBT MUHIPO - Lightweight Offline Image Cache Engine
 * Dirancang khusus untuk perangkat siswa di bawah entry-level (RAM 2GB, CPU rendah, penyimpanan terbatas):
 * - Menggunakan native browser Cache API (disk-backed, nol beban JS heap dibanding base64 di localStorage)
 * - Kompresi ringan otomatis (max 960px, quality 0.72) HANYA jika ukuran gambar > 180 KB
 * - Prefetch latar belakang dengan konkurensi maksimal 2 & jeda antar batch agar UI tidak pernah lag
 * - Batas anggaran memori & penyimpanan (maks 18 MB / 60 gambar per sesi) + auto-cleanup Object URL
 */

const CACHE_NAME = 'cbt-muhipo-exam-images-v1';
const LIGHTWEIGHT_THRESHOLD_BYTES = 180 * 1024; // 180 KB: di bawah ini simpan langsung tanpa decode canvas
const MAX_SINGLE_IMAGE_BYTES = 3 * 1024 * 1024; // 3 MB batas aman per gambar
const MAX_TOTAL_CACHE_BYTES = 18 * 1024 * 1024; // 18 MB batas aman total per sesi ujian
const MAX_CACHED_IMAGES = 60;
const MAX_COMPRESSED_WIDTH = 960;
const PREFETCH_CONCURRENCY = 2;

function isCacheApiAvailable(): boolean {
  return typeof window !== 'undefined' && 'caches' in window && typeof window.caches?.open === 'function';
}

function isCacheableImageUrl(url: string): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('blob:')) return false;
  return trimmed.startsWith('/uploads/') || trimmed.startsWith('http://') || trimmed.startsWith('https://');
}

function normalizeUrl(url: string): string {
  if (typeof window === 'undefined') return url.trim();
  try {
    return new URL(url.trim(), window.location.origin).href;
  } catch {
    return url.trim();
  }
}

/**
 * Ekstrak semua URL gambar unik dari daftar soal (mediaGambar, opsi.gambar, dan <img src="..."> dalam HTML)
 */
export function extractExamImageUrls(
  soalList: Array<{
    mediaGambar?: string | null;
    pertanyaan?: string | null;
    opsiJawaban?: Array<{ konten?: string | null; gambar?: string | null }>;
  }>
): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];

  const add = (raw?: string | null) => {
    if (!raw || !isCacheableImageUrl(raw)) return;
    const norm = normalizeUrl(raw);
    if (!seen.has(norm)) {
      seen.add(norm);
      ordered.push(raw.trim());
    }
  };

  const imgSrcRegex = /<img[^>]+src=["']([^"']+)["']/gi;
  const mdImgRegex = /!\[[^\]]*\]\(([^)]+)\)/gi;

  const scanHtml = (html?: string | null) => {
    if (!html) return;
    let m: RegExpExecArray | null;
    imgSrcRegex.lastIndex = 0;
    while ((m = imgSrcRegex.exec(html)) !== null) {
      add(m[1]);
    }
    mdImgRegex.lastIndex = 0;
    while ((m = mdImgRegex.exec(html)) !== null) {
      add(m[1]);
    }
  };

  for (const soal of soalList || []) {
    add(soal.mediaGambar);
    scanHtml(soal.pertanyaan);
    for (const opsi of soal.opsiJawaban || []) {
      add(opsi.gambar);
      scanHtml(opsi.konten);
    }
  }

  return ordered.slice(0, MAX_CACHED_IMAGES);
}

/**
 * Kompresi gambar raster besar menjadi versi ringan (maks 960px, quality 0.72) agar hemat RAM & storage.
 * Jika gagal atau bukan raster (SVG/GIF), kembalikan blob asli dengan aman.
 */
async function compressBlobForLowEndDevice(blob: Blob): Promise<Blob> {
  if (
    typeof window === 'undefined' ||
    typeof document === 'undefined' ||
    blob.size <= LIGHTWEIGHT_THRESHOLD_BYTES ||
    !blob.type.startsWith('image/') ||
    blob.type === 'image/svg+xml' ||
    blob.type === 'image/gif'
  ) {
    return blob;
  }

  let objectUrl: string | null = null;
  try {
    objectUrl = URL.createObjectURL(blob);
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.decoding = 'async';
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image decode failed'));
      el.src = objectUrl!;
    });

    const srcW = img.naturalWidth || img.width;
    const srcH = img.naturalHeight || img.height;
    if (!srcW || !srcH) return blob;

    const scale = srcW > MAX_COMPRESSED_WIDTH ? MAX_COMPRESSED_WIDTH / srcW : 1;
    const targetW = Math.max(1, Math.round(srcW * scale));
    const targetH = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return blob;

    ctx.drawImage(img, 0, 0, targetW, targetH);

    const outMime = blob.type === 'image/png' ? 'image/webp' : 'image/jpeg';
    const compressed = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((b) => resolve(b), outMime, 0.72);
    });

    // Bebaskan memori canvas segera
    canvas.width = 0;
    canvas.height = 0;

    if (compressed && compressed.size > 0 && compressed.size < blob.size) {
      return compressed;
    }
    return blob;
  } catch {
    return blob;
  } finally {
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
    }
  }
}

/**
 * Simpan satu gambar ke Cache API dalam ukuran ringan
 */
async function cacheSingleImage(url: string, signal?: AbortSignal): Promise<number> {
  if (!isCacheApiAvailable() || !isCacheableImageUrl(url)) return 0;
  const fullUrl = normalizeUrl(url);

  try {
    const cache = await window.caches.open(CACHE_NAME);
    const existing = await cache.match(fullUrl);
    if (existing) {
      const len = Number(existing.headers.get('content-length') || '0');
      return Number.isFinite(len) ? len : 0;
    }

    const res = await fetch(fullUrl, {
      credentials: 'same-origin',
      signal,
    });
    if (!res.ok) return 0;

    const rawBlob = await res.blob();
    if (rawBlob.size === 0 || rawBlob.size > MAX_SINGLE_IMAGE_BYTES) return 0;

    const lightBlob = await compressBlobForLowEndDevice(rawBlob);
    const cachedResponse = new Response(lightBlob, {
      status: 200,
      headers: {
        'Content-Type': lightBlob.type || rawBlob.type || 'image/jpeg',
        'Content-Length': String(lightBlob.size),
        'X-CBT-Offline-Cached': '1',
      },
    });

    await cache.put(fullUrl, cachedResponse);
    return lightBlob.size;
  } catch {
    return 0;
  }
}

/**
 * Prefetch seluruh gambar soal ujian di latar belakang dengan ramah perangkat low-end
 */
export async function prefetchExamImagesLightweight(
  urls: string[],
  signal?: AbortSignal
): Promise<{ cachedCount: number; totalBytes: number }> {
  if (!isCacheApiAvailable() || !urls.length) {
    return { cachedCount: 0, totalBytes: 0 };
  }

  let totalBytes = 0;
  let cachedCount = 0;
  let cursor = 0;

  const worker = async () => {
    while (cursor < urls.length) {
      if (signal?.aborted || totalBytes >= MAX_TOTAL_CACHE_BYTES) break;
      const idx = cursor++;
      const url = urls[idx];
      const bytes = await cacheSingleImage(url, signal);
      if (bytes > 0) {
        totalBytes += bytes;
        cachedCount++;
      }
      // Yield singkat agar main thread perangkat low-end tetap responsif
      await new Promise((r) => setTimeout(r, 80));
    }
  };

  const workers = Array.from({ length: Math.min(PREFETCH_CONCURRENCY, urls.length) }, () => worker());
  await Promise.all(workers);

  return { cachedCount, totalBytes };
}

/**
 * Ambil Object URL (blob:...) dari cache lokal untuk URL gambar tertentu
 */
export async function getCachedImageObjectUrl(url: string): Promise<string | null> {
  if (!isCacheApiAvailable() || !isCacheableImageUrl(url)) return null;
  try {
    const cache = await window.caches.open(CACHE_NAME);
    const match = await cache.match(normalizeUrl(url));
    if (!match) return null;
    const blob = await match.blob();
    if (!blob || blob.size === 0) return null;
    return URL.createObjectURL(blob);
  } catch {
    return null;
  }
}

/**
 * Hydrate seluruh elemen <img> di dalam kontainer (misal MathRenderer) agar:
 * - Saat offline atau gambar gagal dimuat dari jaringan, otomatis diganti dari cache lokal
 * - Mengembalikan fungsi cleanup untuk mencabut Object URL (anti memory leak di perangkat 2GB RAM)
 */
export function attachOfflineImageFallback(container: HTMLElement | null): () => void {
  if (!container || !isCacheApiAvailable()) return () => {};

  const createdObjectUrls: string[] = [];
  const imgs = Array.from(container.querySelectorAll('img'));
  const isCurrentlyOffline = typeof navigator !== 'undefined' && navigator.onLine === false;

  const trySwapFromCache = async (img: HTMLImageElement) => {
    if (img.dataset.cbtCacheApplied === '1' || img.dataset.cbtCachePending === '1') return;
    const originalSrc = img.dataset.cbtOriginalSrc || img.getAttribute('src') || '';
    if (!isCacheableImageUrl(originalSrc)) return;
    img.dataset.cbtCachePending = '1';
    img.dataset.cbtOriginalSrc = originalSrc;
    try {
      const objUrl = await getCachedImageObjectUrl(originalSrc);
      if (objUrl) {
        createdObjectUrls.push(objUrl);
        img.dataset.cbtCacheApplied = '1';
        img.src = objUrl;
      }
    } finally {
      delete img.dataset.cbtCachePending;
    }
  };

  const listeners: Array<{ img: HTMLImageElement; fn: () => void }> = [];

  for (const img of imgs) {
    if (isCurrentlyOffline) {
      void trySwapFromCache(img);
    }
    const onError = () => {
      void trySwapFromCache(img);
    };
    img.addEventListener('error', onError, { once: true });
    listeners.push({ img, fn: onError });

    // Jika gambar sudah terlanjur gagal sebelum listener terpasang
    if (img.complete && img.naturalWidth === 0) {
      void trySwapFromCache(img);
    }
  }

  return () => {
    for (const { img, fn } of listeners) {
      img.removeEventListener('error', fn);
    }
    for (const objUrl of createdObjectUrls) {
      URL.revokeObjectURL(objUrl);
    }
  };
}

