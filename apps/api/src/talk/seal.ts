import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
} from "node:crypto";

/**
 * Sealed tokens for the Claude connector: AES-256-GCM with a key derived from the session secret,
 * one key per token kind, so a client id can never be replayed as a code or an access token.
 * Stateless on purpose: nothing to store, and every Lambda instance can open what another sealed.
 */
export type Sealer = {
  seal: (value: object) => string;
  open: <T>(token: string) => T | null;
};

export function sealer(secret: string, kind: string): Sealer {
  const key = Buffer.from(
    hkdfSync("sha256", secret, "aster-talk-v1", `talk:${kind}`, 32),
  );
  return {
    seal(value) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const body = Buffer.concat([
        cipher.update(JSON.stringify(value), "utf8"),
        cipher.final(),
      ]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]).toString(
        "base64url",
      );
    },
    open<T>(token: string): T | null {
      try {
        if (typeof token !== "string" || token.length > 4096) return null;
        const bytes = Buffer.from(token, "base64url");
        if (bytes.length < 29) return null;
        const decipher = createDecipheriv(
          "aes-256-gcm",
          key,
          bytes.subarray(0, 12),
        );
        decipher.setAuthTag(bytes.subarray(12, 28));
        const text = Buffer.concat([
          decipher.update(bytes.subarray(28)),
          decipher.final(),
        ]).toString("utf8");
        return JSON.parse(text) as T;
      } catch {
        return null;
      }
    },
  };
}

export const sha256url = (text: string) =>
  createHash("sha256").update(text).digest("base64url");
