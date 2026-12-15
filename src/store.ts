import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { readFileSync } from 'node:fs';

export class GameError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = 'GameError';
  }
}
export function requireThat(
  condition: unknown,
  code: string,
  message: string,
  status = 400,
): asserts condition {
  if (!condition) throw new GameError(code, message, status);
}

export class Store {
  private readonly db: DatabaseSync;
  private readonly now: () => number;
  private timestamp: number | null = null;

  constructor(path = ':memory:', now: () => number = Date.now) {
    this.now = now;
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA foreign_keys=ON');
    try {
      this.tx(() => {
        const version = this.get<{ user_version: number }>('PRAGMA user_version')!.user_version;
        if (version === 1) return;
        requireThat(
          version === 0 && !this.get("SELECT 1 FROM sqlite_schema WHERE type='table'"),
          'UNKNOWN_DB',
          'Yeni bir YAŞ veritabanı seçin.',
        );
        for (const file of ['world.sql', 'council.sql']) {
          this.db.exec(readFileSync(new URL(file, import.meta.url), 'utf8'));
        }
        this.db.exec('PRAGMA user_version=1');
      });
    } catch (e) {
      this.db.close();
      throw e;
    }
  }
  clock() {
    return this.timestamp ?? this.now();
  }
  close() {
    this.db.close();
  }
  get<T = Record<string, unknown>>(sql: string, ...args: SQLInputValue[]) {
    return this.db.prepare(sql).get(...args) as T | undefined;
  }
  all<T = Record<string, unknown>>(sql: string, ...args: SQLInputValue[]) {
    return this.db.prepare(sql).all(...args) as T[];
  }
  run(sql: string, ...args: SQLInputValue[]) {
    return this.db.prepare(sql).run(...args);
  }
  // Every operation sees one timestamp, even across a voting deadline.
  tx<T>(fn: () => T): T {
    const timestamp = this.now();
    this.db.exec('BEGIN IMMEDIATE');
    this.timestamp = timestamp;
    try {
      const result = fn();
      if (result instanceof Promise) throw new TypeError('Expected a synchronous transaction');
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    } finally {
      this.timestamp = null;
    }
  }
  command<T>(actor: string, key: string, operation: string, payload: unknown, fn: () => T): T {
    requireThat(
      typeof key === 'string' && key.trim() && key.length <= 128,
      'INVALID_KEY',
      'İşlem anahtarı gerekli.',
    );
    const signature = JSON.stringify([operation, payload]);
    return this.tx(() => {
      const prior = this.get<{ signature: string; response: string }>(
        'SELECT signature,response FROM commands WHERE actor=? AND request_id=?',
        actor,
        key,
      );
      if (prior) {
        requireThat(
          prior.signature === signature,
          'KEY_CONFLICT',
          'Anahtar başka bir işlemde kullanılmış.',
          409,
        );
        return JSON.parse(prior.response) as T;
      }
      const result = fn();
      this.run(
        'INSERT INTO commands VALUES(?,?,?,?)',
        actor,
        key,
        signature,
        JSON.stringify(result),
      );
      return result;
    });
  }
}

export function publish(s: Store, channel: string, topic: string, payload: unknown) {
  s.run(
    'INSERT INTO events(created_at,channel,topic,payload) VALUES(?,?,?,?)',
    s.clock(),
    channel,
    topic,
    JSON.stringify(payload),
  );
}
export function expireArmyChief(s: Store, state: string) {
  s.run(
    'DELETE FROM army_chiefs WHERE state_id=? AND state_id IN (SELECT state_id FROM army_chief_terms WHERE term_ends_at<=?)',
    state,
    s.clock(),
  );
}
export function installArmyChief(
  s: Store,
  state: string,
  id: string,
  actor: string,
  duration: number,
) {
  s.run('DELETE FROM army_chiefs WHERE state_id=?', state);
  s.run('INSERT INTO army_chiefs VALUES(?,?,?)', state, id, actor);
  s.run('INSERT INTO army_chief_terms VALUES(?,?,?)', state, id, s.clock() + duration);
}
export function requireSingleOffice(s: Store, state: string, id: string, office: string) {
  const held = s.all<{ role: string }>(
    `
 SELECT 'cabinet' role FROM states WHERE id=? AND (chair_id=? OR defense_id=?)
 UNION SELECT 'army_chief' FROM army_chief_terms WHERE citizen_id=? AND term_ends_at>?
 UNION SELECT 'army_commander' FROM army_commander_terms WHERE citizen_id=? AND term_ends_at>?
 UNION SELECT 'marshal' FROM military_council_marshals WHERE citizen_id=? AND term_ends_at>?
 `,
    state,
    id,
    id,
    id,
    s.clock(),
    id,
    s.clock(),
    id,
    s.clock(),
  );
  requireThat(
    held.every((row) => row.role === office),
    'OFFICE_CONFLICT',
    'Adayın başka bir görevi var.',
    409,
  );
}
