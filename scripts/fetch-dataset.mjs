#!/usr/bin/env node
/**
 * fetch-dataset.mjs
 *
 * Downloads the public Swiggy restaurant/menu workbook used as Twiggy's
 * SUPPLEMENTARY real-data source (the official India AI Open dataset was not
 * available to us — see docs/DATA_SOURCES.md) and converts its "Swiggy Data"
 * sheet to CSV at data/raw/swiggy_data.csv.
 *
 * Only the source columns we actually use are written. Excel formula columns
 * (Day/Quarter/Week/Food type) are NOT trusted and are dropped: "Food type" in
 * the workbook is a naive keyword formula (it labels every "Biryani" non-veg),
 * so Twiggy recomputes diet classification itself in prepare-dataset.ts.
 *
 * Usage:  node scripts/fetch-dataset.mjs [--source <path-to-local-xlsx>]
 */
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const RAW_DIR = path.join(ROOT, 'data', 'raw');

export const SOURCE = {
  name: 'Swiggy Food Data (public GitHub workbook)',
  repo: 'https://github.com/bhartikoli0105/Sales-performance-analysis',
  file: 'Swiggy excel dashboard.xlsx',
  commit: '9f82d5c31a7a9bab84662a3410d1682109c9fe36',
  url: 'https://raw.githubusercontent.com/bhartikoli0105/Sales-performance-analysis/9f82d5c31a7a9bab84662a3410d1682109c9fe36/Swiggy%20excel%20dashboard.xlsx',
  sheet: 'Swiggy Data',
  license: 'No license file published in the source repository. Underlying records are public Swiggy restaurant/menu listings collected by third parties. Used here for a non-commercial challenge submission; verify terms before any commercial redistribution.',
};

const KEEP = ['State', 'City', 'Restaurant Name', 'Location', 'Category', 'Dish Name', 'Price (INR)', 'Rating', 'Rating Count'];

function download(url, dest, redirects = 0) {
  return new Promise((resolve, reject) => {
    https
      .get(url, (res) => {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          if (redirects > 5) return reject(new Error('Too many redirects'));
          res.resume();
          return resolve(download(res.headers.location, dest, redirects + 1));
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`Download failed: HTTP ${res.statusCode}`));
        }
        const out = fs.createWriteStream(dest);
        res.pipe(out);
        out.on('finish', () => out.close(() => resolve(dest)));
        out.on('error', reject);
      })
      .on('error', reject);
  });
}

function csvCell(v) {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function cellValue(v) {
  if (v && typeof v === 'object') {
    if ('result' in v) return v.result; // formula cell
    if ('text' in v) return v.text; // hyperlink
    if ('richText' in v) return v.richText.map((r) => r.text).join('');
  }
  return v;
}

async function main() {
  fs.mkdirSync(RAW_DIR, { recursive: true });
  const argIdx = process.argv.indexOf('--source');
  let xlsxPath = argIdx > -1 ? process.argv[argIdx + 1] : path.join(RAW_DIR, 'swiggy_source.xlsx');

  if (argIdx === -1 && !fs.existsSync(xlsxPath)) {
    console.log(`Downloading ${SOURCE.url}`);
    await download(SOURCE.url, xlsxPath);
  }
  const stat = fs.statSync(xlsxPath);
  console.log(`Workbook: ${xlsxPath} (${(stat.size / 1e6).toFixed(1)} MB)`);

  const reader = new ExcelJS.stream.xlsx.WorkbookReader(xlsxPath, { worksheets: 'emit', sharedStrings: 'cache', hyperlinks: 'ignore', styles: 'ignore' });
  const csvPath = path.join(RAW_DIR, 'swiggy_data.csv');
  const out = fs.createWriteStream(csvPath);
  let header = null;
  let idx = null;
  let rows = 0;
  let found = false;

  for await (const ws of reader) {
    if (ws.name !== SOURCE.sheet) {
      // drain other sheets
      for await (const _ of ws) { /* skip */ }
      continue;
    }
    found = true;
    for await (const row of ws) {
      const values = row.values.slice(1).map(cellValue);
      if (!header) {
        header = values.map((v) => String(v ?? '').trim());
        idx = KEEP.map((k) => header.indexOf(k));
        const missing = KEEP.filter((_, i) => idx[i] === -1);
        if (missing.length) throw new Error(`Source schema changed; missing columns: ${missing.join(', ')}`);
        out.write(KEEP.map(csvCell).join(',') + '\n');
        continue;
      }
      out.write(idx.map((i) => csvCell(values[i])).join(',') + '\n');
      rows++;
    }
  }
  await new Promise((r) => out.end(r));
  if (!found) throw new Error(`Sheet "${SOURCE.sheet}" not found`);

  const meta = { ...SOURCE, retrievedAt: new Date().toISOString(), rows, columns: KEEP, csv: 'data/raw/swiggy_data.csv' };
  fs.writeFileSync(path.join(RAW_DIR, 'source-meta.json'), JSON.stringify(meta, null, 2));
  console.log(`Wrote ${rows} rows -> ${csvPath}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
