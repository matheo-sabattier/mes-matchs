// Mes Matchs — serveur autonome (Node >= 22.5)
// Base de données :
//   - DATABASE_URL présent  -> PostgreSQL (ex. Neon gratuit) : données durables,
//     indispensable sur Render gratuit dont le disque est éphémère.
//   - DATABASE_URL absent   -> SQLite local (node:sqlite), zéro installation,
//     parfait pour tester sur ton ordinateur.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DATABASE_URL = process.env.DATABASE_URL || '';
const IS_PG = !!DATABASE_URL;

// ---------- couche base de données (même API pour SQLite et Postgres) ----------
// SQL écrit avec des « ? » ; convertis en $1, $2… pour Postgres.
let db; // { all(sql,params), one(sql,params), run(sql,params) -> {id, changes}, init() }

function sqliteDb() {
  const { DatabaseSync } = require('node:sqlite');
  const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data.db');
  const raw = new DatabaseSync(DB_PATH);
  return {
    async init() {
      raw.exec(`
      CREATE TABLE IF NOT EXISTS users(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL COLLATE NOCASE,
        display_name TEXT NOT NULL,
        favorite_team TEXT DEFAULT '',
        pass_hash TEXT NOT NULL,
        created_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS sessions(
        token TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS matches(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        home_team TEXT NOT NULL,
        away_team TEXT NOT NULL,
        home_goals INTEGER,
        away_goals INTEGER,
        stadium TEXT DEFAULT '',
        competition TEXT DEFAULT '',
        attendance INTEGER,
        rating INTEGER,
        feeling TEXT DEFAULT '',
        source TEXT DEFAULT 'manual',
        UNIQUE(user_id, date, home_team, away_team)
      );
      CREATE TABLE IF NOT EXISTS friendships(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        requester_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        addressee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT DEFAULT (datetime('now')),
        UNIQUE(requester_id, addressee_id)
      );`);
    },
    async all(sql, params = []) { return raw.prepare(sql).all(...params); },
    async one(sql, params = []) { return raw.prepare(sql).get(...params) || null; },
    async run(sql, params = []) {
      const r = raw.prepare(sql).run(...params);
      return { id: Number(r.lastInsertRowid), changes: Number(r.changes) };
    },
  };
}

function postgresDb() {
  const { Pool } = require('pg');
  const pool = new Pool({
    connectionString: DATABASE_URL,
    // Neon exige SSL ; les URL Neon contiennent déjà sslmode=require,
    // on force aussi ici pour les autres hébergeurs Postgres.
    ssl: /localhost|127\.0\.0\.1/.test(DATABASE_URL) ? false : { rejectUnauthorized: false },
    max: 5,
  });
  const conv = (sql) => { let i = 0; return sql.replace(/\?/g, () => '$' + (++i)); };
  return {
    async init() {
      await pool.query(`
      CREATE TABLE IF NOT EXISTS users(
        id SERIAL PRIMARY KEY,
        username TEXT NOT NULL,
        display_name TEXT NOT NULL,
        favorite_team TEXT DEFAULT '',
        pass_hash TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT now()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower_idx ON users (lower(username));
      CREATE TABLE IF NOT EXISTS sessions(
        token TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TIMESTAMPTZ DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS matches(
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        home_team TEXT NOT NULL,
        away_team TEXT NOT NULL,
        home_goals INTEGER,
        away_goals INTEGER,
        stadium TEXT DEFAULT '',
        competition TEXT DEFAULT '',
        attendance INTEGER,
        rating INTEGER,
        feeling TEXT DEFAULT '',
        source TEXT DEFAULT 'manual',
        UNIQUE(user_id, date, home_team, away_team)
      );
      CREATE TABLE IF NOT EXISTS friendships(
        id SERIAL PRIMARY KEY,
        requester_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        addressee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TIMESTAMPTZ DEFAULT now(),
        UNIQUE(requester_id, addressee_id)
      );`);
    },
    async all(sql, params = []) { return (await pool.query(conv(sql), params)).rows; },
    async one(sql, params = []) { return (await pool.query(conv(sql), params)).rows[0] || null; },
    async run(sql, params = []) {
      // RETURNING id pour récupérer l'id inséré comme lastInsertRowid en SQLite.
      // (sessions n'a pas de colonne id : pas de RETURNING pour elle)
      const needsId = /^\s*INSERT INTO (users|matches|friendships)\b/i.test(sql) && !/RETURNING/i.test(sql);
      const r = await pool.query(conv(sql) + (needsId ? ' RETURNING id' : ''), params);
      return { id: r.rows[0] ? Number(r.rows[0].id) : null, changes: r.rowCount };
    },
  };
}

db = IS_PG ? postgresDb() : sqliteDb();
// INSERT qui ignore les doublons : syntaxe différente selon le moteur.
const INSERT_MATCH_IGNORE = IS_PG
  ? `INSERT INTO matches(user_id,date,home_team,away_team,home_goals,away_goals,stadium,competition,attendance,source)
     VALUES(?,?,?,?,?,?,?,?,?,'futbology') ON CONFLICT (user_id, date, home_team, away_team) DO NOTHING`
  : `INSERT OR IGNORE INTO matches(user_id,date,home_team,away_team,home_goals,away_goals,stadium,competition,attendance,source)
     VALUES(?,?,?,?,?,?,?,?,?,'futbology')`;
// Recherche insensible à la casse (LIKE l'est en SQLite pour l'ASCII, ILIKE en Postgres).
const LIKE = IS_PG ? 'ILIKE' : 'LIKE';

// ---------- utils ----------
const hashPass = (pw) => {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pw, salt, 64).toString('hex');
  return salt + ':' + hash;
};
const checkPass = (pw, stored) => {
  const [salt, hash] = stored.split(':');
  const test = crypto.scryptSync(pw, salt, 64);
  return crypto.timingSafeEqual(test, Buffer.from(hash, 'hex'));
};
const send = (res, code, obj) => {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
};
const readBody = (req) => new Promise((resolve, reject) => {
  let data = '';
  req.on('data', (c) => { data += c; if (data.length > 5e6) req.destroy(); });
  req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { resolve({}); } });
  req.on('error', reject);
});
const cookies = (req) => Object.fromEntries(
  (req.headers.cookie || '').split(';').map(s => s.trim().split('=').map(decodeURIComponent)).filter(p => p[0])
);
async function currentUser(req) {
  const token = cookies(req).session;
  if (!token) return null;
  return db.one(`SELECT u.id,u.username,u.display_name,u.favorite_team
    FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?`, [token]);
}
async function setSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  await db.run('INSERT INTO sessions(token,user_id) VALUES(?,?)', [token, userId]);
  res.setHeader('Set-Cookie',
    `session=${token}; HttpOnly; Path=/; Max-Age=${60*60*24*30}; SameSite=Lax` +
    (process.env.NODE_ENV === 'production' ? '; Secure' : ''));
}
const publicUser = (u) => ({ id: u.id, username: u.username, displayName: u.display_name, favoriteTeam: u.favorite_team || '' });
const userByUsername = (username) =>
  db.one('SELECT * FROM users WHERE lower(username)=lower(?)', [username || '']);

async function statsFor(userId) {
  const m = await db.all('SELECT * FROM matches WHERE user_id=? ORDER BY date', [userId]);
  const stadiums = new Set(m.map(x => (x.stadium || '').trim().toLowerCase()).filter(Boolean));
  const goals = m.reduce((s, x) => s + (x.home_goals || 0) + (x.away_goals || 0), 0);
  // Bilan du point de vue de l'équipe favorite si renseignée, sinon domicile
  const fav = ((await db.one('SELECT favorite_team FROM users WHERE id=?', [userId]))?.favorite_team || '').toLowerCase();
  let w = 0, d = 0, l = 0;
  for (const x of m) {
    if (x.home_goals == null || x.away_goals == null) continue;
    let gf = x.home_goals, ga = x.away_goals;
    if (fav && x.away_team.toLowerCase().includes(fav)) { gf = x.away_goals; ga = x.home_goals; }
    else if (fav && !x.home_team.toLowerCase().includes(fav)) continue;
    if (gf > ga) w++; else if (gf === ga) d++; else l++;
  }
  return { matches: m.length, stadiums: stadiums.size, goals, wins: w, draws: d, losses: l };
}

// ---------- parsing Futbology ----------
function parseFutbology(text) {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (!lines.length) return { rows: [], errors: ['Aucune ligne trouvée.'] };
  // Détecte le séparateur : « : » (format réel Futbology), ; , ou tabulation
  const first = lines[0];
  const counts = { ':': (first.match(/:/g) || []).length, ';': (first.match(/;/g) || []).length,
                   ',': (first.match(/,/g) || []).length, '\t': (first.match(/\t/g) || []).length };
  const sep = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
  const split = (line) => line.split(sep).map(s => s.trim().replace(/^"|"$/g, ''));

  const normDate = (s) => {
    if (!s) return null;
    let m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) return `${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}`;
    m = s.match(/(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})/);
    if (m) return `${m[3]}-${m[2].padStart(2,'0')}-${m[1].padStart(2,'0')}`;
    return null;
  };
  let idx = { date: 0, home: 1, away: 2, score: 3, stadium: 4, competition: 5, attendance: 6 };
  let start = 0;
  const head = split(first).map(h => h.toLowerCase());
  // En-tête seulement si la 1re cellule n'est pas déjà une date
  // (sinon « Stade du Hainaut » ferait passer un vrai match pour un en-tête).
  const isHeader = !normDate(split(first)[0]) &&
    head.some(h => /date|home|away|domicile|ext|stade|stadium|ground|compet|score|result|affluence|attendance|crowd/.test(h));
  if (isHeader) {
    start = 1;
    const find = (re) => head.findIndex(h => re.test(h));
    idx = {
      date: find(/date/), home: find(/home|domicile/), away: find(/away|ext/),
      score: find(/score|result|r.sultat/), stadium: find(/stade|stadium|ground|venue/),
      competition: find(/compet|league|ligue|coupe/), attendance: find(/affluence|attendance|crowd|spectat/),
    };
    if (idx.date < 0) idx.date = 0;
    if (idx.home < 0) idx.home = 1;
    if (idx.away < 0) idx.away = 2;
  }
  const rows = [], errors = [];
  for (let i = start; i < lines.length; i++) {
    const c = split(lines[i]);
    const date = normDate(c[idx.date]);
    const home = c[idx.home] || '', away = c[idx.away] || '';
    if (!date || !home || !away) { errors.push(`Ligne ${i+1} ignorée : ${lines[i].slice(0,80)}`); continue; }
    let hg = null, ag = null;
    const scoreStr = idx.score >= 0 ? (c[idx.score] || '') : '';
    const sm = scoreStr.match(/(\d+)\s*[-–]\s*(\d+)/);
    if (sm) { hg = +sm[1]; ag = +sm[2]; }
    const att = idx.attendance >= 0 ? parseInt((c[idx.attendance] || '').replace(/[^\d]/g, ''), 10) : NaN;
    rows.push({
      date, home_team: home, away_team: away, home_goals: hg, away_goals: ag,
      stadium: idx.stadium >= 0 ? (c[idx.stadium] || '') : '',
      competition: idx.competition >= 0 ? (c[idx.competition] || '') : '',
      attendance: Number.isFinite(att) ? att : null,
    });
  }
  return { rows, errors };
}

// ---------- API ----------
async function api(req, res, url) {
  const p = url.pathname, method = req.method;
  const body = (method === 'POST' || method === 'DELETE') ? await readBody(req) : {};
  const me = await currentUser(req);
  const needAuth = () => { if (!me) { send(res, 401, { error: 'Connecte-toi d\'abord.' }); return true; } return false; };

  if (p === '/api/register' && method === 'POST') {
    const { username, password, displayName, favoriteTeam } = body;
    if (!/^[a-zA-Z0-9_.-]{3,30}$/.test(username || ''))
      return send(res, 400, { error: 'Pseudo : 3 à 30 caractères (lettres, chiffres, _ . -).' });
    if (!password || password.length < 6)
      return send(res, 400, { error: 'Mot de passe : 6 caractères minimum.' });
    try {
      const r = await db.run('INSERT INTO users(username,display_name,favorite_team,pass_hash) VALUES(?,?,?,?)',
        [username, displayName || username, favoriteTeam || '', hashPass(password)]);
      await setSession(res, r.id);
      return send(res, 201, { user: publicUser(await db.one('SELECT * FROM users WHERE id=?', [r.id])) });
    } catch { return send(res, 409, { error: 'Ce pseudo est déjà pris.' }); }
  }
  if (p === '/api/login' && method === 'POST') {
    const u = await userByUsername(body.username);
    if (!u || !checkPass(body.password || '', u.pass_hash))
      return send(res, 401, { error: 'Pseudo ou mot de passe incorrect.' });
    await setSession(res, u.id);
    return send(res, 200, { user: publicUser(u) });
  }
  if (p === '/api/logout' && method === 'POST') {
    const t = cookies(req).session;
    if (t) await db.run('DELETE FROM sessions WHERE token=?', [t]);
    res.setHeader('Set-Cookie', 'session=; HttpOnly; Path=/; Max-Age=0');
    return send(res, 200, { ok: true });
  }
  if (p === '/api/me') {
    if (!me) return send(res, 200, { user: null });
    return send(res, 200, { user: publicUser(me), stats: await statsFor(me.id) });
  }
  if (needAuth()) return;

  if (p === '/api/matches' && method === 'GET') {
    const rows = await db.all('SELECT * FROM matches WHERE user_id=? ORDER BY date DESC, id DESC', [me.id]);
    return send(res, 200, { matches: rows, stats: await statsFor(me.id) });
  }
  if (p === '/api/matches' && method === 'POST') {
    const { date, home_team, away_team, home_goals, away_goals, stadium, competition, attendance, rating, feeling } = body;
    if (!date || !home_team || !away_team)
      return send(res, 400, { error: 'Date et deux équipes obligatoires.' });
    try {
      const r = await db.run(`INSERT INTO matches(user_id,date,home_team,away_team,home_goals,away_goals,stadium,competition,attendance,rating,feeling,source)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,'manual')`, [me.id, date, home_team, away_team,
        home_goals === '' || home_goals == null ? null : +home_goals,
        away_goals === '' || away_goals == null ? null : +away_goals,
        stadium || '', competition || '',
        attendance === '' || attendance == null ? null : +attendance,
        rating === '' || rating == null ? null : +rating, feeling || '']);
      return send(res, 201, { id: r.id });
    } catch { return send(res, 409, { error: 'Ce match est déjà dans ta liste (même date, mêmes équipes).' }); }
  }
  const delMatch = p.match(/^\/api\/matches\/(\d+)$/);
  if (delMatch && method === 'DELETE') {
    await db.run('DELETE FROM matches WHERE id=? AND user_id=?', [+delMatch[1], me.id]);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/import/preview' && method === 'POST') {
    const { rows, errors } = parseFutbology(body.text || '');
    const existing = new Set((await db.all('SELECT date,home_team,away_team FROM matches WHERE user_id=?', [me.id]))
      .map(x => `${x.date}|${x.home_team.toLowerCase()}|${x.away_team.toLowerCase()}`));
    const annotated = rows.map(r => ({ ...r, duplicate: existing.has(`${r.date}|${r.home_team.toLowerCase()}|${r.away_team.toLowerCase()}`) }));
    return send(res, 200, { rows: annotated, errors,
      newCount: annotated.filter(r => !r.duplicate).length,
      dupCount: annotated.filter(r => r.duplicate).length });
  }
  if (p === '/api/import' && method === 'POST') {
    const { rows, errors } = parseFutbology(body.text || '');
    let imported = 0;
    for (const r of rows) {
      const res2 = await db.run(INSERT_MATCH_IGNORE,
        [me.id, r.date, r.home_team, r.away_team, r.home_goals, r.away_goals, r.stadium, r.competition, r.attendance]);
      if (res2.changes) imported++;
    }
    return send(res, 200, { imported, skipped: rows.length - imported, errors });
  }
  if (p === '/api/users' && method === 'GET') {
    const q = '%' + (url.searchParams.get('search') || '') + '%';
    const rows = await db.all(`SELECT id,username,display_name,favorite_team FROM users
      WHERE id<>? AND (username ${LIKE} ? OR display_name ${LIKE} ?) LIMIT 20`, [me.id, q, q]);
    return send(res, 200, { users: rows.map(publicUser) });
  }
  if (p === '/api/friends' && method === 'GET') {
    const friends = await db.all(`SELECT u.* FROM friendships f JOIN users u
      ON u.id = CASE WHEN f.requester_id=? THEN f.addressee_id ELSE f.requester_id END
      WHERE (f.requester_id=? OR f.addressee_id=?) AND f.status='accepted'`, [me.id, me.id, me.id]);
    const incoming = await db.all(`SELECT f.id AS fid, u.* FROM friendships f JOIN users u ON u.id=f.requester_id
      WHERE f.addressee_id=? AND f.status='pending'`, [me.id]);
    const outgoing = await db.all(`SELECT f.id AS fid, u.* FROM friendships f JOIN users u ON u.id=f.addressee_id
      WHERE f.requester_id=? AND f.status='pending'`, [me.id]);
    const friendList = [];
    for (const u of friends) friendList.push({ ...publicUser(u), stats: await statsFor(u.id) });
    return send(res, 200, {
      friends: friendList,
      incoming: incoming.map(u => ({ friendshipId: u.fid, ...publicUser(u) })),
      outgoing: outgoing.map(u => ({ friendshipId: u.fid, ...publicUser(u) })),
    });
  }
  if (p === '/api/friends/request' && method === 'POST') {
    const target = await userByUsername(body.username);
    if (!target) return send(res, 404, { error: 'Aucun compte avec ce pseudo.' });
    if (target.id === me.id) return send(res, 400, { error: 'Tu ne peux pas t\'ajouter toi-même.' });
    const existing = await db.one(`SELECT * FROM friendships WHERE
      (requester_id=? AND addressee_id=?) OR (requester_id=? AND addressee_id=?)`,
      [me.id, target.id, target.id, me.id]);
    if (existing) {
      if (existing.status === 'accepted') return send(res, 409, { error: 'Vous êtes déjà amis.' });
      if (existing.addressee_id === me.id) { // il m'avait demandé : on accepte direct
        await db.run("UPDATE friendships SET status='accepted' WHERE id=?", [existing.id]);
        return send(res, 200, { ok: true, accepted: true });
      }
      return send(res, 409, { error: 'Demande déjà envoyée.' });
    }
    await db.run('INSERT INTO friendships(requester_id,addressee_id) VALUES(?,?)', [me.id, target.id]);
    return send(res, 201, { ok: true });
  }
  if (p === '/api/friends/respond' && method === 'POST') {
    const f = await db.one("SELECT * FROM friendships WHERE id=? AND addressee_id=? AND status='pending'", [body.id, me.id]);
    if (!f) return send(res, 404, { error: 'Demande introuvable.' });
    if (body.accept) await db.run("UPDATE friendships SET status='accepted' WHERE id=?", [f.id]);
    else await db.run('DELETE FROM friendships WHERE id=?', [f.id]);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/leaderboard' && method === 'GET') {
    const ids = [me.id, ...(await db.all(`SELECT CASE WHEN requester_id=? THEN addressee_id ELSE requester_id END AS oid
      FROM friendships WHERE (requester_id=? OR addressee_id=?) AND status='accepted'`, [me.id, me.id, me.id])).map(r => r.oid)];
    const rows = [];
    for (const id of ids) {
      const u = await db.one('SELECT * FROM users WHERE id=?', [id]);
      rows.push({ ...publicUser(u), stats: await statsFor(id), isMe: id === me.id });
    }
    rows.sort((a, b) => b.stats.matches - a.stats.matches);
    return send(res, 200, { leaderboard: rows });
  }
  const prof = p.match(/^\/api\/profile\/([\w.-]+)$/);
  if (prof && method === 'GET') {
    const target = await userByUsername(decodeURIComponent(prof[1]));
    if (!target) return send(res, 404, { error: 'Compte introuvable.' });
    const isFriend = target.id === me.id || !!(await db.one(`SELECT 1 AS ok FROM friendships WHERE status='accepted' AND
      ((requester_id=? AND addressee_id=?) OR (requester_id=? AND addressee_id=?))`, [me.id, target.id, target.id, me.id]));
    if (!isFriend) return send(res, 403, { error: 'Ajoute cette personne en ami pour voir son profil.' });
    const their = await db.all('SELECT * FROM matches WHERE user_id=? ORDER BY date DESC', [target.id]);
    const mine = new Set((await db.all('SELECT date,home_team,away_team FROM matches WHERE user_id=?', [me.id]))
      .map(x => `${x.date}|${x.home_team.toLowerCase()}|${x.away_team.toLowerCase()}`));
    const common = their.filter(x => mine.has(`${x.date}|${x.home_team.toLowerCase()}|${x.away_team.toLowerCase()}`));
    return send(res, 200, { user: publicUser(target), stats: await statsFor(target.id),
      myStats: await statsFor(me.id), matches: their.slice(0, 50), common });
  }
  return send(res, 404, { error: 'Route inconnue.' });
}

// ---------- serveur statique + API ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
               '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const full = path.join(__dirname, 'public', file);
    if (!full.startsWith(path.join(__dirname, 'public')) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Page introuvable');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
    fs.createReadStream(full).pipe(res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, { error: 'Erreur serveur.' });
  }
});

db.init()
  .then(() => server.listen(PORT, () =>
    console.log(`Mes Matchs : http://localhost:${PORT} (base : ${IS_PG ? 'PostgreSQL' : 'SQLite local'})`)))
  .catch((e) => { console.error('Impossible d\'initialiser la base de données :', e.message); process.exit(1); });
