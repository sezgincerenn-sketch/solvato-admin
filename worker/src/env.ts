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
  /** Bize yaz: IP başına dakikada 3 mesaj */
  MSG_RATE?: { limit(o: { key: string }): Promise<{ success: boolean }> };
  APPLE_BUNDLE_ID: string;
  GOOGLE_CLIENT_ID?: string;
  /** Android girişi: Google Cloud'daki web istemcisinin kimliği (gizli değil; Android'in kimlik belgesinin alıcısı) */
  GOOGLE_WEB_CLIENT_ID?: string;
  /** Sitedeki hesap silme sayfası: Apple ile web girişinin Services ID'si (gizli değil). Boşken sayfada Apple kapalı. */
  APPLE_WEB_SERVICES_ID?: string;
  /** Hesap silme sayfasının adres kökü (CORS), ör. "https://sezgincerenn-sketch.github.io" */
  SITE_ORIGIN?: string;
  /** Meydan okuma bağlantısı (links.ts): Play imza anahtarının SHA-256 parmak izi, "AA:BB:…" (gizli değil; birden çoksa
   *  virgülle). Boşken assetlinks.json boş liste verir ve Android bağlantıyı tarayıcıda açar. */
  ANDROID_CERT_SHA256?: string;
  /** Sırlar */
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
