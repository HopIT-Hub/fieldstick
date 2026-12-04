// Decrypt secrets/keys.age (passphrase age) into memory. Never written back to disk.
import fs from 'node:fs';

export async function unlock(file, passphrase) {
  if (!fs.existsSync(file)) return { keys: {}, missing: true };
  const { Decrypter } = await import('age-encryption');
  const d = new Decrypter();
  d.addPassphrase(passphrase);
  const text = await d.decrypt(fs.readFileSync(file), 'text');
  const keys = JSON.parse(text);
  if (typeof keys !== 'object' || Array.isArray(keys)) throw new Error('keys.age must hold a JSON object of name -> key');
  return { keys, missing: false };
}
