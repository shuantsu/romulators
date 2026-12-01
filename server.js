const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { emulatorBySystem, emulatorByExtension } = require(path.join(__dirname, 'public', 'emulator-map.js'));

const root = __dirname;
const dbPath = path.join(root, 'db', 'roms.sqlite');
const buildScript = path.join(root, 'db', 'build-db.js');
const romsDir = process.env.ROMS_DIR ? path.resolve(process.env.ROMS_DIR) : path.join(root, 'Minimal-Set-base', 'Roms');
const imagesDir = path.join(root, 'Minimal-Set-images');
const port = Number(process.env.PORT) || 3000;
const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.bmp'];

if (!fs.existsSync(dbPath)) {
  console.error('Banco nao encontrado. Rode: npm run build-db');
  process.exit(1);
}

function openDb() {
  const database = new DatabaseSync(dbPath);
  const columns = database.prepare('PRAGMA table_info(roms)').all();
  if (!columns.some((column) => column.name === 'lixeira')) {
    database.exec('ALTER TABLE roms ADD COLUMN lixeira INTEGER NOT NULL DEFAULT 0');
  }
  if (!columns.some((column) => column.name === 'favorito')) {
    database.exec('ALTER TABLE roms ADD COLUMN favorito INTEGER NOT NULL DEFAULT 0');
  }
  if (!columns.some((column) => column.name === 'added_at')) {
    database.exec('ALTER TABLE roms ADD COLUMN added_at TEXT');
  }
  if (!columns.some((column) => column.name === 'open_count')) {
    database.exec('ALTER TABLE roms ADD COLUMN open_count INTEGER NOT NULL DEFAULT 0');
  }
  if (!columns.some((column) => column.name === 'review')) {
    database.exec('ALTER TABLE roms ADD COLUMN review TEXT');
  }
  return database;
}

let db = openDb();

function viewFromQuery(value) {
  return ['jogos', 'lixeira', 'favoritos', 'reviews'].includes(value) ? value : 'jogos';
}

function viewConditions(view) {
  const conditions = ['lixeira = ?'];
  const params = [view === 'lixeira' ? 1 : 0];
  if (view === 'favoritos') conditions.push('favorito = 1');
  if (view === 'reviews') conditions.push('open_count > 0');
  return { conditions, params };
}

function launchCommand(rom) {
  const extension = rom.filename.split('.').pop().toLowerCase();
  const emulator = emulatorBySystem[rom.system] || emulatorByExtension[extension] || '';
  return `${emulator} "${rom.rom_path}"`.trim();
}

function launchParts(rom) {
  const extension = rom.filename.split('.').pop().toLowerCase();
  const emulator = String(emulatorBySystem[rom.system] || emulatorByExtension[extension] || '').trim();
  if (!emulator) return null;
  const [executable, ...args] = emulator.split(/\s+/);
  return { executable, args: [...args, rom.rom_path] };
}

function copySystemRoms(system, destinationDir, { overwrite = false } = {}) {
  const name = String(system || '').trim();
  const folder = String(destinationDir || '').trim();
  if (!name || !folder) {
    const error = new Error('Sistema e pasta de destino sao obrigatorios');
    error.status = 400;
    throw error;
  }

  const destination = path.resolve(folder);
  const sourceRoot = path.resolve(romsDir);
  if (destination === sourceRoot || destination.startsWith(sourceRoot + path.sep)) {
    const error = new Error('A pasta de destino nao pode ser a colecao de ROMs');
    error.status = 400;
    throw error;
  }

  const rows = db.prepare(`
    SELECT filename, rom_path FROM roms
    WHERE system = ? COLLATE NOCASE AND lixeira = 0
    ORDER BY filename COLLATE NOCASE
  `).all(name);

  fs.mkdirSync(destination, { recursive: true });

  const result = { system: name, destination, total: rows.length, copied: 0, skipped: 0, missing: 0 };
  for (const rom of rows) {
    const target = path.join(destination, path.basename(rom.filename));
    if (!fs.existsSync(rom.rom_path)) {
      result.missing += 1;
      continue;
    }
    if (!overwrite && fs.existsSync(target)) {
      result.skipped += 1;
      continue;
    }
    fs.copyFileSync(rom.rom_path, target);
    result.copied += 1;
  }
  return result;
}

function listRomsSystems() {
  if (!fs.existsSync(romsDir)) return [];
  return fs.readdirSync(romsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

function moveFile(source, target) {
  if (path.resolve(source) === path.resolve(target)) return;
  if (fs.existsSync(target)) fs.rmSync(target, { force: true });
  try {
    fs.renameSync(source, target);
  } catch (error) {
    if (error.code !== 'EXDEV') throw error;
    fs.copyFileSync(source, target);
    fs.unlinkSync(source);
  }
}

function importRom(system, romSourcePath, imageSourcePath) {
  const name = String(system || '').trim();
  const romSource = String(romSourcePath || '').trim();
  const imageSource = String(imageSourcePath || '').trim();
  const fail = (message, status) => {
    const error = new Error(message);
    error.status = status;
    throw error;
  };

  if (!name || !romSource || !imageSource) fail('Sistema, ROM e imagem sao obrigatorios', 400);
  if (!listRomsSystems().includes(name)) fail(`Sistema "${name}" nao encontrado`, 400);

  const resolvedRom = path.resolve(romSource);
  const resolvedImage = path.resolve(imageSource);
  if (!fs.existsSync(resolvedRom) || !fs.statSync(resolvedRom).isFile()) fail('Arquivo da ROM nao encontrado', 400);
  if (!fs.existsSync(resolvedImage) || !fs.statSync(resolvedImage).isFile()) fail('Arquivo da imagem nao encontrado', 400);
  if (path.extname(resolvedRom).toLowerCase() !== '.zip') fail('A ROM deve ser um arquivo .zip', 400);

  const imageExt = path.extname(resolvedImage).toLowerCase();
  if (!IMAGE_EXTENSIONS.includes(imageExt)) fail(`Formato de imagem nao suportado (${IMAGE_EXTENSIONS.join(', ')})`, 400);

  const filename = path.basename(resolvedRom);
  const targetRom = path.join(romsDir, name, filename);
  if (fs.existsSync(targetRom)) fail(`Ja existe uma ROM chamada "${filename}" em ${name}`, 409);

  const displayName = filename.replace(/\.[^.]+$/, '');
  const imageName = `${filename}${imageExt}`;
  const resDir = path.join(imagesDir, '300x300', 'Roms', name, '.res');
  const targetImage = path.join(resDir, imageName);

  fs.mkdirSync(path.dirname(targetRom), { recursive: true });
  fs.mkdirSync(resDir, { recursive: true });

  moveFile(resolvedRom, targetRom);
  try {
    moveFile(resolvedImage, targetImage);
  } catch (error) {
    try { moveFile(targetRom, resolvedRom); } catch { /* ignore rollback failure */ }
    throw error;
  }

  try {
    const info = db.prepare(`
      INSERT INTO roms (system, name, filename, rom_path, image_200, image_300, size, has_image, lixeira, favorito, added_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, 0, ?)
    `).run(
      name,
      displayName,
      filename,
      path.resolve(targetRom),
      targetImage,
      targetImage,
      fs.statSync(targetRom).size,
      new Date().toISOString()
    );

    return db.prepare(`
      SELECT id, system, name, filename, rom_path, image_200, image_300, size, has_image, lixeira, favorito, added_at, open_count, review
      FROM roms WHERE id = ?
    `).get(info.lastInsertRowid);
  } catch (error) {
    try { moveFile(targetImage, resolvedImage); } catch { /* ignore rollback failure */ }
    try { moveFile(targetRom, resolvedRom); } catch { /* ignore rollback failure */ }
    throw error;
  }
}

const app = express();

app.use(express.json());
app.use(express.static(path.join(root, 'public')));

app.get('/api/stats', (_req, res) => {
  const stats = db.prepare(`
    SELECT SUM(CASE WHEN lixeira = 0 THEN 1 ELSE 0 END) AS roms,
           SUM(CASE WHEN lixeira = 0 THEN has_image ELSE 0 END) AS images,
           COUNT(DISTINCT CASE WHEN lixeira = 0 THEN system END) AS systems,
           SUM(CASE WHEN lixeira = 0 THEN size ELSE 0 END) AS bytes,
           SUM(lixeira) AS lixeira,
           SUM(CASE WHEN lixeira = 0 AND favorito = 1 THEN 1 ELSE 0 END) AS favoritos,
           SUM(CASE WHEN lixeira = 0 AND open_count > 0 THEN 1 ELSE 0 END) AS reviews,
           SUM(open_count) AS totalOpens
    FROM roms
  `).get();
  res.json({
    roms: stats.roms ?? 0,
    images: stats.images ?? 0,
    systems: stats.systems ?? 0,
    bytes: stats.bytes ?? 0,
    lixeira: stats.lixeira ?? 0,
    favoritos: stats.favoritos ?? 0,
    reviews: stats.reviews ?? 0,
    totalOpens: stats.totalOpens ?? 0
  });
});

app.get('/api/systems', (req, res) => {
  const { conditions, params } = viewConditions(viewFromQuery(req.query.view));
  const rows = db.prepare(`
    SELECT system, COUNT(*) AS total, SUM(has_image) AS images
    FROM roms WHERE ${conditions.join(' AND ')} GROUP BY system ORDER BY system COLLATE NOCASE
  `).all(...params);
  res.json(rows);
});

app.get('/api/roms', (req, res) => {
  const search = String(req.query.q || '').trim();
  const system = String(req.query.system || '').trim();
  const sort = ['name', 'system', 'size', 'filename', 'added_at', 'open_count'].includes(req.query.sort) ? req.query.sort : 'name';
  const dir = String(req.query.dir).toUpperCase() === 'DESC' ? 'DESC' : 'ASC';
  const onlyImages = String(req.query.onlyImages) === '1';
  const view = viewFromQuery(req.query.view);
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const limitParam = String(req.query.limit || '20');
  const showAll = limitParam === 'all';
  const limit = showAll ? 0 : Math.min(200, Math.max(1, Number.parseInt(limitParam, 10) || 20));

  const { conditions, params } = viewConditions(view);

  if (search) {
    const like = `%${search}%`;
    conditions.push('(name LIKE ? OR filename LIKE ? OR system LIKE ? OR rom_path LIKE ?)');
    params.push(like, like, like, like);
  }
  if (system) {
    conditions.push('system = ?');
    params.push(system);
  }

  if (onlyImages) conditions.push('has_image = 1');

  const finalWhere = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const total = db.prepare(`SELECT COUNT(*) AS total FROM roms ${finalWhere}`).get(...params).total;
  const currentPage = showAll ? 1 : page;
  const pagination = showAll ? '' : 'LIMIT ? OFFSET ?';
  const queryParams = showAll ? params : [...params, limit, (currentPage - 1) * limit];
  const orderBy = sort === 'open_count'
    ? `ORDER BY open_count ${dir}, name COLLATE NOCASE ASC, id ASC`
    : sort === 'name'
      ? `ORDER BY name COLLATE NOCASE ${dir}, id ASC`
      : `ORDER BY ${sort} ${dir}, id ASC`;
  const rows = db.prepare(`
    SELECT id, system, name, filename, rom_path, image_200, image_300, size, has_image, lixeira, favorito, added_at, open_count, review
    FROM roms ${finalWhere}
    ${orderBy}
    ${pagination}
  `).all(...queryParams);

  res.json({ total, page: currentPage, limit, pages: showAll ? 1 : Math.ceil(total / limit), rows });
});

app.get('/api/rom/:id/image', (req, res) => {
  const row = db.prepare('SELECT image_300, image_200 FROM roms WHERE id = ?').get(Number(req.params.id));
  const file = row && (row.image_300 || row.image_200);
  if (!file || !fs.existsSync(file)) return res.status(404).type('text/plain').send('Imagem indisponivel');

  const stats = fs.statSync(file);
  const etag = `"${stats.size.toString(16)}-${Math.floor(stats.mtimeMs).toString(16)}"`;
  res.set('ETag', etag);
  res.set('Last-Modified', stats.mtime.toUTCString());
  res.set('Cache-Control', 'public, no-cache');
  if (req.headers['if-none-match'] === etag) return res.status(304).end();
  res.type(path.extname(file));
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
});

app.post('/api/rom/:id/run', async (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT system, filename, rom_path FROM roms WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'ROM nao encontrada' });

  const parts = launchParts(row);
  if (!parts) return res.status(400).json({ error: 'Emulador nao mapeado para esta ROM' });

  const command = launchCommand(row);
  try {
    const openCount = await new Promise((resolve, reject) => {
      const child = spawn(parts.executable, parts.args, { detached: true, stdio: 'ignore', windowsHide: true });
      child.once('error', reject);
      child.once('spawn', () => {
        child.unref();
        const info = db.prepare('UPDATE roms SET open_count = open_count + 1 WHERE id = ?').run(id);
        if (!info.changes) return reject(new Error('ROM nao encontrada'));
        resolve(db.prepare('SELECT open_count FROM roms WHERE id = ?').get(id).open_count);
      });
    });
    res.json({ ok: true, command, open_count: openCount });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/copy-system', (req, res) => {
  try {
    const overwrite = req.body?.overwrite === true || req.body?.overwrite === 1;
    res.json({ ok: true, ...copySystemRoms(req.body?.system, req.body?.destination, { overwrite }) });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get('/api/import/systems', (_req, res) => {
  res.json(listRomsSystems());
});

app.post('/api/import', (req, res) => {
  try {
    const rom = importRom(req.body?.system, req.body?.romPath, req.body?.imagePath);
    res.json({ ok: true, rom });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

function updateFlag(column) {
  return (req, res) => {
    const id = Number.parseInt(req.params.id, 10);
    const value = req.body?.[column];
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID invalido' });
    if (typeof value !== 'boolean' && value !== 0 && value !== 1) {
      return res.status(400).json({ error: `Valor de ${column} invalido` });
    }

    const flag = value === true || value === 1 ? 1 : 0;
    const info = db.prepare(`UPDATE roms SET ${column} = ? WHERE id = ?`).run(flag, id);
    if (!info.changes) return res.status(404).json({ error: 'ROM nao encontrada' });
    res.json({ ok: true, id, [column]: flag });
  };
}

app.patch('/api/rom/:id/lixeira', updateFlag('lixeira'));
app.patch('/api/rom/:id/favorito', updateFlag('favorito'));

app.patch('/api/rom/:id/review', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID invalido' });
  const review = req.body?.review;
  if (typeof review !== 'string' || review.length > 20000) {
    return res.status(400).json({ error: 'Review invalido' });
  }
  const info = db.prepare('UPDATE roms SET review = ? WHERE id = ?').run(review, id);
  if (!info.changes) return res.status(404).json({ error: 'ROM nao encontrada' });
  res.json({ ok: true, id, review });
});

app.post('/api/sql', (req, res) => {
  const sql = String(req.body?.sql || '').trim().replace(/;+\s*$/, '');
  if (!/^(select|with|pragma)\b/i.test(sql) || sql.includes(';')) {
    return res.status(400).json({ error: 'Apenas uma consulta SELECT/WITH/PRAGMA e permitida.' });
  }
  try {
    const rows = db.prepare(sql).all().slice(0, 200);
    res.json({ rows, count: rows.length });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post('/api/reindex', (_req, res) => {
  try {
    db.close();
    const result = spawnSync(process.execPath, [buildScript], { encoding: 'utf8' });
    if (result.status !== 0) throw new Error(result.stderr || 'Falha ao reindexar');
    db = openDb();
    res.json({ ok: true, output: result.stdout.trim() });
  } catch (error) {
    db = openDb();
    res.status(500).json({ error: error.message });
  }
});

if (require.main === module) {
  app.listen(port, () => {
    console.log(`ROM Browser: http://localhost:${port}`);
  });
}

module.exports = { copySystemRoms, importRom, listRomsSystems };
