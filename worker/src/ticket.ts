export type Ticket = {
  v: 1; sub: string; projectId: string; sessionId: string; jti: string; iat: number; exp: number;
};

export const uuid = (s: unknown): s is string =>
  typeof s === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(s);

function decode(s: string) {
  return Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
}

export async function verifyTicket(ticket: string, secret: string, sessionId: string, now: number): Promise<Ticket | null> {
  if (!/^[a-f0-9]{64}$/i.test(secret) || !/^[\w-]{1,1500}\.[\w-]{43}$/.test(ticket)) return null;
  const [body, signature] = ticket.split(".");
  try {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    if (!await crypto.subtle.verify("HMAC", key, decode(signature), encoder.encode(body))) return null;
    const t: Ticket = JSON.parse(new TextDecoder().decode(decode(body)));
    if (t.v !== 1 || !uuid(t.jti) || !uuid(t.sub) || !uuid(t.projectId) || !uuid(t.sessionId) ||
        t.sessionId !== sessionId || !Number.isSafeInteger(t.iat) || !Number.isSafeInteger(t.exp) ||
        t.iat > now + 5 || t.exp <= now || t.exp <= t.iat || t.exp - t.iat > 60) return null;
    return t;
  } catch {
    return null;
  }
}
