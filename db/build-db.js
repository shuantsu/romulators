const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const root = path.resolve(__dirname, '..');
const romsDir = process.env.ROMS_DIR ? path.resolve(process.env.ROMS_DIR) : path.join(root, 'Minimal-Set-base', 'Roms');
const imagesDir = path.join(root, 'Minimal-Set-images');
const dbPath = path.join(__dirname, 'roms.sqlite');

function walk(dir) {
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...walk(full));
    else found.push(full);
  }
  return found;
}

function readFlags() {
  const empty = { trashed: new Set(), favorites: new Set() };
  if (!fs.existsSync(dbPath)) return empty;
  try {
    const previous = new DatabaseSync(dbPath, { readOnly: true });
    const columns = previous.prepare('PRAGMA table_info(roms)').all();
    const hasLixeira = columns.some((column) => column.name === 'lixeira');
    const hasFavorito = columns.some((column) => column.name === 'favorito');
    const conditions = [];
    if (hasLixeira) conditions.push('lixeira = 1');
    if (hasFavorito) conditions.push('favorito = 1');
    const rows = conditions.length ? previous.prepare(`
      SELECT rom_path,
             ${hasLixeira ? 'lixeira' : '0 AS lixeira'},
             ${hasFavorito ? 'favorito' : '0 AS favorito'}
      FROM roms WHERE ${conditions.join(' OR ')}
    `).all() : [];
    previous.close();
    return {
      trashed: new Set(rows.filter((row) => row.lixeira).map((row) => row.rom_path)),
      favorites: new Set(rows.filter((row) => row.favorito).map((row) => row.rom_path))
    };
  } catch {
    return empty;
  }
}

const flags = readFlags();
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
    favorito INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX idx_roms_system ON roms(system);
  CREATE INDEX idx_roms_name ON roms(name);
  CREATE INDEX idx_roms_size ON roms(size);
  CREATE INDEX idx_roms_lixeira ON roms(lixeira);
  CREATE INDEX idx_roms_favorito ON roms(favorito);
`);

const insert = db.prepare(`
  INSERT INTO roms (system, name, filename, rom_path, image_200, image_300, size, has_image, lixeira, favorito)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

let total = 0;
let withImage = 0;

for (const romPath of walk(romsDir)) {
  const relative = path.relative(romsDir, romPath);
  const parts = relative.split(path.sep);
  const system = parts.length > 1 ? parts[0] : '(root)';
  const filename = path.basename(romPath);
  const name = filename.replace(/\.[^.]+$/, '');

  const image200 = path.join(imagesDir, '200x200', 'Roms', system, '.res', `${filename}.png`);
  const image300 = path.join(imagesDir, '300x300', 'Roms', system, '.res', `${filename}.png`);
  const final200 = fs.existsSync(image200) ? path.resolve(image200) : null;
  const final300 = fs.existsSync(image300) ? path.resolve(image300) : null;
  const hasImage = final200 || final300 ? 1 : 0;
  const absolutePath = path.resolve(romPath);

  insert.run(
    system,
    name,
    filename,
    absolutePath,
    final200,
    final300,
    fs.statSync(romPath).size,
    hasImage,
    flags.trashed.has(absolutePath) ? 1 : 0,
    flags.favorites.has(absolutePath) ? 1 : 0
  );

  total += 1;
  withImage += hasImage;
}

db.close();

console.log(`${total} ROMs indexados (${withImage} com imagem) em ${dbPath}`);
