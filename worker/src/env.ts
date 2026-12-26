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
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
}

export interface Env {
  DB: DB;
  /** İstek sınırı (Cloudflare Rate Limiting; anahtarlar saklanmaz) */
  RATE?: { limit(o: { key: string }): Promise<{ success: boolean }> };
  APPLE_BUNDLE_ID: string;
  /** Meydan okuma bağlantısı (links.ts): Play imza anahtarının SHA-256 parmak izi, "AA:BB:…" (gizli değil; birden çoksa
   *  virgülle). Boşken assetlinks.json boş liste verir ve Android bağlantıyı tarayıcıda açar. */
  ANDROID_CERT_SHA256?: string;
  /** Sırlar (60 günlük geçiş: eski hesap silinirken Apple iznini kaldırmak için; sonra silinir) */
  TICKET_KEY: string;
  APPLE_TEAM_ID?: string;
  APPLE_KEY_ID?: string;
  APPLE_PRIVATE_KEY?: string;
}

/** Admin paneli (ayrı Worker, wrangler.panel.toml): aynı veritabanı; giriş Cloudflare Access ile */
export interface PanelEnv {
  DB: DB;
  /** Zero Trust takım adı: https://<ad>.cloudflareaccess.com */
  ACCESS_TEAM?: string;
  /** Access uygulamasının "Application Audience (AUD) Tag" değeri */
  ACCESS_AUD?: string;
  /** Panele girebilen tek e-posta */
  ADMIN_EMAIL: string;
}

export interface Deps {
  fetch: typeof fetch;
  now: () => number;
}

export const defaultDeps: Deps = { fetch: (i, o) => fetch(i, o), now: () => Date.now() };
