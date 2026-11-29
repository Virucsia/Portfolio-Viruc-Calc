const ENCRYPTION_PREFIX = 'enc:v1:';
const SECRET_PASSPHRASE =
  import.meta.env.VITE_ENCRYPTION_KEY?.trim() || 'demo-portfolio-encryption-key';
const KEY_SALT = new TextEncoder().encode(
  import.meta.env.VITE_ENCRYPTION_SALT?.trim() || 'demo-portfolio-salt-v1'
);

let cachedKeyPromise: Promise<CryptoKey> | null = null;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function isEncryptedPayload(text: string): boolean {
  return typeof text === 'string' && text.startsWith(ENCRYPTION_PREFIX);
}

function getEncryptionKey(): Promise<CryptoKey> {
  if (typeof window === 'undefined' || !window.crypto?.subtle) {
    return Promise.reject(new Error('Web Crypto API is unavailable in this browser context.'));
  }

  if (!cachedKeyPromise) {
    cachedKeyPromise = (async () => {
      const rawPassphrase = new TextEncoder().encode(SECRET_PASSPHRASE);
      const keyMaterial = await window.crypto.subtle.importKey(
        'raw',
        rawPassphrase,
        { name: 'PBKDF2' },
        false,
        ['deriveKey']
      );

      return window.crypto.subtle.deriveKey(
        {
          name: 'PBKDF2',
          salt: KEY_SALT,
          iterations: 100_000,
          hash: 'SHA-256',
        },
        keyMaterial,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt']
      );
    })().catch((err) => {
      cachedKeyPromise = null;
      throw err;
    });
  }

  return cachedKeyPromise;
}

export async function encryptMessage(plainText: string): Promise<string> {
  const key = await getEncryptionKey();

  const ivBuffer = new ArrayBuffer(12);
  const iv = new Uint8Array(ivBuffer);
  window.crypto.getRandomValues(iv);

  const encoded = new TextEncoder().encode(plainText);
  const encryptedBuffer = await window.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    encoded
  );

  const ivB64 = bytesToBase64(iv);
  const cipherB64 = bytesToBase64(new Uint8Array(encryptedBuffer));
  return `${ENCRYPTION_PREFIX}${ivB64}:${cipherB64}`;
}

export async function decryptMessage(cipherText: string): Promise<string> {
  if (typeof cipherText !== 'string') {
    return '';
  }

  if (!isEncryptedPayload(cipherText)) {
    return cipherText;
  }

  try {
    const body = cipherText.slice(ENCRYPTION_PREFIX.length);
    const sepIdx = body.indexOf(':');
    if (sepIdx === -1) {
      return '[Unable to decrypt message]';
    }

    const ivB64 = body.slice(0, sepIdx);
    const cipherB64 = body.slice(sepIdx + 1);
    if (!ivB64 || !cipherB64) {
      return '[Unable to decrypt message]';
    }

    const key = await getEncryptionKey();
    const iv = base64ToBytes(ivB64);
    const cipherBytes = base64ToBytes(cipherB64);

    const decryptedBuffer = await window.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      key,
      cipherBytes
    );

    return new TextDecoder().decode(decryptedBuffer);
  } catch {
    return '[Unable to decrypt message]';
  }
}
