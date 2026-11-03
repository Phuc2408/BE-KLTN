import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = resolve(directory, '../..');
const composePath = resolve(directory, 'compose.yaml');
const environmentPath = resolve(directory, '.env.example');
const compose = readFileSync(composePath, 'utf8');
const environment = readFileSync(environmentPath, 'utf8');

const definedVariables = new Set(
  environment
    .split(/\r?\n/)
    .map((line) => line.match(/^([A-Z][A-Z0-9_]*)=/)?.[1])
    .filter(Boolean),
);

const referencedVariables = new Set(
  [...compose.matchAll(/(?<!\$)\$\{([A-Z][A-Z0-9_]*)/g)].map((match) => match[1]),
);

const missingVariables = [...referencedVariables].filter(
  (variable) => !definedVariables.has(variable),
);

const requiredServices = [
  'api-gateway',
  'ai-service',
  'identity-service',
  'project-service',
  'compile-api',
  'compile-worker',
  'postgres',
  'mongodb',
  'redis',
  'minio',
  'minio-init',
  'mailpit',
];
const missingServices = requiredServices.filter(
  (service) => !compose.includes(`  ${service}:\n`),
);

const requiredFiles = [
  'database/local-init/postgres/001-create-service-databases.sh',
  'database/local-init/mongodb/001-create-collaboration-user.js',
];
const missingFiles = requiredFiles.filter(
  (file) => !existsSync(resolve(repositoryRoot, file)),
);

const errors = [];
if (missingVariables.length) {
  errors.push(`Variables missing from .env.example: ${missingVariables.join(', ')}`);
}
if (missingServices.length) {
  errors.push(`Required Compose services missing: ${missingServices.join(', ')}`);
}
if (missingFiles.length) {
  errors.push(`Initialization files missing: ${missingFiles.join(', ')}`);
}
if (/image:\s+[^\s]+:latest(?:\s|$)/m.test(compose)) {
  errors.push('Compose images must use pinned tags, not latest');
}

if (errors.length) {
  errors.forEach((error) => console.error(error));
  process.exitCode = 1;
} else {
  console.log(
    `Local infrastructure config valid: ${requiredServices.length} services, ` +
      `${referencedVariables.size} environment variables`,
  );
}
