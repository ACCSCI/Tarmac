import { TicketPayloadSchema, type TicketPayload } from './types.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(str: string): Uint8Array {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function generateRandomToken(prefix = 'tmc'): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return `${prefix}_${bytesToBase64Url(bytes)}`;
}

export function generateId(prefix = 'id'): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return `${prefix}_${bytesToHex(bytes)}`;
}

export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(token));
  return bytesToHex(new Uint8Array(digest));
}

async function deriveAesKey(masterKey: string): Promise<CryptoKey> {
  const keyHash = await crypto.subtle.digest('SHA-256', encoder.encode(masterKey));
  return crypto.subtle.importKey('raw', keyHash, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function encryptSecret(plaintext: string, masterKey: string): Promise<string> {
  const key = await deriveAesKey(masterKey);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    encoder.encode(plaintext),
  );
  return `v1.${bytesToBase64Url(iv)}.${bytesToBase64Url(new Uint8Array(encrypted))}`;
}

export async function decryptSecret(ciphertext: string, masterKey: string): Promise<string> {
  const parts = ciphertext.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') {
    throw new Error('Unsupported secret ciphertext format');
  }
  const iv = base64UrlToBytes(parts[1]!);
  const data = base64UrlToBytes(parts[2]!);
  const key = await deriveAesKey(masterKey);
  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    data as BufferSource,
  );
  return decoder.decode(decrypted);
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

export async function signTicket(payload: TicketPayload, signingSecret: string): Promise<string> {
  const parsed = TicketPayloadSchema.parse(payload);
  const body = bytesToBase64Url(encoder.encode(JSON.stringify(parsed)));
  const key = await importHmacKey(signingSecret);
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(body));
  return `${body}.${bytesToBase64Url(new Uint8Array(sig))}`;
}

export async function verifyTicket(
  ticket: string,
  signingSecret: string,
  nowEpochSeconds = Math.floor(Date.now() / 1000),
): Promise<TicketPayload> {
  const parts = ticket.split('.');
  if (parts.length !== 2) {
    throw new Error('Malformed ticket');
  }
  const [body, sigB64] = parts as [string, string];
  const key = await importHmacKey(signingSecret);
  const sigBytes = base64UrlToBytes(sigB64);
  const valid = await crypto.subtle.verify(
    'HMAC',
    key,
    sigBytes as BufferSource,
    encoder.encode(body),
  );
  if (!valid) {
    throw new Error('Invalid ticket signature');
  }
  const raw = JSON.parse(decoder.decode(base64UrlToBytes(body)));
  const payload = TicketPayloadSchema.parse(raw);
  if (payload.exp < nowEpochSeconds) {
    throw new Error('Ticket expired');
  }
  return payload;
}
