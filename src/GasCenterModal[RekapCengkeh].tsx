/**
 * Modal GAS Center (Headless API Endpoint & Data Sync Console)
 * File: GasCenterModal[RekapCengkeh].tsx
 */
import React, { useState } from 'react';
import { 
  X, 
  Database, 
  RefreshCw, 
  CheckCircle2, 
  AlertTriangle, 
  Terminal, 
  Save, 
  RotateCcw,
  Send,
  Code2,
  Sliders,
  Play,
  Copy,
  Check,
  FileCode,
  Zap
} from 'lucide-react';
import { GasConfig, UserRole } from './types[RekapCengkeh]';
import { saveGasConfig, DEFAULT_EXEC_URL, DEFAULT_SPREADSHEET_ID, DEFAULT_SHEET_NAME, testGasPayload, isHtmlResponse, resolveStaticSafeGasUrl } from './Code[RekapCengkeh]';

const GAS_TEMPLATE_CODE = String.raw`/**
 * =========================================================================
 * ALL-IN-ONE GOOGLE APPS SCRIPT: MONITORING REKAP PROSES CENGKEH
 * File Target di Google Apps Script Editor: Kode.gs
 * Divisi Produksi I - PT Batu Karang
 * =========================================================================
 */

var SPREADSHEET_ID = "1bYUgDYlb3PcVSWLlkqeh-Rh23tpXDL1bV-8F6Sur-9M";
var DEFAULT_SHEET = "DATA PROSES CKH";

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

function doGet(e) {
  try {
    var action = (e && e.parameter && e.parameter.action) || "ping";
    var reqSheet = (e && e.parameter && e.parameter.sheet) || DEFAULT_SHEET;
    var reqId = (e && e.parameter && e.parameter.spreadsheetId) || SPREADSHEET_ID;
    
    // Tampilan status saat dibuka langsung di browser (Health-check)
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
  var lock = LockService.getScriptLock();
  var hasLock = false;
  try {
    hasLock = lock.tryLock(15000);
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
    
    // Operasi Sinkronisasi DHP ke Rekap (syncDhpToRekap atau appendRow)
    if (action === "syncDhpToRekap" || (action === "appendRow" && body.row)) {
      var targetId = body.spreadsheetId || SPREADSHEET_ID;
      var ss = getSpreadsheetSafe_(targetId);
      if (!ss) {
        return ContentService.createTextOutput(JSON.stringify({
          status: "error",
          message: "Spreadsheet Master (" + targetId + ") tidak dapat dibuka. Pastikan ID valid."
        })).setMimeType(ContentService.MimeType.JSON);
      }
      var sheet = getSheetSafe_(ss, body.sheet || DEFAULT_SHEET);
      if (!sheet) {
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
      // Kolom F & L wajib ditulis sebagai ANGKA MURNI (tanpa teks "Mc") agar Format Angka Kustom Sheet bekerja & rumus FILTER DATA terbaca numerik
      var rawKaGld = inputData.colF_kaGld !== undefined ? inputData.colF_kaGld : row[5];
      var kaGldParsed = parseIndoNumGas_(rawKaGld);
      var kaGldNum = kaGldParsed > 0 ? Math.round(kaGldParsed * 100) / 100 : null;
      var gld = Number(inputData.colG_gldKering || row[6] || 0);
      var rjB = Number(inputData.colH_rjBasah || row[7] || 0);
      var rjK = Number(inputData.colK_rjKering || row[10] || 0);
      var rawKaDry = inputData.colL_kaDry !== undefined ? inputData.colL_kaDry : row[11];
      var kaDryParsed = parseIndoNumGas_(rawKaDry);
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
      
      // =======================================================
      // ANTI-DUPLIKASI (IDEMPOTENT WRITE PROTECTION):
      // Pindai hingga 30 baris terakhir di DATA PROSES CKH dari bawah ke atas.
      // Normalisasi tanggal kanonik YYYY-MM-DD + kecocokan Gld Kering memastikan
      // koreksi/update partai selalu MEMPERBARUI baris yang sama tanpa baris ganda!
      // =======================================================
      var lastRow = findActualLastRow_(sheet);
      var targetRow = -1;
      var isDuplicateFound = false;
      
      var scanStart = Math.max(11, lastRow - 30);
      var scanCount = Math.max(1, lastRow - scanStart + 1);
      var tglKey = normalizeIndoDateKey_(tgl);
      if (lastRow >= 11) {
        var existingRange = sheet.getRange(scanStart, 1, scanCount, 12).getValues();
        var existingDisplayB = sheet.getRange(scanStart, 2, scanCount, 1).getDisplayValues();
        for (var ex = existingRange.length - 1; ex >= 0; ex--) {
          var exRowIdx = scanStart + ex;
          var exTgl = String(existingDisplayB[ex][0] || existingRange[ex][1] || "").trim(); // Col B (Tanggal Admoist)
          var exTglKey = normalizeIndoDateKey_(existingRange[ex][1] instanceof Date ? existingRange[ex][1] : exTgl);
          var exGld = parseIndoNumGas_(existingRange[ex][6]);         // Col G (Gld Kering)
          var exRjK = parseIndoNumGas_(existingRange[ex][10]);        // Col K (Rj Kering)
          
          var matchTgl = (tglKey && exTglKey)
            ? (tglKey === exTglKey)
            : (tgl && exTgl && (tgl.toLowerCase() === exTgl.toLowerCase()));
          var matchGld = (gld > 0 && exGld > 0 && Math.abs(gld - exGld) < 0.5);
          var matchRjK = (rjK > 0 && exRjK > 0 && Math.abs(rjK - exRjK) < 1.0);
          var isRecent = (lastRow - exRowIdx) <= 12;
          var closeDate = isDateKeyClose_(tglKey, exTglKey, 3);
          
          if ((matchTgl && matchGld) || (matchTgl && matchRjK) || (matchGld && matchRjK) || (matchGld && isRecent && closeDate)) {
            targetRow = exRowIdx;
            isDuplicateFound = true;
            break;
          }
        }
      }
      
      // Jika entri baru belum ada di sheet master, tambahkan di baris paling bawah
      if (!isDuplicateFound) {
        targetRow = Math.max(lastRow + 1, 11);
      }
      
      // Salin formula jika baris target belum punya formula di Kolom I (20 kolom A-T)
      var existingFormulaI = sheet.getRange(targetRow, 9).getFormula();
      if (!existingFormulaI && targetRow > 11) {
        sheet.getRange(targetRow - 1, 1, 1, 20).copyTo(
          sheet.getRange(targetRow, 1, 1, 20),
          SpreadsheetApp.CopyPasteType.PASTE_FORMULA,
          false
        );
      } else if (targetRow > 11) {
        var existingFormulaS = sheet.getRange(targetRow, 19).getFormula();
        var prevFormulaS = sheet.getRange(targetRow - 1, 19).getFormula();
        if (!existingFormulaS && prevFormulaS) {
          sheet.getRange(targetRow - 1, 19, 1, 2).copyTo(
            sheet.getRange(targetRow, 19, 1, 2),
            SpreadsheetApp.CopyPasteType.PASTE_FORMULA,
            false
          );
        }
      }
      
      // Tulis HANYA ke kolom mentah (B, E, F, G, H, K, L, Q, R). Kolom C, D, I, J, M, N, O, P, S, T aman terjaga!
      if (tgl) sheet.getRange(targetRow, 2).setValue(tgl);
      if (jenis) sheet.getRange(targetRow, 5).setValue(jenis);
      if (kaGldNum !== null) sheet.getRange(targetRow, 6).setValue(kaGldNum);
      if (gld > 0) sheet.getRange(targetRow, 7).setValue(gld);
      if (rjB > 0) sheet.getRange(targetRow, 8).setValue(rjB);
      if (rjK > 0) sheet.getRange(targetRow, 11).setValue(rjK);
      if (kaDryNum !== null) sheet.getRange(targetRow, 12).setValue(kaDryNum);
      sheet.getRange(targetRow, 17).setValue(jalurProses);
      if (debuKgNum !== null) {
        sheet.getRange(targetRow, 18).setValue(debuKgNum);
      }
      
      SpreadsheetApp.flush(); // Commit fisik ke Google Sheets
      
      return ContentService.createTextOutput(JSON.stringify({
        status: "success",
        action: action,
        targetRow: targetRow,
        appendedRow: targetRow,
        isUpdate: isDuplicateFound,
        partaiId: body.partaiId || "PARTAI",
        message: isDuplicateFound
          ? "Sukses (Anti-Duplikat): Data " + (body.partaiId || "Partai") + " sudah tercatat di baris #" + targetRow + ". Baris #" + targetRow + " berhasil DIPERBARUI (Tanggal Admoist disinkronkan ke: " + tgl + ") tanpa membuat baris duplikat ganda."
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
  } finally {
    if (hasLock) {
      try { lock.releaseLock(); } catch(e) {}
    }
  }
}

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
    januari: 1, jan: 1, februari: 2, feb: 2, maret: 3, mar: 3, april: 4, apr: 4,
    mei: 5, juni: 6, jun: 6, juli: 7, jul: 7, agustus: 8, agu: 8, agt: 8,
    september: 9, sep: 9, oktober: 10, okt: 10, november: 11, nov: 11, desember: 12, des: 12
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
      if (statusCol !== "proses" && !/\bproses\b/i.test(String(rows[i][8] || ""))) continue;
      if (/PARTAI\s*(IV|4)\b/i.test(rowJoined)) map["PARTAI 4"] = "Proses";
      else if (/PARTAI\s*(V|5)\b/i.test(rowJoined)) map["PARTAI 5"] = "Proses";
      else if (/PARTAI\s*(III|3)\b/i.test(rowJoined)) map["PARTAI 3"] = "Proses";
      else if (/PARTAI\s*(II|2)\b/i.test(rowJoined)) map["PARTAI 2"] = "Proses";
      else if (/PARTAI\s*(I|1)\b/i.test(rowJoined)) map["PARTAI 1"] = "Proses";
    }
  } catch (e) {}
  return map;
}

/**
 * OTOMASI PENUH SERVER-SIDE 24/7 (UNATTENDED / TANPA KLIK TOMBOL)
 * Memindai PARTAI 1 s/d PARTAI 5 di Kertas Kerja DHP dan HANYA membukukan ke DATA PROSES CKH saat:
 * 1) Centang Operator Q188/Q253/Q318 = TRUE / SELESAI pada semua sesi aktif,
 * 2) Dropdown = Susut Akhir, 3) Massa lengkap (sisa Rj Basah <= 50 Kg), 4) Lolos Physics Guard.
 * (SOURCE HASIL DRYER tidak dijadikan pemblokir karena berbasis jadwal tanggal TODAY()).
 */
function autoSyncAllPartaiToServer() {
  var logs = [];
  try {
    var ssDhp = SpreadsheetApp.openById("1ZEJjMQMBkE8k3NIeHA32P2SooIpvXIfnq_f-pruCelQ");
    var partaiTabs = ["PARTAI 1", "PARTAI 2", "PARTAI 3", "PARTAI 4", "PARTAI 5"];
    
    for (var p = 0; p < partaiTabs.length; p++) {
      var tabName = partaiTabs[p];
      var sheet = ssDhp.getSheetByName(tabName);
      if (!sheet) continue;
      
      var maxRows = Math.min(sheet.getLastRow(), 350);
      if (maxRows < 20) continue;
      
      var allDisplay = sheet.getRange(1, 1, Math.min(maxRows, 325), 18).getDisplayValues();
      var allValues = sheet.getRange(1, 1, Math.min(maxRows, 325), 18).getValues();
      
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
      
      // Gld Kering (R15) & Rj Basah (R22)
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
      
      // FINAL READINESS GATE:
      var s1Done = isSessionCheckedSelesaiGas_(sheet, 188);
      var s2Active = (s2.rjBasah > 0 || s2.hasilDryer > 0);
      var s2Done = !s2Active || isSessionCheckedSelesaiGas_(sheet, 253);
      var s3Active = (s3.rjBasah > 0 || s3.hasilDryer > 0);
      var s3Done = !s3Active || isSessionCheckedSelesaiGas_(sheet, 318);
      if (!s1Done || !s2Done || !s3Done) {
        logs.push(tabName + ": SKIP (Belum dicentang SELESAI operator S1=" + s1Done + ", S2=" + s2Done + ", S3=" + s3Done + ")");
        continue;
      }
      
      var targetDropdownRow = s3Active ? 313 : (s2Active ? 248 : 183);
      var dropdownVal = targetDropdownRow <= maxRows ? String(sheet.getRange(targetDropdownRow, 17).getDisplayValue() || "").trim() : "";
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
      
      if (rjBasah > 0 && sumSesiRjBasah > 0 && (rjBasah - sumSesiRjBasah) > 50) {
        logs.push(tabName + ": SKIP (Sisa Rj Basah belum di-dryer)");
        continue;
      }
      
      var susutPctCheck = ((gldKering - rjKering) / gldKering) * 100;
      if (susutPctCheck > 15.0 || susutPctCheck < -3.0) {
        logs.push(tabName + ": SKIP (Karantina Fisika susut=" + susutPctCheck.toFixed(2) + "%)");
        continue;
      }
      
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
      
      // Tanggal Proses Admoist Resmi untuk Kolom B DATA PROSES CKH (Cell R11)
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
      
      var jalurProses = "Manual";
      try {
        var valO8 = String(sheet.getRange("O8").getDisplayValue() || "").trim();
        if (/silo/i.test(valO8)) jalurProses = "Silo";
      } catch(e) {}
      
      var totalDebuKg = null;
      var debuList = [s1.debuKg, s2.debuKg, s3.debuKg];
      for (var di = 0; di < debuList.length; di++) {
        if (debuList[di] !== null && debuList[di] >= 0) {
          totalDebuKg = (totalDebuKg === null ? 0 : totalDebuKg) + debuList[di];
        }
      }
      if (totalDebuKg !== null) totalDebuKg = Math.round(totalDebuKg * 10) / 10;

      var payload = {
        action: "syncDhpToRekap",
        partaiId: tabName,
        noLaporan: noLap,
        userRole: "Auto-Trigger (Headless Server)",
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
      
      var mockEvt = { postData: { contents: JSON.stringify(payload) } };
      var res = doPost(mockEvt);
      logs.push(tabName + ": " + res.getContent());
    }
    Logger.log("Auto-Sync Selesai: " + JSON.stringify(logs));
  } catch (err) {
    Logger.log("Auto-Sync Exception: " + err.toString());
  }
}

function installAutoSyncTrigger() {
  uninstallAutoSyncTrigger();
  ScriptApp.newTrigger("autoSyncAllPartaiToServer")
    .timeBased()
    .everyMinutes(15)
    .create();
  Logger.log("SUKSES: Trigger otomatis setiap 15 menit terpasang!");
}

function uninstallAutoSyncTrigger() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === "autoSyncAllPartaiToServer") {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
  Logger.log("Trigger otomatis dinonaktifkan.");
}

/**
 * UTILITAS PERBAIKAN SATU KLIK (AMAN):
 * Mengonversi cell teks seperti "18,27 Mc" pada Kolom F & Kolom L di Sheet DATA PROSES CKH
 * menjadi angka murni (18.27) agar Format Angka Kustom Sheet menampilkan "Mc" otomatis
 * dan rumus di Tab FILTER DATA / DASHBOARD kembali membaca sebagai angka.
 * Tidak menyentuh cell rumus maupun cell yang sudah bertipe angka.
 */
function perbaikiFormatKadarAirTeks() {
  var ss = getSpreadsheetSafe_(SPREADSHEET_ID);
  var sheet = getSheetSafe_(ss, DEFAULT_SHEET);
  if (!sheet) throw new Error("Sheet '" + DEFAULT_SHEET + "' tidak ditemukan.");
  var lastRow = findActualLastRow_(sheet);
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

export { GAS_TEMPLATE_CODE };

interface GasCenterModalProps {
  isOpen: boolean;
  onClose: () => void;
  config: GasConfig;
  onSaveConfig: (cfg: GasConfig) => void;
  onForceRebuildCache: () => void;
  onManualSync: () => Promise<void>;
  isSyncing: boolean;
  onToggleAutoSync?: () => void;
  initialTab?: 'endpoint' | 'payload' | 'script';
  userRole?: UserRole;
}

export const GasCenterModalRekapCengkeh: React.FC<GasCenterModalProps> = ({
  isOpen,
  onClose,
  config,
  onSaveConfig,
  onForceRebuildCache,
  onManualSync,
  isSyncing,
  onToggleAutoSync,
  initialTab = 'endpoint',
  userRole = 'Admin'
}) => {
  const isAdmin = userRole === 'Admin';
  const [activeTab, setActiveTab] = useState<'endpoint' | 'payload' | 'script'>(
    initialTab === 'payload' && !isAdmin ? 'endpoint' : initialTab
  );
  const [execUrl, setExecUrl] = useState(config.execUrl);
  const [spreadsheetId, setSpreadsheetId] = useState(config.spreadsheetId);
  const [sheetName, setSheetName] = useState(config.sheetName);
  const [autoSync, setAutoSync] = useState(config.autoSync ?? true);
  const [copiedScript, setCopiedScript] = useState(false);

  React.useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab === 'payload' && !isAdmin ? 'endpoint' : initialTab);
    }
  }, [initialTab, isOpen, isAdmin]);

  React.useEffect(() => {
    setAutoSync(config.autoSync ?? true);
    setExecUrl(config.execUrl);
    setSpreadsheetId(config.spreadsheetId);
    setSheetName(config.sheetName);
  }, [config]);
  
  // Endpoint test state
  const [testResult, setTestResult] = useState<{ status: 'idle' | 'success' | 'error'; message: string }>({
    status: 'idle',
    message: ''
  });
  const [isTesting, setIsTesting] = useState(false);

  // Payload test state
  const [payloadMethod, setPayloadMethod] = useState<'GET' | 'POST'>('GET');
  const [payloadBody, setPayloadBody] = useState<string>('{\n  "action": "getData"\n}');
  const [payloadResult, setPayloadResult] = useState<{
    status: number;
    statusText: string;
    latencyMs: number;
    data: any;
    rawText: string;
  } | null>(null);
  const [isSendingPayload, setIsSendingPayload] = useState(false);
  const [payloadError, setPayloadError] = useState<string | null>(null);

  const handleSave = () => {
    const updated: GasConfig = {
      ...config,
      execUrl: execUrl.trim(),
      spreadsheetId: spreadsheetId.trim(),
      sheetName: sheetName.trim(),
      autoSync: autoSync
    };
    saveGasConfig(updated);
    onSaveConfig(updated);
    setTestResult({
      status: 'success',
      message: 'Konfigurasi endpoint GAS berhasil disimpan ke penyimpanan lokal!'
    });
  };

  const handleTestConnection = async () => {
    setIsTesting(true);
    setTestResult({ status: 'idle', message: 'Menguji pembacaan Sheets & endpoint tulis GAS...' });
    try {
      // 1. Uji Baca Google Sheets (GViz CSV)
      const gvizUrl = `https://docs.google.com/spreadsheets/d/${spreadsheetId}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(sheetName)}`;
      const res = await fetch(gvizUrl);
      if (!res.ok) {
        setTestResult({
          status: 'error',
          message: `Gagal membaca Google Sheets (HTTP ${res.status}: ${res.statusText}). Pastikan sheet memiliki akses baca publik (Anyone with link can view).`
        });
        return;
      }
      const bodyText = await res.text();
      if (isHtmlResponse(res, bodyText)) {
        setTestResult({
          status: 'error',
          message: `Google Sheets mengembalikan halaman HTML (akses sheet belum publik: "Anyone with link can view").`
        });
        return;
      }

      // 2. Uji Endpoint Tulis GAS Web App (action=ping)
      const { targetUrl } = resolveStaticSafeGasUrl(execUrl.trim());
      const sep = targetUrl.includes('?') ? '&' : '?';
      const pingUrl = `${targetUrl}${sep}action=ping&spreadsheetId=${encodeURIComponent(spreadsheetId.trim())}&sheet=${encodeURIComponent(sheetName.trim())}&t=${Date.now()}`;
      const gasRes = await fetch(pingUrl, { mode: 'cors' });
      const gasText = await gasRes.text();

      if (gasRes.status === 404) {
        setTestResult({
          status: 'error',
          message: `Baca Sheets "${sheetName}" OK (200), TETAPI Endpoint Tulis GAS mengembalikan HTTP 404 (Not Found). URL Web App saat ini sudah tidak aktif/belum di-deploy. Buka tab "Template Script GAS", pasang Kode.gs ke Ekstensi > Apps Script, deploy sebagai Web App ("Siapa saja / Anyone"), lalu tempel URL /exec barunya di sini.`
        });
        return;
      }

      if (!gasRes.ok) {
        setTestResult({
          status: 'error',
          message: `Baca Sheets "${sheetName}" OK (200), TETAPI Endpoint GAS merespons HTTP ${gasRes.status} (${gasRes.statusText}). Periksa deployment Web App GAS.`
        });
        return;
      }

      if (isHtmlResponse(gasRes, gasText)) {
        setTestResult({
          status: 'error',
          message: `Baca Sheets "${sheetName}" OK (200), TETAPI Endpoint GAS mengembalikan halaman HTML/Login. Pastikan saat Deploy Web App pilihan "Yang memiliki akses" disetel ke "Siapa saja (Anyone)".`
        });
        return;
      }

      let gasJson: any = null;
      try {
        gasJson = JSON.parse(gasText);
      } catch {
        gasJson = null;
      }

      if (!gasJson || gasJson.status === 'error') {
        setTestResult({
          status: 'error',
          message: `Baca Sheets OK, tetapi GAS melaporkan error: ${gasJson?.message || 'Respon bukan JSON valid'}.`
        });
        return;
      }

      setTestResult({
        status: 'success',
        message: `Koneksi Baca Sheets "${sheetName}" & Endpoint Tulis GAS aktif sempurna! (${gasJson.message || 'HTTP 200 OK'}, Baris data terdeteksi: ${gasJson.actualDataRows ?? '-'}).`
      });
    } catch (e: any) {
      setTestResult({
        status: 'error',
        message: `Uji koneksi gagal: ${e.message || String(e)}`
      });
    } finally {
      setIsTesting(false);
    }
  };

  const handleSendPayloadTest = async () => {
    setIsSendingPayload(true);
    setPayloadError(null);
    setPayloadResult(null);
    try {
      const res = await testGasPayload(execUrl, payloadMethod, payloadBody);
      setPayloadResult(res);
    } catch (e: any) {
      setPayloadError(e.message || String(e));
    } finally {
      setIsSendingPayload(false);
    }
  };

  const handleResetDefaults = () => {
    setExecUrl(DEFAULT_EXEC_URL);
    setSpreadsheetId(DEFAULT_SPREADSHEET_ID);
    setSheetName(DEFAULT_SHEET_NAME);
  };

  if (!isOpen) return null;

  return (
    <div 
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/75 lg:backdrop-blur-xs no-print animate-in fade-in duration-200"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="relative w-full max-w-2xl max-h-[90dvh] overflow-y-auto bg-white rounded-2xl shadow-2xl border border-slate-200 p-4 sm:p-6 pb-[calc(1.25rem+env(safe-area-inset-bottom))] text-slate-800 flex flex-col">
        <button
          onClick={onClose}
          className="absolute top-3 right-3 sm:top-4 sm:right-4 min-h-[44px] min-w-[44px] lg:min-h-[36px] lg:min-w-[36px] inline-flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer"
        >
          <X className="w-5 h-5" />
        </button>

        {/* Modal Header */}
        <div className="flex items-center gap-3 mb-4 pr-11">
          <div className="w-10 h-10 rounded-xl bg-emerald-500/10 flex items-center justify-center text-emerald-600 shrink-0">
            <Database className="w-6 h-6" />
          </div>
          <div className="min-w-0">
            <h2 className="text-base sm:text-lg font-bold text-slate-900 flex items-center gap-2 flex-wrap">
              <span>Headless GAS Center</span>
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-mono font-bold">
                REST API
              </span>
            </h2>
            <p className="text-xs text-slate-500">Konfigurasi Cloud REST Endpoint, Auto-Sync & Payload Testing Console</p>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="flex items-center gap-2 border-b border-slate-200 pb-2 mb-4 overflow-x-auto whitespace-nowrap no-scrollbar shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('endpoint')}
            className={`shrink-0 min-h-[44px] lg:min-h-[34px] flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
              activeTab === 'endpoint'
                ? 'bg-blue-50 text-blue-700 border border-blue-200'
                : 'text-slate-500 hover:text-slate-800 hover:bg-slate-50'
            }`}
          >
            <Sliders className="w-3.5 h-3.5" />
            <span>Pengaturan Endpoint & Sinkronisasi</span>
          </button>
          {isAdmin && (
            <button
              type="button"
              onClick={() => setActiveTab('payload')}
              className={`shrink-0 min-h-[44px] lg:min-h-[34px] flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                activeTab === 'payload'
                  ? 'bg-blue-50 text-blue-700 border border-blue-200'
                  : 'text-slate-500 hover:text-slate-800 hover:bg-slate-50'
              }`}
            >
              <Code2 className="w-3.5 h-3.5" />
              <span>Payload Testing Console</span>
              <span className="text-[9px] bg-amber-100 text-amber-800 px-1.5 py-0.2 rounded font-mono font-bold">
                doGet/doPost
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveTab('script')}
            className={`shrink-0 min-h-[44px] lg:min-h-[34px] flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
              activeTab === 'script'
                ? 'bg-blue-50 text-blue-700 border border-blue-200'
                : 'text-slate-500 hover:text-slate-800 hover:bg-slate-50'
            }`}
          >
            <FileCode className="w-3.5 h-3.5" />
            <span>Template Script GAS</span>
          </button>
        </div>

        {/* Tab 1: Endpoint & Sync Configuration */}
        {activeTab === 'endpoint' && (
          <div className="space-y-4 text-xs md:text-sm">
            {/* Status Sinkronisasi & Auto-Sync Switch */}
            <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div>
                  <span className="text-slate-500 text-xs">Sinkronisasi Terakhir:</span>
                  <p className="font-semibold text-slate-800 text-xs mt-0.5">
                    {config.lastSyncedAt || 'Belum tersinkron (menggunakan cache lokal)'}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={onManualSync}
                    disabled={isSyncing}
                    className="min-h-[44px] lg:min-h-[34px] px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1.5 disabled:opacity-50 transition-colors cursor-pointer shadow-2xs"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                    <span>{isSyncing ? 'Menyinkronkan...' : 'Sinkronkan Sekarang'}</span>
                  </button>
                </div>
              </div>

              {/* Auto-Sync Banner */}
              <div className="pt-2 border-t border-slate-200 flex items-center justify-between text-xs">
                <div className="flex items-center gap-2">
                  <RefreshCw className={`w-4 h-4 ${autoSync ? 'animate-spin text-emerald-600' : 'text-slate-400'}`} />
                  <div>
                    <span className="font-semibold text-slate-800">Live Auto-Sync (Interval Realtime)</span>
                    <p className="text-[11px] text-slate-500">Logo berputar terus menerus & sinkronisasi otomatis tiap 60 detik</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const next = !autoSync;
                    setAutoSync(next);
                    if (onToggleAutoSync) onToggleAutoSync();
                  }}
                  className={`min-h-[44px] lg:min-h-[32px] px-3.5 py-1 rounded-full text-xs font-bold transition-colors cursor-pointer border shrink-0 ${
                    autoSync
                      ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                      : 'bg-slate-200 text-slate-600 border-slate-300'
                  }`}
                >
                  {autoSync ? 'AKTIF (ON)' : 'NONAKTIF (OFF)'}
                </button>
              </div>
            </div>

            {/* Form Endpoint */}
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Apps Script Web App Exec URL (Tier 1 REST):
                </label>
                <input
                  type="text"
                  value={execUrl}
                  onChange={(e) => setExecUrl(e.target.value)}
                  placeholder="https://script.google.com/macros/s/.../exec"
                  className="w-full px-3 py-2 min-h-[44px] lg:min-h-[36px] text-xs font-mono rounded-lg border border-slate-300 focus:outline-hidden focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 bg-white"
                />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    ID Spreadsheet:
                  </label>
                  <input
                    type="text"
                    value={spreadsheetId}
                    onChange={(e) => setSpreadsheetId(e.target.value)}
                    placeholder="ID Spreadsheet Google Sheets"
                    className="w-full px-3 py-2 min-h-[44px] lg:min-h-[36px] text-xs font-mono rounded-lg border border-slate-300 focus:outline-hidden focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 bg-white"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Nama Sheet Sumber Data:
                  </label>
                  <input
                    type="text"
                    value={sheetName}
                    onChange={(e) => setSheetName(e.target.value)}
                    placeholder="DATA PROSES CKH"
                    className="w-full px-3 py-2 min-h-[44px] lg:min-h-[36px] text-xs rounded-lg border border-slate-300 focus:outline-hidden focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 bg-white"
                  />
                </div>
              </div>
            </div>

            {/* Test & Result Box */}
            {testResult.status !== 'idle' && (
              <div
                className={`p-3 rounded-xl border text-xs flex items-start gap-2.5 ${
                  testResult.status === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-rose-50 border-rose-200 text-rose-900'
                }`}
              >
                {testResult.status === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                )}
                <div className="leading-relaxed">{testResult.message}</div>
              </div>
            )}

            {/* Aksi Konfigurasi */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleTestConnection}
                  disabled={isTesting}
                  className="min-h-[44px] lg:min-h-[34px] px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <Terminal className="w-3.5 h-3.5" />
                  <span>{isTesting ? 'Menguji...' : 'Uji Koneksi Sheets & GAS'}</span>
                </button>

                <button
                  type="button"
                  onClick={handleResetDefaults}
                  className="min-h-[44px] lg:min-h-[34px] px-3 py-1.5 rounded-lg text-xs font-medium text-slate-500 hover:text-slate-800 transition-colors cursor-pointer"
                >
                  Reset Default
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={onForceRebuildCache}
                  className="min-h-[44px] lg:min-h-[34px] px-3 py-1.5 rounded-lg text-xs font-medium text-amber-700 hover:bg-amber-50 border border-amber-300 transition-colors flex items-center gap-1 cursor-pointer"
                  title="Bangun ulang cache lokal dari snapshot awal"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reset Cache</span>
                </button>

                <button
                  type="button"
                  onClick={handleSave}
                  className="min-h-[44px] lg:min-h-[34px] px-4 py-1.5 rounded-lg text-xs font-semibold bg-blue-700 hover:bg-blue-800 text-white shadow-xs transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>Simpan Konfigurasi</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Tab 2: Payload Testing Console (doGet / doPost - Khusus Admin) */}
        {activeTab === 'payload' && isAdmin && (
          <div className="space-y-4 text-xs md:text-sm">
            <div className="p-3 rounded-xl bg-blue-50/60 border border-blue-200 text-blue-900 text-xs">
              <p className="font-semibold flex items-center gap-1.5 mb-1">
                <Terminal className="w-3.5 h-3.5 text-blue-600" />
                <span>Headless Google Apps Script Payload Tester</span>
              </p>
              <p className="text-slate-600 text-[11px] leading-relaxed">
                Uji interaktif pengiriman payload REST ke endpoint Google Apps Script Web App (<code className="font-mono bg-blue-100 px-1 rounded">doGet</code> / <code className="font-mono bg-blue-100 px-1 rounded">doPost</code>).
              </p>
            </div>

            {/* Method & Preset Selector */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-slate-700">Metode HTTP:</span>
                <div className="inline-flex rounded-lg border border-slate-300 p-0.5 bg-slate-100 gap-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setPayloadMethod('GET');
                      setPayloadBody('{\n  "action": "getData"\n}');
                    }}
                    className={`min-h-[44px] lg:min-h-[32px] px-3 py-1 rounded-md text-xs font-bold transition-colors cursor-pointer ${
                      payloadMethod === 'GET'
                        ? 'bg-blue-600 text-white shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    GET (doGet)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPayloadMethod('POST');
                      setPayloadBody('{\n  "action": "ping",\n  "timestamp": "' + new Date().toISOString() + '"\n}');
                    }}
                    className={`min-h-[44px] lg:min-h-[32px] px-3 py-1 rounded-md text-xs font-bold transition-colors cursor-pointer ${
                      payloadMethod === 'POST'
                        ? 'bg-blue-600 text-white shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    POST (doPost)
                  </button>
                </div>
              </div>

              {/* Preset Payload Buttons */}
              <div className="flex items-center gap-1.5 text-xs">
                <span className="text-slate-400 text-[11px]">Preset:</span>
                <button
                  type="button"
                  onClick={() => setPayloadBody('{\n  "action": "getData"\n}')}
                  className="min-h-[44px] lg:min-h-[28px] px-2.5 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-mono cursor-pointer"
                >
                  getData
                </button>
                <button
                  type="button"
                  onClick={() => setPayloadBody('{\n  "action": "ping",\n  "sender": "PT Batu Karang Divisi I"\n}')}
                  className="min-h-[44px] lg:min-h-[28px] px-2.5 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-mono cursor-pointer"
                >
                  ping
                </button>
              </div>
            </div>

            {/* Payload Editor */}
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                JSON Payload:
              </label>
              <textarea
                rows={4}
                value={payloadBody}
                onChange={(e) => setPayloadBody(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono bg-slate-950 text-emerald-400 rounded-xl border border-slate-700 focus:outline-hidden focus:ring-2 focus:ring-blue-500"
              />
            </div>

            {/* Action Buttons */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-slate-400 font-mono truncate max-w-full sm:max-w-sm">
                Target: {execUrl.substring(0, 48)}...
              </span>
              <button
                type="button"
                onClick={handleSendPayloadTest}
                disabled={isSendingPayload}
                className="min-h-[44px] lg:min-h-[34px] px-4 py-1.5 rounded-lg text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white shadow-xs flex items-center gap-1.5 disabled:opacity-60 transition-colors cursor-pointer"
              >
                {isSendingPayload ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Mengirim Payload...</span>
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5" />
                    <span>Kirim & Uji Payload</span>
                  </>
                )}
              </button>
            </div>

            {/* Payload Result Viewer */}
            {payloadError && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-900 text-xs flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <div>
                  <span className="font-bold">Error Kirim Payload:</span>
                  <p className="mt-0.5">{payloadError}</p>
                </div>
              </div>
            )}

            {payloadResult && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2">
                <div className="flex items-center justify-between pb-2 border-b border-slate-200 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-slate-800">Respon Server:</span>
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold font-mono ${
                      payloadResult.status === 200 ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                    }`}>
                      HTTP {payloadResult.status} {payloadResult.statusText}
                    </span>
                  </div>
                  <span className="text-[11px] text-slate-500 font-mono">
                    Latency: {payloadResult.latencyMs} ms
                  </span>
                </div>
                <div>
                  <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider block mb-1">
                    Response Payload Data:
                  </span>
                  <pre className="max-h-48 overflow-y-auto p-2.5 rounded-lg bg-slate-900 text-slate-200 text-[11px] font-mono whitespace-pre-wrap">
                    {typeof payloadResult.data === 'object'
                      ? JSON.stringify(payloadResult.data, null, 2)
                      : payloadResult.rawText}
                  </pre>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Tab 3: Template Script Google Apps Script Backend (doGet / doPost) */}
        {activeTab === 'script' && (
          <div className="space-y-4 text-xs md:text-sm">
            {/* Banner Penjelasan Resmi 1 File Tunggal */}
            <div className="p-4 rounded-xl bg-slate-900 border border-emerald-500/40 text-slate-200 space-y-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-bold text-white text-sm flex items-center gap-2">
                    <FileCode className="w-5 h-5 text-emerald-400" />
                    <span>Kode GAS Resmi All-in-One: Kode.gs</span>
                  </span>
                  <span className="text-[10px] px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 font-bold uppercase tracking-wide">
                    Satu-Satunya File Yang Berlaku
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(GAS_TEMPLATE_CODE);
                    setCopiedScript(true);
                    setTimeout(() => setCopiedScript(false), 2500);
                  }}
                  className="min-h-[44px] lg:min-h-[36px] px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs flex items-center gap-1.5 transition-colors cursor-pointer shadow-md"
                >
                  {copiedScript ? <Check className="w-3.5 h-3.5 text-white" /> : <Copy className="w-3.5 h-3.5 text-white" />}
                  <span>{copiedScript ? 'Tersalin Utuh ke Clipboard!' : 'Salin Seluruh Kode.gs'}</span>
                </button>
              </div>

              {/* Panduan 3 Langkah */}
              <div className="p-3 rounded-lg bg-slate-950/70 border border-slate-800 text-[11px] text-slate-300 space-y-2 leading-relaxed">
                <div className="font-bold text-emerald-400 uppercase tracking-wider flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>3 Langkah Cepat &amp; Pasti Berhasil:</span>
                </div>
                <ol className="list-decimal list-inside space-y-1 pl-1 text-slate-300">
                  <li>
                    <strong>Buka Editor Apps Script:</strong> Buka spreadsheet Rekap <code className="text-amber-300 font-mono">1bYUgDYlb3PcVSWLlkqeh-Rh23tpXDL1bV-8F6Sur-9M</code> &gt; klik menu atas <strong>Ekstensi &gt; Apps Script</strong>.
                  </li>
                  <li>
                    <strong>Timpa File Kode.gs:</strong> Buka file <strong>Kode.gs</strong>, hapus seluruh isinya (<kbd className="px-1 bg-slate-800 rounded font-mono">Ctrl+A</kbd> &gt; <kbd className="px-1 bg-slate-800 rounded font-mono">Del</kbd>), lalu tempelkan (Paste) seluruh kode di bawah ini.
                    <span className="block text-amber-300 text-[10.5px] mt-0.5">
                      *Catatan: Jika Anda sebelumnya sempat membuat file terpisah bernama <em>IntegrasiDHP.gs</em>, hapus saja file tersebut agar tidak membingungkan atau duplikasi fungsi.
                    </span>
                  </li>
                  <li>
                    <strong>Deploy Versi Baru (Wajib!):</strong> Klik tombol biru <strong>Terapkan (Deploy)</strong> &gt; <strong>Kelola Penerapan (Manage deployments)</strong> &gt; klik ikon Pensil <strong>Edit</strong> &gt; Versi: <strong>Versi baru (New version)</strong> &gt; Siapa saja (Anyone) &gt; klik <strong>Terapkan</strong>.
                  </li>
                </ol>
                <div className="pt-2 border-t border-slate-800 text-[11px] text-emerald-300 flex items-center gap-1.5">
                  <Zap className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span>
                    <strong>Anti-Error &amp; Auto-Sync:</strong> Kode ini sudah memperbaiki error browser (tidak akan muncul <code>Cannot read properties of null</code>), menjaga rumus sheet otomatis, dan siap sinkronisasi dari Kertas Kerja DHP.
                  </span>
                </div>
              </div>
            </div>

            <div className="relative">
              <pre className="max-h-[340px] overflow-y-auto p-3.5 rounded-xl bg-slate-950 text-emerald-400 font-mono text-[11px] leading-relaxed border border-slate-800 whitespace-pre-wrap select-all">
                {GAS_TEMPLATE_CODE}
              </pre>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
