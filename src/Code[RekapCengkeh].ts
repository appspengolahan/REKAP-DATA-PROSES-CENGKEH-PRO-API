/**
 * Core Aggregation & Synchronization Engine
 * File: Code[RekapCengkeh].ts
 * Mirrored from Code[RekapCengkeh].gs & Extended for Local-First React
 */

import { 
  RawRowCengkeh, 
  SummaryKpiCengkeh, 
  RekapItemCengkeh, 
  TrendJenisData, 
  FilterOptionsCengkeh,
  GasConfig 
} from './types[RekapCengkeh]';
import { INITIAL_SNAPSHOT_DATA } from './snapshotData[RekapCengkeh]';

export const BUILD_VERSION = 'v2.0-Baseline-2026-11-09';
export const PROJECT_NAME = 'Monitoring Board — Rekap Data Proses Cengkeh';
export const DEFAULT_SPREADSHEET_ID = '1bYUgDYlb3PcVSWLlkqeh-Rh23tpXDL1bV-8F6Sur-9M';
export const DEFAULT_SHEET_NAME = 'DATA PROSES CKH';
export const DEFAULT_EXEC_URL = 'https://script.google.com/macros/s/AKfycbyc974EOWnzrg_InMUuk5BROcv5lcPejKGfk435lt0aCm5WvSRr1o36kfYyM_D9bA7jFA/exec';
export const MONTH_ORDER = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
];

const LOCAL_STORAGE_CACHE_KEY = '_REKAP_CKH_DATA_CACHE_V2';
const LOCAL_STORAGE_CONFIG_KEY = '_REKAP_CKH_CONFIG_V1';
const STATIC_HOSTING_FLAG_KEY = '_REKAP_CKH_STATIC_HOST_V1';
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;

// Singleton formatter & bounded memoization cache (anti-freeze pada loop tabel/rekonsiliasi besar)
const NUMBER_FMT_INT = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 });
const NUMBER_FMT_KG = new Intl.NumberFormat('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const NUMBER_FMT_PCT = new Intl.NumberFormat('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const cleanDateCache = new Map<string, string>();
const formatTanggalIndoCache = new Map<string, string>();

// In-memory cache untuk mencegah JSON.parse & filter berulang pada main thread
let cachedGasConfigMem: GasConfig | null = null;
let cachedDatasetMem: RawRowCengkeh[] | null = null;
let cachedDatasetRawLen = -1;

function setBoundedCache(cache: Map<string, string>, key: string, value: string, maxEntries = 2000): void {
  if (cache.size >= maxEntries) {
    cache.clear();
  }
  cache.set(key, value);
}

let cachedStaticHostingMode: boolean | null = null;

/** Cek apakah aplikasi berjalan dalam mode static hosting (request /api/* pernah mengembalikan text/html) */
export function getIsStaticHostingMode(): boolean {
  if (cachedStaticHostingMode !== null) return cachedStaticHostingMode;
  try {
    cachedStaticHostingMode = sessionStorage.getItem(STATIC_HOSTING_FLAG_KEY) === '1';
  } catch {
    cachedStaticHostingMode = false;
  }
  return cachedStaticHostingMode;
}

/** Tandai bahwa host saat ini adalah static hosting (Cloudflare Workers Static Assets) */
export function markStaticHostingMode(): void {
  cachedStaticHostingMode = true;
  try {
    sessionStorage.setItem(STATIC_HOSTING_FLAG_KEY, '1');
  } catch {
    // ignore storage errors
  }
}

/** Deteksi apakah respon HTTP berupa dokumen HTML (SPA fallback atau halaman error) */
export function isHtmlResponse(res: Response, bodyText: string): boolean {
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  const trimmed = bodyText.trimStart();
  return ct.includes('text/html') || trimmed.startsWith('<');
}

/** Deteksi apakah URL mengarah ke rute internal /api/* atau path relatif */
export function isInternalApiUrl(url: string): boolean {
  const trimmed = String(url || '').trim();
  if (!trimmed) return true;
  if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
    return true;
  }
  if (typeof window !== 'undefined' && window.location?.origin) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.origin === window.location.origin && parsed.pathname.startsWith('/api/')) {
        return true;
      }
    } catch {
      // ignore invalid URL
    }
  }
  return false;
}

/** Resolusi URL GAS yang aman pada Static Hosting (melewati proxy /api/* jika static mode sudah terdeteksi) */
export function resolveStaticSafeGasUrl(execUrl: string): { targetUrl: string; usedProxyBypass: boolean } {
  const raw = String(execUrl || '').trim();
  if (!raw || isInternalApiUrl(raw)) {
    return { targetUrl: DEFAULT_EXEC_URL, usedProxyBypass: true };
  }
  if (getIsStaticHostingMode() && /\/api\//i.test(raw)) {
    return { targetUrl: DEFAULT_EXEC_URL, usedProxyBypass: true };
  }
  return { targetUrl: raw, usedProxyBypass: false };
}

/** Format waktu WIB (UTC+7) berbasis aritmatika permanen tanpa membuat Intl.DateTimeFormat berulang */
export function formatWibTime(date: Date = new Date()): string {
  const wib = new Date(date.getTime() + WIB_OFFSET_MS);
  const hh = String(wib.getUTCHours()).padStart(2, '0');
  const mm = String(wib.getUTCMinutes()).padStart(2, '0');
  const ss = String(wib.getUTCSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss} WIB`;
}

/** Format tanggal + jam WIB (UTC+7) berbasis aritmatika permanen */
export function formatWibDateTime(date: Date = new Date()): string {
  const wib = new Date(date.getTime() + WIB_OFFSET_MS);
  const dd = String(wib.getUTCDate()).padStart(2, '0');
  const mo = String(wib.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = wib.getUTCFullYear();
  const hh = String(wib.getUTCHours()).padStart(2, '0');
  const mm = String(wib.getUTCMinutes()).padStart(2, '0');
  const ss = String(wib.getUTCSeconds()).padStart(2, '0');
  return `${dd}/${mo}/${yyyy}, ${hh}:${mm}:${ss} WIB`;
}

export function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Format angka bulat dengan pemisah ribuan Indonesia (singleton)
 */
export function formatInt(n: number | null | undefined): string {
  if (n === null || n === undefined || isNaN(n)) return '-';
  return NUMBER_FMT_INT.format(Math.round(Number(n)));
}

/**
 * Format desimal 1 digit tanpa suffix unit (singleton)
 */
export function formatDec1(n: number | null | undefined): string {
  if (n === null || n === undefined || isNaN(n)) return '-';
  return NUMBER_FMT_KG.format(Number(n));
}

/**
 * Format desimal 2 digit tanpa suffix unit (singleton)
 */
export function formatDec2(n: number | null | undefined): string {
  if (n === null || n === undefined || isNaN(n)) return '-';
  return NUMBER_FMT_PCT.format(Number(n));
}

/**
 * Format berat / non-persen: 1 desimal (lokal Indonesia)
 * Contoh: 1.450,2 Kg
 */
export function formatKg(n: number | null | undefined): string {
  if (n === null || n === undefined || isNaN(n)) return '-';
  return NUMBER_FMT_KG.format(Number(n)) + ' Kg';
}

/**
 * Format persentase: 2 desimal (lokal Indonesia)
 * Contoh: 6,48%
 */
export function formatPct(n: number | null | undefined): string {
  if (n === null || n === undefined || isNaN(n)) return '-';
  return NUMBER_FMT_PCT.format(Number(n)) + '%';
}

/**
 * Format tanggal panjang Indonesia (Zona Waktu Indonesia Barat / WIB UTC+7)
 * Contoh: '22 September 2026'
 */
export function formatTanggalIndo(isoDateStr: string): string {
  if (!isoDateStr) return '-';
  if (isoDateStr === 'Belum Tercatat' || isoDateStr.toLowerCase().includes('belum')) return 'Belum Tercatat';
  const cached = formatTanggalIndoCache.get(isoDateStr);
  if (cached !== undefined) return cached;
  try {
    // Normalisasi jika masih mengandung komponen waktu/zona waktu UTC (misal dari Google Apps Script getValues())
    const normalized = cleanDate(isoDateStr);
    const parts = normalized.split('-');
    if (parts.length === 3) {
      const thn = parts[0];
      const blnIdx = parseInt(parts[1], 10) - 1;
      const tgl = parseInt(parts[2], 10);
      if (blnIdx >= 0 && blnIdx < 12) {
        const result = `${tgl} ${MONTH_ORDER[blnIdx]} ${thn}`;
        setBoundedCache(formatTanggalIndoCache, isoDateStr, result);
        return result;
      }
    }
  } catch {
    // fallback
  }
  return isoDateStr;
}

/**
 * Cek status kelas susut
 */
export function getPctClass(v: number): 'pct-high' | 'pct-low' | '' {
  if (v >= 21.0) return 'pct-high'; // Di atas 21.0% = Waspada / Susut Tinggi
  if (v <= 19.5) return 'pct-low';  // Di bawah 19.5% = Optimal / Hemat
  return '';
}

/** Ambil konfigurasi GAS dari LocalStorage dengan in-memory cache */
export function getGasConfig(): GasConfig {
  if (cachedGasConfigMem) return cachedGasConfigMem;
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_CONFIG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      // Auto-heal jika sheetName masih menunjuk ke 'FILTER DATA' yang kosong
      if (!parsed.sheetName || parsed.sheetName === 'FILTER DATA') {
        parsed.sheetName = DEFAULT_SHEET_NAME;
      }
      cachedGasConfigMem = parsed;
      return parsed;
    }
  } catch (e) {
    console.error('Error reading GAS config:', e);
  }
  const fallback: GasConfig = {
    execUrl: DEFAULT_EXEC_URL,
    spreadsheetId: DEFAULT_SPREADSHEET_ID,
    sheetName: DEFAULT_SHEET_NAME,
    lastSyncedAt: null,
    autoSync: true
  };
  cachedGasConfigMem = fallback;
  return fallback;
}

/** Simpan konfigurasi GAS ke LocalStorage dan segarkan in-memory cache */
export function saveGasConfig(cfg: GasConfig): void {
  cachedGasConfigMem = cfg;
  try {
    localStorage.setItem(LOCAL_STORAGE_CONFIG_KEY, JSON.stringify(cfg));
  } catch (e) {
    console.error('Error saving GAS config:', e);
  }
}

const SUMMARY_ROW_LABEL_RE = /^(rekap(\s+data)?|rekapitulasi.*|total.*|jumlah.*|subtotal.*|rata-?rata.*|jenis\s+cengkeh|periode|header)$/i;
const STRICT_ISO_DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/**
 * Validasi ketat baris proses harian riil:
 * Menolak baris ringkasan/header sheet (seperti Baris 5: B="2026", E="REKAP DATA", G="994.822,8 Kg")
 * yang sebelumnya lolos validasi tanggal longgar lalu jatuh ke fallback bulan "Mei".
 */
export function isValidProcessRow(r: any): r is RawRowCengkeh {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return false;
  if (typeof r.tanggal !== 'string' || !STRICT_ISO_DATE_RE.test(r.tanggal.trim())) return false;
  const jenis = String(r.jenis || '').trim();
  if (!jenis || SUMMARY_ROW_LABEL_RE.test(jenis)) return false;
  const gld = Number(r.gldKering);
  if (!Number.isFinite(gld) || gld <= 0 || gld >= 100000) return false;
  return true;
}

/**
 * Baca dataset lokal dari Cache LocalStorage (Tier 3) dengan fallback Snapshot (Tier 4)
 * Dilengkapi in-memory cache berbasis panjang string + Filter Validasi Integritas
 */
export function loadCachedDataset(): RawRowCengkeh[] {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_CACHE_KEY);
    if (raw) {
      if (cachedDatasetMem && raw.length === cachedDatasetRawLen) {
        return cachedDatasetMem;
      }
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        // Validasi struktur setiap baris data & bersihkan otomatis baris ringkasan/korup dari cache lama
        const validRows = parsed.filter((r) => isValidProcessRow(r));
        if (validRows.length >= 10) {
          if (validRows.length !== parsed.length) {
            // Self-healing cache agar baris anomali (misal REKAP DATA) tidak tersimpan lagi
            try {
              const cleanedSerialized = JSON.stringify(validRows);
              localStorage.setItem(LOCAL_STORAGE_CACHE_KEY, cleanedSerialized);
              cachedDatasetMem = validRows;
              cachedDatasetRawLen = cleanedSerialized.length;
              return validRows;
            } catch {
              // Abaikan error kuota storage, tetap kembalikan validRows yang bersih
            }
          }
          cachedDatasetMem = validRows;
          cachedDatasetRawLen = raw.length;
          return validRows;
        }
      }
    }
  } catch (e) {
    console.warn('Gagal membaca cache lokal, menggunakan snapshot default:', e);
  }
  // Fallback otomatis ke snapshot data riil historis Cengkeh (63 entri lengkap)
  return INITIAL_SNAPSHOT_DATA;
}

/** Simpan dataset ke LocalStorage - Proteksi Mutlak: Jangan pernah simpan data rusak/kosong! */
export function saveCachedDataset(data: RawRowCengkeh[]): void {
  try {
    if (!Array.isArray(data) || data.length === 0) return;
    const validRows = data.filter((r) => isValidProcessRow(r));
    if (validRows.length === 0) return; // Lindungi cache lokal dari penimpaan data 0
    const serialized = JSON.stringify(validRows);
    localStorage.setItem(LOCAL_STORAGE_CACHE_KEY, serialized);
    cachedDatasetMem = validRows;
    cachedDatasetRawLen = serialized.length;
  } catch (e) {
    console.error('Gagal menulis cache lokal:', e);
  }
}

/**
 * Tanggal entri data terbaru di database
 */
export function getEntriTerkini(rows: RawRowCengkeh[]): string {
  if (!rows || rows.length === 0) return '-';
  let maxTanggal = rows[0].tanggal;
  for (const r of rows) {
    if (r.tanggal > maxTanggal) maxTanggal = r.tanggal;
  }
  return formatTanggalIndo(maxTanggal);
}

/**
 * Opsi dropdown filter (Tahun, Bulan, Jenis Cengkeh)
 */
export function computeFilterOptions(rows: RawRowCengkeh[]): FilterOptionsCengkeh {
  const tahunSet = new Set<string>();
  const jenisSet = new Set<string>();

  rows.forEach((r) => {
    if (r.tahun) tahunSet.add(r.tahun);
    if (r.jenis) jenisSet.add(r.jenis);
  });

  const sortedTahun = Array.from(tahunSet).sort((a, b) => b.localeCompare(a));
  const sortedJenis = Array.from(jenisSet).sort();

  return {
    tahun: sortedTahun,
    bulan: MONTH_ORDER,
    jenis: sortedJenis
  };
}

/**
 * Ringkasan Agregasi KPI
 */
export function summarizeRows(filtered: RawRowCengkeh[]): SummaryKpiCengkeh {
  let sumGld = 0;
  let sumRjBasah = 0;
  let sumSelisih = 0;
  let sumRjKering = 0;
  let sumSusut = 0;
  let sumTotalSusut = 0;
  let kaGldSum = 0;
  let kaGldCount = 0;
  let kaDrySum = 0;
  let kaDryCount = 0;
  let debuSum = 0;
  let debuGldBasis = 0;
  let debuSusutBasisKg = 0;
  let debuCount = 0;
  let minTotalPct = Infinity;
  let maxTotalPct = -Infinity;

  filtered.forEach((r) => {
    sumGld += r.gldKering;
    sumRjBasah += r.rjBasah;
    sumSelisih += r.selisihKg;
    sumRjKering += r.rjKering;
    sumSusut += r.susutKg;
    sumTotalSusut += r.totalSusutKg;
    if (r.kaGld !== null && !isNaN(r.kaGld)) {
      kaGldSum += r.kaGld;
      kaGldCount++;
    }
    if (r.kaDry !== null && !isNaN(r.kaDry)) {
      kaDrySum += r.kaDry;
      kaDryCount++;
    }
    if (r.debuKg !== null && r.debuKg !== undefined && !isNaN(r.debuKg)) {
      debuSum += r.debuKg;
      debuGldBasis += r.gldKering;
      debuSusutBasisKg += r.totalSusutKg;
      debuCount++;
    }
    if (r.totalSusutPct < minTotalPct) minTotalPct = r.totalSusutPct;
    if (r.totalSusutPct > maxTotalPct) maxTotalPct = r.totalSusutPct;
  });

  const selisihPct = sumGld ? (sumSelisih / sumGld) * 100 : 0;
  const susutDryerPct = sumRjBasah ? (sumSusut / sumRjBasah) * 100 : 0;
  const totalSusutPct = sumGld ? (sumTotalSusut / sumGld) * 100 : 0;
  const debuKg = debuCount > 0 ? round1(debuSum) : null;
  const debuPct = (debuCount > 0 && debuGldBasis > 0) ? round2((debuSum / debuGldBasis) * 100) : null;
  const riilSusutPct = (debuCount > 0 && debuGldBasis > 0)
    ? round2(((debuSusutBasisKg - debuSum) / debuGldBasis) * 100)
    : null;

  return {
    jumlahData: filtered.length,
    gldKering: round1(sumGld),
    rjBasah: round1(sumRjBasah),
    selisihKg: round1(sumSelisih),
    selisihPct: round2(selisihPct),
    rjKering: round1(sumRjKering),
    susutDryerKg: round1(sumSusut),
    susutDryerPct: round2(susutDryerPct),
    totalSusutKg: round1(sumTotalSusut),
    totalSusutPct: round2(totalSusutPct),
    totalSusutMinPct: round2(minTotalPct === Infinity ? 0 : minTotalPct),
    totalSusutMaxPct: round2(maxTotalPct === -Infinity ? 0 : maxTotalPct),
    kaGldRata: kaGldCount ? round1(kaGldSum / kaGldCount) : null,
    kaDryRata: kaDryCount ? round1(kaDrySum / kaDryCount) : null,
    debuKg,
    debuPct,
    riilSusutPct,
    periodeLabel: ''
  };
}

/**
 * Ringkasan Tahunan & Bulanan
 */
export function computeRingkasan(
  rows: RawRowCengkeh[],
  tahun: string,
  bulan?: string,
  mode: 'tahunan' | 'bulanan' = 'tahunan'
): SummaryKpiCengkeh {
  const filtered = rows.filter((r) => {
    if (tahun && tahun !== 'Semua' && r.tahun !== tahun) return false;
    if (mode === 'bulanan' && bulan && bulan !== 'Semua' && r.bulan !== bulan) return false;
    return true;
  });

  const res = summarizeRows(filtered);
  res.mode = mode;
  const tahunLabel = tahun && tahun !== 'Semua' ? tahun : 'Semua Tahun';
  res.periodeLabel = mode === 'tahunan'
    ? tahunLabel
    : `${bulan && bulan !== 'Semua' ? bulan : 'Semua Bulan'} ${tahunLabel}`;
  return res;
}

/** Perhitungan monthKey untuk filter rentang periode bebas */
export function monthKey(tahun: string, bulan: string): number {
  return Number(tahun) * 12 + MONTH_ORDER.indexOf(bulan);
}

export function filterByPeriode(
  rows: RawRowCengkeh[],
  tahunMulai: string,
  bulanMulai: string,
  tahunAkhir: string,
  bulanAkhir: string
): RawRowCengkeh[] {
  let startKey = monthKey(tahunMulai, bulanMulai);
  let endKey = monthKey(tahunAkhir, bulanAkhir);
  if (endKey < startKey) {
    const tmp = startKey;
    startKey = endKey;
    endKey = tmp;
  }
  return rows.filter((r) => {
    const k = monthKey(r.tahun, r.bulan);
    return k >= startKey && k <= endKey;
  });
}

export function makePeriodeLabel(
  bulanMulai: string,
  tahunMulai: string,
  bulanAkhir: string,
  tahunAkhir: string
): string {
  const labelMulai = `${bulanMulai} ${tahunMulai}`;
  const labelAkhir = `${bulanAkhir} ${tahunAkhir}`;
  return labelMulai === labelAkhir ? labelMulai : `${labelMulai} — ${labelAkhir}`;
}

/**
 * Ringkasan Rentang Periode Kustom (mis. Januari–Maret 2026)
 */
export function computeRingkasanPeriode(
  rows: RawRowCengkeh[],
  tahunMulai: string,
  bulanMulai: string,
  tahunAkhir: string,
  bulanAkhir: string
): SummaryKpiCengkeh {
  const filtered = filterByPeriode(rows, tahunMulai, bulanMulai, tahunAkhir, bulanAkhir);
  const res = summarizeRows(filtered);
  res.mode = 'periode';
  res.periodeLabel = makePeriodeLabel(bulanMulai, tahunMulai, bulanAkhir, tahunAkhir);
  return res;
}

/**
 * Agregasi grup data
 */
interface GroupBucket {
  key: string;
  gldKering: number;
  rjBasah: number;
  selisihKg: number;
  rjKering: number;
  susutKg: number;
  totalSusutKg: number;
  count: number;
  kaGldSum: number;
  kaGldCount: number;
  kaDrySum: number;
  kaDryCount: number;
  debuSum: number;
  debuGldBasis: number;
  debuSusutBasisKg: number;
  debuCount: number;
  minPct: number;
  maxPct: number;
}

function aggregateRows(
  rows: RawRowCengkeh[],
  keyFn: (r: RawRowCengkeh) => string
): Record<string, GroupBucket> {
  const map: Record<string, GroupBucket> = {};

  rows.forEach((r) => {
    const key = keyFn(r);
    if (!map[key]) {
      map[key] = {
        key,
        gldKering: 0,
        rjBasah: 0,
        selisihKg: 0,
        rjKering: 0,
        susutKg: 0,
        totalSusutKg: 0,
        count: 0,
        kaGldSum: 0,
        kaGldCount: 0,
        kaDrySum: 0,
        kaDryCount: 0,
        debuSum: 0,
        debuGldBasis: 0,
        debuSusutBasisKg: 0,
        debuCount: 0,
        minPct: Infinity,
        maxPct: -Infinity
      };
    }
    const g = map[key];
    g.gldKering += r.gldKering;
    g.rjBasah += r.rjBasah;
    g.selisihKg += r.selisihKg;
    g.rjKering += r.rjKering;
    g.susutKg += r.susutKg;
    g.totalSusutKg += r.totalSusutKg;
    g.count += 1;
    if (r.kaGld !== null && !isNaN(r.kaGld)) {
      g.kaGldSum += r.kaGld;
      g.kaGldCount++;
    }
    if (r.kaDry !== null && !isNaN(r.kaDry)) {
      g.kaDrySum += r.kaDry;
      g.kaDryCount++;
    }
    if (r.debuKg !== null && r.debuKg !== undefined && !isNaN(r.debuKg)) {
      g.debuSum += r.debuKg;
      g.debuGldBasis += r.gldKering;
      g.debuSusutBasisKg += r.totalSusutKg;
      g.debuCount++;
    }
    if (r.totalSusutPct < g.minPct) g.minPct = r.totalSusutPct;
    if (r.totalSusutPct > g.maxPct) g.maxPct = r.totalSusutPct;
  });

  return map;
}

function finalizeGroups(
  map: Record<string, GroupBucket>,
  totalGld: number
): RekapItemCengkeh[] {
  return Object.keys(map).map((k) => {
    const g = map[k];
    const selisihPct = g.gldKering ? (g.selisihKg / g.gldKering) * 100 : 0;
    const susutDryerPct = g.rjBasah ? (g.susutKg / g.rjBasah) * 100 : 0;
    const totalSusutPct = g.gldKering ? (g.totalSusutKg / g.gldKering) * 100 : 0;
    const kapasitasPct = totalGld ? (g.gldKering / totalGld) * 100 : 0;
    const debuKg = g.debuCount > 0 ? round1(g.debuSum) : null;
    const debuPct = (g.debuCount > 0 && g.debuGldBasis > 0) ? round2((g.debuSum / g.debuGldBasis) * 100) : null;
    const riilSusutPct = (g.debuCount > 0 && g.debuGldBasis > 0)
      ? round2(((g.debuSusutBasisKg - g.debuSum) / g.debuGldBasis) * 100)
      : null;

    return {
      label: k,
      jumlahData: g.count,
      gldKering: round1(g.gldKering),
      rjBasah: round1(g.rjBasah),
      selisihPct: round2(selisihPct),
      rjKering: round1(g.rjKering),
      susutDryerPct: round2(susutDryerPct),
      totalSusutKg: round1(g.totalSusutKg),
      totalSusutPct: round2(totalSusutPct),
      minPct: round2(g.minPct === Infinity ? 0 : g.minPct),
      maxPct: round2(g.maxPct === -Infinity ? 0 : g.maxPct),
      kaGldRata: g.kaGldCount ? round1(g.kaGldSum / g.kaGldCount) : null,
      kaDryRata: g.kaDryCount ? round1(g.kaDrySum / g.kaDryCount) : null,
      debuKg,
      debuPct,
      riilSusutPct,
      kapasitasPct: round2(kapasitasPct)
    };
  });
}

/**
 * Rekap Kinerja Bulanan
 */
export function computeRekapBulan(
  rows: RawRowCengkeh[],
  tahun: string,
  jenis?: string
): RekapItemCengkeh[] {
  const filtered = rows.filter((r) => {
    if (tahun && tahun !== 'Semua' && r.tahun !== tahun) return false;
    if (jenis && jenis !== 'Semua' && r.jenis !== jenis) return false;
    return true;
  });

  const totalGld = filtered.reduce((s, r) => s + r.gldKering, 0);
  const map = aggregateRows(filtered, (r) => `${r.bulan}||${r.tahun}`);
  const list = finalizeGroups(map, totalGld);

  list.forEach((item) => {
    const parts = item.label.split('||');
    item.bulan = parts[0];
    item.tahun = parts[1];
    item.label = `${parts[0]} ${parts[1]}`;
  });

  list.sort((a, b) => {
    if (a.tahun !== b.tahun) return (a.tahun || '').localeCompare(b.tahun || '');
    return MONTH_ORDER.indexOf(a.bulan || '') - MONTH_ORDER.indexOf(b.bulan || '');
  });

  return list;
}

/**
 * Rekap Kinerja Bulanan dengan Filter Rentang Periode Kustom
 */
export function computeRekapBulanPeriode(
  rows: RawRowCengkeh[],
  tahunMulai?: string,
  bulanMulai?: string,
  tahunAkhir?: string,
  bulanAkhir?: string,
  jenis?: string
): RekapItemCengkeh[] {
  let filtered = rows;
  if (tahunMulai && bulanMulai && tahunAkhir && bulanAkhir) {
    filtered = filterByPeriode(filtered, tahunMulai, bulanMulai, tahunAkhir, bulanAkhir);
  }
  if (jenis && jenis !== 'Semua') {
    filtered = filtered.filter((r) => r.jenis === jenis);
  }

  const totalGld = filtered.reduce((s, r) => s + r.gldKering, 0);
  const map = aggregateRows(filtered, (r) => `${r.bulan}||${r.tahun}`);
  const list = finalizeGroups(map, totalGld);

  list.forEach((item) => {
    const parts = item.label.split('||');
    item.bulan = parts[0];
    item.tahun = parts[1];
    item.label = `${parts[0]} ${parts[1]}`;
  });

  // Urutan kronologis lama ke baru (untuk time-series grafik)
  list.sort((a, b) => {
    const ka = Number(a.tahun || 0) * 12 + MONTH_ORDER.indexOf(a.bulan || '');
    const kb = Number(b.tahun || 0) * 12 + MONTH_ORDER.indexOf(b.bulan || '');
    return ka - kb;
  });

  return list;
}

/**
 * Urutkan list data bulanan: Periode bulan terbaru di paling atas, terlama di paling bawah
 */
export function sortRekapBulanTerbaru(list: RekapItemCengkeh[]): RekapItemCengkeh[] {
  return [...list].sort((a, b) => {
    const getVal = (item: RekapItemCengkeh) => {
      const parts = item.label ? item.label.split(' ') : [];
      const y = Number(item.tahun || parts[1] || 0);
      const bName = item.bulan || parts[0] || '';
      const mIdx = MONTH_ORDER.indexOf(bName);
      return y * 12 + (mIdx >= 0 ? mIdx : 0);
    };
    return getVal(b) - getVal(a); // Descending: Terbaru di atas
  });
}

/**
 * Rekap Per Jenis Cengkeh untuk Rentang Periode Kustom
 */
export function computeRekapJenisPeriode(
  rows: RawRowCengkeh[],
  tahunMulai: string,
  bulanMulai: string,
  tahunAkhir: string,
  bulanAkhir: string
): { periodeLabel: string; list: RekapItemCengkeh[] } {
  const filtered = filterByPeriode(rows, tahunMulai, bulanMulai, tahunAkhir, bulanAkhir);
  const totalGld = filtered.reduce((s, r) => s + r.gldKering, 0);
  const map = aggregateRows(filtered, (r) => r.jenis);
  const list = finalizeGroups(map, totalGld);

  list.sort((a, b) => b.gldKering - a.gldKering);

  return {
    periodeLabel: makePeriodeLabel(bulanMulai, tahunMulai, bulanAkhir, tahunAkhir),
    list
  };
}

/**
 * Rekap Per Jenis Cengkeh untuk Seluruh Periode (Akumulasi Semua Data)
 */
export function computeRekapJenisSemua(
  rows: RawRowCengkeh[]
): { periodeLabel: string; list: RekapItemCengkeh[] } {
  const totalGld = rows.reduce((s, r) => s + r.gldKering, 0);
  const map = aggregateRows(rows, (r) => r.jenis);
  const list = finalizeGroups(map, totalGld);

  list.sort((a, b) => b.gldKering - a.gldKering);

  return {
    periodeLabel: 'Semua Periode (Akumulasi Data Historis)',
    list
  };
}

/**
 * Trend Susut Rata-rata per Bulan untuk 1 Jenis Cengkeh Tertentu
 */
export function computeTrendJenis(
  rows: RawRowCengkeh[],
  tahun: string,
  jenis: string
): TrendJenisData {
  const isAll = !jenis || jenis === 'Semua';
  const filtered = rows.filter((r) => {
    if (!isAll && r.jenis !== jenis) return false;
    if (tahun && tahun !== 'Semua' && r.tahun !== tahun) return false;
    return true;
  });

  const totalGld = filtered.reduce((s, r) => s + r.gldKering, 0);
  const map = aggregateRows(filtered, (r) => `${r.bulan}||${r.tahun}`);
  const list = finalizeGroups(map, totalGld);

  list.forEach((item) => {
    const parts = item.label.split('||');
    item.bulan = parts[0];
    item.tahun = parts[1];
    item.label = `${parts[0].substring(0, 3)} ${parts[1]}`;
  });

  list.sort((a, b) => {
    if (a.tahun !== b.tahun) return (a.tahun || '').localeCompare(b.tahun || '');
    return MONTH_ORDER.indexOf(a.bulan || '') - MONTH_ORDER.indexOf(b.bulan || '');
  });

  return { jenis: isAll ? 'Semua Jenis (Agregat)' : jenis, data: list };
}

/**
 * Trend Susut Rata-rata per Bulan untuk 1 Jenis Cengkeh dalam Rentang Periode Kustom
 */
export function computeTrendJenisPeriode(
  rows: RawRowCengkeh[],
  jenis: string,
  tahunMulai?: string,
  bulanMulai?: string,
  tahunAkhir?: string,
  bulanAkhir?: string
): TrendJenisData {
  const isAll = !jenis || jenis === 'Semua';
  let filtered = isAll ? rows : rows.filter((r) => r.jenis === jenis);
  if (tahunMulai && bulanMulai && tahunAkhir && bulanAkhir) {
    filtered = filterByPeriode(filtered, tahunMulai, bulanMulai, tahunAkhir, bulanAkhir);
  }
  const totalGld = filtered.reduce((s, r) => s + r.gldKering, 0);
  const map = aggregateRows(filtered, (r) => `${r.bulan}||${r.tahun}`);
  const list = finalizeGroups(map, totalGld);

  list.forEach((item) => {
    const parts = item.label.split('||');
    item.bulan = parts[0];
    item.tahun = parts[1];
    item.label = `${parts[0].substring(0, 3)} ${parts[1]}`;
  });

  list.sort((a, b) => {
    if (a.tahun !== b.tahun) return (a.tahun || '').localeCompare(b.tahun || '');
    return MONTH_ORDER.indexOf(a.bulan || '') - MONTH_ORDER.indexOf(b.bulan || '');
  });

  return { jenis: isAll ? 'Semua Jenis (Agregat)' : jenis, data: list };
}

/**
 * Ekspor PDF Terstandarisasi
 * Naming convention: [NamaProject]_[NamaTab].pdf
 */
export function exportToPdf(tabOrField: string): void {
  const cleanTabName = tabOrField.replace(/\s+/g, '');
  const originalTitle = document.title;
  // Format nama file: Nama project diikuti nama tab/field yang sedang di-export
  document.title = `RekapDataProsesCengkeh_${cleanTabName}`;
  
  document.body.classList.add('is-exporting-pdf');
  window.print();
  
  // Kembalikan status dan nama title setelah dialog print terbuka
  setTimeout(() => {
    document.body.classList.remove('is-exporting-pdf');
    document.title = originalTitle;
  }, 1000);
}

/**
 * Sinkronisasi Tier 2: Ambil data langsung dari Google Visualization API (CSV Fallback)
 * Dilengkapi Proteksi Dual-Read Hibrida Anti-Potong Filter Sheet
 */
export async function fetchFromGVizCsv(
  spreadsheetId: string, 
  sheetName: string = DEFAULT_SHEET_NAME,
  cachedFallback?: RawRowCengkeh[]
): Promise<RawRowCengkeh[]> {
  // Selalu targetkan sheet data master proses cengkeh: 'DATA PROSES CKH'
  const primarySheet = (sheetName && sheetName !== 'FILTER DATA') ? sheetName : DEFAULT_SHEET_NAME;
  let rows: RawRowCengkeh[] = [];
  
  try {
    rows = await doFetchGvizSheet(spreadsheetId, primarySheet);
  } catch (e) {
    console.warn(`Gagal membaca sheet ${primarySheet}:`, e);
  }

  // Jika hasilnya 0 atau gagal dan bukan 'DATA PROSES CKH', coba fallback ke 'DATA PROSES CKH'
  if (rows.length === 0 && primarySheet !== 'DATA PROSES CKH') {
    try {
      rows = await doFetchGvizSheet(spreadsheetId, 'DATA PROSES CKH');
    } catch (e2) {
      console.warn('Gagal membaca fallback DATA PROSES CKH:', e2);
    }
  }

  // Proteksi data hilang: jika Gviz gagal menghasilkan baris sah, gunakan cache terverifikasi atau snapshot data riil
  if (rows.length === 0) {
    console.warn('GViz mengembalikan 0 baris valid, memulihkan snapshot data riil...');
    return (cachedFallback && cachedFallback.length > 0) ? cachedFallback : INITIAL_SNAPSHOT_DATA;
  }

  // PROTEKSI DUAL-READ HIBRIDA ANTI-POTONG FILTER SHEET:
  // Jika seseorang mengaktifkan Filter di Google Sheet (misal hanya mencentang satu bulan),
  // Gviz hanya mengembalikan baris yang tampak. Jika baris baru < 60% dari cache lokal yang sudah terverifikasi,
  // lakukan merge cerdas agar data bulan-bulan terdahulu tidak hilang dari dashboard.
  const cached = cachedFallback && cachedFallback.length > 0 ? cachedFallback : loadCachedDataset();
  if (cached.length >= 30 && rows.length > 0 && rows.length < cached.length * 0.6) {
    console.warn(`[Anti-Potong Filter] Gviz mengembalikan ${rows.length} baris (terpotong filter). Melakukan merge dengan ${cached.length} baris cache lokal.`);
    const mergedMap = new Map<string, RawRowCengkeh>();
    cached.forEach((r) => {
      const key = `${r.tanggal}|${r.jenis.toLowerCase()}|${round1(r.gldKering)}`;
      mergedMap.set(key, r);
    });
    rows.forEach((r) => {
      const key = `${r.tanggal}|${r.jenis.toLowerCase()}|${round1(r.gldKering)}`;
      mergedMap.set(key, r);
    });
    rows = Array.from(mergedMap.values()).sort((a, b) => a.tanggal.localeCompare(b.tanggal));
  }

  return rows;
}

async function doFetchGvizSheet(spreadsheetId: string, sheetName: string): Promise<RawRowCengkeh[]> {
  const gvizUrl = `https://docs.google.com/spreadsheets/d/${spreadsheetId}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(sheetName)}&t=${Date.now()}`;
  
  const res = await fetch(gvizUrl);
  if (!res.ok) {
    throw new Error(`GViz CSV fetch status: ${res.status} ${res.statusText}`);
  }

  const csvText = await res.text();
  if (isHtmlResponse(res, csvText)) {
    throw new Error('GViz mengembalikan dokumen HTML (bukan CSV valid)');
  }
  const lines = csvText.split('\n');
  if (lines.length < 6) {
    throw new Error('Format CSV tidak memiliki cukup baris header data');
  }

  const rows: RawRowCengkeh[] = [];

  function parseIndoNum(val: string | undefined): number | null {
    if (!val) return null;
    const clean = val.replace(/["\s%McKg]/gi, '').replace(/\./g, '').replace(/,/g, '.');
    const n = parseFloat(clean);
    return isNaN(n) ? null : n;
  }

  // Scan baris data riil (melewati area ringkasan/header sheet)
  for (let i = 4; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    const cols = parseCsvLine(line);
    const rawTgl = String(cols[1] || '').trim();
    const jenis = String(cols[4] || '').trim();
    if (!rawTgl || /^\d{4}$/.test(rawTgl) || /^(tahun|periode|tanggal|rekap|total)/i.test(rawTgl)) {
      continue;
    }
    if (!jenis || SUMMARY_ROW_LABEL_RE.test(jenis)) {
      continue;
    }

    const gldKering = parseIndoNum(cols[6]);
    const rjBasah = parseIndoNum(cols[7]);
    const rjKering = parseIndoNum(cols[10]);

    if (!gldKering || gldKering <= 0 || gldKering >= 100000 || !rjBasah || !rjKering) {
      continue;
    }

    const tahun = (cols[3] || '2026').trim();
    const cleanTgl = cleanDate(rawTgl, tahun);
    if (!STRICT_ISO_DATE_RE.test(cleanTgl)) {
      continue;
    }
    const dateParts = cleanTgl.split('-');
    const thn = dateParts[0] || tahun;
    const blnIdx = parseInt(dateParts[1], 10) - 1;
    if (blnIdx < 0 || blnIdx >= 12) continue;
    const bulan = MONTH_ORDER[blnIdx];
    const kaGld = parseIndoNum(cols[5]);
    const kaDry = parseIndoNum(cols[11]);

    const selisihKg = round1(rjBasah - gldKering);
    const selisihPct = round2(((rjBasah - gldKering) / gldKering) * 100);
    const susutKg = round1(rjBasah - rjKering);
    const susutPct = round2(((rjBasah - rjKering) / rjBasah) * 100);
    const totalSusutKg = round1(gldKering - rjKering);
    const totalSusutPct = round2(((gldKering - rjKering) / gldKering) * 100);

    const formattedIndo = formatTanggalIndo(cleanTgl);

    const rawColQ = String(cols[16] || '').trim();
    const jalurSilo: 'Silo' | 'Manual' = /silo/i.test(rawColQ) ? 'Silo' : 'Manual';

    const debuKgParsed = parseIndoNum(cols[17]);
    const debuKg = debuKgParsed !== null ? round1(debuKgParsed) : null;
    const debuPctRaw = parseIndoNum(cols[18]);
    const riilSusutPctRaw = parseIndoNum(cols[19]);
    const debuPct = debuKg !== null
      ? (debuPctRaw !== null ? round2(debuPctRaw) : (gldKering > 0 ? round2((debuKg / gldKering) * 100) : null))
      : null;
    const riilSusutPct = debuKg !== null
      ? (riilSusutPctRaw !== null ? round2(riilSusutPctRaw) : (debuPct !== null ? round2(totalSusutPct - debuPct) : null))
      : null;

    rows.push({
      srcRow: i + 1,
      tanggal: cleanTgl,
      rawTanggal: formattedIndo,
      bulan: bulan,
      tahun: String(thn),
      jenis: jenis,
      kaGld: kaGld,
      gldKering: gldKering,
      rjBasah: rjBasah,
      selisihKg: selisihKg,
      selisihPct: selisihPct,
      rjKering: rjKering,
      kaDry: kaDry,
      susutKg: susutKg,
      susutPct: susutPct,
      totalSusutKg: totalSusutKg,
      totalSusutPct: totalSusutPct,
      jalurSilo: jalurSilo,
      debuKg,
      debuPct,
      riilSusutPct,
      verified: true
    });
  }

  return rows;
}

export function cleanDate(d: string, fallbackYear = '2026'): string {
  if (!d) return `${fallbackYear}-05-04`;
  const rawInput = String(d).replace(/['"]/g, '').trim();
  const cacheKey = `${rawInput}|${fallbackYear}`;
  const cached = cleanDateCache.get(cacheKey);
  if (cached !== undefined) return cached;

  let result = rawInput;

  // 1. Kasus ISO Date UTC (misal: "2026-09-21T17:00:00.000Z" dari Google Apps Script Date Object)
  // Konversi presisi via aritmatika WIB permanen (UTC+7) — bebas konstruksi Intl.DateTimeFormat di loop
  if (rawInput.includes('T') || rawInput.endsWith('Z')) {
    const dt = new Date(rawInput);
    if (!isNaN(dt.getTime())) {
      const wib = new Date(dt.getTime() + WIB_OFFSET_MS);
      const y = wib.getUTCFullYear();
      const m = String(wib.getUTCMonth() + 1).padStart(2, '0');
      const day = String(wib.getUTCDate()).padStart(2, '0');
      result = `${y}-${m}-${day}`;
      setBoundedCache(cleanDateCache, cacheKey, result);
      return result;
    }
  }

  // 2. Format Indonesia: "Selasa, 22 September 2026" atau "22 September 2026"
  const matchIndo = rawInput.match(/(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/);
  if (matchIndo) {
    const day = matchIndo[1].padStart(2, '0');
    const mIdx = MONTH_ORDER.findIndex((m) => m.toLowerCase() === matchIndo[2].toLowerCase());
    const month = (mIdx !== -1 ? mIdx + 1 : 5).toString().padStart(2, '0');
    const year = matchIndo[3];
    result = `${year}-${month}-${day}`;
    setBoundedCache(cleanDateCache, cacheKey, result);
    return result;
  }

  // 3. Format Date Slash "22/09/2026" atau "2026/09/22"
  if (rawInput.includes('/')) {
    const parts = rawInput.split('/');
    if (parts.length === 3) {
      if (parts[0].length === 4) {
        result = `${parts[0]}-${parts[1].padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
      } else {
        result = `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
      }
      setBoundedCache(cleanDateCache, cacheKey, result);
      return result;
    }
  }

  // 4. Format ISO Date Murni "2026-09-22"
  const matchIso = rawInput.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (matchIso) {
    result = `${matchIso[1]}-${matchIso[2].padStart(2, '0')}-${matchIso[3].padStart(2, '0')}`;
    setBoundedCache(cleanDateCache, cacheKey, result);
    return result;
  }

  setBoundedCache(cleanDateCache, cacheKey, result);
  return result;
}

export function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      inQuotes = !inQuotes;
    } else if (c === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += c;
    }
  }
  result.push(current.trim());
  return result;
}

/**
 * Konversi 2D Array dari sheet.getDataRange().getValues() menjadi RawRowCengkeh[]
 * Dilengkapi Penyelarasan Zona Waktu Indonesia (Asia/Jakarta) Anti-Geser Tanggal
 */
export function parse2DArrayToRows(values: any[][]): RawRowCengkeh[] {
  const rows: RawRowCengkeh[] = [];
  function parseIndoNum(val: any): number | null {
    if (val === null || val === undefined || val === '') return null;
    if (typeof val === 'number') return isNaN(val) ? null : val;
    const clean = String(val).replace(/["\s%McKg]/gi, '').replace(/\./g, '').replace(/,/g, '.');
    const n = parseFloat(clean);
    return isNaN(n) ? null : n;
  }

  // Deteksi otomatis posisi baris header tabel ("BULAN" / "JENIS CENGKEH") agar area ringkasan Baris 1–9
  // (seperti Baris 5: B="2026", E="REKAP DATA", G="994.822,8 Kg") pasti dilewati.
  let startIdx = 4;
  for (let h = 0; h < Math.min(values.length, 15); h++) {
    const rowCols = values[h];
    if (!Array.isArray(rowCols)) continue;
    const colC = String(rowCols[2] || '').trim().toUpperCase();
    const colD = String(rowCols[3] || '').trim().toUpperCase();
    const colE = String(rowCols[4] || '').trim().toUpperCase();
    if ((colC === 'BULAN' && colD === 'TAHUN') || colE.includes('JENIS CENGKEH')) {
      startIdx = h + 1;
      break;
    }
  }

  for (let i = startIdx; i < values.length; i++) {
    const cols = values[i];
    if (!Array.isArray(cols)) continue;
    const rawTgl = String(cols[1] || '').trim();
    const jenis = String(cols[4] || '').trim();
    if (!rawTgl || /^\d{4}$/.test(rawTgl) || /^(tahun|periode|tanggal|rekap|total)/i.test(rawTgl)) {
      continue;
    }
    if (!jenis || SUMMARY_ROW_LABEL_RE.test(jenis)) {
      continue;
    }

    const gldKering = parseIndoNum(cols[6]);
    const rjBasah = parseIndoNum(cols[7]);
    const rjKering = parseIndoNum(cols[10]);

    if (!gldKering || gldKering <= 0 || gldKering >= 100000 || !rjBasah || !rjKering) {
      continue;
    }

    const tahun = String(cols[3] || '2026').trim();
    const cleanTgl = cleanDate(rawTgl, tahun);
    if (!STRICT_ISO_DATE_RE.test(cleanTgl)) {
      continue;
    }
    const dateParts = cleanTgl.split('-');
    const thn = dateParts[0] || tahun;
    const blnIdx = parseInt(dateParts[1], 10) - 1;
    if (blnIdx < 0 || blnIdx >= 12) continue;
    const bulan = MONTH_ORDER[blnIdx];
    const formattedIndo = formatTanggalIndo(cleanTgl);

    const kaGld = parseIndoNum(cols[5]);
    const kaDry = parseIndoNum(cols[11]);

    const selisihKg = round1(rjBasah - gldKering);
    const selisihPct = round2(((rjBasah - gldKering) / gldKering) * 100);
    const susutKg = round1(rjBasah - rjKering);
    const susutPct = round2(((rjBasah - rjKering) / rjBasah) * 100);
    const totalSusutKg = round1(gldKering - rjKering);
    const totalSusutPct = round2(((gldKering - rjKering) / gldKering) * 100);

    const rawColQ = String(cols[16] || '').trim();
    const jalurSilo: 'Silo' | 'Manual' = /silo/i.test(rawColQ) ? 'Silo' : 'Manual';

    const debuKgParsed = parseIndoNum(cols[17]);
    const debuKg = debuKgParsed !== null ? round1(debuKgParsed) : null;
    const debuPctRaw = parseIndoNum(cols[18]);
    const riilSusutPctRaw = parseIndoNum(cols[19]);
    const debuPct = debuKg !== null
      ? (debuPctRaw !== null ? round2(debuPctRaw) : (gldKering > 0 ? round2((debuKg / gldKering) * 100) : null))
      : null;
    const riilSusutPct = debuKg !== null
      ? (riilSusutPctRaw !== null ? round2(riilSusutPctRaw) : (debuPct !== null ? round2(totalSusutPct - debuPct) : null))
      : null;

    rows.push({
      srcRow: i + 1,
      tanggal: cleanTgl,
      rawTanggal: formattedIndo,
      bulan: bulan,
      tahun: String(thn),
      jenis: jenis,
      kaGld: kaGld,
      gldKering: gldKering,
      rjBasah: rjBasah,
      selisihKg: selisihKg,
      selisihPct: selisihPct,
      rjKering: rjKering,
      kaDry: kaDry,
      susutKg: susutKg,
      susutPct: susutPct,
      totalSusutKg: totalSusutKg,
      totalSusutPct: totalSusutPct,
      jalurSilo: jalurSilo,
      debuKg,
      debuPct,
      riilSusutPct,
      verified: true
    });
  }
  return rows;
}

/**
 * Sinkronisasi Tier 1: Panggil Apps Script REST Web App endpoint (doGet)
 * Mendukung format respon Objek Terstruktur maupun 2D Array mentah (getValues)
 * Dilengkapi proteksi Cloudflare SPA: Jika endpoint /api mengembalikan HTML, otomatis fallback direct fetch ke GAS.
 */
export async function fetchFromGasRest(execUrl: string): Promise<RawRowCengkeh[]> {
  const { targetUrl, usedProxyBypass } = resolveStaticSafeGasUrl(execUrl);
  if (usedProxyBypass) {
    markStaticHostingMode();
  }

  const separator = targetUrl.includes('?') ? '&' : '?';
  const fullUrl = `${targetUrl}${separator}action=getData&t=${Date.now()}`;

  let res = await fetch(fullUrl, { mode: 'cors' });
  let resText = await res.text();

  // Deteksi apakah response mengembalikan dokumen HTML (SPA fallback text/html atau body diawali '<')
  if (isHtmlResponse(res, resText)) {
    markStaticHostingMode();
    if ((usedProxyBypass || isInternalApiUrl(execUrl)) && targetUrl !== DEFAULT_EXEC_URL) {
      console.warn('[Cloudflare Fallback] Endpoint proxy merespons text/html. Melakukan direct fetch ke DEFAULT_EXEC_URL...');
      const directUrl = `${DEFAULT_EXEC_URL}${DEFAULT_EXEC_URL.includes('?') ? '&' : '?'}action=getData&t=${Date.now()}`;
      res = await fetch(directUrl, { mode: 'cors' });
      resText = await res.text();
    }

    if (isHtmlResponse(res, resText)) {
      if (res.status === 404) {
        throw new Error('Endpoint GAS Web App tidak ditemukan (HTTP 404). URL deployment sudah tidak aktif — silakan deploy ulang Kode.gs di Ekstensi > Apps Script dan perbarui URL /exec di Pengaturan GAS.');
      }
      throw new Error('Endpoint GAS mengembalikan halaman HTML. Pastikan deployment Web App disetel hak akses: "Siapa saja (Anyone)".');
    }
  }

  if (!res.ok) {
    if (res.status === 404) {
      throw new Error('Endpoint GAS Web App tidak ditemukan (HTTP 404). Silakan deploy ulang Kode.gs dan perbarui URL /exec.');
    }
    throw new Error(`GAS REST endpoint error: ${res.status} ${res.statusText}`);
  }

  let json: any;
  try {
    json = JSON.parse(resText);
  } catch (e: any) {
    throw new Error(`Gagal mem-parse respon JSON dari endpoint GAS: ${e.message}`);
  }

  let candidateList: any[] = [];
  if (Array.isArray(json)) {
    candidateList = json;
  } else if (json && json.data && Array.isArray(json.data)) {
    candidateList = json.data;
  } else if (json && json.rawRows && Array.isArray(json.rawRows)) {
    candidateList = json.rawRows;
  }

  // Kasus 1: Payload adalah 2D array mentah dari getValues()
  if (candidateList.length > 0 && Array.isArray(candidateList[0])) {
    const parsedFrom2D = parse2DArrayToRows(candidateList);
    if (parsedFrom2D.length > 0) return parsedFrom2D;
  }

  // Kasus 2: Payload adalah array objek RawRowCengkeh yang telah diformat
  const validRows: RawRowCengkeh[] = candidateList.filter((item) => isValidProcessRow(item));

  if (validRows.length > 0) return validRows;
  throw new Error('Respon GAS REST tidak berisi baris data cengkeh yang valid.');
}

/**
 * Uji Endpoint & Payload GAS REST Web App (doGet / doPost)
 * Dilengkapi proteksi pendeteksian Cloudflare SPA HTML fallback
 */
export async function testGasPayload(
  execUrl: string, 
  method: 'GET' | 'POST', 
  payloadString: string
): Promise<{ status: number; statusText: string; latencyMs: number; data: any; rawText: string }> {
  const startTime = Date.now();
  const { targetUrl: resolvedUrl, usedProxyBypass } = resolveStaticSafeGasUrl(execUrl);
  if (usedProxyBypass) {
    markStaticHostingMode();
  }
  let targetUrl = resolvedUrl;

  let requestInit: RequestInit = {
    mode: 'cors'
  };

  if (method === 'GET') {
    let queryParams = '';
    try {
      const parsed = JSON.parse(payloadString || '{}');
      const params = new URLSearchParams();
      Object.keys(parsed).forEach((k) => params.append(k, String(parsed[k])));
      params.append('t', String(Date.now()));
      queryParams = (targetUrl.includes('?') ? '&' : '?') + params.toString();
    } catch {
      queryParams = (targetUrl.includes('?') ? '&' : '?') + `action=getData&t=${Date.now()}`;
    }
    targetUrl += queryParams;
    requestInit.method = 'GET';
  } else {
    requestInit.method = 'POST';
    requestInit.headers = {
      'Content-Type': 'text/plain;charset=utf-8' // GAS doPost text/plain avoids CORS preflight failures
    };
    requestInit.body = payloadString;
  }

  let res = await fetch(targetUrl, requestInit);
  let rawText = await res.text();

  // Jika mengembalikan HTML (proxy /api pada Cloudflare Static Assets mengembalikan index.html)
  if (isHtmlResponse(res, rawText)) {
    markStaticHostingMode();
    if ((usedProxyBypass || isInternalApiUrl(execUrl)) && !targetUrl.startsWith(DEFAULT_EXEC_URL)) {
      console.warn('[Cloudflare Fallback] Pengujian endpoint proxy mengembalikan text/html. Mencoba direct fetch ke DEFAULT_EXEC_URL...');
      let directUrl = DEFAULT_EXEC_URL;
      if (method === 'GET') {
        directUrl += (directUrl.includes('?') ? '&' : '?') + `action=getData&t=${Date.now()}`;
      }
      res = await fetch(directUrl, requestInit);
      rawText = await res.text();
    }
  }

  const latencyMs = Date.now() - startTime;
  let data: any = null;
  try {
    data = JSON.parse(rawText);
  } catch {
    data = rawText;
  }

  return {
    status: res.status,
    statusText: res.statusText || 'OK',
    latencyMs,
    data,
    rawText
  };
}
