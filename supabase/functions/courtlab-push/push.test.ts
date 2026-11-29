import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { b64url, encryptPayload, fromB64url, generateVapidKeys, vapidAuthorization } from './index';

// Decifratura indipendente (API crypto di Node, non WebCrypto) come farebbe il browser (RFC 8291)
function decrypt(body: Uint8Array, uaPrivate: Buffer, uaPublic: Buffer, authSecret: Buffer): string {
  const buf = Buffer.from(body);
  const salt = buf.subarray(0, 16);
  const rs = buf.readUInt32BE(16);
  const idlen = buf[20];
  const asPublic = buf.subarray(21, 21 + idlen);
  const cipher = buf.subarray(21 + idlen);
  expect(rs).toBe(4096);
  expect(idlen).toBe(65);
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(uaPrivate);
  const shared = ecdh.computeSecret(asPublic);
  const ikm = Buffer.from(hkdfSync('sha256', shared, authSecret, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(cipher.subarray(cipher.length - 16));
  const plain = Buffer.concat([d.update(cipher.subarray(0, cipher.length - 16)), d.final()]);
  expect(plain[plain.length - 1]).toBe(2); // delimitatore dell'ultimo record
  return plain.subarray(0, plain.length - 1).toString('utf8');
}

describe('notifiche web push (funzione courtlab-push)', () => {
  it('il messaggio cifrato si decifra con le chiavi del dispositivo', async () => {
    for (const text of ['{"title":"Manda l\'RPE · U17 ECC","body":"Allenamento finito alle 20:00 (Campo 1)."}', 'x', 'è'.repeat(500)]) {
      const ua = createECDH('prime256v1');
      ua.generateKeys();
      const auth = randomBytes(16);
      const body = await encryptPayload(text, b64url(ua.getPublicKey()), b64url(auth));
      expect(decrypt(body, ua.getPrivateKey(), ua.getPublicKey(), auth)).toBe(text);
    }
  });

  it('firma VAPID valida per il servizio di notifiche', async () => {
    const keys = await generateVapidKeys();
    expect(fromB64url(keys.publicKey)).toHaveLength(65);
    const now = Date.UTC(2026, 11, 1, 19, 0);
    const h = await vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc:def', keys, 'https://example.github.io/app/', now);
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(h)!;
    expect(m[4]).toBe(keys.publicKey);
    const claims = JSON.parse(Buffer.from(fromB64url(m[2])).toString());
    expect(claims).toEqual({ aud: 'https://fcm.googleapis.com', exp: now / 1000 + 12 * 3600, sub: 'https://example.github.io/app/' });
    expect(JSON.parse(Buffer.from(fromB64url(m[1])).toString())).toEqual({ typ: 'JWT', alg: 'ES256' });
    const pub = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: keys.privateJwk.x!, y: keys.privateJwk.y! }, format: 'jwk' });
    expect(verify('sha256', Buffer.from(`${m[1]}.${m[2]}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(fromB64url(m[3])))).toBe(true);
  });
});
