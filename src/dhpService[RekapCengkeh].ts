/**
 * Service & Engine Integrasi DHP Cengkeh
 * File: dhpService[RekapCengkeh].ts
 * PT Batu Karang - Divisi Produksi I (PP1)
 */

import { DhpPartaiData, DhpSesiDryer, DhpQcParams, DhpDryerMachineParams, DhpSyncLog, RawRowCengkeh } from './types[RekapCengkeh]';
import {
  round1,
  round2,
  formatTanggalIndo,
  cleanDate,
  DEFAULT_EXEC_URL,
  parseCsvLine,
  isHtmlResponse,
  isInternalApiUrl,
  markStaticHostingMode,
  resolveStaticSafeGasUrl,
  formatWibDateTime,
  formatDec1,
  formatDec2,
  formatInt
} from './Code[RekapCengkeh]';
export const DEFAULT_DHP_SPREADSHEET_ID = '1ZEJjMQMBkE8k3NIeHA32P2SooIpvXIfnq_f-pruCelQ';
export const DEFAULT_MASTER_SPREADSHEET_ID = '1bYUgDYlb3PcVSWLlkqeh-Rh23tpXDL1bV-8F6Sur-9M';
export const DEFAULT_MASTER_SHEET_NAME = 'DATA PROSES CKH';

export const DHP_TABS = ['PARTAI 1', 'PARTAI 2', 'PARTAI 3', 'PARTAI 4', 'PARTAI 5'] as const;

const LOCAL_STORAGE_DHP_ID_KEY = '_REKAP_CKH_DHP_SPREADSHEET_ID_V1';
const LOCAL_STORAGE_DHP_LOGS_KEY = '_REKAP_CKH_DHP_SYNC_LOGS_V1';
const LOCAL_STORAGE_DHP_CACHE_KEY = '_REKAP_CKH_DHP_PARTAI_CACHE_V1';

// In-memory cache agar JSON.parse & deduplikasi tidak berulang pada main thread
let cachedDhpSyncLogsMem: DhpSyncLog[] | null = null;
let cachedDhpSyncLogsRaw: string | null = null;
let cachedDhpPartaiMem: DhpPartaiData[] | null = null;
let cachedDhpPartaiRaw: string | null = null;

export interface DhpFetchReport {
  fetchedAt: string;
  failedTabs: string[];
  sourceDryerFailed: boolean;
  usedCacheFallback: boolean;
}

let lastDhpFetchReport: DhpFetchReport = {
  fetchedAt: '',
  failedTabs: [],
  sourceDryerFailed: false,
  usedCacheFallback: false
};

export function getLastDhpFetchReport(): DhpFetchReport {
  return lastDhpFetchReport;
}

const inFlightFetchAllMap = new Map<string, Promise<DhpPartaiData[]>>();

export function getDhpSpreadsheetId(): string {
  try {
    const saved = localStorage.getItem(LOCAL_STORAGE_DHP_ID_KEY);
    if (saved && saved.trim()) return saved.trim();
  } catch {
    // fallback
  }
  return DEFAULT_DHP_SPREADSHEET_ID;
}

export function saveDhpSpreadsheetId(id: string): void {
  try {
    localStorage.setItem(LOCAL_STORAGE_DHP_ID_KEY, id.trim());
  } catch (e) {
    console.error('Gagal menyimpan ID Spreadsheet DHP:', e);
  }
}

export function getDhpSyncLogs(): DhpSyncLog[] {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_DHP_LOGS_KEY);
    if (raw) {
      if (cachedDhpSyncLogsMem && raw === cachedDhpSyncLogsRaw) {
        return cachedDhpSyncLogsMem;
      }
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        // Otomatis bersihkan duplikasi berdasarkan kunci komposit: partai + tanggalProses + gldKering + totalSusutKg
        const seen = new Set<string>();
        const uniqueLogs: DhpSyncLog[] = [];
        for (const log of parsed) {
          if (!log) continue;
          const key = `${log.partai || ''}|${log.tanggalProses || ''}|${Math.round(log.gldKering || 0)}|${Math.round(log.totalSusutKg || 0)}`;
          if (!seen.has(key)) {
            seen.add(key);
            uniqueLogs.push(log);
          }
        }
        cachedDhpSyncLogsMem = uniqueLogs;
        cachedDhpSyncLogsRaw = raw;
        return uniqueLogs;
      }
    }
  } catch (e) {
    console.error('Gagal membaca log sinkronisasi DHP:', e);
  }
  cachedDhpSyncLogsMem = [];
  cachedDhpSyncLogsRaw = null;
  return [];
}

export function saveDhpSyncLog(log: DhpSyncLog): void {
  try {
    const existing = getDhpSyncLogs();
    // Jika log untuk partai dan transaksi yang sama sudah ada, perbarui datanya (hindari duplikasi baris kembar)
    const key = `${log.partai || ''}|${log.tanggalProses || ''}|${Math.round(log.gldKering || 0)}|${Math.round(log.totalSusutKg || 0)}`;
    const filtered = existing.filter((item) => {
      const itemKey = `${item.partai || ''}|${item.tanggalProses || ''}|${Math.round(item.gldKering || 0)}|${Math.round(item.totalSusutKg || 0)}`;
      return itemKey !== key;
    });
    const updated = [log, ...filtered].slice(0, 50); // Simpan 50 log terbaru unik
    const serialized = JSON.stringify(updated);
    localStorage.setItem(LOCAL_STORAGE_DHP_LOGS_KEY, serialized);
    cachedDhpSyncLogsMem = updated;
    cachedDhpSyncLogsRaw = serialized;
  } catch (e) {
    console.error('Gagal menulis log sinkronisasi DHP:', e);
  }
}

export function clearDhpSyncLogs(): void {
  cachedDhpSyncLogsMem = [];
  cachedDhpSyncLogsRaw = null;
  try {
    localStorage.removeItem(LOCAL_STORAGE_DHP_LOGS_KEY);
  } catch (e) {
    console.error('Gagal menghapus log sinkronisasi DHP:', e);
  }
}

export function removeDhpSyncLog(logId: string): void {
  try {
    const existing = getDhpSyncLogs();
    const filtered = existing.filter((l) => l.id !== logId);
    const serialized = JSON.stringify(filtered);
    localStorage.setItem(LOCAL_STORAGE_DHP_LOGS_KEY, serialized);
    cachedDhpSyncLogsMem = filtered;
    cachedDhpSyncLogsRaw = serialized;
  } catch (e) {
    console.error('Gagal menghapus entri log DHP:', e);
  }
}

/**
 * Format Tanggal Proses Admoist Resmi untuk Kolom B Sheet Rekap Master (DATA PROSES CKH).
 * Header Kolom B adalah: 'TANGGAL PROSES ADMOIST'
 * Contoh output: 'Senin, 09 November 2026', 'Selasa, 10 November 2026'
 */
export function formatHariTanggalAdmoist(tanggalAdmoist?: string, _partaiId?: string): string {
  const clean = String(tanggalAdmoist || '').trim();
  if (!clean) return '-';

  // Jika sudah lengkap dengan hari, tanggal, bulan, tahun (misal: "Rabu, 11 November 2026")
  if (/^[A-Za-z]+,\s*\d{1,2}\s+[A-Za-z]+\s+\d{4}$/.test(clean)) {
    return clean;
  }

  const dayNames = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
  const monthNames = [
    'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
    'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
  ];

  // Format DD/MM/YYYY atau DD/MM/YY (misal: "11/11/2026" atau "11/11/26")
  const slashMatch = clean.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (slashMatch) {
    const day = parseInt(slashMatch[1], 10);
    const month = parseInt(slashMatch[2], 10);
    let year = parseInt(slashMatch[3], 10);
    if (year < 100) year += 2000;
    const dObj = new Date(Date.UTC(year, month - 1, day));
    const dayName = dayNames[dObj.getUTCDay()];
    const monthName = monthNames[month - 1] || '';
    const dayPadded = day < 10 ? `0${day}` : `${day}`;
    return `${dayName}, ${dayPadded} ${monthName} ${year}`;
  }

  // Format YYYY-MM-DD
  const isoMatch = clean.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (isoMatch) {
    const year = parseInt(isoMatch[1], 10);
    const month = parseInt(isoMatch[2], 10);
    const day = parseInt(isoMatch[3], 10);
    const dObj = new Date(Date.UTC(year, month - 1, day));
    const dayName = dayNames[dObj.getUTCDay()];
    const monthName = monthNames[month - 1] || '';
    const dayPadded = day < 10 ? `0${day}` : `${day}`;
    return `${dayName}, ${dayPadded} ${monthName} ${year}`;
  }

  return clean;
}

/**
 * Validator Batas Fisika & Karantina Neraca Massa Cengkeh (Layer 2 Physics Sanity Guard)
 * Disesuaikan khusus untuk siklus multi-hari & karakter cengkeh (1:1 degradasi kadar air).
 */
export function validateCengkehPhysics(params: {
  gldKering: number;
  totalRjBasah: number;
  totalRjKering: number;
  totalSusutPct: number;
  statusDropdown?: string;
}): { valid: boolean; quarantined: boolean; reason?: string; level: 'normal' | 'waspada' | 'karantina' } {
  const { gldKering, totalRjBasah, totalRjKering, totalSusutPct } = params;

  if (gldKering <= 0) {
    return { valid: true, quarantined: false, level: 'normal' };
  }

  // Fraksi negatif tidak mungkin ada secara fisik
  if (totalRjBasah < 0 || totalRjKering < 0) {
    return {
      valid: false,
      quarantined: true,
      reason: 'Berat timbangan bernilai negatif (< 0 Kg). Periksa input lembar kerja.',
      level: 'karantina'
    };
  }

  // Jika sudah ada hasil dryer
  if (totalRjKering > 0 && gldKering > 0) {
    // 1. Susut Ekstrem > 15% (Sangat jarang cengkeh susut > 15%, indikasi salah ketik desimal, misal 300 Kg vs 3000 Kg)
    if (totalSusutPct > 15.0) {
      return {
        valid: false,
        quarantined: true,
        reason: `Susut ekstrem ${totalSusutPct.toFixed(2)}% (> 15%). Terindikasi salah ketik desimal timbangan hasil dryer. Dilarang dibukukan ke Rekap.`,
        level: 'karantina'
      };
    }

    // 2. Susut Negatif Ekstrem < -3% (Cengkeh tidak menyerap uap melebihi 103% bahan baku)
    if (totalSusutPct < -3.0) {
      return {
        valid: false,
        quarantined: true,
        reason: `Hasil melampaui batas serap uap fisik wajar cengkeh (${totalSusutPct.toFixed(2)}% < -3%). Terindikasi salah ketik timbangan.`,
        level: 'karantina'
      };
    }

    // 3. Batas Waspada Operasional: 8% s/d 15%
    if (totalSusutPct > 8.0) {
      return {
        valid: true,
        quarantined: false,
        reason: `Susut agak tinggi (${totalSusutPct.toFixed(2)}% > 8.0%). Lakukan audit deviasi terhadap acuan bulanan.`,
        level: 'waspada'
      };
    }
  }

  return { valid: true, quarantined: false, level: 'normal' };
}

export function getCachedDhpPartai(): DhpPartaiData[] | null {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_DHP_CACHE_KEY);
    if (raw) {
      if (cachedDhpPartaiMem && raw === cachedDhpPartaiRaw) {
        return cachedDhpPartaiMem;
      }
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const enriched = parsed.map((p) => {
          const tglMulai = p.tanggalMulai;
          const tglSelesai = p.tanggalSelesai;
          const tanggalAdmoist = p.tanggalAdmoist;
          const tanggalRajang = p.tanggalRajang;
          const tanggalDryer = p.tanggalDryer || tglSelesai || tglMulai;
          const gldKering = p.gldKering || 0;
          const koliGld = p.koliGld || 0;
          const status = p.status;
          const catatanStatus = p.catatanStatus;

          const totalRjBasah = p.totalRjBasah || 0;
          const koliRjBasah = p.koliRjBasah || 0;
          const rjBasahBruto = p.rjBasahBruto || 0;
          const rjBasahTarra = p.rjBasahTarra || 0;
          const sisaGldBelumRajangKg = p.sisaGldBelumRajangKg || 0;
          const sisaGldBelumRajangPct = p.sisaGldBelumRajangPct || 0;
          const timbanganItems = p.timbanganItems || [];

          const emptyDryer: DhpDryerMachineParams = {
            rpmInput: null,
            putaranCylinder: null,
            tekananUap: null,
            suhuCylinder: null,
            anginHe: null
          };
          const dryerParams = p.dryerParams || emptyDryer;
          const updatedSesiList = Array.isArray(p.sesiList) && p.sesiList.length > 0 
            ? p.sesiList
                .filter((s: DhpSesiDryer) => {
                  if (s.sesi === 1) return true;
                  if ((!s.rjBasah || s.rjBasah === 0) && (!s.hasilDryer || s.hasilDryer === 0) && p.isSusutAkhir) return false;
                  return true;
                })
                .map((s: DhpSesiDryer, idx: number) => {
                  const coord = s.statusCellCoordinate || (idx === 0 ? 'R188' : idx === 1 ? 'R253' : 'R318');
                  return {
                    ...s,
                    statusCellCoordinate: coord,
                    rawStatusText: s.rawStatusText || (s.status === 'selesai' ? 'Selesai' : 'Progress..'),
                    rjBasah: idx === 0 && totalRjBasah > 0 ? totalRjBasah : s.rjBasah
                  };
                })
            : p.sesiList;

          const defaultQc: DhpQcParams = {
            uapBar: null,
            admoistRpm: null,
            airLpm: null,
            kaPraRendam: null,
            mesin: p.mesin || 'RC 4',
            pengering: 'Dryer'
          };
          const qc: DhpQcParams = p.qc ? { ...defaultQc, ...p.qc } : defaultQc;
          const totalDebuKg = p.totalDebuKg !== undefined
            ? p.totalDebuKg
            : (Array.isArray(updatedSesiList) && updatedSesiList.some((s: DhpSesiDryer) => s.debuKg !== null && s.debuKg !== undefined)
                ? round1(updatedSesiList.reduce((acc: number, s: DhpSesiDryer) => acc + (s.debuKg || 0), 0))
                : null);
          const debuPct = p.debuPct !== undefined
            ? p.debuPct
            : (totalDebuKg !== null && gldKering > 0 ? round2((totalDebuKg / gldKering) * 100) : null);
          const riilSusutPct = p.riilSusutPct !== undefined
            ? p.riilSusutPct
            : (debuPct !== null ? round2((p.totalSusutPct || 0) - debuPct) : null);

          return {
            ...p,
            gldKering,
            koliGld,
            totalRjBasah,
            koliRjBasah,
            koliRjKering: p.koliRjKering || 0,
            rjBasahBruto,
            rjBasahTarra,
            sisaGldBelumRajangKg,
            sisaGldBelumRajangPct,
            timbanganItems,
            totalDebuKg,
            debuPct,
            riilSusutPct,
            status,
            catatanStatus,
            tanggalMulai: tglMulai,
            tanggalSelesai: tglSelesai,
            tanggalAdmoist,
            tanggalRajang,
            tanggalDryer,
            jenis: cleanJenisCengkeh(p.jenis),
            dryerParams,
            sesiList: updatedSesiList,
            qc,
            jalurSilo: p.jalurSilo || 'Manual'
          };
        });
        cachedDhpPartaiMem = enriched;
        cachedDhpPartaiRaw = raw;
        return enriched;
      }
    }
  } catch (e) {
    console.error('Gagal membaca cache partai DHP:', e);
  }
  return null;
}

export function saveCachedDhpPartai(list: DhpPartaiData[]): void {
  try {
    const cleanList = list.map(({ isStaleFallback: _stale, ...rest }) => rest);
    const serialized = JSON.stringify(cleanList);
    localStorage.setItem(LOCAL_STORAGE_DHP_CACHE_KEY, serialized);
    cachedDhpPartaiMem = cleanList;
    cachedDhpPartaiRaw = serialized;
  } catch (e) {
    console.error('Gagal menyimpan cache partai DHP:', e);
  }
}

function cleanIndoNumber(val: string | number | null | undefined): number {
  if (val === null || val === undefined) return 0;
  if (typeof val === 'number') return isNaN(val) ? 0 : val;
  const match = val.toString().match(/-?\d+(?:\.\d+)*(?:,\d+)?/);
  if (!match) return 0;
  const clean = match[0].replace(/\./g, '').replace(/,/g, '.');
  const n = parseFloat(clean);
  return isNaN(n) ? 0 : n;
}

/**
 * Bersihkan nama jenis cengkeh dari residu teks judul kolom lembar kerja DHP
 * (seperti "RC4 RESUME HASIL RAJANG BASAH")
 */
export function cleanJenisCengkeh(raw: string | undefined): string {
  if (!raw) return 'Manado Grade A (2024)';
  let s = String(raw).replace(/^[:\s"]+/, '').replace(/[:"\r\n]+/g, '').trim();
  // Buang imbuhan nama mesin (misal: RC4, KT1) atau judul kolom resume
  s = s.replace(/\bRC\s*\d+\b/gi, '').replace(/\bRESUME\b.*/gi, '').replace(/\bHASIL RAJANG\b.*/gi, '').trim();
  s = s.replace(/^[:\s-]+|[:\s-]+$/g, '').trim();
  if (!s || s.length < 3 || /^(NO|NETTO|RC\d+|HASIL|RAJANG|RESUME)$/i.test(s)) {
    return 'Manado Grade A (2024)';
  }
  return s;
}

interface FetchCsvOptions {
  required?: boolean;
  isFullSheet?: boolean;
  retries?: number;
  timeoutMs?: number;
}

async function fetchCsvWithRetry(url: string, opts: FetchCsvOptions = {}): Promise<string> {
  const {
    required = false,
    isFullSheet = false,
    retries = required ? 2 : 1,
    timeoutMs = required ? 12000 : 8000
  } = opts;

  let lastErr: Error | null = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await fetch(url, controller ? { signal: controller.signal } : undefined);
      if (timer) clearTimeout(timer);

      if (!res.ok) {
        lastErr = new Error(`HTTP ${res.status} (${res.statusText || 'Error'})`);
      } else {
        const text = await res.text();
        if (isHtmlResponse(res, text)) {
          lastErr = new Error('Respon HTML/rate-limit dari Google Sheets');
        } else if (isFullSheet && text.split('\n').length < 15) {
          lastErr = new Error('Jumlah baris kertas kerja CSV belum lengkap');
        } else {
          return text;
        }
      }
    } catch (err: any) {
      if (timer) clearTimeout(timer);
      lastErr = err instanceof Error ? err : new Error(String(err || 'Network error'));
    }

    if (attempt < retries) {
      const jitter = Math.floor(Math.random() * 250);
      await new Promise((resolve) => setTimeout(resolve, 350 * (attempt + 1) + jitter));
    }
  }

  if (required) {
    throw lastErr || new Error('Gagal menarik CSV Google Sheets');
  }
  return '';
}

/**
 * Fetch dan Parse satu Tab Kertas Kerja DHP Cengkeh
 */
export async function fetchDhpPartai(
  spreadsheetId: string,
  tabName: string,
  prevTab?: DhpPartaiData
): Promise<DhpPartaiData> {
  const buildGvizUrl = (range?: string): string => {
    const rangeParam = range ? `&range=${encodeURIComponent(range)}` : '';
    return `https://docs.google.com/spreadsheets/d/${spreadsheetId}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(tabName)}${rangeParam}&t=${Date.now()}`;
  };
  const buildGvizJsonUrl = (range: string): string => {
    return `https://docs.google.com/spreadsheets/d/${spreadsheetId}/gviz/tq?tqx=out:json&sheet=${encodeURIComponent(tabName)}&range=${encodeURIComponent(range)}&t=${Date.now()}`;
  };

  // Hemat kuota socket & rate-limit Google Sheets:
  // Full CSV + Cell O8:P8 + Status Sesi 1 Q188:R188 + Raw JSON Q174:R318 (presisi 2 desimal Suhu Cylinder)
  const [csvText, siloRangeCsv, s1StatusCsv, dryerParamsRawJson] = await Promise.all([
    fetchCsvWithRetry(buildGvizUrl(), { required: true, isFullSheet: true, retries: 2, timeoutMs: 12000 }),
    fetchCsvWithRetry(buildGvizUrl('O8:P8'), { required: false, retries: 1, timeoutMs: 8000 }),
    fetchCsvWithRetry(buildGvizUrl('Q188:R188'), { required: false, retries: 1, timeoutMs: 8000 }),
    fetchCsvWithRetry(buildGvizJsonUrl('Q174:R318'), { required: false, retries: 1, timeoutMs: 8000 })
  ]);

  const lines = csvText ? csvText.split('\n') : [];
  if (lines.length < 15) {
    throw new Error(`Format tab ${tabName} tidak memiliki cukup baris kertas kerja.`);
  }
  // Pengaman Anti-Fallback GViz: jika tab PARTAI 2..5 belum ada/terhapus, Google GViz diam-diam mengembalikan tab pertama (PARTAI 1).
  const reqPartaiNumMatch = tabName.match(/PARTAI\s*(\d+)/i);
  if (reqPartaiNumMatch && reqPartaiNumMatch[1] !== '1') {
    const reqNum = reqPartaiNumMatch[1];
    const hasPartai1Signature = /Hasil Rajang Basah Partai\s+1\b/i.test(csvText);
    const hasRequestedSignature = new RegExp(`Hasil Rajang Basah Partai\\s+${reqNum}\\b`, 'i').test(csvText);
    if (hasPartai1Signature && !hasRequestedSignature) {
      throw new Error(`Tab ${tabName} belum ditemukan di Spreadsheet (terdeteksi fallback GViz ke PARTAI 1).`);
    }
  }
  const parsedLines = lines.map((line) => parseCsvLine(line));

  let noLaporan = '';
  let tanggalMulai = '';
  let tanggalSelesai = '';
  let tanggalAdmoist = '';

  // 0. Ekstraksi Langsung Tanggal Proses Admoist dari Cell R11 (terdapat pada baris 'Gelondong Kering :' di Full CSV)
  for (let i = 0; i < Math.min(parsedLines.length, 20); i++) {
    const cols = parsedLines[i];
    const colQ = (cols[16] || '').trim();
    const colR = (cols[17] || '').trim();
    if (colQ.includes('Gelondong Kering') || (lines[i] && lines[i].includes('Gelondong Kering :'))) {
      const matchSlash = colR.match(/(\d{1,2}\/\d{1,2}\/\d{2,4})/) || lines[i].match(/(\d{1,2}\/\d{1,2}\/\d{2,4})/);
      if (matchSlash) {
        tanggalAdmoist = matchSlash[1].trim();
        break;
      }
    }
  }

  let tanggalRajang = '';
  let jenis = 'Manado Grade A (2024)';
  let mesin = 'RC 4';
  let pengering = 'Dryer';
  let gldKering = 0;
  let koliGld = 0;
  let kaPraRendam: number | null = null;
  let uapBar: number | null = null;
  let admoistRpm: number | null = null;
  let airLpm: number | null = null;

  let rjBasahSesi1 = 0;
  let dryerSesi1 = 0;
  let kaDryer1: number | null = null;
  let rjBasahSesi2 = 0;
  let dryerSesi2 = 0;
  let kaDryer2: number | null = null;
  let rjBasahSesi3 = 0;
  let dryerSesi3 = 0;
  let kaDryer3: number | null = null;

  const dryerParamsSesi1: DhpDryerMachineParams = {
    rpmInput: null,
    putaranCylinder: null,
    tekananUap: null,
    suhuCylinder: null,
    anginHe: null
  };
  const dryerParamsSesi2: DhpDryerMachineParams = {
    rpmInput: null,
    putaranCylinder: null,
    tekananUap: null,
    suhuCylinder: null,
    anginHe: null
  };
  const dryerParamsSesi3: DhpDryerMachineParams = {
    rpmInput: null,
    putaranCylinder: null,
    tekananUap: null,
    suhuCylinder: null,
    anginHe: null
  };

  // 1. Ekstraksi Header (Baris 1 & 2)
  const l1 = lines[0] || '';
  const l2 = lines[1] || '';

  // No Laporan (contoh: : 01/RDM/11/26)
  const matchNoLap = l1.match(/:\s*([0-9A-Za-z\/\-_]+)/);
  if (matchNoLap) noLaporan = matchNoLap[1].trim();

  // Tanggal Mulai (contoh: Selasa, 10 November 2026)
  const matchTgl1 = l2.match(/([A-Za-z]+,\s*\d{1,2}\s+[A-Za-z]+\s+\d{4})/);
  if (matchTgl1) {
    tanggalMulai = matchTgl1[1].trim();
    tanggalSelesai = matchTgl1[1].trim();
  }

  // Nama Stock / Jenis (contoh: Manado Grade A (2024))
  // Gunakan regex non-greedy agar tidak terlewat ke kolom : RC4 RESUME HASIL RAJANG BASAH
  const matchStock = l1.match(/:\s*(Manado[^\":,\n\r]+(?:\([0-9]+\))?)/i) || 
                     l1.match(/Nama Stock[^"*]*","[^"]*","[^:"]*:\s*([^:"]+)/i);
  if (matchStock) {
    jenis = cleanJenisCengkeh(matchStock[1]);
  } else {
    jenis = cleanJenisCengkeh(jenis);
  }

  // Mesin (contoh: : RC4)
  const matchMesin = l2.match(/:\s*(RC\s*\d+|KT\s*\d+)/i);
  if (matchMesin) {
    mesin = matchMesin[1].trim();
  }

  // 2. Scan Seluruh Baris untuk Komponen Timbangan & QC
  let activeDryerSection: 1 | 2 | 3 | null = null;
  lines.forEach((l, idx) => {
    // Tanggal Proses Admoist (Cell R11 pada lembar kerja)
    // Pada CSV GViz, baris yang memuat 'Gelondong Kering :' memiliki cell R (kolom index 17)
    if (l.includes('Gelondong Kering :') && !tanggalAdmoist) {
      const cols = l.split('","');
      const valR = cols[17] ? cols[17].replace(/"/g, '').trim() : '';
      if (/\d{1,2}\/\d{1,2}\/\d{4}/.test(valR)) {
        tanggalAdmoist = valR;
      } else {
        const mSlash = l.match(/Gelondong Kering\s*:\",\"([^\"]+)\"/) || l.match(/(\d{1,2}\/\d{1,2}\/\d{4})/);
        if (mSlash) tanggalAdmoist = mSlash[1].trim();
      }
    }

    // Tanggal Proses Rajang Basah (Cell K7:N7 pada lembar kerja)
    // Pada CSV GViz, berada di baris 1-4 kolom K (kolom index 10)
    if (idx <= 4 && !tanggalRajang) {
      const cols = l.split('","');
      const valK = cols[10] ? cols[10].replace(/"/g, '').trim() : '';
      const matchIndo = valK.match(/([A-Za-z]+,\s*\d{1,2}\s+[A-Za-z]+\s+\d{4})/);
      if (matchIndo) {
        tanggalRajang = matchIndo[1].trim();
      }
    }

    // Koli Gelondong Kering (Baris awal sebelum penimbangan rajang)
    if (l.includes('Koli :') && !koliGld) {
      if (idx < 12 || l.includes('SYNC')) {
        const matchKoli = l.match(/Koli :","([^"]*)"/);
        if (matchKoli) {
          const parsedKoli = Math.round(cleanIndoNumber(matchKoli[1]));
          if (parsedKoli > 0) koliGld = parsedKoli;
        }
      }
    }

    // Netto Gelondong Kering (Baris awal sebelum penimbangan rajang)
    if (l.includes('Netto :') && !gldKering) {
      if (idx < 12 || l.includes('SYNC')) {
        const matchGld = l.match(/Netto :","([^"]*)"/);
        if (matchGld) {
          const parsedGld = cleanIndoNumber(matchGld[1]);
          if (parsedGld > 0) gldKering = parsedGld;
        }
      }
    }

    // Kadar Air Pra-Rendam
    const pCols = parsedLines[idx] || [];
    const colQClean = (pCols[16] || '').trim();
    const colRClean = (pCols[17] || '').trim();
    if (colQClean.includes('Kadar Air Pra Rendam') || colQClean.includes('K. Air Pra Rendam') || l.includes('Pra Rendam :')) {
      const val = cleanIndoNumber(colRClean);
      if (val > 0 && kaPraRendam === null) {
        kaPraRendam = val;
      } else if (kaPraRendam === null) {
        const matchKa = l.match(/Pra Rendam :","([^"]*)"/);
        if (matchKa) {
          const parsed = cleanIndoNumber(matchKa[1]);
          if (parsed > 0) kaPraRendam = parsed;
        }
      }
    }

    // Parameter Fisik Mesin Admoist
    if (colQClean.includes('Uap :') && !colQClean.includes('Tekanan')) {
      const val = cleanIndoNumber(colRClean);
      if (val > 0 && uapBar === null) uapBar = val;
    } else if (l.includes('Uap :') && !l.includes('Tekanan Uap :')) {
      const m = l.match(/Uap :","([^"]*)"/);
      if (m && uapBar === null) {
        const val = cleanIndoNumber(m[1]);
        if (val > 0) uapBar = val;
      }
    }
    if (colQClean.includes('Putaran Admoist :') || l.includes('Putaran Admoist :')) {
      const val = cleanIndoNumber(colRClean);
      if (val > 0 && admoistRpm === null) admoistRpm = val;
      else if (admoistRpm === null) {
        const m = l.match(/Putaran Admoist :","([^"]*)"/);
        if (m) {
          const mVal = cleanIndoNumber(m[1]);
          if (mVal > 0) admoistRpm = mVal;
        }
      }
    }
    if (colQClean.includes('Pemakaian Air :') || l.includes('Pemakaian Air :')) {
      const val = cleanIndoNumber(colRClean);
      if (val > 0 && airLpm === null) airLpm = val;
      else if (airLpm === null) {
        const m = l.match(/Pemakaian Air :","([^"]*)"/);
        if (m) {
          const mVal = cleanIndoNumber(m[1]);
          if (mVal > 0) airLpm = mVal;
        }
      }
    }

    // Kadar Air Dryer Sesi 1, 2, & 3 (hanya diisi jika ada nilai > 0, bukan cell kosong)
    if (l.includes('K. Air Hasil Dryer 1 :')) {
      const m = l.match(/Hasil Dryer 1 :","([^"]*)"/);
      if (m && kaDryer1 === null && /\d/.test(m[1])) {
        const val = cleanIndoNumber(m[1]);
        if (val > 0) kaDryer1 = val;
      }
    }
    if (l.includes('K. Air Hasil Dryer 2 :')) {
      const m = l.match(/Hasil Dryer 2 :","([^"]*)"/);
      if (m && kaDryer2 === null && /\d/.test(m[1])) {
        const val = cleanIndoNumber(m[1]);
        if (val > 0) kaDryer2 = val;
      }
    }
    if (l.includes('K. Air Hasil Dryer 3 :')) {
      const m = l.match(/Hasil Dryer 3 :","([^"]*)"/);
      if (m && kaDryer3 === null && /\d/.test(m[1])) {
        const val = cleanIndoNumber(m[1]);
        if (val > 0) kaDryer3 = val;
      }
    }

    // Lacak blok Sesi Dryer aktif secara dinamis (aman meski GViz melewati baris kosong)
    if (colQClean.includes('Proses Dryer Pertama') || l.includes('Proses Dryer Pertama :')) {
      activeDryerSection = 1;
    } else if (colQClean.includes('Proses Dryer Kedua') || l.includes('Proses Dryer Kedua :')) {
      activeDryerSection = 2;
    } else if (colQClean.includes('Proses Dryer Ketiga') || l.includes('Proses Dryer Ketiga :')) {
      activeDryerSection = 3;
    } else if (l.includes('Total Dryer 1 + 2') || l.includes('Hasil Dryer 1+2+3')) {
      activeDryerSection = null;
    }

    // Tanggal Sesi 2 jika berbeda hari
    if (l.includes('Proses Dryer Kedua :') || l.includes('Pengeringan :')) {
      const matchTgl2 = l.match(/([A-Za-z]+,\s*\d{1,2}\s+[A-Za-z]+\s+\d{4})/);
      if (matchTgl2 && matchTgl2[1] !== tanggalMulai) {
        tanggalSelesai = matchTgl2[1].trim();
      }
    }

    // Parameter Mesin Dryer per blok Sesi 1 / 2 / 3 (hanya diisi jika cell R berisi angka valid)
    const targetDryer =
      activeDryerSection === 1
        ? dryerParamsSesi1
        : activeDryerSection === 2
          ? dryerParamsSesi2
          : activeDryerSection === 3
            ? dryerParamsSesi3
            : null;
    if (targetDryer) {
      const extractDryerField = (label: string): number | null => {
        if (colQClean.includes(label)) {
          if (colRClean && /\d/.test(colRClean)) {
            const val = cleanIndoNumber(colRClean);
            return val > 0 ? val : null;
          }
          return null;
        }
        const esc = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const m = l.match(new RegExp(`${esc}\\s*:?","([^"]*\\d[^"]*)"`, 'i'));
        if (m) {
          const val = cleanIndoNumber(m[1]);
          return val > 0 ? val : null;
        }
        return null;
      };

      if (l.includes('RPM Input Cengkeh')) {
        const val = extractDryerField('RPM Input Cengkeh');
        if (val !== null) targetDryer.rpmInput = val;
      }
      if (l.includes('Putaran Cylinder')) {
        const val = extractDryerField('Putaran Cylinder');
        if (val !== null) targetDryer.putaranCylinder = val;
      }
      if (l.includes('Tekanan Uap')) {
        const val = extractDryerField('Tekanan Uap');
        if (val !== null) targetDryer.tekananUap = val;
      }
      if (l.includes('Suhu Cylinder')) {
        const val = extractDryerField('Suhu Cylinder');
        if (val !== null) targetDryer.suhuCylinder = val;
      }
      if (l.includes('Angin HE')) {
        const val = extractDryerField('Angin HE');
        if (val !== null) targetDryer.anginHe = val;
      }
    }
  });

  // 2b. Presisi 2 Desimal Raw Numeric dari GViz JSON (Q174:R318) agar nilai seperti 68,95 °C / 74,11 °C
  // tidak kehilangan digit desimal kedua akibat format tampilan 1 desimal di CSV Google Sheets.
  if (dryerParamsRawJson) {
    try {
      const startBrace = dryerParamsRawJson.indexOf('{');
      const endBrace = dryerParamsRawJson.lastIndexOf('}');
      if (startBrace !== -1 && endBrace > startBrace) {
        const parsed = JSON.parse(dryerParamsRawJson.slice(startBrace, endBrace + 1));
        const rows: any[] = parsed?.table?.rows || [];
        const sessionTargets = [dryerParamsSesi1, dryerParamsSesi2, dryerParamsSesi3];
        let suhuIdx = 0;
        for (const row of rows) {
          const labelQ = String(row?.c?.[0]?.v ?? row?.c?.[0]?.f ?? '').trim();
          const rawVal = row?.c?.[1]?.v;
          if (labelQ.includes('Suhu Cylinder')) {
            if (suhuIdx < sessionTargets.length && typeof rawVal === 'number' && !isNaN(rawVal) && rawVal > 0) {
              sessionTargets[suhuIdx].suhuCylinder = round2(rawVal);
            }
            suhuIdx++;
          }
        }
      }
    } catch {
      // Abaikan jika JSON opsional gagal diparsing; nilai CSV tetap dipakai sebagai fallback.
    }
  }

  // Jika namaStock belum tertangkap di baris 1, cari di baris resume
  if (!jenis || jenis === 'Manado Grade A (2024)' || jenis.includes('RESUME')) {
    const matchAltJenis = csvText.match(/Nama Stock\s*:\s*([^"\r\n]+)/i);
    if (matchAltJenis) jenis = cleanJenisCengkeh(matchAltJenis[1]);
  }
  jenis = cleanJenisCengkeh(jenis);

  // Ekstraksi Parameter Jalur Silo vs Manual (Cell O8:P8 Kertas Kerja DHP)
  // Jika range O8:P8 berhasil ditarik, gunakan hasilnya langsung; jika gagal sementara, pertahankan nilai prevTab.
  let jalurSilo: 'Silo' | 'Manual' = 'Manual';
  if (siloRangeCsv && siloRangeCsv.trim().length > 0) {
    jalurSilo = /silo/i.test(siloRangeCsv) ? 'Silo' : 'Manual';
  } else if (lines.length >= 8 && /silo/i.test(lines[7] || '')) {
    jalurSilo = 'Silo';
  } else if (prevTab?.jalurSilo) {
    jalurSilo = prevTab.jalurSilo;
  }

  // 3. Ekstraksi Nilai Rajang Basah & Hasil Dryer
  let koliRjBasah = 0;
  let rjBasahBruto = 0;
  let rjBasahTarra = 0;
  let sisaGldBelumRajangKg = 0;
  let sisaGldBelumRajangPct = 0;
  const timbanganItems: { no: number; netto: number }[] = [];

  // Parse item penimbangan individual koli (Mendukung hingga 70-80+ sak / koli)
  for (let r = 4; r < lines.length && r < 85; r++) {
    const line = lines[r];
    if (line.includes('Proses Dryer') || line.includes('Dryer Pertama') || line.includes('Hasil Dryer')) {
      break;
    }
    const cols = parseCsvLine(line);
    // Pasangan kolom No & Netto: (4,5), (6,7), (9,10), (11,12), (14,15)
    const pairs = [[4, 5], [6, 7], [9, 10], [11, 12], [14, 15]];
    for (const [colNoIdx, colValIdx] of pairs) {
      if (cols[colNoIdx] && /^\d+$/.test(cols[colNoIdx].trim()) && cols[colValIdx]) {
        const numNo = parseInt(cols[colNoIdx].trim(), 10);
        const val = cleanIndoNumber(cols[colValIdx]);
        if (numNo >= 1 && numNo <= 250 && val > 0) {
          timbanganItems.push({ no: numNo, netto: val });
        }
      }
    }
  }

  // Urutkan item timbangan berdasarkan nomor urut koli
  timbanganItems.sort((a, b) => a.no - b.no);

  // 3. Ekstraksi Nilai Rajang Basah & Hasil Dryer langsung dari Full CSV (tanpa extra range fetch)
  // A. Total Rajang basah masing-masing Tab partai berada di blok 'Hasil Rajang Basah Partai ...' (cell R22)
  let cellR22Netto = 0;
  for (let i = 0; i < Math.min(parsedLines.length, 35); i++) {
    const colQHeader = (parsedLines[i][16] || '').trim();
    if (colQHeader.includes('Hasil Rajang Basah Partai') || (lines[i] && lines[i].includes('Hasil Rajang Basah Partai'))) {
      for (let j = i + 1; j < Math.min(parsedLines.length, i + 9); j++) {
        const cQ = (parsedLines[j][16] || '').trim();
        const cR = (parsedLines[j][17] || '').trim();
        if (cQ.includes('Bruto')) rjBasahBruto = cleanIndoNumber(cR);
        else if (cQ.includes('Tarra')) rjBasahTarra = cleanIndoNumber(cR);
        else if (cQ.includes('Netto')) cellR22Netto = cleanIndoNumber(cR);
        else if (cQ.includes('Selisih Lebih')) sisaGldBelumRajangKg = cleanIndoNumber(cR);
        else if (!cQ && cR.includes('%')) sisaGldBelumRajangPct = cleanIndoNumber(cR);
      }
      break;
    }
  }

  // Helper pemindai blok Proses Dryer Pertama / Kedua / Ketiga di Full CSV (Kolom Q & R -> index 16 & 17)
  const extractDryerSectionFromCsv = (sectionKeyword: string) => {
    let rjBasah = 0;
    let hasilDryer = 0;
    let susutKg = 0;
    let susutPct = 0;
    let koliRjBasah = 0;
    let koliHasilDryer = 0;
    let debuKg: number | null = null;

    for (let i = 0; i < parsedLines.length; i++) {
      const colQHeader = (parsedLines[i][16] || '').trim();
      if (colQHeader.includes(sectionKeyword) || (lines[i] && lines[i].includes(sectionKeyword))) {
        for (let j = i + 1; j < Math.min(parsedLines.length, i + 10); j++) {
          const cQ = (parsedLines[j][16] || '').trim();
          const cR = (parsedLines[j][17] || '').trim();
          if (cQ.includes('N :') || cR.includes('N :')) {
            const valQ = cleanIndoNumber(cQ);
            const valR = cleanIndoNumber(cR);
            if (valQ > 0) rjBasah = valQ;
            if (valR > 0) hasilDryer = valR;
          } else if ((cQ.includes('Koli') || cR.includes('Koli')) && !cQ.includes('Netto')) {
            const kQ = Math.round(cleanIndoNumber(cQ));
            const kR = Math.round(cleanIndoNumber(cR));
            if (kQ > 0) koliRjBasah = kQ;
            if (kR > 0) koliHasilDryer = kR;
          } else if (cQ.includes('Susut Dryer') && cR.includes('Kg') && !cR.includes('N :')) {
            susutKg = cleanIndoNumber(cR);
          } else if (cR.includes('%') && (!cQ || cQ.includes('Susut'))) {
            susutPct = cleanIndoNumber(cR);
          } else if (/^debu\s*:/i.test(cQ)) {
            if (cR && /\d/.test(cR)) {
              debuKg = round1(cleanIndoNumber(cR));
            } else if (/\d/.test(cQ)) {
              // Mendukung format menyatu pada satu sel (misal Q224 = "Debu : 2,4 Kg")
              debuKg = round1(cleanIndoNumber(cQ));
            }
          }
        }
        break;
      }
    }
    return { rjBasah, hasilDryer, susutKg, susutPct, koliRjBasah, koliHasilDryer, debuKg };
  };

  // B. Proses Dryer Sesi 1, Sesi 2, Sesi 3 langsung dari Full CSV
  const s1Parsed = extractDryerSectionFromCsv('Proses Dryer Pertama :');
  rjBasahSesi1 = s1Parsed.rjBasah;
  dryerSesi1 = s1Parsed.hasilDryer;
  const s1SusutKgExplicit = s1Parsed.susutKg;
  const s1SusutPctExplicit = s1Parsed.susutPct;
  const s1KoliRjBasah = s1Parsed.koliRjBasah;
  let s1KoliDryer = s1Parsed.koliHasilDryer;
  const s1DebuKg = s1Parsed.debuKg;

  const s2Parsed = extractDryerSectionFromCsv('Proses Dryer Kedua :');
  rjBasahSesi2 = s2Parsed.rjBasah;
  dryerSesi2 = s2Parsed.hasilDryer;
  const s2SusutKgExplicit = s2Parsed.susutKg;
  const s2SusutPctExplicit = s2Parsed.susutPct;
  const s2KoliRjBasah = s2Parsed.koliRjBasah;
  const s2KoliDryer = s2Parsed.koliHasilDryer;
  const s2DebuKg = s2Parsed.debuKg;

  const s3Parsed = extractDryerSectionFromCsv('Proses Dryer Ketiga :');
  rjBasahSesi3 = s3Parsed.rjBasah;
  dryerSesi3 = s3Parsed.hasilDryer;
  const s3SusutKgExplicit = s3Parsed.susutKg;
  const s3SusutPctExplicit = s3Parsed.susutPct;
  const s3KoliRjBasah = s3Parsed.koliRjBasah;
  const s3KoliDryer = s3Parsed.koliHasilDryer;
  const s3DebuKg = s3Parsed.debuKg;

  // Fallback regex ke full sheet match jika struktur kolom berbeda
  if (rjBasahSesi1 === 0) {
    const matchDryer1Rj = csvText.match(/Proses Dryer Pertama :[\s\S]*?Rj\. Basah[\s\S]*?N : ([0-9.,]+) Kg/);
    if (matchDryer1Rj) rjBasahSesi1 = cleanIndoNumber(matchDryer1Rj[1]);
  }
  if (dryerSesi1 === 0) {
    const matchDryer1 = csvText.match(/Proses Dryer Pertama :[\s\S]*?Hasil Dryer 1[\s\S]*?N : ([0-9.,]+) Kg/);
    if (matchDryer1) dryerSesi1 = cleanIndoNumber(matchDryer1[1]);
  }

  if (rjBasahSesi2 === 0) {
    const matchDryer2Rj = csvText.match(/Proses Dryer Kedua :[\s\S]*?Rj\. Basah[\s\S]*?N : ([0-9.,]+) Kg/);
    if (matchDryer2Rj) rjBasahSesi2 = cleanIndoNumber(matchDryer2Rj[1]);
  }
  if (dryerSesi2 === 0) {
    const matchDryer2 = csvText.match(/Proses Dryer Kedua :[\s\S]*?Hasil Dryer 2[\s\S]*?N : ([0-9.,]+) Kg/);
    if (matchDryer2) dryerSesi2 = cleanIndoNumber(matchDryer2[1]);
  }

  if (rjBasahSesi3 === 0) {
    const matchDryer3Rj = csvText.match(/Proses Dryer Ketiga :[\s\S]*?Rj\. Basah[\s\S]*?N : ([0-9.,]+) Kg/);
    if (matchDryer3Rj) rjBasahSesi3 = cleanIndoNumber(matchDryer3Rj[1]);
  }
  if (dryerSesi3 === 0) {
    const matchDryer3 = csvText.match(/Proses Dryer Ketiga :[\s\S]*?Hasil Dryer 3[\s\S]*?N : ([0-9.,]+) Kg/);
    if (matchDryer3) dryerSesi3 = cleanIndoNumber(matchDryer3[1]);
  }

  // Fetch status Sesi 2 / Sesi 3 secara kondisional HANYA jika sesi 2/3 memiliki data timbangan fisik
  const [s2StatusCsv, s3StatusCsv] = await Promise.all([
    (rjBasahSesi2 > 0 || dryerSesi2 > 0)
      ? fetchCsvWithRetry(buildGvizUrl('Q253:R253'), { required: false, retries: 1, timeoutMs: 8000 })
      : Promise.resolve(''),
    (rjBasahSesi3 > 0 || dryerSesi3 > 0)
      ? fetchCsvWithRetry(buildGvizUrl('Q318:R318'), { required: false, retries: 1, timeoutMs: 8000 })
      : Promise.resolve('')
  ]);

  // 3. Akumulasi Timbangan Koli & Jumlah Sak Real-time
  const sumTimbanganNetto = timbanganItems.length > 0 
    ? round1(timbanganItems.reduce((acc, it) => acc + it.netto, 0)) 
    : 0;

  // Koli Rajang Basah: otomatis mengikuti jumlah sak yang diinput operator
  if (timbanganItems.length > 0) {
    koliRjBasah = timbanganItems.length;
  } else if (rjBasahTarra > 0) {
    koliRjBasah = Math.round(rjBasahTarra / 0.2);
  } else {
    const matchKoliRj1 = csvText.match(/Hasil Rajang Basah Partai \d+ - Sesi 1 :[\s\S]*?Koli :","([^"]*)"/);
    if (matchKoliRj1) koliRjBasah = Math.round(cleanIndoNumber(matchKoliRj1[1]));
  }

  // Ekstraksi Hasil Akhir (TOTAL) langsung dari Full CSV:
  // Prioritaskan 'Total Dryer 1 + 2 + 3 :' jika ada (> 0), lalu 'Total Dryer 1 + 2 :'
  let totalRjBasahQ297 = 0;
  let totalDryerR297 = 0;
  let totalKoliRjKering = 0;
  const total123Parsed = extractDryerSectionFromCsv('Total Dryer 1 + 2 + 3 :');
  const total12Parsed = extractDryerSectionFromCsv('Total Dryer 1 + 2 :');
  if (total123Parsed.rjBasah > 0 || total123Parsed.hasilDryer > 0) {
    totalRjBasahQ297 = total123Parsed.rjBasah;
    totalDryerR297 = total123Parsed.hasilDryer;
    if (total123Parsed.koliHasilDryer > 0) totalKoliRjKering = total123Parsed.koliHasilDryer;
  } else if (total12Parsed.rjBasah > 0 || total12Parsed.hasilDryer > 0) {
    totalRjBasahQ297 = total12Parsed.rjBasah;
    totalDryerR297 = total12Parsed.hasilDryer;
    if (total12Parsed.koliHasilDryer > 0) totalKoliRjKering = total12Parsed.koliHasilDryer;
  }

  // Fallback jika baris "Hasil : XX Ø" ada pada blok timbang dryer
  if (s1KoliDryer === 0) {
    const matchHasilKoli = csvText.match(/Hasil\s*:\s*(\d+)\s*Ø/i);
    if (matchHasilKoli) {
      const parsedKoli = parseInt(matchHasilKoli[1], 10);
      if (parsedKoli > 0) s1KoliDryer = parsedKoli;
    }
  }

  // Juga scan teks tab penuh jika ada label Hasil Dryer 1+2+3
  if (totalRjBasahQ297 === 0 || totalDryerR297 === 0) {
    const matchGrandTotal = csvText.match(/Hasil Dryer 1\+2\+3\s*:[\s\S]*?N : ([0-9.,]+) Kg[\s\S]*?N : ([0-9.,]+) Kg/i);
    if (matchGrandTotal) {
      if (totalRjBasahQ297 === 0) totalRjBasahQ297 = cleanIndoNumber(matchGrandTotal[1]);
      if (totalDryerR297 === 0) totalDryerR297 = cleanIndoNumber(matchGrandTotal[2]);
    }
  }

  // Total Rajang Basah (Logika Real-time Terpadu):
  // Saat operator menginput sak demi sak di kertas kerja, berat hasil rajang basah
  // WAJIB otomatis bertambah seiring bertambahnya jumlah sak yang ditimbang.
  // Prioritaskan nilai terbesar antara akumulasi riil koli vs cell R22 / Q297 agar tidak tertahan oleh cell statis lama.
  let totalRjBasah = 0;
  if (sumTimbanganNetto > 0) {
    totalRjBasah = Math.max(sumTimbanganNetto, cellR22Netto, totalRjBasahQ297);
  } else if (totalRjBasahQ297 > 0) {
    totalRjBasah = totalRjBasahQ297;
  } else if (cellR22Netto > 0) {
    totalRjBasah = cellR22Netto;
  } else {
    totalRjBasah = round1(rjBasahSesi1 + rjBasahSesi2 + rjBasahSesi3);
  }

  // Sinkronisasi Koli, Tarra, dan Bruto dinamis
  if (koliRjBasah === 0 && totalRjBasah > 0) {
    koliRjBasah = Math.max(1, Math.round(totalRjBasah / 50));
  }
  if (koliRjBasah > 0) {
    const calculatedTarra = round1(koliRjBasah * 0.2);
    rjBasahTarra = (rjBasahTarra > 0 && rjBasahTarra >= calculatedTarra) ? rjBasahTarra : calculatedTarra;
    const calculatedBruto = round1(totalRjBasah + rjBasahTarra);
    rjBasahBruto = (rjBasahBruto > 0 && rjBasahBruto >= calculatedBruto) ? rjBasahBruto : calculatedBruto;
  }

  // Cek apakah ada susut akhir riil tertera
  const matchSusutAkhir = csvText.match(/Susut Akhir \(Gld Kering-Rj\. Kering\)[\s\S]*?([0-9.,]+)\s*Kg/);
  let totalSusutAkhirSheet = 0;
  if (matchSusutAkhir) totalSusutAkhirSheet = cleanIndoNumber(matchSusutAkhir[1]);

  // Total Rajang Kering:
  // 1. Utamakan Cell R297 jika sudah terisi (Hasil akhir Dryer)
  // 2. Fallback ke akumulasi sesi dryer (dryerSesi1 + dryerSesi2 + dryerSesi3)
  let totalRjKering = totalDryerR297 > 0
    ? totalDryerR297
    : round1(dryerSesi1 + dryerSesi2 + dryerSesi3);

  const koliRjKering = totalRjKering > 0
    ? (totalKoliRjKering || (s1KoliDryer + s2KoliDryer + s3KoliDryer))
    : 0;

  // Perhitungan Selisih & Susut Dryer
  const selisihKg = round1(totalRjBasah - gldKering);
  const selisihPct = gldKering > 0 ? round2((selisihKg / gldKering) * 100) : 0;

  const susutDryerSesi1Kg = s1SusutKgExplicit > 0 ? s1SusutKgExplicit : round1(rjBasahSesi1 - dryerSesi1);
  const susutDryerSesi1Pct = s1SusutPctExplicit > 0 ? s1SusutPctExplicit : (rjBasahSesi1 > 0 ? round2((susutDryerSesi1Kg / rjBasahSesi1) * 100) : 0);

  const susutDryerSesi2Kg = s2SusutKgExplicit > 0 ? s2SusutKgExplicit : round1(rjBasahSesi2 - dryerSesi2);
  const susutDryerSesi2Pct = s2SusutPctExplicit > 0 ? s2SusutPctExplicit : (rjBasahSesi2 > 0 ? round2((susutDryerSesi2Kg / rjBasahSesi2) * 100) : 0);

  const susutDryerSesi3Kg = s3SusutKgExplicit > 0 ? s3SusutKgExplicit : round1(rjBasahSesi3 - dryerSesi3);
  const susutDryerSesi3Pct = s3SusutPctExplicit > 0 ? s3SusutPctExplicit : (rjBasahSesi3 > 0 ? round2((susutDryerSesi3Kg / rjBasahSesi3) * 100) : 0);

  const totalSusutDryerKg = round1(susutDryerSesi1Kg + susutDryerSesi2Kg + susutDryerSesi3Kg);
  const totalRjBasahAkumulasi = (rjBasahSesi1 + rjBasahSesi2 + rjBasahSesi3);
  const totalSusutDryerPct = totalRjBasahAkumulasi > 0 ? round2((totalSusutDryerKg / totalRjBasahAkumulasi) * 100) : 0;

  const totalSusutKg = round1(gldKering - totalRjKering);
  const totalSusutPct = gldKering > 0 ? round2((totalSusutKg / gldKering) * 100) : 0;

  // Ekstraksi Total Debu (Kg), Debu (%), dan Riil Susut Hasil (%)
  const debuValues = [s1DebuKg, s2DebuKg, s3DebuKg].filter((v): v is number => v !== null && !isNaN(v));
  const totalDebuKg = debuValues.length > 0
    ? round1(debuValues.reduce((acc, v) => acc + v, 0))
    : (total123Parsed.debuKg ?? total12Parsed.debuKg ?? null);
  const debuPct = (totalDebuKg !== null && gldKering > 0)
    ? round2((totalDebuKg / gldKering) * 100)
    : null;
  const riilSusutPct = debuPct !== null
    ? round2(totalSusutPct - debuPct)
    : null;

  // Rata-rata kadar air dryer
  let kaDryRata: number | null = null;
  const kaRawList: (number | null)[] = [kaDryer1, kaDryer2, kaDryer3];
  const validKaList: number[] = kaRawList.filter((k): k is number => typeof k === 'number' && !isNaN(k) && k > 0);
  if (validKaList.length > 0) {
    const sumKa = validKaList.reduce((acc: number, val: number) => acc + val, 0);
    kaDryRata = round2(sumKa / validKaList.length);
  }

  // 3b. Scan Dropdown Status di Kolom Q atau R per blok Sesi Dryer (aman meski GViz melewati baris kosong)
  // Dropdown ini berisi: "Susut Sementara", "Susut Akhir (Gld Kering-Rj. Kering)", "Perkiraan Susut Sementara"
  let statusDropdownSesi1 = '';
  let statusDropdownSesi2 = '';
  let statusDropdownSesi3 = '';
  let statusDropdownFallback = '';
  let dropdownScanSection: 1 | 2 | 3 | null = null;

  const checkDropdownVal = (v: string) => {
    if (/susut\s*akhir/i.test(v)) return 'Susut Akhir (Gld Kering-Rj. Kering)';
    if (/perkiraan\s*susut/i.test(v)) return 'Perkiraan Susut Sementara';
    if (/susut\s*sementara/i.test(v)) return 'Susut Sementara';
    return '';
  };

  parsedLines.forEach((pCols, idx) => {
    const colQ = (pCols[16] || '').trim();
    const colR = (pCols[17] || '').trim();
    const lineRaw = lines[idx] || '';

    if (colQ.includes('Proses Dryer Pertama') || lineRaw.includes('Proses Dryer Pertama :')) {
      dropdownScanSection = 1;
    } else if (colQ.includes('Proses Dryer Kedua') || lineRaw.includes('Proses Dryer Kedua :')) {
      dropdownScanSection = 2;
    } else if (colQ.includes('Proses Dryer Ketiga') || lineRaw.includes('Proses Dryer Ketiga :')) {
      dropdownScanSection = 3;
    }

    if (idx < 35) return;
    const matched = checkDropdownVal(colQ) || checkDropdownVal(colR);
    if (!matched) return;

    if (dropdownScanSection === 1 && !statusDropdownSesi1) statusDropdownSesi1 = matched;
    else if (dropdownScanSection === 2 && !statusDropdownSesi2) statusDropdownSesi2 = matched;
    else if (dropdownScanSection === 3 && !statusDropdownSesi3) statusDropdownSesi3 = matched;
    if (!statusDropdownFallback) statusDropdownFallback = matched;
  });

  // Pilih dropdown milik sesi tertinggi yang aktif (Sesi 3 -> Sesi 2 -> Sesi 1)
  const hasActiveSesi3Data = rjBasahSesi3 > 0 || dryerSesi3 > 0;
  const hasActiveSesi2Data = rjBasahSesi2 > 0 || dryerSesi2 > 0;
  const statusDropdownKertasKerja = hasActiveSesi3Data
    ? (statusDropdownSesi3 || statusDropdownSesi2 || statusDropdownSesi1 || statusDropdownFallback)
    : hasActiveSesi2Data
      ? (statusDropdownSesi2 || statusDropdownSesi1 || statusDropdownFallback)
      : (statusDropdownSesi1 || statusDropdownFallback);

  const isSusutAkhir = statusDropdownKertasKerja === 'Susut Akhir (Gld Kering-Rj. Kering)';

  // Helper Penentuan Status Sesi Dryer Berdasarkan Tanda / Centang Operator:
  // - Sesi 1 : Cell R188 (dan checkbox Q188)
  // - Sesi 2 : Cell R253 (dan checkbox Q253)
  // - Sesi 3 : Cell R318 (dan checkbox Q318)
  const parseOperatorSessionStatus = (
    statusCsvText: string,
    cellRef: string,
    dryerWeight: number,
    rjBasahWeight: number = 0,
    prevSesi?: DhpSesiDryer
  ): { status: 'selesai' | 'berjalan' | 'belum'; rawStatusText: string; isChecked: boolean; statusCellCoordinate: string } => {
    // Jika optional status range gagal ditarik sementara, pertahankan status 'selesai' sebelumnya agar badge tidak berkedip
    if (!statusCsvText && prevSesi && prevSesi.status === 'selesai' && dryerWeight > 0) {
      return {
        status: 'selesai',
        rawStatusText: prevSesi.rawStatusText || 'SELESAI',
        isChecked: prevSesi.isChecked ?? true,
        statusCellCoordinate: cellRef
      };
    }

    let isChecked = false;
    let rawText = '';
    if (statusCsvText) {
      const line = statusCsvText.trim().split('\n')[0] || '';
      const cols = parseCsvLine(line).map((c) => c.trim());
      if (cols.length >= 2) {
        isChecked = cols[0].toUpperCase() === 'TRUE';
        rawText = cols[1];
      } else if (cols.length === 1) {
        if (cols[0].toUpperCase() === 'TRUE' || cols[0].toUpperCase() === 'FALSE') {
          isChecked = cols[0].toUpperCase() === 'TRUE';
        } else {
          rawText = cols[0];
        }
      }
    }

    const lower = rawText.toLowerCase();

    // 1. Dicentang selesai oleh operator di kolom Q atau ditulis 'Selesai' / 'Tuntas' di cell R
    if (isChecked || lower === 'selesai' || lower === 'tuntas') {
      return {
        status: 'selesai',
        rawStatusText: rawText || 'Selesai',
        isChecked: true,
        statusCellCoordinate: cellRef
      };
    }

    // 2. Ditandai 'Progress..' atau 'Proses' atau 'Berjalan' oleh operator di cell R
    if (lower.includes('progress') || lower.includes('proses') || lower.includes('jalan')) {
      return {
        status: 'berjalan',
        rawStatusText: rawText || 'Progress..',
        isChecked: false,
        statusCellCoordinate: cellRef
      };
    }

    // 3. Jika cell R memiliki keterangan teks spesifik lainnya (bukan sekedar angka cell rumus saat bobot dryer 0)
    if (rawText && rawText !== '-' && !lower.includes('belum') && !lower.includes('menunggu')) {
      const isJustNumber = /^[0-9.,]+$/.test(rawText.trim());
      if (!isJustNumber && (dryerWeight > 0 || rjBasahWeight > 0)) {
        return {
          status: 'berjalan',
          rawStatusText: rawText,
          isChecked: false,
          statusCellCoordinate: cellRef
        };
      }
    }

    // 4. Jika ada berat hasil dryer tercatat dan belum dicentang selesai oleh operator
    if (dryerWeight > 0) {
      return {
        status: 'berjalan',
        rawStatusText: 'Progress..',
        isChecked: false,
        statusCellCoordinate: cellRef
      };
    }

    // 5. Default jika belum dimulai / tidak ada data fisik
    return {
      status: 'belum',
      rawStatusText: 'Menunggu',
      isChecked: false,
      statusCellCoordinate: cellRef
    };
  };

  const s1StatusInfo = parseOperatorSessionStatus(
    s1StatusCsv,
    'R188',
    dryerSesi1,
    rjBasahSesi1,
    prevTab?.sesiList?.find((s) => s.sesi === 1)
  );
  const s2StatusInfo = parseOperatorSessionStatus(
    s2StatusCsv,
    'R253',
    dryerSesi2,
    rjBasahSesi2,
    prevTab?.sesiList?.find((s) => s.sesi === 2)
  );
  const s3StatusInfo = parseOperatorSessionStatus(
    s3StatusCsv,
    'R318',
    dryerSesi3,
    rjBasahSesi3,
    prevTab?.sesiList?.find((s) => s.sesi === 3)
  );

  // Evaluasi Apakah Partai Tuntas dalam 1 Sesi (WAJIB sudah dicentang SELESAI oleh operator di Sesi 1 & tidak ada sisa besar Rj Basah)
  const isSesi1CompleteAll =
    dryerSesi1 > 0 &&
    s1StatusInfo.status === 'selesai' &&
    s1StatusInfo.isChecked === true &&
    rjBasahSesi2 === 0 &&
    dryerSesi2 === 0 &&
    (rjBasahSesi1 === 0 || totalRjBasah <= rjBasahSesi1 + 50);
  const isPartaiHabisDiSesi1 = isSesi1CompleteAll;

  // Jika habis di Sesi 1, tanggal selesai adalah tanggal Sesi 1 (bukan tanggal Sesi 2 yang tidak pernah berjalan)
  if (isPartaiHabisDiSesi1) {
    tanggalSelesai = tanggalRajang && tanggalRajang !== 'Belum Tercatat' ? tanggalRajang : (tanggalMulai || '');
  }

  // 4. Bangun Daftar Sesi Dryer
  // Sesi 1 selalu ada
  const sesiList: DhpSesiDryer[] = [
    {
      sesi: 1,
      label: 'Sesi 1 (Dryer Pertama)',
      tanggal: tanggalRajang && tanggalRajang !== 'Belum Tercatat' ? tanggalRajang : tanggalMulai,
      rjBasah: (rjBasahSesi2 > 0) ? (rjBasahSesi1 || round1(totalRjBasah - rjBasahSesi2 - rjBasahSesi3)) : (totalRjBasah > 0 ? totalRjBasah : rjBasahSesi1),
      hasilDryer: dryerSesi1 || totalRjKering,
      koliRjBasah: s1KoliRjBasah || koliRjBasah,
      koliHasilDryer: (dryerSesi1 || totalRjKering) > 0 ? (s1KoliDryer || koliRjKering) : 0,
      kaDry: kaDryer1 ?? kaDryRata,
      susutDryerKg: susutDryerSesi1Kg || (totalRjBasah > 0 && totalRjKering > 0 ? round1(totalRjBasah - totalRjKering) : 0),
      susutDryerPct: susutDryerSesi1Pct || (totalRjBasah > 0 && totalRjKering > 0 ? round2(((totalRjBasah - totalRjKering) / totalRjBasah) * 100) : 0),
      debuKg: s1DebuKg,
      status: s1StatusInfo.status,
      rawStatusText: s1StatusInfo.rawStatusText,
      isChecked: s1StatusInfo.isChecked,
      statusCellCoordinate: s1StatusInfo.statusCellCoordinate,
      dryerParams: dryerParamsSesi1
    }
  ];

  // Sesi 2 hanya dimasukkan jika partai belum habis di Sesi 1 dan memang ada data / proses fisik Sesi 2
  const hasSesi2 = !isPartaiHabisDiSesi1 && (
    rjBasahSesi2 > 0 || 
    dryerSesi2 > 0 || 
    (totalRjBasah > rjBasahSesi1 + 50 && rjBasahSesi1 > 0 && gldKering > 0)
  );

  if (hasSesi2) {
    sesiList.push({
      sesi: 2,
      label: 'Sesi 2 (Dryer Kedua)',
      tanggal: tanggalSelesai !== tanggalMulai ? tanggalSelesai : (tanggalRajang || tanggalMulai),
      rjBasah: rjBasahSesi2,
      hasilDryer: dryerSesi2,
      koliRjBasah: s2KoliRjBasah,
      koliHasilDryer: dryerSesi2 > 0 ? s2KoliDryer : 0,
      kaDry: kaDryer2,
      susutDryerKg: susutDryerSesi2Kg,
      susutDryerPct: susutDryerSesi2Pct,
      debuKg: s2DebuKg,
      status: s2StatusInfo.status,
      rawStatusText: s2StatusInfo.rawStatusText,
      isChecked: s2StatusInfo.isChecked,
      statusCellCoordinate: s2StatusInfo.statusCellCoordinate,
      dryerParams: dryerParamsSesi2
    });
  }

  // Sesi 3 hanya ada jika memiliki data fisik riil
  const hasSesi3 = !isPartaiHabisDiSesi1 && (
    rjBasahSesi3 > 0 || 
    dryerSesi3 > 0
  );
  if (hasSesi3) {
    sesiList.push({
      sesi: 3,
      label: 'Sesi 3 (Dryer Ketiga)',
      tanggal: tanggalSelesai || tanggalMulai,
      rjBasah: rjBasahSesi3,
      hasilDryer: dryerSesi3,
      koliRjBasah: s3KoliRjBasah,
      koliHasilDryer: dryerSesi3 > 0 ? s3KoliDryer : 0,
      kaDry: kaDryer3,
      susutDryerKg: susutDryerSesi3Kg,
      susutDryerPct: susutDryerSesi3Pct,
      debuKg: s3DebuKg,
      status: s3StatusInfo.status,
      rawStatusText: s3StatusInfo.rawStatusText,
      isChecked: s3StatusInfo.isChecked,
      statusCellCoordinate: s3StatusInfo.statusCellCoordinate,
      dryerParams: dryerParamsSesi3
    });
  }

  const physicsValidation = validateCengkehPhysics({
    gldKering,
    totalRjBasah,
    totalRjKering,
    totalSusutPct,
    statusDropdown: statusDropdownKertasKerja
  });

  // 5. Penentuan Status Partai Awal dengan Final Readiness Gate Ketat:
  // WAJIB: Dropdown Susut Akhir + Seluruh Sesi Dryer Aktif dicentang SELESAI (Q188/Q253/Q318) + Tidak ada sisa besar Rj Basah belum di-dryer
  const activeDryerSessions = sesiList.filter((s) => s.sesi === 1 || s.rjBasah > 0 || s.hasilDryer > 0);
  const allSessionsSelesai =
    activeDryerSessions.length > 0 &&
    activeDryerSessions.some((s) => s.hasilDryer > 0) &&
    activeDryerSessions.every((s) => s.status === 'selesai' && s.isChecked === true);
  const massComplete =
    totalRjBasah <= 0 ||
    totalRjBasahAkumulasi <= 0 ||
    (totalRjBasah - totalRjBasahAkumulasi <= 50);

  let status: 'selesai' | 'berjalan' | 'kosong' = 'kosong';
  let catatanStatus = 'Kertas kerja masih kosong / belum ada penimbangan.';

  if (gldKering > 0) {
    if (isSusutAkhir && totalRjKering > 0 && allSessionsSelesai && massComplete) {
      status = 'selesai';
      catatanStatus = `Partai dinyatakan habis & dicentang SELESAI oleh operator (Kolom Q: "Susut Akhir"). Siap dikirim ke Rekap Susut (${totalSusutPct}% total susut).`;
    } else if (statusDropdownKertasKerja === 'Susut Sementara' || statusDropdownKertasKerja === 'Perkiraan Susut Sementara') {
      status = 'berjalan';
      catatanStatus = `Proses sedang berjalan (Kolom Q: "${statusDropdownKertasKerja}"). Belum dinyatakan habis oleh operator.`;
    } else if (!allSessionsSelesai) {
      const pendingCoords = activeDryerSessions
        .filter((s) => !(s.status === 'selesai' && s.isChecked === true))
        .map((s) => `${s.label} (${s.statusCellCoordinate || 'R188'}: ${s.rawStatusText || 'Progress..'})`)
        .join(', ');
      status = 'berjalan';
      catatanStatus = `Penimbangan Dryer masih berjalan — menunggu centang SELESAI operator pada: ${pendingCoords || 'Sesi 1 (R188)'}.`;
    } else if (!massComplete) {
      status = 'berjalan';
      catatanStatus = `Sebagian Rajang Basah (${formatDec1(round1(totalRjBasah - totalRjBasahAkumulasi))} Kg) belum masuk sesi Dryer berikutnya.`;
    } else {
      status = 'berjalan';
      catatanStatus = `Proses sedang berjalan. Gelondong Kering: ${formatInt(gldKering)} Kg tercatat, menunggu status "Susut Akhir" & centang SELESAI operator.`;
    }
  }

  const hasDryerValues = (dp: DhpDryerMachineParams) =>
    dp.rpmInput !== null ||
    dp.putaranCylinder !== null ||
    dp.tekananUap !== null ||
    dp.suhuCylinder !== null ||
    dp.anginHe !== null;

  const activeDryerParams: DhpDryerMachineParams = hasDryerValues(dryerParamsSesi1)
    ? dryerParamsSesi1
    : hasDryerValues(dryerParamsSesi2)
      ? dryerParamsSesi2
      : hasDryerValues(dryerParamsSesi3)
        ? dryerParamsSesi3
        : {
            rpmInput: null,
            putaranCylinder: null,
            tekananUap: null,
            suhuCylinder: null,
            anginHe: null
          };

  const tglAdmoistClean = tanggalAdmoist;
  const tglAdmoistIndo = tglAdmoistClean ? formatTanggalIndo(tglAdmoistClean) : '';
  const finalTanggalRajang = tanggalRajang || '';
  const finalTanggalMulai = (tanggalMulai && tanggalMulai !== 'Belum Tercatat') 
    ? tanggalMulai 
    : (finalTanggalRajang || tglAdmoistIndo || '-');
  const finalTanggalSelesai = (tanggalSelesai && tanggalSelesai !== 'Belum Tercatat') 
    ? tanggalSelesai 
    : finalTanggalMulai;

  return {
    id: tabName,
    namaTab: tabName,
    noLaporan: noLaporan || '-',
    tanggalMulai: finalTanggalMulai,
    tanggalSelesai: finalTanggalSelesai,
    tanggalAdmoist: tglAdmoistClean,
    tanggalRajang: finalTanggalRajang || 'Belum Tercatat',
    tanggalDryer: finalTanggalSelesai,
    jenis: jenis || 'Manado Grade A',
    mesin: mesin || 'RC 4',
    gldKering,
    koliGld,
    kaGld: kaPraRendam,
    totalRjBasah,
    koliRjBasah,
    rjBasahBruto,
    rjBasahTarra,
    sisaGldBelumRajangKg,
    sisaGldBelumRajangPct,
    timbanganItems,
    hasilAkhirRajangBasahQ297: totalRjBasahQ297,
    hasilAkhirDryerR297: totalDryerR297,
    totalRjKering,
    koliRjKering,
    kaDryRata,
    selisihKg,
    selisihPct,
    susutDryerKg: totalSusutDryerKg,
    susutDryerPct: totalSusutDryerPct,
    totalSusutKg: totalSusutAkhirSheet > 0 ? totalSusutAkhirSheet : totalSusutKg,
    totalSusutPct,
    totalDebuKg,
    debuPct,
    riilSusutPct,
    status,
    catatanStatus,
    statusDropdownKertasKerja,
    isSusutAkhir,
    physicsValidation,
    dryerParams: activeDryerParams,
    sesiList,
    qc: {
      uapBar,
      admoistRpm,
      airLpm,
      kaPraRendam,
      mesin,
      pengering
    },
    jalurSilo,
    rawFetchedAt: new Date().toISOString()
  };
}

async function fetchSourceHasilDryerStatusSafe(
  spreadsheetId: string = getDhpSpreadsheetId()
): Promise<{ ok: boolean; data: Record<string, { status: 'Proses' | 'OFF'; sesiAktif: string[] }> }> {
  const result: Record<string, { status: 'Proses' | 'OFF'; sesiAktif: string[] }> = {
    'PARTAI 1': { status: 'OFF', sesiAktif: [] },
    'PARTAI 2': { status: 'OFF', sesiAktif: [] },
    'PARTAI 3': { status: 'OFF', sesiAktif: [] },
    'PARTAI 4': { status: 'OFF', sesiAktif: [] },
    'PARTAI 5': { status: 'OFF', sesiAktif: [] }
  };

  try {
    const gvizUrl = `https://docs.google.com/spreadsheets/d/${spreadsheetId}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent('SOURCE HASIL DRYER')}&t=${Date.now()}`;
    const csvText = await fetchCsvWithRetry(gvizUrl, { required: true, isFullSheet: false, retries: 2, timeoutMs: 10000 });
    const lines = csvText.split('\n');

    lines.forEach((l) => {
      // Periksa baris sesi partai I s/d V
      const isProses = l.includes('"Proses"') || l.includes(';Proses') || l.includes(',Proses');

      if (l.includes('PARTAI V SESI')) {
        if (isProses) {
          result['PARTAI 5'].status = 'Proses';
          result['PARTAI 5'].sesiAktif.push(l.split(',')[1]?.replace(/"/g, '').trim() || 'Sesi V');
        }
      } else if (l.includes('PARTAI IV SESI')) {
        if (isProses) {
          result['PARTAI 4'].status = 'Proses';
          result['PARTAI 4'].sesiAktif.push(l.split(',')[1]?.replace(/"/g, '').trim() || 'Sesi IV');
        }
      } else if (l.includes('PARTAI III SESI')) {
        if (isProses) {
          result['PARTAI 3'].status = 'Proses';
          result['PARTAI 3'].sesiAktif.push(l.split(',')[1]?.replace(/"/g, '').trim() || 'Sesi III');
        }
      } else if (l.includes('PARTAI II SESI')) {
        if (isProses) {
          result['PARTAI 2'].status = 'Proses';
          result['PARTAI 2'].sesiAktif.push(l.split(',')[1]?.replace(/"/g, '').trim() || 'Sesi II');
        }
      } else if (l.includes('PARTAI I SESI')) {
        if (isProses) {
          result['PARTAI 1'].status = 'Proses';
          result['PARTAI 1'].sesiAktif.push(l.split(',')[1]?.replace(/"/g, '').trim() || 'Sesi I');
        }
      }
    });
    return { ok: true, data: result };
  } catch (err) {
    console.warn('Gagal membaca SOURCE HASIL DRYER:', err);
    return { ok: false, data: result };
  }
}

/**
 * Fetch dan Parse status harian dari Tab SOURCE HASIL DRYER (Cell I14:I28)
 */
export async function fetchSourceHasilDryerStatus(
  spreadsheetId: string = getDhpSpreadsheetId()
): Promise<Record<string, { status: 'Proses' | 'OFF'; sesiAktif: string[] }>> {
  const { data } = await fetchSourceHasilDryerStatusSafe(spreadsheetId);
  return data;
}

/**
 * Fetch seluruh Tab Partai (Partai 1 s/d 5) dengan In-Flight Deduplication, Staggered Waves, & Stale-While-Revalidate
 */
export async function fetchAllDhpPartai(spreadsheetId: string = getDhpSpreadsheetId()): Promise<DhpPartaiData[]> {
  const existingInFlight = inFlightFetchAllMap.get(spreadsheetId);
  if (existingInFlight) {
    return existingInFlight;
  }

  const runFetch = async (): Promise<DhpPartaiData[]> => {
    const prevCached = getCachedDhpPartai() || [];
    const prevMap = new Map<string, DhpPartaiData>(prevCached.map((p) => [p.id, p]));
    const failedTabs: string[] = [];

    const makeFallbackPartai = (tab: string): DhpPartaiData => ({
      id: tab,
      namaTab: tab,
      noLaporan: '-',
      tanggalMulai: '-',
      tanggalSelesai: '-',
      jenis: '-',
      mesin: '-',
      gldKering: 0,
      koliGld: 0,
      kaGld: null,
      totalRjBasah: 0,
      totalRjKering: 0,
      koliRjKering: 0,
      kaDryRata: null,
      selisihKg: 0,
      selisihPct: 0,
      susutDryerKg: 0,
      susutDryerPct: 0,
      totalSusutKg: 0,
      totalSusutPct: 0,
      totalDebuKg: null,
      debuPct: null,
      riilSusutPct: null,
      status: 'kosong' as const,
      catatanStatus: 'Tab tidak ditemukan atau belum terisi.',
      statusDropdownKertasKerja: '',
      isSusutAkhir: false,
      sourceDryerStatus: 'OFF' as const,
      dryerParams: {
        rpmInput: null,
        putaranCylinder: null,
        tekananUap: null,
        suhuCylinder: null,
        anginHe: null
      },
      sesiList: [],
      qc: {
        uapBar: null,
        admoistRpm: null,
        airLpm: null,
        kaPraRendam: null,
        mesin: '-',
        pengering: '-'
      },
      rawFetchedAt: new Date().toISOString(),
      isStaleFallback: true
    });

    const fetchTabSafe = async (tab: string): Promise<DhpPartaiData> => {
      const prevTab = prevMap.get(tab);
      try {
        return await fetchDhpPartai(spreadsheetId, tab, prevTab);
      } catch (err) {
        console.warn(`Gagal memuat ${tab} (mempertahankan data terakhir jika tersedia):`, err);
        failedTabs.push(tab);
        if (prevTab && (prevTab.gldKering > 0 || prevTab.totalRjBasah > 0 || prevTab.status !== 'kosong')) {
          return {
            ...prevTab,
            isStaleFallback: true
          };
        }
        return makeFallbackPartai(tab);
      }
    };

    // Gelombang 1: SOURCE HASIL DRYER + PARTAI 1 + PARTAI 2 (~9 request total)
    const [sourceRes, p1, p2] = await Promise.all([
      fetchSourceHasilDryerStatusSafe(spreadsheetId),
      fetchTabSafe(DHP_TABS[0]),
      fetchTabSafe(DHP_TABS[1])
    ]);

    // Jeda ringan 150ms agar Google Sheets & browser HP tidak mengalami burst rate-limit
    await new Promise((resolve) => setTimeout(resolve, 150));

    // Gelombang 2: PARTAI 3 + PARTAI 4 (~8 request total)
    const [p3, p4] = await Promise.all([
      fetchTabSafe(DHP_TABS[2]),
      fetchTabSafe(DHP_TABS[3])
    ]);

    // Jeda ringan 150ms sebelum Gelombang 3
    await new Promise((resolve) => setTimeout(resolve, 150));

    // Gelombang 3: PARTAI 5 (~4 request total)
    const p5 = await fetchTabSafe(DHP_TABS[4]);

    const sourceStatusMap = sourceRes.data;
    const partaiDataList = [p1, p2, p3, p4, p5];

    // Evaluasi Logika Hybrid 3-State dengan proteksi anti-reset saat transient failure
    const hybridResults = partaiDataList.map((p) => {
      const prevTab = prevMap.get(p.id);
      const srcStatus: 'Proses' | 'OFF' = sourceRes.ok
        ? (sourceStatusMap[p.id]?.status || 'OFF')
        : (prevTab?.sourceDryerStatus || 'OFF');
      const isTodayActive = sourceRes.ok
        ? srcStatus === 'Proses'
        : (prevTab?.isTodayActive ?? srcStatus === 'Proses');

      // Jika tab ini memakai fallback cache karena gagal fetch, pertahankan metrik & status terakhirnya
      if (p.isStaleFallback && p.gldKering > 0) {
        return {
          ...p,
          sourceDryerStatus: srcStatus,
          isTodayActive
        };
      }

      const isSusutAkhir = p.isSusutAkhir || p.statusDropdownKertasKerja === 'Susut Akhir (Gld Kering-Rj. Kering)';
      const isSusutSementara = p.statusDropdownKertasKerja === 'Susut Sementara' || p.statusDropdownKertasKerja === 'Perkiraan Susut Sementara';

      const activeSessions = (p.sesiList || []).filter((s) => s.sesi === 1 || s.rjBasah > 0 || s.hasilDryer > 0);
      const allSessionsSelesai =
        activeSessions.length > 0 &&
        activeSessions.some((s) => s.hasilDryer > 0) &&
        activeSessions.every((s) => s.status === 'selesai' && s.isChecked === true);
      const sumSesiRjBasah = activeSessions.reduce((acc, s) => acc + (s.rjBasah || 0), 0);
      const massComplete =
        p.totalRjBasah <= 0 ||
        sumSesiRjBasah <= 0 ||
        (p.totalRjBasah - sumSesiRjBasah <= 50);
      const sourceDryerOff = sourceRes.ok ? srcStatus === 'OFF' : (prevTab?.sourceDryerStatus === 'OFF');
      const physicsValid = Boolean(p.gldKering > 0 && p.totalRjKering > 0 && !p.physicsValidation?.quarantined);

      const blockingReasons: string[] = [];
      if (p.gldKering <= 0) blockingReasons.push('Gelondong Kering belum ditimbang');
      if (p.totalRjKering <= 0) blockingReasons.push('Hasil akhir Dryer belum tercatat');
      if (!isSusutAkhir) {
        blockingReasons.push(
          isSusutSementara
            ? `Dropdown masih "${p.statusDropdownKertasKerja}" (belum Susut Akhir)`
            : 'Dropdown status belum diset ke "Susut Akhir (Gld Kering-Rj. Kering)"'
        );
      }
      if (!allSessionsSelesai) {
        const pending = activeSessions
          .filter((s) => !(s.status === 'selesai' && s.isChecked === true))
          .map((s) => `Sesi ${s.sesi} (${s.statusCellCoordinate || 'R188'}: ${s.rawStatusText || 'Progress..'})`);
        blockingReasons.push(
          pending.length > 0
            ? `Belum dicentang SELESAI oleh operator: ${pending.join(', ')}`
            : 'Belum ada sesi Dryer yang dicentang SELESAI'
        );
      }
      if (!massComplete) {
        blockingReasons.push(`Masih ada sisa Rajang Basah (${formatDec1(round1(p.totalRjBasah - sumSesiRjBasah))} Kg) yang belum masuk Dryer`);
      }
      if (p.physicsValidation?.quarantined) {
        blockingReasons.push(p.physicsValidation.reason || 'Ditahan Karantina Fisika (Layer 2)');
      }

      // Catatan: Tab SOURCE HASIL DRYER kolom I ("Proses"/"OFF") berbasis rumus tanggal hari ini (TODAY()),
      // sehingga tetap "Proses" sepanjang hari kalender meskipun operator sudah selesai & mencentang SELESAI.
      // Karena itu pengunci final ditentukan oleh 4 syarat operasional otoritatif di bawah ini:
      const readyToDispatch =
        isSusutAkhir &&
        allSessionsSelesai &&
        massComplete &&
        physicsValid;

      let status: 'selesai' | 'berjalan' | 'kosong' = 'kosong';
      let catatanStatus = '';

      if (p.gldKering > 0) {
        if (readyToDispatch) {
          status = 'selesai';
          catatanStatus = `Tuntas & Terverifikasi (Susut Akhir + Centang SELESAI Operator + Massa & Fisika Valid). Siap dibukukan ke Rekap Susut (${p.totalSusutPct}% total susut).`;
        } else {
          status = 'berjalan';
          catatanStatus = blockingReasons.length > 0
            ? `Belum siap kirim: ${blockingReasons[0]}.`
            : `Proses sedang berjalan. Gld Kering: ${formatInt(p.gldKering)} Kg.`;
        }
      } else if (isTodayActive) {
        status = 'berjalan';
        catatanStatus = `Terjadwal aktif hari ini (SOURCE HASIL DRYER: "Proses"). Menunggu penimbangan bahan awal Gelondong Kering.`;
      } else {
        status = 'kosong';
        catatanStatus = `Kertas kerja masih kosong (SOURCE HASIL DRYER: "OFF").`;
      }

      return {
        ...p,
        status,
        catatanStatus,
        statusDropdownKertasKerja: p.statusDropdownKertasKerja,
        isSusutAkhir,
        physicsValidation: p.physicsValidation,
        readinessChecks: {
          isSusutAkhir,
          allSessionsSelesai,
          sourceDryerOff,
          massComplete,
          physicsValid,
          readyToDispatch,
          blockingReasons
        },
        sourceDryerStatus: srcStatus,
        isTodayActive
      };
    });

    lastDhpFetchReport = {
      fetchedAt: new Date().toISOString(),
      failedTabs,
      sourceDryerFailed: !sourceRes.ok,
      usedCacheFallback: failedTabs.length > 0 || !sourceRes.ok
    };

    // Jangan pernah menimpa cache localStorage yang valid jika seluruh request tab gagal bersamaan
    const anyTabLive = failedTabs.length < DHP_TABS.length;
    if (anyTabLive || prevCached.length === 0) {
      saveCachedDhpPartai(hybridResults);
    }

    return hybridResults;
  };

  const promise = runFetch().finally(() => {
    inFlightFetchAllMap.delete(spreadsheetId);
  });
  inFlightFetchAllMap.set(spreadsheetId, promise);
  return promise;
}

/**
 * Kirim Data Partai Tuntas ke Google Sheets Master Rekap (DATA PROSES CKH)
 */
export async function pushDhpToMasterSheet(
  partai: DhpPartaiData,
  userRole: string,
  execUrl: string,
  masterSpreadsheetId: string = DEFAULT_MASTER_SPREADSHEET_ID
): Promise<{ success: boolean; message: string; responseData?: any }> {
  if (partai.gldKering <= 0) {
    throw new Error('Gagal: Gelondong Kering masih 0 Kg. Data belum siap dikirim.');
  }

  // Layer 2 Physics Sanity Guard: Cegah pengiriman data yang dikarantina
  const physicsCheck = validateCengkehPhysics({
    gldKering: partai.gldKering,
    totalRjBasah: partai.totalRjBasah,
    totalRjKering: partai.totalRjKering,
    totalSusutPct: partai.totalSusutPct,
    statusDropdown: partai.statusDropdownKertasKerja
  });
  if (physicsCheck.quarantined) {
    throw new Error(`Pengiriman Ditolak (Karantina Fisika): ${physicsCheck.reason}`);
  }

  // Ekstraksi Hari, Tanggal, Bulan, dan Tahun dari Tanggal Proses Admoist resmi (Kolom B DATA PROSES CKH: TANGGAL PROSES ADMOIST)
  const tglStr = formatHariTanggalAdmoist(partai.tanggalAdmoist, partai.id);

  const now = new Date();
  const monthNamesIndo = [
    'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
    'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
  ];
  let bulan = monthNamesIndo[now.getMonth()];
  let tahun = String(now.getFullYear());

  const parts = tglStr.match(/(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/);
  if (parts) {
    bulan = parts[2];
    tahun = parts[3];
  }

  // Format angka ke format lokal Indonesia sesuai standar Google Sheets Master (singleton)
  const formatKgSheet = (n: number) => formatDec1(n);
  const formatPctSheet = (n: number) => `${formatDec2(n)}%`;
  // Kolom F & L wajib berupa ANGKA MURNI (tanpa teks " Mc") agar Format Angka Kustom Sheet menampilkan "Mc" secara otomatis
  // dan rumus di Tab FILTER DATA / DASHBOARD tetap membaca sebagai tipe numerik.
  const kaGldNumeric = partai.kaGld !== null && !isNaN(partai.kaGld) && partai.kaGld > 0 ? round2(partai.kaGld) : null;
  const kaDryNumeric = partai.kaDryRata !== null && !isNaN(partai.kaDryRata) && partai.kaDryRata > 0 ? round2(partai.kaDryRata) : null;

  // 18 Kolom Baris Resmi DATA PROSES CKH (Col A s/d Col R)
  const rowData = [
    '', // Col A (Kosong)
    tglStr, // Col B: Hari, Tanggal
    bulan,  // Col C: Bulan
    tahun,  // Col D: Tahun
    partai.jenis, // Col E: Jenis Cengkeh
    kaGldNumeric ?? '', // Col F: K. AIR GLD (angka murni, satuan Mc dari Format Angka Kustom Sheet)
    formatKgSheet(partai.gldKering), // Col G: GLD KERING
    formatKgSheet(partai.totalRjBasah), // Col H: RJ. BASAH
    formatKgSheet(partai.selisihKg), // Col I: SELISIH (Kg)
    formatPctSheet(partai.selisihPct), // Col J: SELISIH (%)
    formatKgSheet(partai.totalRjKering), // Col K: RJ. KERING
    kaDryNumeric ?? '', // Col L: K. AIR DRY (angka murni, satuan Mc dari Format Angka Kustom Sheet)
    formatKgSheet(partai.susutDryerKg), // Col M: SUSUT (Kg)
    formatPctSheet(partai.susutDryerPct), // Col N: SUSUT (%)
    formatKgSheet(partai.totalSusutKg), // Col O: T. SUSUT (Kg)
    formatPctSheet(partai.totalSusutPct), // Col P: T. SUSUT (%)
    partai.jalurSilo || 'Manual', // Col Q: JALUR PROSES ('Silo' atau 'Manual')
    partai.totalDebuKg !== null && partai.totalDebuKg !== undefined ? formatDec1(partai.totalDebuKg) : '' // Col R: Debu (Kg)
  ];

  // Data input murni yang boleh ditulis ke Google Sheet (Kolom B, E, F, G, H, K, L, Q, R)
  // Kolom C, D, I, J, M, N, O, P, S, T adalah FORMULA SHEET yang DILINDUNGI & TIDAK BOLEH DITIMPA
  const inputData = {
    colB_tanggal: tglStr,
    colE_jenis: partai.jenis,
    colF_kaGld: kaGldNumeric,
    colG_gldKering: partai.gldKering,
    colH_rjBasah: partai.totalRjBasah,
    colK_rjKering: partai.totalRjKering,
    colL_kaDry: kaDryNumeric,
    colQ_jalurProses: partai.jalurSilo || 'Manual',
    colR_debuKg: partai.totalDebuKg ?? null
  };

  const payload = {
    action: 'syncDhpToRekap',
    spreadsheetId: masterSpreadsheetId,
    sheet: DEFAULT_MASTER_SHEET_NAME,
    partaiId: partai.id,
    noLaporan: partai.noLaporan,
    userRole,
    inputData,
    protectedFormulaColumns: ['C', 'D', 'I', 'J', 'M', 'N', 'O', 'P', 'S', 'T'],
    row: rowData, // Kompatibilitas mundur
    partaiSummary: {
      gldKering: partai.gldKering,
      totalRjBasah: partai.totalRjBasah,
      totalRjKering: partai.totalRjKering,
      totalSusutKg: partai.totalSusutKg,
      totalSusutPct: partai.totalSusutPct,
      debuKg: partai.totalDebuKg ?? null,
      jalurSilo: partai.jalurSilo || 'Manual',
      qc: partai.qc
    }
  };

  try {
    const { targetUrl, usedProxyBypass } = resolveStaticSafeGasUrl(execUrl);
    if (usedProxyBypass) {
      markStaticHostingMode();
    }

    let res = await fetch(targetUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8' // Hindari CORS preflight gagal pada Google Apps Script
      },
      body: JSON.stringify(payload)
    });

    let resText = await res.text();

    // Deteksi jika respon berupa HTML (hanya fallback ke DEFAULT_EXEC_URL jika berasal dari rute proxy internal /api/*)
    if (isHtmlResponse(res, resText)) {
      markStaticHostingMode();
      if ((usedProxyBypass || isInternalApiUrl(execUrl)) && targetUrl !== DEFAULT_EXEC_URL) {
        console.warn('[Cloudflare Fallback] pushDhpToMasterSheet menerima respon text/html dari endpoint proxy. Melakukan direct fallback POST ke DEFAULT_EXEC_URL...');
        res = await fetch(DEFAULT_EXEC_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'text/plain;charset=utf-8'
          },
          body: JSON.stringify(payload)
        });
        resText = await res.text();
      }
    }

    let resJson: any = null;
    try {
      resJson = JSON.parse(resText);
    } catch {
      // response is not JSON
    }

    if (!res.ok) {
      if (res.status === 404) {
        throw new Error(
          `HTTP 404 (Endpoint GAS Tidak Ditemukan / Tidak Aktif): URL Web App Google Apps Script (${targetUrl.slice(0, 60)}...) sudah tidak aktif atau belum di-deploy di Spreadsheet Master. Buka Pusat Integrasi GAS -> salin Kode.gs ke Ekstensi > Apps Script -> Deploy sebagai Web App (Siapa saja / Anyone) -> simpan URL /exec barunya.`
        );
      }
      throw new Error(`HTTP Error (${res.status} ${res.statusText}): Gagal menghubungi endpoint GAS.`);
    }

    if (!resJson || typeof resJson !== 'object') {
      throw new Error(
        `Endpoint GAS tidak mengembalikan JSON yang valid. Respons yang diterima adalah halaman HTML/Teks (kemungkinan URL deployment belum disetel hak akses 'Siapa saja / Anyone', atau script belum dipasang sebagai Web App di Ekstensi > Apps Script).`
      );
    }

    if (resJson.status === 'error') {
      throw new Error(resJson.message || 'Server Google Apps Script menolak pembukuan data.');
    }

    const logEntry: DhpSyncLog = {
      id: 'dhp-log-' + Date.now(),
      partai: partai.namaTab,
      noLaporan: partai.noLaporan,
      tanggalProses: tglStr,
      jenis: partai.jenis,
      gldKering: partai.gldKering,
      rjBasah: partai.totalRjBasah,
      rjKering: partai.totalRjKering,
      totalSusutKg: partai.totalSusutKg,
      totalSusutPct: partai.totalSusutPct,
      debuKg: partai.totalDebuKg ?? null,
      waktuKirim: formatWibDateTime(),
      pengirim: userRole,
      status: 'sukses',
      pesan: resJson?.message || 'Data partai berhasil dibukukan ke Rekap Master.'
    };
    saveDhpSyncLog(logEntry);

    return {
      success: true,
      message: logEntry.pesan,
      responseData: resJson
    };
  } catch (err: any) {
    const logEntry: DhpSyncLog = {
      id: 'dhp-log-' + Date.now(),
      partai: partai.namaTab,
      noLaporan: partai.noLaporan,
      tanggalProses: tglStr,
      jenis: partai.jenis,
      gldKering: partai.gldKering,
      rjBasah: partai.totalRjBasah,
      rjKering: partai.totalRjKering,
      totalSusutKg: partai.totalSusutKg,
      totalSusutPct: partai.totalSusutPct,
      debuKg: partai.totalDebuKg ?? null,
      waktuKirim: formatWibDateTime(),
      pengirim: userRole,
      status: 'gagal',
      pesan: err.message || 'Gagal mengirim ke endpoint GAS'
    };
    saveDhpSyncLog(logEntry);
    throw err;
  }
}

/**
 * Script Lengkap Google Apps Script: IntegrasiDHP.gs
 * Standar Arsitektur 5-Layer Defense sesuai referensi ekosistem PP1
 */
export const INTEGRASI_DHP_GAS_CODE = String.raw`/**
 * =========================================================================
 * GOOGLE APPS SCRIPT: INTEGRASI DHP CENGKEH (2 ARAH, 5-LAYER DEFENSE)
 * File Target di Google Apps Script Editor: IntegrasiDHP.gs
 * Divisi Produksi I - PT Batu Karang
 * =========================================================================
 * 
 * Sheet Sumber : DHP CENGKEH (${DEFAULT_DHP_SPREADSHEET_ID})
 * Sheet Tujuan : REKAP SUSUT PROSES CENGKEH (${DEFAULT_MASTER_SPREADSHEET_ID})
 * Target Tab   : DATA PROSES CKH
 * 
 * STANDAR ARSITEKTUR 5-LAYER DEFENSE & OPTIMASI OPERASIONAL:
 * - Layer 1 (Non-Destructive Zero Guard): Menolak data yang masih 0 Kg atau dryer belum tuntas.
 * - Layer 2 (Physics & Mass-Balance Boundary): Memverifikasi selisih dan susut dalam batas wajar pabrik.
 * - Layer 3 (Cross-Day Duplicate Shield & Idempotency Key): Mencegah double-input nomor laporan & tanggal sama.
 * - Layer 4 (Audit Logging & Timestamp): Mencatat riwayat pengiriman ke tab AUDIT_LOG_INTEGRASI.
 * - Layer 5 (Atomic Append Row): Menulis 1 baris resmi secara terkunci ke DATA PROSES CKH.
 */

var DHP_SOURCE_SPREADSHEET_ID = "${DEFAULT_DHP_SPREADSHEET_ID}";
var MASTER_TARGET_SPREADSHEET_ID = "${DEFAULT_MASTER_SPREADSHEET_ID}";
var MASTER_TARGET_SHEET_NAME = "DATA PROSES CKH";

/**
 * Handle HTTP GET - Testing & Penarikan Data Server-Side
 */
function handleDhpGet(e) {
  var action = (e && e.parameter && e.parameter.action) || "pingDhp";
  
  if (action === "pingDhp") {
    return ContentService.createTextOutput(JSON.stringify({
      status: "success",
      service: "Integrasi DHP Cengkeh",
      version: "v1.2-5Layer",
      sourceId: DHP_SOURCE_SPREADSHEET_ID,
      targetId: MASTER_TARGET_SPREADSHEET_ID,
      timestamp: new Date().toISOString()
    })).setMimeType(ContentService.MimeType.JSON);
  }
  
  return null;
}

/**
 * Handle HTTP POST - Eksekusi Sinkronisasi 5-Layer Defense (Multi-Day Cengkeh Ready)
 */
function handleDhpPost(e) {
  var lock = LockService.getScriptLock();
  var hasLock = false;
  
  try {
    var contents = e.postData && e.postData.contents ? JSON.parse(e.postData.contents) : {};
    var action = contents.action || "";
    
    if (action !== "syncDhpToRekap" && action !== "appendRow") {
      return null; // Teruskan ke handler utama jika bukan aksi DHP
    }

    // CONCURRENCY GUARD: Tunggu hingga 15 detik jika ada request bersamaan
    hasLock = lock.tryLock(15000);
    if (!hasLock) {
      return createJsonResponse({
        status: "error",
        layer: "Layer 4 (LockService Concurrency Guard)",
        message: "Server sedang sibuk memproses transaksi lain. Silakan coba 5-10 detik lagi."
      });
    }
    
    // Ekstraksi data input dari payload terstruktur atau row fallback
    var inputData = contents.inputData || {};
    var row = contents.row || [];

    var tglBaru = String(inputData.colB_tanggal || row[1] || "").trim();
    var jenisBaru = String(inputData.colE_jenis || row[4] || "").trim();
    // Konversi Kadar Air (Kolom F & L) ke ANGKA MURNI (tanpa satuan "Mc") agar tidak tersimpan sebagai teks
    var rawKaGld = inputData.colF_kaGld !== undefined ? inputData.colF_kaGld : row[5];
    var rawKaDry = inputData.colL_kaDry !== undefined ? inputData.colL_kaDry : row[11];
    var kaGldNum = parseIndoNumGas_(rawKaGld);
    kaGldNum = kaGldNum > 0 ? Math.round(kaGldNum * 100) / 100 : null;
    var kaDryNum = parseIndoNumGas_(rawKaDry);
    kaDryNum = kaDryNum > 0 ? Math.round(kaDryNum * 100) / 100 : null;
    var jalurProses = String(inputData.colQ_jalurProses || row[16] || "Manual").trim();
    var rawDebuKg = inputData.colR_debuKg !== undefined ? inputData.colR_debuKg : row[17];
    var debuKgNum = null;
    if (rawDebuKg !== null && rawDebuKg !== undefined && rawDebuKg !== "") {
      var parsedDebuVal = typeof rawDebuKg === "number"
        ? rawDebuKg
        : parseFloat(String(rawDebuKg).replace(/[^\d.,-]/g, "").replace(/\./g, "").replace(/,/g, "."));
      if (!isNaN(parsedDebuVal) && parsedDebuVal >= 0) {
        debuKgNum = Math.round(parsedDebuVal * 10) / 10;
      }
    }
    
    var gldKeringNum = Number(inputData.colG_gldKering || 0);
    if (!gldKeringNum && row[6]) {
      gldKeringNum = typeof row[6] === "number" ? row[6] : parseFloat(String(row[6]).replace(/\./g, "").replace(/,/g, ".")) || 0;
    }
    var rjBasahNum = Number(inputData.colH_rjBasah || 0);
    if (!rjBasahNum && row[7]) {
      rjBasahNum = typeof row[7] === "number" ? row[7] : parseFloat(String(row[7]).replace(/\./g, "").replace(/,/g, ".")) || 0;
    }
    var rjKeringNum = Number(inputData.colK_rjKering || 0);
    if (!rjKeringNum && row[10]) {
      rjKeringNum = typeof row[10] === "number" ? row[10] : parseFloat(String(row[10]).replace(/\./g, "").replace(/,/g, ".")) || 0;
    }
    
    // LAYER 1: Non-Destructive Zero Guard
    if (gldKeringNum <= 0) {
      return createJsonResponse({
        status: "error",
        layer: "Layer 1 (Non-Destructive Zero Guard)",
        message: "Ditolak: Gelondong Kering masih 0 Kg atau belum ditimbang."
      });
    }

    // LAYER 2: Physics Sanity Guard Server-Side (Cengkeh Multi-Day)
    if (rjKeringNum > 0 && gldKeringNum > 0) {
      var susutKg = gldKeringNum - rjKeringNum;
      var susutPct = (susutKg / gldKeringNum) * 100;

      // 1. Ditolak jika susut ekstrem > 15% (typo timbangan hasil dryer)
      if (susutPct > 15.0) {
        return createJsonResponse({
          status: "error",
          layer: "Layer 2 (Physics Sanity Guard)",
          message: "Karantina Fisika: Susut ekstrem " + susutPct.toFixed(2) + "% (> 15%). Terindikasi salah ketik desimal timbangan hasil dryer."
        });
      }

      // 2. Ditolak jika susut < -3% (hasil dryer melebihi kapasitas serap uap fisik)
      if (susutPct < -3.0) {
        return createJsonResponse({
          status: "error",
          layer: "Layer 2 (Physics Sanity Guard)",
          message: "Karantina Fisika: Hasil melebihi kapasitas serap air riil cengkeh (" + susutPct.toFixed(2) + "% < -3%). Periksa timbangan."
        });
      }
    }
    
    // Buka Spreadsheet Master (Prioritas: openById lalu getActiveSpreadsheet)
    var ssMaster = null;
    var targetSpreadsheetId = contents.spreadsheetId || MASTER_TARGET_SPREADSHEET_ID;
    if (targetSpreadsheetId) {
      try {
        ssMaster = SpreadsheetApp.openById(targetSpreadsheetId);
      } catch (e) {}
    }
    if (!ssMaster) {
      try {
        ssMaster = SpreadsheetApp.getActiveSpreadsheet();
      } catch (e) {}
    }
    
    if (!ssMaster) {
      return createJsonResponse({
        status: "error",
        message: "Spreadsheet Master (" + targetSpreadsheetId + ") tidak dapat dibuka. Pastikan ID valid dan akun pemilik script memiliki izin akses."
      });
    }
    
    var sheetNameTarget = contents.sheet || MASTER_TARGET_SHEET_NAME;
    var targetSheet = ssMaster.getSheetByName(sheetNameTarget);
    if (!targetSheet) {
      var allSheets = ssMaster.getSheets();
      for (var s = 0; s < allSheets.length; s++) {
        var sName = allSheets[s].getName();
        if (sName.indexOf("DATA PROSES CKH") > -1 || sName.indexOf("PROSES CKH") > -1) {
          targetSheet = allSheets[s];
          break;
        }
      }
    }
    if (!targetSheet && ssMaster.getSheets().length > 0) {
      targetSheet = ssMaster.getSheets()[0];
    }
    
    if (!targetSheet) {
      return createJsonResponse({
        status: "error",
        message: "Sheet target '" + sheetNameTarget + "' tidak ditemukan di spreadsheet Rekap!"
      });
    }
    
    // TEMPLATE FINDER: Temukan baris riil terakhir (mengabaikan 823 baris formula template kosong)
    var actualLast = findActualLastRow_(targetSheet);
    
    // LAYER 3: Multi-Day Idempotency Key & Duplicate Shield (Tanggal Kanonik YYYY-MM-DD + Bobot Gld Kering)
    // Cek apakah data partai ini sudah pernah dicatat di baris 11 s/d actualLast
    var isDuplicate = false;
    var targetRow = -1;
    if (actualLast >= 11) {
      var scanCount = actualLast - 10;
      var existingData = targetSheet.getRange(11, 2, scanCount, 10).getValues();
      var existingDisplayB = targetSheet.getRange(11, 2, scanCount, 1).getDisplayValues();
      var tglBaruKey = normalizeIndoDateKey_(tglBaru);
      for (var i = existingData.length - 1; i >= 0; i--) {
        var exRowNum = i + 11;
        var exTglRaw = existingDisplayB[i][0] || existingData[i][0] || "";
        var exTgl = String(exTglRaw).trim();
        var exTglKey = normalizeIndoDateKey_(existingData[i][0] instanceof Date ? existingData[i][0] : exTgl);
        var exGld = parseIndoNumGas_(existingData[i][5]);  // Col G (2+5=7)
        var exRjK = parseIndoNumGas_(existingData[i][9]);  // Col K (2+9=11)
        
        var sameTgl = (tglBaruKey && exTglKey)
          ? (tglBaruKey === exTglKey)
          : (exTgl && tglBaru && (exTgl.toLowerCase() === tglBaru.toLowerCase()));
        var sameGld = (gldKeringNum > 0 && exGld > 0 && Math.abs(exGld - gldKeringNum) < 0.5);
        var sameRjK = (rjKeringNum > 0 && exRjK > 0 && Math.abs(exRjK - rjKeringNum) < 1.0);
        var isRecentRow = (actualLast - exRowNum) <= 12;
        var isCloseDate = isDateKeyClose_(tglBaruKey, exTglKey, 3);
        
        if ((sameTgl && sameGld) || (sameTgl && sameRjK) || (sameGld && sameRjK) || (sameGld && isRecentRow && isCloseDate)) {
          targetRow = exRowNum;
          isDuplicate = true;
          break;
        }
      }
    }
    
    // Baris target baru adalah baris riil berikutnya jika bukan duplikat
    if (!isDuplicate) {
      targetRow = Math.max(actualLast + 1, 11);
    }
    
    // PROTEKSI FORMULA: Jika baris target belum memiliki rumus bawaan di kolom I (misal template habis),
    // salin seluruh rumus dari baris sebelumnya (20 kolom A-T) agar formula C, D, I, J, M, N, O, P, S, T tetap aktif
    var existingFormulaI = targetSheet.getRange(targetRow, 9).getFormula();
    if (!existingFormulaI && targetRow > 11) {
      targetSheet.getRange(targetRow - 1, 1, 1, 20).copyTo(
        targetSheet.getRange(targetRow, 1, 1, 20),
        SpreadsheetApp.CopyPasteType.PASTE_FORMULA,
        false
      );
    } else if (targetRow > 11) {
      // Pastikan kolom S & T juga terwarisi rumusnya jika baris template sebelumnya sudah punya S:T tetapi targetRow belum
      var existingFormulaS = targetSheet.getRange(targetRow, 19).getFormula();
      var prevFormulaS = targetSheet.getRange(targetRow - 1, 19).getFormula();
      if (!existingFormulaS && prevFormulaS) {
        targetSheet.getRange(targetRow - 1, 19, 1, 2).copyTo(
          targetSheet.getRange(targetRow, 19, 1, 2),
          SpreadsheetApp.CopyPasteType.PASTE_FORMULA,
          false
        );
      }
    }
    
    // LAYER 5: TULIS NILAI HANYA KE KOLOM RAW DATA INPUT:
    // Kolom B (2): Hari, Tanggal
    // Kolom E (5): Jenis Cengkeh
    // Kolom F (6): K. AIR GLD
    // Kolom G (7): GLD KERING (numeric)
    // Kolom H (8): RJ. BASAH (numeric)
    // Kolom K (11): RJ. KERING (numeric)
    // Kolom L (12): K. AIR DRY
    // Kolom Q (17): JALUR PROSES ('Silo' atau 'Manual')
    // Kolom R (18): Debu (Kg) (numeric, hanya jika terisi di kertas kerja)
    // CATATAN: Kolom C, D, I, J, M, N, O, P, S, T 100% TIDAK DISENTUH KARENA BERISI FORMULA MASTER!
    targetSheet.getRange(targetRow, 2).setValue(tglBaru);
    targetSheet.getRange(targetRow, 5).setValue(jenisBaru);
    if (kaGldNum !== null) targetSheet.getRange(targetRow, 6).setValue(kaGldNum);
    targetSheet.getRange(targetRow, 7).setValue(gldKeringNum);
    targetSheet.getRange(targetRow, 8).setValue(rjBasahNum);
    targetSheet.getRange(targetRow, 11).setValue(rjKeringNum);
    if (kaDryNum !== null) targetSheet.getRange(targetRow, 12).setValue(kaDryNum);
    targetSheet.getRange(targetRow, 17).setValue(jalurProses);
    if (debuKgNum !== null) {
      targetSheet.getRange(targetRow, 18).setValue(debuKgNum);
    }
    
    // FLUSH SEGERA: Pastikan perubahan ditulis permanen ke server Google Sheets
    SpreadsheetApp.flush();
    
    // LAYER 4: Audit Logging ke Sheet AUDIT_LOG_INTEGRASI
    try {
      var auditSheet = ssMaster.getSheetByName("AUDIT_LOG_INTEGRASI");
      if (!auditSheet) {
        auditSheet = ssMaster.insertSheet("AUDIT_LOG_INTEGRASI");
        auditSheet.appendRow(["Timestamp", "Partai ID", "No Laporan", "Tanggal Proses", "Jenis", "Gld Kering", "Target Baris", "Formula Terjaga", "Operator"]);
      }
      auditSheet.appendRow([
        new Date().toISOString(),
        contents.partaiId || "PARTAI",
        contents.noLaporan || "-",
        tglBaru,
        jenisBaru,
        gldKeringNum,
        targetRow,
        "Kolom C, D, I, J, M, N, O, P, S, T Terlindungi",
        contents.userRole || "Admin"
      ]);
      SpreadsheetApp.flush();
    } catch(auditErr) {
      Logger.log("Gagal mencatat audit log: " + auditErr.toString());
    }
    
    return createJsonResponse({
      status: "success",
      message: isDuplicate 
        ? "Sukses (Anti-Duplikat Aktif): Data " + (contents.partaiId || "Partai") + " sudah tercatat di baris #" + targetRow + ". Sistem otomatis MEMPERBARUI baris #" + targetRow + " (Tanggal Admoist: " + tglBaru + ") tanpa membuat baris duplikat baru."
        : "Sukses: Data " + (contents.partaiId || "Partai") + " (" + tglBaru + ") berhasil dibukukan ke baris baru #" + targetRow + " Sheet Master.",
      appendedRow: targetRow,
      targetRow: targetRow,
      isUpdate: isDuplicate,
      partaiId: contents.partaiId,
      timestamp: new Date().toISOString()
    });
    
  } catch (err) {
    return createJsonResponse({
      status: "error",
      message: "Server GAS Exception: " + err.toString()
    });
  } finally {
    if (hasLock) {
      try {
        lock.releaseLock();
      } catch (lockErr) {}
    }
  }
}

/**
 * Helper: Mencari Baris Berisi Data Terakhir di Kolom B (Partai Rendam)
 * Melewati hingga 823 baris formula template yang belum terisi data fisik.
 */
function findActualLastRow_(sheet) {
  var maxRows = Math.min(sheet.getLastRow(), 5000);
  if (maxRows < 11) return 10;
  
  var bValues = sheet.getRange(11, 2, maxRows - 10, 1).getValues();
  var lastFilled = 10;
  for (var r = bValues.length - 1; r >= 0; r--) {
    var val = bValues[r][0];
    if (val !== "" && val !== null && val !== undefined && String(val).trim() !== "") {
      lastFilled = r + 11;
      break;
    }
  }
  return lastFilled;
}

function createJsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * =========================================================================
 * OTOMASI PENUH SERVER-SIDE (100% UNATTENDED / TANPA KLIK TOMBOL)
 * =========================================================================
 * Fungsi ini dapat dijadwalkan berjalan otomatis via Time-Driven Trigger
 * di Google Apps Script (misal: setiap 15 atau 30 menit).
 * 
 * Alur:
 * 1. Membuka spreadsheet sumber DHP Cengkeh.
 * 2. Memindai PARTAI 1 s/d PARTAI 4.
 * 3. Memeriksa apakah status di kolom Q/R adalah "Susut Akhir (Gld Kering-Rj. Kering)".
 * 4. Jika tuntas, lolos Layer 1 (Zero-Guard) & Layer 2 (Physics Guard).
 * 5. Memeriksa Layer 3 (Idempotency Key: belum ada di DATA PROSES CKH).
 * 6. Langsung menulis baris resmi ke DATA PROSES CKH (melindungi 8 kolom rumus).
 * 7. Mencatat log otomatisasi ke AUDIT_LOG_INTEGRASI.
 */
function parseIndoNumGas_(val) {
  if (typeof val === "number") return isNaN(val) ? 0 : val;
  if (val === null || val === undefined || val === "") return 0;
  var s = String(val).replace(/[^0-9.,-]/g, "");
  if (!s || !/\d/.test(s)) return 0;
  if (s.indexOf(".") > -1 && s.indexOf(",") > -1) {
    s = s.replace(/\./g, "").replace(/,/g, ".");
  } else if (s.indexOf(",") > -1) {
    s = s.replace(/,/g, ".");
  } else if (/^\d{1,3}(\.\d{3})+$/.test(s)) {
    s = s.replace(/\./g, "");
  }
  var n = parseFloat(s);
  return isNaN(n) ? 0 : n;
}

function normalizeIndoDateKey_(val) {
  if (!val) return "";
  if (val instanceof Date && !isNaN(val.getTime())) {
    var y = val.getFullYear();
    var m = val.getMonth() + 1;
    var d = val.getDate();
    return y + "-" + (m < 10 ? "0" + m : "" + m) + "-" + (d < 10 ? "0" + d : "" + d);
  }
  var s = String(val).trim();
  if (!s) return "";
  var iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) {
    var mI = parseInt(iso[2], 10);
    var dI = parseInt(iso[3], 10);
    return iso[1] + "-" + (mI < 10 ? "0" + mI : "" + mI) + "-" + (dI < 10 ? "0" + dI : "" + dI);
  }
  var slash = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (slash) {
    var dS = parseInt(slash[1], 10);
    var mS = parseInt(slash[2], 10);
    var yS = parseInt(slash[3], 10);
    if (yS < 100) yS += 2000;
    return yS + "-" + (mS < 10 ? "0" + mS : "" + mS) + "-" + (dS < 10 ? "0" + dS : "" + dS);
  }
  var monthsMap = {
    januari: 1, januari_: 1, jan: 1,
    februari: 2, feb: 2,
    maret: 3, mar: 3,
    april: 4, apr: 4,
    mei: 5,
    juni: 6, jun: 6,
    juli: 7, jul: 7,
    agustus: 8, agu: 8, agt: 8,
    september: 9, sep: 9,
    oktober: 10, okt: 10,
    november: 11, nov: 11,
    desember: 12, des: 12
  };
  var indo = s.match(/(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/);
  if (indo) {
    var dN = parseInt(indo[1], 10);
    var mN = monthsMap[indo[2].toLowerCase()] || 0;
    var yN = parseInt(indo[3], 10);
    if (mN > 0) {
      return yN + "-" + (mN < 10 ? "0" + mN : "" + mN) + "-" + (dN < 10 ? "0" + dN : "" + dN);
    }
  }
  return "";
}

function isDateKeyClose_(k1, k2, maxDays) {
  if (!k1 || !k2) return true;
  if (k1 === k2) return true;
  var p1 = k1.split("-");
  var p2 = k2.split("-");
  if (p1.length !== 3 || p2.length !== 3) return false;
  var t1 = Date.UTC(parseInt(p1[0], 10), parseInt(p1[1], 10) - 1, parseInt(p1[2], 10));
  var t2 = Date.UTC(parseInt(p2[0], 10), parseInt(p2[1], 10) - 1, parseInt(p2[2], 10));
  return Math.abs(t1 - t2) <= maxDays * 86400000;
}

function isSessionCheckedSelesaiGas_(sheet, rowNum) {
  try {
    var vals = sheet.getRange(rowNum, 17, 1, 2).getValues()[0];
    var disp = sheet.getRange(rowNum, 17, 1, 2).getDisplayValues()[0];
    var qVal = vals[0];
    var qDisp = String(disp[0] || "").trim().toUpperCase();
    var rDisp = String(disp[1] || "").trim().toLowerCase();
    return qVal === true || qDisp === "TRUE" || rDisp === "selesai" || rDisp === "tuntas";
  } catch (e) {
    return false;
  }
}

function getSourceDryerActiveMapGas_(ssDhp) {
  var map = { "PARTAI 1": "OFF", "PARTAI 2": "OFF", "PARTAI 3": "OFF", "PARTAI 4": "OFF", "PARTAI 5": "OFF" };
  try {
    var srcSheet = ssDhp.getSheetByName("SOURCE HASIL DRYER");
    if (!srcSheet) return map;
    var rows = srcSheet.getRange(1, 1, Math.min(srcSheet.getLastRow(), 45), 10).getDisplayValues();
    for (var i = 0; i < rows.length; i++) {
      var rowJoined = rows[i].join(" ");
      var statusCol = String(rows[i][8] || "").trim().toLowerCase();
      var isProses = statusCol === "proses" || /\bproses\b/i.test(String(rows[i][8] || ""));
      if (!isProses) continue;
      if (/PARTAI\s*(IV|4)\b/i.test(rowJoined)) map["PARTAI 4"] = "Proses";
      else if (/PARTAI\s*(V|5)\b/i.test(rowJoined)) map["PARTAI 5"] = "Proses";
      else if (/PARTAI\s*(III|3)\b/i.test(rowJoined)) map["PARTAI 3"] = "Proses";
      else if (/PARTAI\s*(II|2)\b/i.test(rowJoined)) map["PARTAI 2"] = "Proses";
      else if (/PARTAI\s*(I|1)\b/i.test(rowJoined)) map["PARTAI 1"] = "Proses";
    }
  } catch (e) {}
  return map;
}

function autoSyncAllPartaiToServer() {
  var logs = [];
  try {
    var ssDhp = SpreadsheetApp.openById(DHP_SOURCE_SPREADSHEET_ID);
    var partaiTabs = ["PARTAI 1", "PARTAI 2", "PARTAI 3", "PARTAI 4", "PARTAI 5"];
    
    for (var p = 0; p < partaiTabs.length; p++) {
      var tabName = partaiTabs[p];
      var sheet = ssDhp.getSheetByName(tabName);
      if (!sheet) continue;
      
      var maxRows = Math.min(sheet.getLastRow(), 350);
      if (maxRows < 20) continue;
      
      var allDisplay = sheet.getRange(1, 1, Math.min(maxRows, 325), 18).getDisplayValues();
      var allValues = sheet.getRange(1, 1, Math.min(maxRows, 325), 18).getValues();
      
      // 1. Ekstraksi Header
      var noLap = "";
      var tglMulai = "";
      var jenis = "Manado Grade A (2024)";
      var l1Str = allDisplay[0].join(" ");
      var l2Str = allDisplay[1].join(" ");
      var mNoLap = l1Str.match(/:\s*([0-9A-Za-z\/\-_]+)/);
      if (mNoLap) noLap = mNoLap[1].trim();
      var mTgl = l2Str.match(/([A-Za-z]+,\s*\d{1,2}\s+[A-Za-z]+\s+\d{4})/);
      if (mTgl) tglMulai = mTgl[1].trim();
      var mStock = l1Str.match(/Nama Stock[^:]*:\s*([^"]+)/i) || l1Str.match(/:\s*(Manado[^\",]+)/i);
      if (mStock) jenis = mStock[1].trim();
      
      // 2. Ekstraksi Gld Kering (R15), Rj Basah (R22), & Blok Proses Dryer Pertama/Kedua/Ketiga
      var gldKering = parseIndoNumGas_(sheet.getRange("R15").getDisplayValue());
      if (gldKering <= 0) {
        for (var g = 0; g < Math.min(allDisplay.length, 17); g++) {
          if (String(allDisplay[g][16] || "").indexOf("Netto") > -1) {
            var nG = parseIndoNumGas_(allDisplay[g][17]);
            if (nG > 100) { gldKering = nG; break; }
          }
        }
      }
      var rjBasah = parseIndoNumGas_(sheet.getRange("R22").getDisplayValue());
      
      var extractDryerBlockGas = function(keyword) {
        var res = { rjBasah: 0, hasilDryer: 0, debuKg: null };
        for (var i = 0; i < allDisplay.length; i++) {
          var qH = String(allDisplay[i][16] || "").trim();
          if (qH.indexOf(keyword) > -1) {
            for (var j = i + 1; j < Math.min(allDisplay.length, i + 10); j++) {
              var cQ = String(allDisplay[j][16] || "").trim();
              var cR = String(allDisplay[j][17] || "").trim();
              if (cQ.indexOf("N :") > -1 || cR.indexOf("N :") > -1) {
                var vQ = parseIndoNumGas_(cQ);
                var vR = parseIndoNumGas_(cR);
                if (vQ > 0) res.rjBasah = vQ;
                if (vR > 0) res.hasilDryer = vR;
              } else if (/^debu\s*:/i.test(cQ)) {
                var rawD = allValues[j][17];
                if (typeof rawD === "number" && !isNaN(rawD) && rawD >= 0) {
                  res.debuKg = Math.round(rawD * 10) / 10;
                } else if (cR && /\d/.test(cR)) {
                  res.debuKg = Math.round(parseIndoNumGas_(cR) * 10) / 10;
                } else if (/\d/.test(cQ)) {
                  res.debuKg = Math.round(parseIndoNumGas_(cQ) * 10) / 10;
                }
              }
            }
            break;
          }
        }
        return res;
      };
      
      var s1 = extractDryerBlockGas("Proses Dryer Pertama");
      var s2 = extractDryerBlockGas("Proses Dryer Kedua");
      var s3 = extractDryerBlockGas("Proses Dryer Ketiga");
      var tot123 = extractDryerBlockGas("Total Dryer 1 + 2 + 3");
      var tot12 = extractDryerBlockGas("Total Dryer 1 + 2 :");
      
      var sumSesiRjBasah = s1.rjBasah + s2.rjBasah + s3.rjBasah;
      if (rjBasah <= 0) rjBasah = tot123.rjBasah || tot12.rjBasah || sumSesiRjBasah;
      var rjKering = tot123.hasilDryer || tot12.hasilDryer || Math.round((s1.hasilDryer + s2.hasilDryer + s3.hasilDryer) * 10) / 10;
      
      if (gldKering <= 0 || rjKering <= 0) {
        logs.push(tabName + ": SKIP (Gld/RjKering belum terisi)");
        continue;
      }
      
      // 3. FINAL READINESS GATE WAJIB:
      // 3a. Centang SELESAI Operator pada semua sesi Dryer aktif (Q188:R188, Q253:R253, Q318:R318)
      var s1Done = isSessionCheckedSelesaiGas_(sheet, 188);
      var s2Active = (s2.rjBasah > 0 || s2.hasilDryer > 0);
      var s2Done = !s2Active || isSessionCheckedSelesaiGas_(sheet, 253);
      var s3Active = (s3.rjBasah > 0 || s3.hasilDryer > 0);
      var s3Done = !s3Active || isSessionCheckedSelesaiGas_(sheet, 318);
      if (!s1Done || !s2Done || !s3Done) {
        logs.push(tabName + ": SKIP (Menunggu centang SELESAI operator S1=" + s1Done + ", S2=" + s2Done + ", S3=" + s3Done + ")");
        continue;
      }
      
      // 3b. Dropdown Status Sesi Tertinggi Aktif harus "Susut Akhir"
      var targetDropdownRow = s3Active ? 313 : (s2Active ? 248 : 183);
      var dropdownVal = "";
      if (targetDropdownRow <= maxRows) {
        dropdownVal = String(sheet.getRange(targetDropdownRow, 17).getDisplayValue() || "").trim();
      }
      if (!dropdownVal) {
        for (var dr = Math.min(maxRows - 1, 320); dr >= 140; dr--) {
          var qD = String(allDisplay[dr][16] || "").trim();
          if (/susut\s*akhir|susut\s*sementara|perkiraan\s*susut/i.test(qD)) {
            dropdownVal = qD;
            break;
          }
        }
      }
      if (!/susut\s*akhir/i.test(dropdownVal)) {
        logs.push(tabName + ": SKIP (Dropdown belum Susut Akhir: '" + dropdownVal + "')");
        continue;
      }
      
      // 3c. Kelengkapan Massa (tidak ada sisa besar Rj Basah > 50 Kg yang belum masuk sesi Dryer)
      if (rjBasah > 0 && sumSesiRjBasah > 0 && (rjBasah - sumSesiRjBasah) > 50) {
        logs.push(tabName + ": SKIP (Sisa Rj Basah belum di-dryer: " + (rjBasah - sumSesiRjBasah).toFixed(1) + " Kg)");
        continue;
      }
      
      // 3d. Layer 2 Physics Sanity Guard
      var susutPctCheck = ((gldKering - rjKering) / gldKering) * 100;
      if (susutPctCheck > 15.0 || susutPctCheck < -3.0) {
        logs.push(tabName + ": SKIP (Karantina Fisika susut=" + susutPctCheck.toFixed(2) + "%)");
        continue;
      }
      
      // 4. Kadar Air Pra-Rendam & Kadar Air Dryer
      var kaGldNum = 0;
      var kaDryList = [];
      for (var k = 0; k < allDisplay.length; k++) {
        var cQK = String(allDisplay[k][16] || "").trim();
        var cRK = String(allDisplay[k][17] || "").trim();
        if (!kaGldNum && /Pra Rendam/i.test(cQK) && /\d/.test(cRK)) {
          kaGldNum = parseIndoNumGas_(cRK);
        }
        if (/K\.?\s*Air\s*Hasil\s*Dryer\s*[123]/i.test(cQK) && /\d/.test(cRK)) {
          var kaV = parseIndoNumGas_(cRK);
          if (kaV > 0) kaDryList.push(kaV);
        }
      }
      var kaGldVal = kaGldNum > 0 ? Math.round(kaGldNum * 100) / 100 : null;
      var kaDryVal = null;
      if (kaDryList.length > 0) {
        var kaSum = 0;
        for (var ki = 0; ki < kaDryList.length; ki++) kaSum += kaDryList[ki];
        kaDryVal = Math.round((kaSum / kaDryList.length) * 100) / 100;
      }
      
      // 5. Tanggal Proses Admoist Resmi dari Cell R11
      var tglAdmoistPartai = tglMulai || "-";
      try {
        var cellR11 = sheet.getRange("R11");
        var valR11 = String(cellR11.getDisplayValue() || "").trim();
        var rawValR11 = cellR11.getValue();
        var dObj = null;
        if (rawValR11 instanceof Date && !isNaN(rawValR11.getTime())) {
          dObj = rawValR11;
        } else {
          var slashMatch = valR11.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
          if (slashMatch) {
            var day = parseInt(slashMatch[1], 10);
            var month = parseInt(slashMatch[2], 10);
            var year = parseInt(slashMatch[3], 10);
            if (year < 100) year += 2000;
            dObj = new Date(year, month - 1, day);
          }
        }
        if (dObj) {
          var dayNames = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
          var monthNames = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];
          var dayPadded = dObj.getDate() < 10 ? "0" + dObj.getDate() : "" + dObj.getDate();
          tglAdmoistPartai = dayNames[dObj.getDay()] + ", " + dayPadded + " " + monthNames[dObj.getMonth()] + " " + dObj.getFullYear();
        }
      } catch(e) {}
      
      // 6. Jalur Silo vs Manual dari Cell O8:P8
      var jalurProses = "Manual";
      try {
        var valO8 = String(sheet.getRange("O8").getDisplayValue() || "").trim();
        if (/silo/i.test(valO8)) jalurProses = "Silo";
      } catch(e) {}
      
      // 7. Akumulasi Total Debu (Kg)
      var totalDebuKg = null;
      var debuList = [s1.debuKg, s2.debuKg, s3.debuKg];
      for (var di = 0; di < debuList.length; di++) {
        if (debuList[di] !== null && debuList[di] >= 0) {
          totalDebuKg = (totalDebuKg === null ? 0 : totalDebuKg) + debuList[di];
        }
      }
      if (totalDebuKg !== null) totalDebuKg = Math.round(totalDebuKg * 10) / 10;

      // Jalankan handleDhpPost secara internal (5-Layer Defense)
      var payload = {
        action: "syncDhpToRekap",
        partaiId: tabName,
        noLaporan: noLap,
        userRole: "Auto-Trigger (Headless Server-Side)",
        inputData: {
          colB_tanggal: tglAdmoistPartai,
          colE_jenis: jenis,
          colF_kaGld: kaGldVal,
          colG_gldKering: gldKering,
          colH_rjBasah: rjBasah || gldKering,
          colK_rjKering: rjKering,
          colL_kaDry: kaDryVal,
          colQ_jalurProses: jalurProses,
          colR_debuKg: totalDebuKg
        }
      };
      
      var mockEvent = {
        postData: {
          contents: JSON.stringify(payload)
        }
      };
      
      var resOutput = handleDhpPost(mockEvent);
      var resJson = JSON.parse(resOutput.getContent());
      logs.push(tabName + ": " + resJson.status + " - " + resJson.message);
    }
    
    Logger.log("Auto-Sync Selesai. Hasil: " + JSON.stringify(logs));
  } catch (err) {
    Logger.log("Auto-Sync Exception: " + err.toString());
  }
}

/**
 * Pemasang Trigger Otomatis: Menjalankan autoSyncAllPartaiToServer setiap 15 menit
 * Cukup jalankan fungsi ini SATU KALI di Google Apps Script editor.
 */
function installAutoSyncTrigger() {
  uninstallAutoSyncTrigger();
  ScriptApp.newTrigger("autoSyncAllPartaiToServer")
    .timeBased()
    .everyMinutes(15)
    .create();
  Logger.log("SUKSES: Trigger otomatis setiap 15 menit berhasil dipasang!");
}

/**
 * Pencopot Trigger Otomatis
 */
function uninstallAutoSyncTrigger() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === "autoSyncAllPartaiToServer") {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
  Logger.log("Trigger otomatis autoSyncAllPartaiToServer telah dinonaktifkan.");
}

/**
 * UTILITAS PERBAIKAN SATU KLIK (AMAN):
 * Mengonversi cell teks seperti "18,27 Mc" pada Kolom F & Kolom L di Sheet DATA PROSES CKH
 * menjadi angka murni (18.27) agar terbaca sebagai angka oleh Tab FILTER DATA & rumus rekap.
 * Tidak menyentuh cell rumus maupun cell yang sudah bertipe angka.
 */
function perbaikiFormatKadarAirTeks() {
  var ssMaster = SpreadsheetApp.openById(MASTER_REKAP_SPREADSHEET_ID);
  var sheet = ssMaster.getSheetByName(MASTER_SHEET_NAME);
  if (!sheet) throw new Error("Sheet '" + MASTER_SHEET_NAME + "' tidak ditemukan.");
  var lastRow = Math.min(sheet.getLastRow(), 5000);
  if (lastRow < 11) return;

  var colsToFix = [6, 12]; // Kolom F (6) & Kolom L (12)
  var fixedCount = 0;
  for (var cIdx = 0; cIdx < colsToFix.length; cIdx++) {
    var col = colsToFix[cIdx];
    var range = sheet.getRange(11, col, lastRow - 10, 1);
    var values = range.getValues();
    var formulas = range.getFormulas();
    for (var r = 0; r < values.length; r++) {
      if (formulas[r][0]) continue;
      var v = values[r][0];
      if (typeof v === "string" && /\d/.test(v)) {
        var parsed = parseIndoNumGas_(v);
        if (parsed > 0) {
          sheet.getRange(11 + r, col).setValue(Math.round(parsed * 100) / 100);
          fixedCount++;
        }
      }
    }
  }
  SpreadsheetApp.flush();
  Logger.log("SUKSES: " + fixedCount + " cell Kadar Air (Kolom F & L) berhasil dikonversi dari teks ke angka murni.");
}
`;

/**
 * Script Lengkap Google Apps Script: Kode.gs (Utuh 100%)
 * Kompatibel untuk Standalone Script maupun Container-Bound Script
 */
export const KODE_GS_FULL_TEMPLATE = String.raw`/**
 * =========================================================================
 * GOOGLE APPS SCRIPT: KODE UTAMA (STANDALONE & BOUND COMPATIBLE)
 * File Target di Google Apps Script Editor: Kode.gs
 * Project: Monitoring Board — Rekap Data Proses Cengkeh
 * Divisi Produksi I - PT Batu Karang
 * =========================================================================
 */

var SPREADSHEET_ID = "${DEFAULT_MASTER_SPREADSHEET_ID}";
var DEFAULT_SHEET = "${DEFAULT_MASTER_SHEET_NAME}";

function getSpreadsheetSafe_(id) {
  var targetId = id || SPREADSHEET_ID;
  var ss = null;
  if (targetId) {
    try { ss = SpreadsheetApp.openById(targetId); if (ss) return ss; } catch(e) {}
  }
  try { ss = SpreadsheetApp.getActiveSpreadsheet(); if (ss) return ss; } catch(e) {}
  return null;
}

function getSheetSafe_(ss, preferredName) {
  if (!ss) return null;
  var targetName = preferredName || DEFAULT_SHEET;
  var sheet = ss.getSheetByName(targetName);
  if (sheet) return sheet;
  var all = ss.getSheets();
  for (var i = 0; i < all.length; i++) {
    if (all[i].getName().indexOf("PROSES CKH") > -1) return all[i];
  }
  return all.length > 0 ? all[0] : null;
}

function findActualLastRow_(sheet) {
  var maxRows = Math.min(sheet.getLastRow(), 5000);
  if (maxRows < 11) return 10;
  var bValues = sheet.getRange(11, 2, maxRows - 10, 1).getValues();
  var lastFilled = 10;
  for (var r = bValues.length - 1; r >= 0; r--) {
    var val = bValues[r][0];
    if (val !== "" && val !== null && val !== undefined && String(val).trim() !== "") {
      lastFilled = r + 11;
      break;
    }
  }
  return lastFilled;
}

function parseIndoNumCore_(val) {
  if (typeof val === "number") return isNaN(val) ? 0 : val;
  var s = String(val || "").replace(/[^\d.,-]/g, "").trim();
  if (!s) return 0;
  if (s.indexOf(".") > -1 && s.indexOf(",") > -1) {
    s = s.replace(/\./g, "").replace(",", ".");
  } else if (s.indexOf(",") > -1) {
    s = s.replace(",", ".");
  } else if (/^\d{1,3}\.\d{3}$/.test(s)) {
    s = s.replace(/\./g, "");
  }
  var n = parseFloat(s);
  return isNaN(n) ? 0 : n;
}

function normalizeIndoDateKeyCore_(val) {
  if (val instanceof Date && !isNaN(val.getTime())) {
    var y = val.getFullYear();
    var m = ("0" + (val.getMonth() + 1)).slice(-2);
    var d = ("0" + val.getDate()).slice(-2);
    return y + "-" + m + "-" + d;
  }
  var raw = String(val || "").trim();
  if (!raw) return "";
  var isoM = raw.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoM) return isoM[1] + "-" + ("0" + isoM[2]).slice(-2) + "-" + ("0" + isoM[3]).slice(-2);
  var slashM = raw.match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/);
  if (slashM) {
    var yr = parseInt(slashM[3], 10);
    if (yr < 100) yr += 2000;
    return yr + "-" + ("0" + parseInt(slashM[2], 10)).slice(-2) + "-" + ("0" + parseInt(slashM[1], 10)).slice(-2);
  }
  var months = {
    januari: "01", jan: "01", februari: "02", feb: "02", maret: "03", mar: "03",
    april: "04", apr: "04", mei: "05", may: "05", juni: "06", jun: "06",
    juli: "07", jul: "07", agustus: "08", agu: "08", aug: "08", september: "09", sep: "09",
    oktober: "10", okt: "10", oct: "10", november: "11", nov: "11", desember: "12", des: "12", dec: "12"
  };
  var indoM = raw.toLowerCase().match(/(\d{1,2})\s+([a-z]+)\s+(\d{4})/);
  if (indoM && months[indoM[2]]) {
    return indoM[3] + "-" + months[indoM[2]] + "-" + ("0" + parseInt(indoM[1], 10)).slice(-2);
  }
  return raw.toLowerCase();
}

function isDateKeyCloseCore_(k1, k2, maxDays) {
  if (!k1 || !k2) return true;
  if (k1 === k2) return true;
  var m1 = k1.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  var m2 = k2.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m1 || !m2) return false;
  var d1 = new Date(parseInt(m1[1], 10), parseInt(m1[2], 10) - 1, parseInt(m1[3], 10));
  var d2 = new Date(parseInt(m2[1], 10), parseInt(m2[2], 10) - 1, parseInt(m2[3], 10));
  return Math.abs(d1.getTime() - d2.getTime()) <= (maxDays * 86400000);
}

function doGet(e) {
  try {
    // 1. Delegasi ke IntegrasiDHP jika fungsi ada
    if (typeof handleDhpGet === "function") {
      var dhpGetRes = handleDhpGet(e);
      if (dhpGetRes) return dhpGetRes;
    }

    var action = (e && e.parameter && e.parameter.action) || "ping";
    var reqSheet = (e && e.parameter && e.parameter.sheet) || DEFAULT_SHEET;
    var reqId = (e && e.parameter && e.parameter.spreadsheetId) || SPREADSHEET_ID;

    // Jika dibuka langsung di browser (Health-check)
    if (action === "ping" || action === "pingDhp" || !action) {
      var ssTest = getSpreadsheetSafe_(reqId);
      var sheetTest = getSheetSafe_(ssTest, reqSheet);
      var lastRow = sheetTest ? findActualLastRow_(sheetTest) : 0;
      return ContentService.createTextOutput(JSON.stringify({
        status: "success",
        action: "ping",
        service: "Web App Integrasi Rekap Cengkeh (Divisi Produksi I)",
        connectedSpreadsheetId: reqId,
        connectedSheetName: sheetTest ? sheetTest.getName() : "Tidak Ditemukan",
        actualDataRows: lastRow,
        timestamp: new Date().toISOString(),
        message: "Google Apps Script Online & Terhubung Sempurna ke Spreadsheet!"
      })).setMimeType(ContentService.MimeType.JSON);
    }

    if (action === "getData") {
      var ss = getSpreadsheetSafe_(reqId);
      if (!ss) {
        return ContentService.createTextOutput(JSON.stringify({
          status: "error",
          message: "Spreadsheet ID '" + reqId + "' tidak dapat dibuka. Pastikan ID valid dan izin akun sesuai."
        })).setMimeType(ContentService.MimeType.JSON);
      }
      var sheet = getSheetSafe_(ss, reqSheet);
      if (!sheet) {
        return ContentService.createTextOutput(JSON.stringify({
          status: "error",
          message: "Sheet '" + reqSheet + "' tidak ditemukan di spreadsheet."
        })).setMimeType(ContentService.MimeType.JSON);
      }
      var values = sheet.getDataRange().getDisplayValues();
      return ContentService.createTextOutput(JSON.stringify({
        status: "success",
        count: values.length,
        sheet: sheet.getName(),
        data: values
      })).setMimeType(ContentService.MimeType.JSON);
    }

    return ContentService.createTextOutput(JSON.stringify({
      status: "success",
      action: action,
      timestamp: new Date().toISOString()
    })).setMimeType(ContentService.MimeType.JSON);

  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({
      status: "error",
      message: "Server GAS Exception: " + err.toString()
    })).setMimeType(ContentService.MimeType.JSON);
  }
}

function doPost(e) {
  try {
    // 1. Hook Integrasi DHP Cengkeh jika fungsi ada
    if (typeof handleDhpPost === "function") {
      var dhpResponse = handleDhpPost(e);
      if (dhpResponse) return dhpResponse;
    }

    // 2. Operasi POST Standar (Ping & Append Baris Umum)
    var body = e.postData && e.postData.contents ? JSON.parse(e.postData.contents) : {};
    var action = body.action || "ping";

    if (action === "ping") {
      return ContentService.createTextOutput(JSON.stringify({
        status: "success",
        action: "ping",
        timestamp: new Date().toISOString(),
        message: "Headless GAS REST Online & Responsive"
      })).setMimeType(ContentService.MimeType.JSON);
    }

    if (action === "appendRow" || action === "syncDhpToRekap") {
      var targetId = body.spreadsheetId || SPREADSHEET_ID;
      var ss = getSpreadsheetSafe_(targetId);
      if (!ss) {
        return ContentService.createTextOutput(JSON.stringify({
          status: "error",
          message: "Spreadsheet Master (" + targetId + ") tidak dapat dibuka. Pastikan ID valid."
        })).setMimeType(ContentService.MimeType.JSON);
      }
      var targetSheet = getSheetSafe_(ss, body.sheet || DEFAULT_SHEET);
      if (!targetSheet) {
        return ContentService.createTextOutput(JSON.stringify({
          status: "error",
          message: "Sheet '" + (body.sheet || DEFAULT_SHEET) + "' tidak ditemukan."
        })).setMimeType(ContentService.MimeType.JSON);
      }
      
      // Ambil data dari payload terstruktur atau array row
      var inputData = body.inputData || {};
      var row = body.row || [];
      
      var tgl = String(inputData.colB_tanggal || row[1] || "").trim();
      var jenis = String(inputData.colE_jenis || row[4] || "").trim();
      var rawKaGld = inputData.colF_kaGld !== undefined ? inputData.colF_kaGld : row[5];
      var kaGldParsed = parseIndoNumCore_(rawKaGld);
      var kaGldNum = kaGldParsed > 0 ? Math.round(kaGldParsed * 100) / 100 : null;
      var gld = Number(inputData.colG_gldKering || row[6] || 0);
      var rjB = Number(inputData.colH_rjBasah || row[7] || 0);
      var rjK = Number(inputData.colK_rjKering || row[10] || 0);
      var rawKaDry = inputData.colL_kaDry !== undefined ? inputData.colL_kaDry : row[11];
      var kaDryParsed = parseIndoNumCore_(rawKaDry);
      var kaDryNum = kaDryParsed > 0 ? Math.round(kaDryParsed * 100) / 100 : null;
      var jalurProses = String(inputData.colQ_jalurProses || row[16] || "Manual").trim();
      var rawDebuKg = inputData.colR_debuKg !== undefined ? inputData.colR_debuKg : row[17];
      var debuKgNum = null;
      if (rawDebuKg !== null && rawDebuKg !== undefined && rawDebuKg !== "") {
        var parsedDebuVal = typeof rawDebuKg === "number"
          ? rawDebuKg
          : parseFloat(String(rawDebuKg).replace(/[^\d.,-]/g, "").replace(/\./g, "").replace(/,/g, "."));
        if (!isNaN(parsedDebuVal) && parsedDebuVal >= 0) {
          debuKgNum = Math.round(parsedDebuVal * 10) / 10;
        }
      }

      var lastRow = findActualLastRow_(targetSheet);
      var targetRow = -1;
      var isDuplicateFound = false;
      var scanStart = Math.max(11, lastRow - 30);
      var scanCount = Math.max(1, lastRow - scanStart + 1);
      var tglKey = normalizeIndoDateKeyCore_(tgl);
      if (lastRow >= 11) {
        var existingRange = targetSheet.getRange(scanStart, 1, scanCount, 12).getValues();
        var existingDisplayB = targetSheet.getRange(scanStart, 2, scanCount, 1).getDisplayValues();
        for (var ex = existingRange.length - 1; ex >= 0; ex--) {
          var exRowIdx = scanStart + ex;
          var exTgl = String(existingDisplayB[ex][0] || existingRange[ex][1] || "").trim();
          var exTglKey = normalizeIndoDateKeyCore_(existingRange[ex][1] instanceof Date ? existingRange[ex][1] : exTgl);
          var exGld = parseIndoNumCore_(existingRange[ex][6]);
          var exRjK = parseIndoNumCore_(existingRange[ex][10]);

          var matchTgl = (tglKey && exTglKey)
            ? (tglKey === exTglKey)
            : (tgl && exTgl && (tgl.toLowerCase() === exTgl.toLowerCase()));
          var matchGld = (gld > 0 && exGld > 0 && Math.abs(gld - exGld) < 0.5);
          var matchRjK = (rjK > 0 && exRjK > 0 && Math.abs(rjK - exRjK) < 1.0);
          var isRecent = (lastRow - exRowIdx) <= 12;
          var closeDate = isDateKeyCloseCore_(tglKey, exTglKey, 3);

          if ((matchTgl && matchGld) || (matchTgl && matchRjK) || (matchGld && matchRjK) || (matchGld && isRecent && closeDate)) {
            targetRow = exRowIdx;
            isDuplicateFound = true;
            break;
          }
        }
      }

      if (!isDuplicateFound) {
        targetRow = Math.max(lastRow + 1, 11);
      }

      // Salin formula jika baris target belum punya formula di Kolom I (20 kolom A-T)
      var existingFormulaI = targetSheet.getRange(targetRow, 9).getFormula();
      if (!existingFormulaI && targetRow > 11) {
        targetSheet.getRange(targetRow - 1, 1, 1, 20).copyTo(
          targetSheet.getRange(targetRow, 1, 1, 20),
          SpreadsheetApp.CopyPasteType.PASTE_FORMULA,
          false
        );
      } else if (targetRow > 11) {
        var existingFormulaS = targetSheet.getRange(targetRow, 19).getFormula();
        var prevFormulaS = targetSheet.getRange(targetRow - 1, 19).getFormula();
        if (!existingFormulaS && prevFormulaS) {
          targetSheet.getRange(targetRow - 1, 19, 1, 2).copyTo(
            targetSheet.getRange(targetRow, 19, 1, 2),
            SpreadsheetApp.CopyPasteType.PASTE_FORMULA,
            false
          );
        }
      }
      
      // Tulis HANYA ke kolom mentah (B, E, F, G, H, K, L, Q, R). Kolom C, D, I, J, M, N, O, P, S, T aman terjaga!
      if (tgl) targetSheet.getRange(targetRow, 2).setValue(tgl);
      if (jenis) targetSheet.getRange(targetRow, 5).setValue(jenis);
      if (kaGldNum !== null) targetSheet.getRange(targetRow, 6).setValue(kaGldNum);
      if (gld > 0) targetSheet.getRange(targetRow, 7).setValue(gld);
      if (rjB > 0) targetSheet.getRange(targetRow, 8).setValue(rjB);
      if (rjK > 0) targetSheet.getRange(targetRow, 11).setValue(rjK);
      if (kaDryNum !== null) targetSheet.getRange(targetRow, 12).setValue(kaDryNum);
      targetSheet.getRange(targetRow, 17).setValue(jalurProses);
      if (debuKgNum !== null) targetSheet.getRange(targetRow, 18).setValue(debuKgNum);
      
      SpreadsheetApp.flush(); // Commit fisik ke Google Sheets
      
      return ContentService.createTextOutput(JSON.stringify({
        status: "success",
        action: action,
        targetRow: targetRow,
        appendedRow: targetRow,
        isUpdate: isDuplicateFound,
        partaiId: body.partaiId || "PARTAI",
        message: isDuplicateFound
          ? "Sukses (Anti-Duplikat): Data " + (body.partaiId || "Partai") + " sudah tercatat di baris #" + targetRow + ". Baris #" + targetRow + " berhasil DIPERBARUI (Tanggal Admoist: " + tgl + ") tanpa membuat baris duplikat ganda."
          : "Sukses: Data " + (body.partaiId || "Partai") + " (" + tgl + ") berhasil dibukukan ke baris baru #" + targetRow + " Sheet Master. Kolom rumus (C, D, I, J, M, N, O, P, S, T) tetap utuh terlindungi."
      })).setMimeType(ContentService.MimeType.JSON);
    }

    return ContentService.createTextOutput(JSON.stringify({
      status: "success",
      received: body
    })).setMimeType(ContentService.MimeType.JSON);

  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({
      status: "error",
      message: "Server GAS Exception: " + err.toString()
    })).setMimeType(ContentService.MimeType.JSON);
  }
}
`;
