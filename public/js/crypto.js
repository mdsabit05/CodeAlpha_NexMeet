// AES-GCM helpers
const te = new TextEncoder(), td = new TextDecoder();

const toB64 = (u8) => {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const toUrl = (u8) => toB64(u8).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromUrl = (s) => fromB64(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));

export const generateKeyString = () => toUrl(crypto.getRandomValues(new Uint8Array(32)));

export const importKey = (str) =>
  crypto.subtle.importKey('raw', fromUrl(str), 'AES-GCM', false, ['encrypt', 'decrypt']);

export async function encryptBytes(key, bytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv); out.set(ct, 12);
  return out;
}
export async function decryptBytes(key, bytes) {
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, key, bytes.slice(12)));
}
export async function encryptJSON(key, obj) {
  return toB64(await encryptBytes(key, te.encode(JSON.stringify(obj))));
}
export async function decryptJSON(key, str) {
  try { return JSON.parse(td.decode(await decryptBytes(key, fromB64(str)))); } catch { return null; }
}
