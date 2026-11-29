// Worker'ın ayarları (wrangler.toml) ve sırları (`wrangler secret put`), testlerde değiştirilebilen bağımlılıklar.

/** D1'in kullandığımız kadarı (testte node:sqlite üstünde aynı arayüz) */
export interface DB {
  prepare(sql: string): Stmt;
  batch(stmts: Stmt[]): Promise<unknown[]>;
}
export interface Stmt {
  bind(...values: unknown[]): Stmt;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<{ meta: { changes: number } }>;
}

export interface Env {
  DB: DB;
  /** İstek sınırı (Cloudflare Rate Limiting; anahtarlar saklanmaz) */
  RATE?: { limit(o: { key: string }): Promise<{ success: boolean }> };
  APPLE_BUNDLE_ID: string;
  GOOGLE_CLIENT_ID?: string;
  /** Sırlar */
  TICKET_KEY: string;
  APPLE_TEAM_ID?: string;
  APPLE_KEY_ID?: string;
  APPLE_PRIVATE_KEY?: string;
}

export interface Deps {
  fetch: typeof fetch;
  now: () => number;
}

export const defaultDeps: Deps = { fetch: (i, o) => fetch(i, o), now: () => Date.now() };
