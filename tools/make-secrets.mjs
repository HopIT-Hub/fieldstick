// Encrypt a JSON object of { keyRef: apiKey } into keys.age with a passphrase.
// Usage: node tools/make-secrets.mjs <keys.json> <out/keys.age>
// The passphrase is read from FIELDSTICK_PASSPHRASE or prompted (not echoed).
import fs from 'node:fs';
import readline from 'node:readline';
import { Encrypter } from 'age-encryption';

const [src, out] = process.argv.slice(2);
if (!src || !out) { console.error('usage: make-secrets <keys.json> <keys.age>'); process.exit(2); }
const keys = JSON.parse(fs.readFileSync(src, 'utf8'));
if (typeof keys !== 'object' || Array.isArray(keys)) throw new Error('keys.json must be an object of name -> key');

async function ask(q) {
  if (process.env.FIELDSTICK_PASSPHRASE) return process.env.FIELDSTICK_PASSPHRASE;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  rl._writeToOutput = (s) => { if (s.startsWith(q)) rl.output.write(s); };
  const a = await new Promise((r) => rl.question(q, r)); rl.close(); process.stdout.write('\n'); return a;
}

const pass = await ask('Passphrase: ');
if (!process.env.FIELDSTICK_PASSPHRASE && (await ask('Again: ')) !== pass) { console.error('Passphrases differ.'); process.exit(1); }
const e = new Encrypter();
e.setPassphrase(pass);
fs.writeFileSync(out, await e.encrypt(JSON.stringify(keys)));
console.log(`Wrote ${out} (${Object.keys(keys).length} keys). Delete ${src} now.`);
