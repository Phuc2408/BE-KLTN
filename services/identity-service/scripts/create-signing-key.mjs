import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const path = resolve(process.argv[2] ?? '../../deploy/local/secrets/local-auth-ec.pem');
const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
mkdirSync(dirname(path), { recursive: true });
// Exclusive creation: never rotate an existing key and invalidate active tokens.
writeFileSync(path, privateKey.export({format:'pem',type:'pkcs8'}), { flag:'wx',mode:0o600 });
console.log('Created persistent ES256 signing key. Private key contents were not printed.');
