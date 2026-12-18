import mysql from 'mysql2/promise';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const tables = { site: 'websites', topic: 'topics', article: 'articles', job: 'jobs' };
const parse = value => typeof value === 'string' ? JSON.parse(value) : value;
const conflict = message => Object.assign(new Error(message), { status: 409 });
export class Store {
  constructor(url = process.env.DATABASE_URL) {
    if (!url?.startsWith('mysql://')) throw new Error('Set DATABASE_URL to a MySQL connection URL. See README.md.');
    const uri = new URL(url);
    this.database = decodeURIComponent(uri.pathname.slice(1));
    this.databaseTarget = `${uri.hostname}:${uri.port || 3306}/${this.database}`;
    this.pool = mysql.createPool({ host: uri.hostname, port: Number(uri.port || 3306), user: decodeURIComponent(uri.username), password: decodeURIComponent(uri.password), database: this.database,
      waitForConnections: true, connectionLimit: 10, queueLimit: 100, charset: 'utf8mb4', timezone: 'Z', supportBigNumbers: true,
      ...(process.env.MYSQL_SSL === 'true' ? { ssl: { rejectUnauthorized: true } } : {}) });
    this.context = new AsyncLocalStorage();
  }
  async query(sql, values = []) { const [rows] = await (this.context.getStore() || this.pool).execute(sql, values); return rows; }
  // Keep each statement below managed MySQL packet limits. The transaction publishes all parts together.
  async saveMedia(filename, bytes) {
    const chunk = 512 * 1024;
    if (!bytes.length || bytes.length > 25 * 1024 * 1024) throw new Error('Invalid media size');
    await this.transaction(async () => {
      for (let start = 0; start < bytes.length; start += chunk) {
        await this.query('INSERT INTO generated_media (filename,part,bytes) VALUES (?,?,?)',
          [filename, start / chunk, bytes.subarray(start, start + chunk)]);
      }
    }, 'generated-media');
  }
  async readMedia(filename) {
    const rows = await this.query('SELECT bytes FROM generated_media WHERE filename=? ORDER BY part', [filename]);
    return rows.length ? Buffer.concat(rows.map(row => row.bytes)) : null;
  }
  async migrate() {
    const connection = await this.pool.getConnection();
    const name = `autoblog-schema:${this.database}`.slice(0, 64);
    try {
      const [[lock]] = await connection.execute('SELECT GET_LOCK(?, 30) AS acquired', [name]);
      if (!lock.acquired) throw new Error('Another schema migration is running.');
      await connection.query('CREATE TABLE IF NOT EXISTS schema_migrations (version INT PRIMARY KEY, applied_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)) ENGINE=InnoDB');
      for (const [version, file] of [[1, '001_initial.sql'], [2, '002_website_knowledge.sql'], [3, '003_social_posts.sql'], [4, '004_social_destinations.sql'], [5, '005_relay_credentials.sql'], [6, '006_editorial_imports.sql'], [7, '007_knowledge_engine.sql'], [8, '008_generated_media.sql']]) {
        const [applied] = await connection.execute('SELECT version FROM schema_migrations WHERE version=?', [version]);
        if (!applied.length) {
          const sql = await readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8');
          const [destinationColumns] = version === 4 ? await connection.query("SHOW COLUMNS FROM social_posts LIKE 'destination'") : [[]];
          if (!destinationColumns.length) for (const statement of sql.split(';').map(x => x.trim()).filter(Boolean)) await connection.query(statement);
          await connection.execute('INSERT INTO schema_migrations (version) VALUES (?)', [version]);
        }
      }
    } finally { await connection.execute('SELECT RELEASE_LOCK(?)', [name]).catch(() => {}); connection.release(); }
  }
  async assertSchema() {
    const rows = await this.query('SELECT version FROM schema_migrations WHERE version IN (2,3,4,5,6,7,8)');
    if (rows.length !== 7) throw Object.assign(new Error('Run npm run db:migrate before starting the application.'), { code: 'SCHEMA_MIGRATION_REQUIRED' });
  }
  async prepareSchema({ migrate = false, migrationDatabase, log = console.log, onPhase = () => {} } = {}) {
    onPhase('Checking database schema');
    try { await this.assertSchema(); onPhase('Database schema ready'); return; }
    catch (error) {
      if (!migrate || !['SCHEMA_MIGRATION_REQUIRED', 'ER_NO_SUCH_TABLE'].includes(error.code)) throw error;
    }
    let migrator = this;
    try {
      if (migrationDatabase) {
        migrator = new Store(migrationDatabase);
        if (migrator.databaseTarget !== this.databaseTarget) throw Object.assign(new Error('MIGRATION_DATABASE_URL must target the same host, port and database as DATABASE_URL.'), { code: 'MIGRATION_TARGET_MISMATCH' });
      }
      onPhase('Applying pending database migrations');
      log('[startup] Applying pending MySQL migrations. Existing records are retained.');
      await migrator.migrate();
      await this.assertSchema();
      log('[startup] MySQL schema is current.');
      onPhase('Database schema ready');
    } finally { if (migrator !== this) await migrator.close(); }
  }
  async transaction(fn, scope = 'global') {
    if (this.context.getStore()) return fn();
    const connection = await this.pool.getConnection();
    try {
      await connection.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
      await connection.beginTransaction();
      const result = await this.context.run(connection, async () => {
        // Serialize cross-table policy decisions for one workspace, not for the entire database.
        await this.query('INSERT INTO coordination_locks (lock_key) VALUES (?) ON DUPLICATE KEY UPDATE lock_key=VALUES(lock_key)', [scope]);
        await this.query('SELECT lock_key FROM coordination_locks WHERE lock_key=? FOR UPDATE', [scope]);
        return fn();
      });
      await connection.commit(); return result;
    } catch (error) { await connection.rollback(); throw error; }
    finally { connection.release(); }
  }
  table(kind) { if (!tables[kind]) throw new Error('Unknown record kind'); return tables[kind]; }
  async createWorkspace(id, name) { await this.query('INSERT INTO workspaces (id,name) VALUES (?,?)', [id, name]); }
  async createUser(user) {
    return this.transaction(async () => {
      await this.createWorkspace(user.workspace, user.name);
      await this.query('INSERT INTO users (id,email,password_hash,workspace_id,name) VALUES (?,?,?,?,?)', [user.id, user.email, user.password, user.workspace, user.name]);
    }, user.workspace);
  }
  async userByEmail(email) { return (await this.query('SELECT id,email,password_hash AS password,workspace_id AS workspace,name FROM users WHERE email=?', [email]))[0]; }
  async sessionUser(token, at) { return (await this.query('SELECT u.id,u.email,u.workspace_id AS workspace,u.name FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?', [token, at]))[0]; }
  async createSession(token, user, expiry) { await this.query('INSERT INTO sessions (token_hash,user_id,expires_at) VALUES (?,?,?)', [token, user, expiry]); }
  async deleteSession(token) { await this.query('DELETE FROM sessions WHERE token_hash=?', [token]); }
  async cleanSessions() { await this.query('DELETE FROM sessions WHERE expires_at<? LIMIT 1000', [Date.now()]); }
  async put(kind, workspace, site, value) {
    if (!this.context.getStore()) return this.transaction(() => this.put(kind, workspace, site, value), workspace);
    const table = this.table(kind);
    const existing = (await this.query(`SELECT workspace_id,${kind === 'site' ? 'id' : 'site_id'} AS site_id FROM ${table} WHERE id=? FOR UPDATE`, [value.id]))[0];
    if (existing && (existing.workspace_id !== workspace || existing.site_id !== site)) throw conflict('Record belongs to another workspace or website.');
    const fields = { workspace_id: workspace, ...(kind !== 'site' ? { site_id: site } : {}), payload: JSON.stringify(value), created_at: value.createdAt || new Date().toISOString() };
    if (kind === 'site') Object.assign(fields, { name: value.name, api_key_hash: value.apiKeyHash || null });
    if (kind === 'topic') Object.assign(fields, { normalized_title: value.normalized, status: value.status });
    if (kind === 'article') Object.assign(fields, { topic_id: value.topicId, slug: value.content.slug || null, status: value.status, revision: value.revision, approved_revision: value.approvedRevision, scheduled_at: value.scheduledAt || null, published_at: value.publishedAt || null });
    if (kind === 'job') Object.assign(fields, { topic_id: value.topicId, status: value.status, reserved_cents: value.reservedCents });
    try {
      if (existing) await this.query(`UPDATE ${table} SET ${Object.keys(fields).map(k => `${k}=?`).join(',')} WHERE id=? AND workspace_id=?`, [...Object.values(fields), value.id, workspace]);
      else await this.query(`INSERT INTO ${table} (id,${Object.keys(fields).join(',')}) VALUES (${Array(Object.keys(fields).length + 1).fill('?').join(',')})`, [value.id, ...Object.values(fields)]);
    } catch (error) { if (error.code === 'ER_DUP_ENTRY') throw conflict('A topic, article slug, or publication slot already exists for this website.'); throw error; }
    if (kind === 'article') {
      if (value.approvedRevision != null && value.reviewedBy) await this.query('INSERT INTO approvals (article_id,revision,workspace_id,reviewer_id,reviewed_at) VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE reviewer_id=VALUES(reviewer_id),reviewed_at=VALUES(reviewed_at),invalidated_at=NULL', [value.id, value.approvedRevision, workspace, value.reviewedBy, value.reviewedAt]);
      if (value.approvedRevision === null) await this.query('UPDATE approvals SET invalidated_at=? WHERE article_id=? AND invalidated_at IS NULL', [new Date().toISOString(), value.id]);
    }
    if (kind === 'job') for (const [index, usage] of (value.usage || []).entries()) await this.query('INSERT INTO usage_records (job_id,call_index,workspace_id,site_id,stage,payload) VALUES (?,?,?,?,?,?) ON DUPLICATE KEY UPDATE payload=VALUES(payload)', [value.id, index, workspace, site, usage.stage, JSON.stringify(usage)]);
    return value;
  }
  async get(kind, workspace, id) { const rows = await this.query(`SELECT payload FROM ${this.table(kind)} WHERE workspace_id=? AND id=?`, [workspace, id]); return rows[0] ? parse(rows[0].payload) : null; }
  async list(kind, workspace, site) {
    const rows = await this.query(`SELECT payload FROM ${this.table(kind)} WHERE workspace_id=?${site === undefined ? '' : ' AND ' + (kind === 'site' ? 'id' : 'site_id') + '=?'} ORDER BY created_at DESC,id DESC`, site === undefined ? [workspace] : [workspace, site]);
    return rows.map(r => parse(r.payload));
  }
  async all(kind) { return (await this.query(`SELECT workspace_id AS workspace,${kind === 'site' ? 'id' : 'site_id'} AS site,payload FROM ${this.table(kind)} ORDER BY created_at,id`)).map(r => ({ workspace: r.workspace, site: r.site, value: parse(r.payload) })); }
  async findDeliverySite(site, keyHash) { const row = (await this.query('SELECT workspace_id AS workspace,payload FROM websites WHERE id=? AND api_key_hash=?', [site, keyHash]))[0]; return row ? { workspace: row.workspace, value: parse(row.payload) } : null; }
  async published(workspace, site, { slug, channel, offset = 0, limit = 20 } = {}) {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw Object.assign(new Error('Invalid pagination.'), { status: 400 });
    let where = "workspace_id=? AND site_id=? AND status='published'";
    if (channel==='news') where+=" AND JSON_EXTRACT(payload,'$.news') IS NOT NULL";
    if (channel==='blog') where+=" AND JSON_EXTRACT(payload,'$.news') IS NULL";
    if (slug) { const rows = await this.query(`SELECT payload FROM articles WHERE ${where} AND slug=?`, [workspace, site, slug]); return rows[0] ? parse(rows[0].payload) : null; }
    const rows = await this.query(`SELECT payload FROM articles WHERE ${where} ORDER BY published_at DESC,id DESC LIMIT ${limit} OFFSET ${offset}`, [workspace, site]);
    const [count] = await this.query(`SELECT COUNT(*) AS total FROM articles WHERE ${where}`, [workspace, site]);
    return { items: rows.map(r => parse(r.payload)), total: Number(count.total), offset, limit };
  }
  async dueArticles(at) { return (await this.query("SELECT workspace_id AS workspace,payload FROM articles WHERE status='scheduled' AND scheduled_at<=? ORDER BY scheduled_at,id LIMIT 100", [at])).map(r => ({ workspace: r.workspace, value: parse(r.payload) })); }
  async queuedJobs(limit) {
    limit = Math.max(0, Math.min(2, Math.trunc(limit)));
    const rows = await this.query("SELECT j.workspace_id AS workspace,j.payload FROM jobs j JOIN websites s ON s.id=j.site_id AND s.workspace_id=j.workspace_id WHERE j.status='queued' AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(s.payload,'$.generationPaused')),'false') <> 'true' AND (COALESCE(JSON_UNQUOTE(JSON_EXTRACT(j.payload,'$.automationGenerated')),'false') <> 'true' OR JSON_UNQUOTE(JSON_EXTRACT(s.payload,'$.automation.enabled'))='true') ORDER BY j.created_at,j.id LIMIT 100");
    const current = Date.now();
    return rows.map(r => ({ workspace: r.workspace, value: parse(r.payload) })).filter(row => !row.value.retryAt || new Date(row.value.retryAt).getTime() <= current).slice(0, limit);
  }
  async getKnowledge(workspace, site) {
    const [row] = await this.query('SELECT payload FROM website_knowledge WHERE workspace_id=? AND site_id=?', [workspace, site]);
    return row ? parse(row.payload) : null;
  }
  async progressKnowledge(workspace, site, run, value) {
    const result = await this.query("UPDATE website_knowledge SET payload=? WHERE workspace_id=? AND site_id=? AND JSON_UNQUOTE(JSON_EXTRACT(payload,'$.runId'))=?", [JSON.stringify(value), workspace, site, run]);
    return result.affectedRows > 0;
  }
  async pendingKnowledge() {
    return (await this.query("SELECT workspace_id AS workspace,site_id AS site,payload FROM website_knowledge WHERE JSON_UNQUOTE(JSON_EXTRACT(payload,'$.status')) IN ('queued','running') ORDER BY JSON_UNQUOTE(JSON_EXTRACT(payload,'$.updatedAt')) LIMIT 1")).map(row => ({ workspace: row.workspace, site: row.site, value: parse(row.payload) }));
  }
  async putKnowledge(workspace, site, value) {
    await this.query('INSERT INTO website_knowledge (workspace_id,site_id,payload) VALUES (?,?,?) ON DUPLICATE KEY UPDATE payload=VALUES(payload)', [workspace, site, JSON.stringify(value)]);
  }
  async putPage(workspace, site, run, page) {
    const { createHash } = await import('node:crypto');
    await this.query('INSERT INTO website_pages (workspace_id,site_id,run_id,url_hash,payload) VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE payload=VALUES(payload)', [workspace, site, run, createHash('sha256').update(page.url).digest('hex'), JSON.stringify(page)]);
  }
  async knowledgePages(workspace, site, run) {
    if (!run) return [];
    return (await this.query('SELECT payload FROM website_pages WHERE workspace_id=? AND site_id=? AND run_id=? ORDER BY url_hash', [workspace, site, run])).map(row => parse(row.payload));
  }
  async cleanKnowledgePages(workspace, site, keep) {
    await this.query('DELETE FROM website_pages WHERE workspace_id=? AND site_id=? AND run_id<>?', [workspace, site, keep || '']);
  }
  async reserved(workspace, site, month) { const [row] = await this.query("SELECT COALESCE(SUM(reserved_cents),0) AS reserved FROM jobs WHERE workspace_id=? AND site_id=? AND (created_at>=? OR status IN ('queued','running'))", [workspace, site, `${month}-01T00:00:00.000Z`]); return Number(row.reserved); }
  async audit(workspace, site, action, entity) { await this.query('INSERT INTO audit_events (id,workspace_id,site_id,action,entity_id,created_at) VALUES (?,?,?,?,?,?)', [randomUUID(), workspace, site, action, entity, new Date().toISOString()]); }
  async acquireWorker() {
    this.workerConnection = await this.pool.getConnection();
    const [[row]] = await this.workerConnection.execute('SELECT GET_LOCK(?,0) AS acquired', [`autoblog-worker:${this.database}`.slice(0,64)]);
    this.workerActive = row.acquired === 1;
    if (!this.workerActive) { this.workerConnection.release(); this.workerConnection = null; }
    else this.workerConnection.on('error', () => { this.workerActive = false; });
    return this.workerActive;
  }
  async close() {
    if (this.workerConnection) { await this.workerConnection.execute('SELECT RELEASE_LOCK(?)', [`autoblog-worker:${this.database}`.slice(0,64)]).catch(() => {}); this.workerConnection.release(); this.workerConnection = null; }
    await this.pool.end();
  }
}
