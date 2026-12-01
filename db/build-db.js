const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const root = path.resolve(__dirname, '..');
const romsDir = process.env.ROMS_DIR ? path.resolve(process.env.ROMS_DIR) : path.join(root, 'Minimal-Set-base', 'Roms');
const imagesDir = path.join(root, 'Minimal-Set-images');
const dbPath = path.join(__dirname, 'roms.sqlite');
const SAVE_EXTENSIONS = new Set(['.sav', '.srm', '.state', '.frz', '.bkp', '.rtc']);

function findImage(resDir, filename) {
  if (!fs.existsSync(resDir)) return null;
  const prefix = `${filename}.`;
  const matches = fs.readdirSync(resDir)
    .filter((entry) => entry.startsWith(prefix))
    .sort();
  if (!matches.length) return null;
  const preferred = matches.find((entry) => entry.toLowerCase().endsWith('.png')) || matches[0];
  return path.resolve(path.join(resDir, preferred));
}

function walk(dir) {
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...walk(full));
      continue;
    }
    if (SAVE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
    if (/\.ss\d+$/i.test(entry.name)) continue;
    found.push(full);
  }
  return found;
}

function readPrevious() {
  const empty = { trashed: new Set(), favorites: new Set(), addedAt: new Map(), openCount: new Map(), reviews: new Map() };
  if (!fs.existsSync(dbPath)) return empty;
  try {
    const previous = new DatabaseSync(dbPath, { readOnly: true });
    const columns = previous.prepare('PRAGMA table_info(roms)').all();
    const hasLixeira = columns.some((column) => column.name === 'lixeira');
    const hasFavorito = columns.some((column) => column.name === 'favorito');
    const hasAddedAt = columns.some((column) => column.name === 'added_at');
    const hasOpenCount = columns.some((column) => column.name === 'open_count');
    const hasReview = columns.some((column) => column.name === 'review');
    const conditions = [];
    if (hasLixeira) conditions.push('lixeira = 1');
    if (hasFavorito) conditions.push('favorito = 1');
    const rows = conditions.length ? previous.prepare(`
      SELECT rom_path,
             ${hasLixeira ? 'lixeira' : '0 AS lixeira'},
             ${hasFavorito ? 'favorito' : '0 AS favorito'}
      FROM roms WHERE ${conditions.join(' OR ')}
    `).all() : [];
    const addedAt = new Map();
    if (hasAddedAt) {
      for (const row of previous.prepare('SELECT rom_path, added_at FROM roms WHERE added_at IS NOT NULL').all()) {
        addedAt.set(row.rom_path, row.added_at);
      }
    }
    const openCount = new Map();
    if (hasOpenCount) {
      for (const row of previous.prepare('SELECT rom_path, open_count FROM roms WHERE open_count > 0').all()) {
        openCount.set(row.rom_path, row.open_count);
      }
    }
    const reviews = new Map();
    if (hasReview) {
      for (const row of previous.prepare('SELECT rom_path, review FROM roms WHERE review IS NOT NULL AND review != \'\'').all()) {
        reviews.set(row.rom_path, row.review);
      }
    }
    previous.close();
    return {
      trashed: new Set(rows.filter((row) => row.lixeira).map((row) => row.rom_path)),
      favorites: new Set(rows.filter((row) => row.favorito).map((row) => row.rom_path)),
      addedAt,
      openCount,
      reviews
    };
  } catch {
    return empty;
  }
}

const previous = readPrevious();
fs.rmSync(dbPath, { force: true });

const db = new DatabaseSync(dbPath);

db.exec(`
  CREATE TABLE roms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    system TEXT NOT NULL,
    name TEXT NOT NULL,
    filename TEXT NOT NULL,
    rom_path TEXT NOT NULL,
    image_200 TEXT,
    image_300 TEXT,
    size INTEGER NOT NULL DEFAULT 0,
    has_image INTEGER NOT NULL DEFAULT 0,
    lixeira INTEGER NOT NULL DEFAULT 0,
    favorito INTEGER NOT NULL DEFAULT 0,
    added_at TEXT,
    open_count INTEGER NOT NULL DEFAULT 0,
    review TEXT
  );
  CREATE INDEX idx_roms_system ON roms(system);
  CREATE INDEX idx_roms_name ON roms(name);
  CREATE INDEX idx_roms_size ON roms(size);
  CREATE INDEX idx_roms_lixeira ON roms(lixeira);
  CREATE INDEX idx_roms_favorito ON roms(favorito);
  CREATE INDEX idx_roms_open_count ON roms(open_count);
`);

const insert = db.prepare(`
  INSERT INTO roms (system, name, filename, rom_path, image_200, image_300, size, has_image, lixeira, favorito, added_at, open_count, review)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

let total = 0;
let withImage = 0;

for (const romPath of walk(romsDir)) {
  const relative = path.relative(romsDir, romPath);
  const parts = relative.split(path.sep);
  const system = parts.length > 1 ? parts[0] : '(root)';
  const filename = path.basename(romPath);
  const name = filename.replace(/\.[^.]+$/, '');

  const found200 = findImage(path.join(imagesDir, '200x200', 'Roms', system, '.res'), filename);
  const found300 = findImage(path.join(imagesDir, '300x300', 'Roms', system, '.res'), filename);
  const final200 = found200 || found300;
  const final300 = found300 || found200;
  const hasImage = final200 || final300 ? 1 : 0;
  const absolutePath = path.resolve(romPath);
  const stats = fs.statSync(romPath);
  const addedAt = previous.addedAt.get(absolutePath) || stats.mtime.toISOString();

  insert.run(
    system,
    name,
    filename,
    absolutePath,
    final200,
    final300,
    stats.size,
    hasImage,
    previous.trashed.has(absolutePath) ? 1 : 0,
    previous.favorites.has(absolutePath) ? 1 : 0,
    addedAt,
    previous.openCount.get(absolutePath) ?? 0,
    previous.reviews.get(absolutePath) ?? null
  );

  total += 1;
  withImage += hasImage;
}

db.close();

console.log(`${total} ROMs indexados (${withImage} com imagem) em ${dbPath}`);
