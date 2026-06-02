/**
 * Media upload/download (`i8` / `xf1` in the app).
 *
 * Flow
 * ----
 *  1. `POST media/getUploadURL { contentType, region, encrypted }`
 *       → { uploadUrl|url, region, key }   (may be wrapped in a stringified `body`)
 *  2. PUT the (already encrypted) bytes to `uploadUrl` with `Content-Type`.
 *  3. Reference `key` as the message media `path`; downloads resolve against
 *     the CloudFront base (`MEDIA_BASE_URL`) or a returned URL.
 *
 * Chat media is encrypted (encrypted=true, region "ap-northeast-2"); avatars are
 * not (encrypted=false, region by country). See `crypto.encryptMedia`.
 */
import { SetlogHttp, MEDIA_BASE_URL, type SetlogClientOptions } from "./http.js";

export interface UploadTicket {
  uploadUrl: string;
  region: string;
  /** S3 object key — store as the message media `path`. */
  key: string;
}

export interface GetUploadUrlParams {
  contentType: string;
  /** Defaults to "ap-northeast-2" (the app default for chat media). */
  region?: string;
  /** Whether the payload is E2E-encrypted. Chat media: true; avatars: false. */
  encrypted?: boolean;
}

export class MediaApi {
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly http: SetlogHttp,
    opts: Pick<SetlogClientOptions, "fetch"> = {},
  ) {
    this.fetchImpl = opts.fetch ?? globalThis.fetch;
  }

  /** `POST media/getUploadURL` → a presigned upload ticket. */
  async getUploadUrl(params: GetUploadUrlParams): Promise<UploadTicket> {
    let res = await this.http.post<Record<string, any>>("media/getUploadURL", {
      contentType: params.contentType,
      region: params.region ?? "ap-northeast-2",
      encrypted: params.encrypted ?? true,
    });
    // Some responses wrap the real payload in a stringified `body` field.
    if (typeof res.body === "string") {
      try {
        res = JSON.parse(res.body);
      } catch {
        /* leave as-is */
      }
    }
    const uploadUrl = res.uploadUrl ?? res.url;
    if (!uploadUrl) throw new Error("Missing media upload URL in response");
    if (!res.region) throw new Error("Missing media upload region in response");
    if (!res.key) throw new Error("Missing media upload key in response");
    return { uploadUrl, region: res.region, key: res.key };
  }

  /**
   * PUT raw bytes to a presigned URL (no auth headers — the URL is signed).
   * Returns the object `key` you should reference as the media `path`.
   */
  async uploadToPresignedUrl(
    ticket: UploadTicket,
    bytes: Uint8Array,
    contentType: string,
  ): Promise<string> {
    const res = await this.fetchImpl(ticket.uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": contentType },
      // Uint8Array is a valid BodyInit at runtime; the DOM lib types omit it.
      body: bytes as unknown as BodyInit,
    });
    if (!res.ok) {
      throw new Error(`Media upload failed with status ${res.status}`);
    }
    return ticket.key;
  }

  /** Convenience: getUploadURL + PUT in one call. */
  async upload(
    bytes: Uint8Array,
    contentType: string,
    opts: { region?: string; encrypted?: boolean } = {},
  ): Promise<UploadTicket> {
    const ticket = await this.getUploadUrl({ contentType, ...opts });
    await this.uploadToPresignedUrl(ticket, bytes, contentType);
    return ticket;
  }

  /** Resolve a media `path`/key to a download URL against the CloudFront base. */
  downloadUrl(pathOrKey: string, baseUrl = MEDIA_BASE_URL): string {
    if (/^https?:\/\//i.test(pathOrKey)) return pathOrKey;
    return `${baseUrl.replace(/\/+$/, "")}/${pathOrKey.replace(/^\/+/, "")}`;
  }

  /** Download raw (still-encrypted) media bytes. */
  async download(pathOrKey: string, baseUrl = MEDIA_BASE_URL): Promise<Uint8Array> {
    const url = this.downloadUrl(pathOrKey, baseUrl);
    const res = await this.fetchImpl(url, { method: "GET" });
    if (!res.ok) {
      throw new Error(`Media download failed for ${url} with status ${res.status}`);
    }
    return new Uint8Array(await res.arrayBuffer());
  }
}
