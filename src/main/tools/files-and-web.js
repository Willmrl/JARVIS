const fs = require('fs');
const path = require('path');
const os = require('os');

function getAllowedRoots(dataDir) {
  const home = os.homedir();
  return [
    path.resolve(home, 'Desktop'),
    path.resolve(home, 'OneDrive', 'Desktop'),
    path.resolve(home, 'Documents'),
    path.resolve(home, 'OneDrive', 'Documents'),
    path.resolve(home, 'Downloads'),
    path.resolve(home, 'Pictures'),
    path.resolve(home, 'Music'),
    path.resolve(home, 'Videos'),
    path.resolve(dataDir),
  ];
}

/**
 * Resolves a user path or Turkish shortcut (Masaustu, Belgeler, Indirilenler)
 * and enforces that the path stays within safe user directories.
 */
function resolveSafePath(inputPath, dataDir = path.resolve(__dirname, '../../../data')) {
  const home = os.homedir();
  let raw = String(inputPath || '').trim();
  if (!raw) raw = 'Desktop';

  const desktopDir = fs.existsSync(path.join(home, 'OneDrive', 'Desktop'))
    ? path.join(home, 'OneDrive', 'Desktop')
    : path.join(home, 'Desktop');

  const docsDir = fs.existsSync(path.join(home, 'OneDrive', 'Documents'))
    ? path.join(home, 'OneDrive', 'Documents')
    : path.join(home, 'Documents');

  const shortcuts = [
    [/^(masa[uü]st[uü]|desktop)([\\/]|$)/i, `${desktopDir}$2`],
    [/^(belgeler|documents)([\\/]|$)/i, `${docsDir}$2`],
    [/^(indirilenler|downloads)([\\/]|$)/i, `${path.join(home, 'Downloads')}$2`],
    [/^(jarvis|data)([\\/]|$)/i, `${path.resolve(dataDir)}$2`],
  ];

  for (const [regex, replacement] of shortcuts) {
    if (regex.test(raw)) {
      raw = raw.replace(regex, replacement);
      break;
    }
  }

  const resolved = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(desktopDir, raw);
  // Check every existing component, including dangling junctions and links.
  const isAllowed = getAllowedRoots(dataDir).some(root => {
    const relative = path.relative(root, resolved);
    if (path.isAbsolute(relative) || relative.split(path.sep).includes('..')) return false;
    let current = path.parse(resolved).root;
    for (const part of resolved.slice(current.length).split(path.sep)) {
      current = path.join(current, part);
      const stat = fs.lstatSync(current, { throwIfNoEntry: false });
      if (!stat) break;
      if (stat.isSymbolicLink()) return false;
      if (path.relative(current, fs.realpathSync.native(current))) return false;
    }
    return true;
  });

  if (!isAllowed) {
    throw new Error(
      `Guvenlik siniri: Yalnizca kullanici klasorlerinde (Masaustu, Belgeler, Indirilenler, JARVIS/data) islem yapilabilir. Engellenen yol: ${resolved}`
    );
  }

  return resolved;
}

function fileManager({ action = 'list', targetPath = 'Desktop', content = '', query = '' }, dataDir) {
  const act = String(action || 'list').toLowerCase();
  const safePath = resolveSafePath(targetPath, dataDir);

  if (act === 'list') {
    if (!fs.existsSync(safePath)) throw new Error(`Klasor bulunamadi: ${safePath}`);
    const entries = fs.readdirSync(safePath, { withFileTypes: true }).slice(0, 60);
    return {
      path: safePath,
      items: entries.map((e) => ({
        name: e.name,
        type: e.isDirectory() ? 'folder' : 'file',
      })),
    };
  }

  if (act === 'read') {
    if (!fs.existsSync(safePath)) throw new Error(`Dosya bulunamadi: ${safePath}`);
    const stat = fs.statSync(safePath);
    if (stat.isDirectory()) throw new Error('Belirtilen yol bir klasor, dosya degil.');
    const text = fs.readFileSync(safePath, 'utf8');
    const maxLen = 12000;
    return {
      path: safePath,
      sizeBytes: stat.size,
      content: text.length > maxLen ? `${text.slice(0, maxLen)}\n...(kisaltildi)` : text,
    };
  }

  if (act === 'write') {
    const dir = path.dirname(safePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(safePath, String(content ?? ''), 'utf8');
    return { written: true, path: safePath, bytes: Buffer.byteLength(String(content ?? ''), 'utf8') };
  }

  if (act === 'search') {
    if (!fs.existsSync(safePath)) throw new Error(`Arama klasoru bulunamadi: ${safePath}`);
    const q = String(query || '').toLowerCase();
    const matches = [];
    const entries = fs.readdirSync(safePath, { withFileTypes: true });
    for (const e of entries) {
      if (e.name.toLowerCase().includes(q)) {
        matches.push({ name: e.name, type: e.isDirectory() ? 'folder' : 'file', path: path.join(safePath, e.name) });
      }
      if (matches.length >= 25) break;
    }
    return { directory: safePath, query, matches };
  }

  throw new Error(`Desteklenmeyen dosya eylemi: ${action}`);
}

async function openExternalUrl(url, shellModule) {
  let clean = String(url || '').trim();
  if (!/^https?:\/\//i.test(clean)) {
    clean = `https://${clean}`;
  }
  const parsed = new URL(clean);
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Yalnizca http veya https adresleri acilabilir.');
  }
  await shellModule.openExternal(parsed.toString());
  return { opened: true, url: parsed.toString() };
}

async function playYoutube(query, shellModule) {
  const q = String(query || '').trim();
  if (!q) throw new Error('YouTube aramasi icin sorgu gerekli.');

  let targetUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;
  try {
    const res = await fetch(targetUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
    });
    if (res.ok) {
      const html = await res.text();
      const match = html.match(/"videoId":"([a-zA-Z0-9_-]{11})"/);
      if (match && match[1]) {
        targetUrl = `https://www.youtube.com/watch?v=${match[1]}`;
      }
    }
  } catch {
    // Fallback to search results URL
  }

  await shellModule.openExternal(targetUrl);
  return { opened: true, query: q, url: targetUrl };
}

async function searchWeb(query, openInBrowser = false, shellModule = null) {
  const q = String(query || '').trim();
  if (!q) throw new Error('Arama sorgusu bos.');

  if (openInBrowser && shellModule) {
    const googleUrl = `https://www.google.com/search?q=${encodeURIComponent(q)}`;
    await shellModule.openExternal(googleUrl);
  }

  let summary = '';
  try {
    const ddgRes = await fetch(
      `https://api.duckduckgo.com/?q=${encodeURIComponent(q)}&format=json&no_html=1&skip_disambig=1`
    );
    if (ddgRes.ok) {
      const ddg = await ddgRes.json();
      summary = ddg.AbstractText || ddg.Answer || '';
    }
  } catch {
    // Ignore DDG failure
  }

  if (!summary) {
    try {
      const wikiRes = await fetch(
        `https://tr.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&format=json&utf8=1&srlimit=2`
      );
      if (wikiRes.ok) {
        const wiki = await wikiRes.json();
        const hits = wiki?.query?.search || [];
        if (hits.length > 0) {
          summary = hits
            .map((h) => `${h.title}: ${h.snippet.replace(/<[^>]+>/g, '')}`)
            .join(' | ');
        }
      }
    } catch {
      // Ignore Wikipedia failure
    }
  }

  return {
    query: q,
    openedBrowser: Boolean(openInBrowser && shellModule),
    summary: summary || 'Tarayici uzerinden arama veya genel bilgi ile yanitlanabilir.',
  };
}

module.exports = {
  resolveSafePath,
  fileManager,
  openExternalUrl,
  playYoutube,
  searchWeb,
};
