// secrets/keys.age: a passphrase-encrypted (age) JSON object of keyRef -> API key.
// Decrypted into main-process memory only. The app re-encrypts it when the user adds or removes a key (ADR 0017).
import fs from 'node:fs';
import path from 'node:path';

export async function unlock(file, passphrase) {
  const { Decrypter } = await import('age-encryption');
  const d = new Decrypter();
  d.addPassphrase(passphrase);
  const text = await d.decrypt(fs.readFileSync(file), 'text');
  const keys = JSON.parse(text);
  if (typeof keys !== 'object' || keys === null || Array.isArray(keys)) throw new Error('keys.age must hold a JSON object of name -> key');
  return keys;
}

// Encrypt and replace the file atomically: a stick pulled mid-write keeps the old file, never half of a new one.
export async function save(file, keys, passphrase) {
  const { Encrypter } = await import('age-encryption');
  const e = new Encrypter();
  e.setPassphrase(passphrase);
  const data = await e.encrypt(JSON.stringify(keys));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  const fd = fs.openSync(tmp, 'w', 0o600);
  try { fs.writeSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}
