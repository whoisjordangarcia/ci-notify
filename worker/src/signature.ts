const PREFIX = "sha256=";

/**
 * Checks GitHub's `X-Hub-Signature-256` header (HMAC-SHA256 of the raw body).
 * `crypto.subtle.verify` compares in constant time.
 */
export async function verifySignature(
  secret: string | undefined,
  body: ArrayBuffer,
  header: string | null,
): Promise<boolean> {
  if (!secret || !header?.startsWith(PREFIX)) {
    return false;
  }
  const hex = header.slice(PREFIX.length);
  if (!/^[\da-f]{64}$/i.test(hex)) {
    return false;
  }
  const signature = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    signature[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  return crypto.subtle.verify("HMAC", key, signature, body);
}
