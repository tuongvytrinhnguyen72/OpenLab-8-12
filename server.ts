import 'dotenv/config';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;

const DELETED_ASSETS_SRC_PATH = path.join(
  __dirname,
  'src',
  'du-lieu',
  'permanentlyDeletedAssets.json',
);
const DELETED_ASSETS_ROOT_PATH = path.join(
  __dirname,
  '.openlab-deleted-assets.json',
);
const TRASHED_EQUIPMENT_SRC_PATH = path.join(
  __dirname,
  'src',
  'du-lieu',
  'trashedEquipment.json',
);
const TRASHED_EQUIPMENT_ROOT_PATH = path.join(
  __dirname,
  '.openlab-trashed-equipment.json',
);

let cachedDeletedAssetIds: string[] | null = null;
let cachedTrashBin: unknown[] | null = null;

function readPersistedDeletedAssetIds(): string[] {
  if (cachedDeletedAssetIds !== null) {
    return cachedDeletedAssetIds;
  }
  const merged = new Set<string>();
  for (const filePath of [DELETED_ASSETS_SRC_PATH, DELETED_ASSETS_ROOT_PATH]) {
    try {
      if (fs.existsSync(filePath)) {
        const raw = fs.readFileSync(filePath, 'utf-8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          for (const id of parsed) {
            if (typeof id === 'string' && id.trim()) {
              merged.add(id.trim());
            }
          }
        }
      }
    } catch {
      // Ignore parse errors
    }
  }
  cachedDeletedAssetIds = Array.from(merged);
  return cachedDeletedAssetIds;
}

function writePersistedDeletedAssetIds(ids: string[]): string[] {
  const unique = Array.from(
    new Set(ids.filter((id): id is string => typeof id === 'string' && id.trim() !== '')),
  );
  cachedDeletedAssetIds = unique;
  const payload = `${JSON.stringify(unique, null, 2)}\n`;
  for (const filePath of [DELETED_ASSETS_SRC_PATH, DELETED_ASSETS_ROOT_PATH]) {
    try {
      fs.writeFileSync(filePath, payload, 'utf-8');
    } catch (err) {
      console.error(`Failed to write deleted assets to ${filePath}:`, err);
    }
  }
  return unique;
}

function readPersistedTrashBin(): unknown[] {
  if (cachedTrashBin !== null) {
    return cachedTrashBin;
  }
  for (const filePath of [TRASHED_EQUIPMENT_ROOT_PATH, TRASHED_EQUIPMENT_SRC_PATH]) {
    try {
      if (fs.existsSync(filePath)) {
        const raw = fs.readFileSync(filePath, 'utf-8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          cachedTrashBin = parsed;
          return cachedTrashBin;
        }
      }
    } catch {
      // Ignore parse errors
    }
  }
  cachedTrashBin = [];
  return cachedTrashBin;
}

function writePersistedTrashBin(items: unknown[]): unknown[] {
  const sanitized = Array.isArray(items)
    ? items.filter(
        (item): item is Record<string, unknown> =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof (item as Record<string, unknown>).trashId === 'string' &&
          typeof (item as Record<string, unknown>).assetId === 'string',
      )
    : [];
  cachedTrashBin = sanitized;
  const payload = `${JSON.stringify(sanitized, null, 2)}\n`;
  for (const filePath of [TRASHED_EQUIPMENT_SRC_PATH, TRASHED_EQUIPMENT_ROOT_PATH]) {
    try {
      fs.writeFileSync(filePath, payload, 'utf-8');
    } catch (err) {
      console.error(`Failed to write trash bin to ${filePath}:`, err);
    }
  }
  return sanitized;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '15mb' }));

  app.get('/api/catalog/deleted-assets', (_req, res) => {
    res.json({ deletedAssetIds: readPersistedDeletedAssetIds() });
  });

  app.post('/api/catalog/deleted-assets', (req, res) => {
    const body = req.body || {};
    const current = readPersistedDeletedAssetIds();
    const toAdd: string[] = [];
    if (typeof body.assetId === 'string' && body.assetId.trim()) {
      toAdd.push(body.assetId.trim());
    }
    if (Array.isArray(body.assetIds)) {
      for (const id of body.assetIds) {
        if (typeof id === 'string' && id.trim()) {
          toAdd.push(id.trim());
        }
      }
    }
    const updated = writePersistedDeletedAssetIds([...current, ...toAdd]);
    // Also purge permanently deleted assetIds from persisted trash bin so they never linger
    const removedSet = new Set(updated);
    const currentTrash = readPersistedTrashBin();
    const cleanedTrash = currentTrash.filter((item) => {
      const aId =
        item && typeof item === 'object'
          ? (item as Record<string, unknown>).assetId
          : null;
      return typeof aId !== 'string' || !removedSet.has(aId);
    });
    if (cleanedTrash.length !== currentTrash.length) {
      writePersistedTrashBin(cleanedTrash);
    }
    res.json({ deletedAssetIds: updated });
  });

  app.get('/api/catalog/trash-bin', (_req, res) => {
    const permanentlyDeleted = new Set(readPersistedDeletedAssetIds());
    const trashedItems = readPersistedTrashBin().filter((item) => {
      const aId =
        item && typeof item === 'object'
          ? (item as Record<string, unknown>).assetId
          : null;
      return typeof aId === 'string' && !permanentlyDeleted.has(aId);
    });
    res.json({ trashedItems });
  });

  app.put('/api/catalog/trash-bin', (req, res) => {
    const body = req.body || {};
    const permanentlyDeleted = new Set(readPersistedDeletedAssetIds());
    const incoming = Array.isArray(body.trashedItems) ? body.trashedItems : [];
    const filtered = incoming.filter((item: unknown) => {
      const aId =
        item && typeof item === 'object'
          ? (item as Record<string, unknown>).assetId
          : null;
      return typeof aId === 'string' && !permanentlyDeleted.has(aId);
    });
    const updated = writePersistedTrashBin(filtered);
    res.json({ trashedItems: updated });
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*all', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`OpenLab 3D Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
