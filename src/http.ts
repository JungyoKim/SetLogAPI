/**
 * Core transport layer for the setlog API.
 *
 * Reverse-engineered from setlog_1.0_APKPure.apk (classes `uf1`/`oe1`/`tf1`).
 * - Base URL, headers and method semantics mirror the app exactly.
 * - Auth header is `jwt-key` (NOT `Authorization`).
 * - `x-api-key` is a constant baked into the app.
 */

/** AWS API Gateway base. Trailing slash matters for relative-path resolution. */
export const BASE_URL =
  "https://j6x2txqgbb.execute-api.us-east-1.amazonaws.com/prod/";

/** Constant API key hardcoded in the app (`tf1.o`). */
export const API_KEY = "7CApGFkQd122Q4lmBcA7S5YhU2ZKl6Mp1qsHv1Gt";

/** Default media download CDN (app key `download_base_url` can override). */
export const MEDIA_BASE_URL = "https://dsly7y76dyfdl.cloudfront.net";

export type Json =
  | null
  | boolean
  | number
  | string
  | Json[]
  | { [key: string]: Json };

export type QueryParams = Record<string, string | number | boolean | undefined>;
export type JsonBody = Record<string, unknown>;

/** Mirrors the app's error: parsed `message`/`error`/`detail` + HTTP status. */
export class SetlogApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(message);
    this.name = "SetlogApiError";
  }
}

export interface SetlogClientOptions {
  /** JWT from a successful login (`user.token`). Sent as the `jwt-key` header. */
  token?: string;
  /** Override the base URL (e.g. a staging gateway). */
  baseUrl?: string;
  /** Override the constant API key. */
  apiKey?: string;
  /** Request timeout in ms. App uses 30s for relative paths, 180s for absolute URLs. */
  timeoutMs?: number;
  /** Inject a custom fetch (tests, proxies). Defaults to global fetch. */
  fetch?: typeof fetch;
}

type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD";

/**
 * Low-level setlog HTTP client. Higher-level resource wrappers (auth, user, …)
 * build on top of `get`/`post`/`put`/`patch`.
 */
export class SetlogHttp {
  token?: string;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: SetlogClientOptions = {}) {
    this.token = opts.token;
    this.baseUrl = opts.baseUrl ?? BASE_URL;
    this.apiKey = opts.apiKey ?? API_KEY;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.fetchImpl = opts.fetch ?? globalThis.fetch;
    if (!this.fetchImpl) {
      throw new Error(
        "global fetch is unavailable; pass `fetch` in options (Node <18).",
      );
    }
  }

  /** Resolve a path against the base URL, matching the app's logic. */
  private resolveUrl(path: string, query?: QueryParams): string {
    const isAbsolute = /^https?:\/\//i.test(path);
    // App strips a single leading '/' from relative paths before resolving.
    const url = isAbsolute
      ? new URL(path)
      : new URL(path.replace(/^\/+/, ""), this.baseUrl);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined) url.searchParams.set(k, String(v));
      }
    }
    return url.toString();
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = {
      "Content-Type": "application/json",
      "x-api-key": this.apiKey,
    };
    if (this.token && this.token.trim() !== "") {
      h["jwt-key"] = this.token;
    }
    return h;
  }

  /** Generic request. GET/HEAD send query params; others send a JSON body. */
  async request<T = Json>(
    method: HttpMethod,
    path: string,
    opts: { query?: QueryParams; body?: JsonBody } = {},
  ): Promise<T> {
    const hasBody = method !== "GET" && method !== "HEAD";
    const url = this.resolveUrl(path, opts.query);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method,
        headers: this.headers(),
        body: hasBody ? JSON.stringify(opts.body ?? {}) : undefined,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    const text = await res.text();

    if (!res.ok) {
      throw new SetlogApiError(extractError(text) ?? res.statusText, res.status, text);
    }

    // App treats an empty body as an empty object.
    if (text.trim() === "") return {} as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new SetlogApiError(
        `Expected a JSON object response from ${path}`,
        res.status,
        text,
      );
    }
  }

  get<T = Json>(path: string, query?: QueryParams): Promise<T> {
    return this.request<T>("GET", path, { query });
  }
  post<T = Json>(path: string, body?: JsonBody): Promise<T> {
    return this.request<T>("POST", path, { body });
  }
  put<T = Json>(path: string, body?: JsonBody): Promise<T> {
    return this.request<T>("PUT", path, { body });
  }
  patch<T = Json>(path: string, body?: JsonBody): Promise<T> {
    return this.request<T>("PATCH", path, { body });
  }
}

/** Mirrors `uf1.b`: pull the first non-empty of message/error/detail. */
function extractError(text: string): string | null {
  if (!text.trim()) return null;
  try {
    const obj = JSON.parse(text) as Record<string, unknown>;
    for (const key of ["message", "error", "detail"]) {
      const v = obj[key];
      if (typeof v === "string" && v.trim() !== "") return v;
    }
  } catch {
    /* not JSON */
  }
  return null;
}
