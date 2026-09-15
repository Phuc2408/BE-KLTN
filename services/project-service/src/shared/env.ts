import { existsSync } from 'node:fs';

// Compose passes variables directly; a run on the host reads them from .env.
// Variables already set in the environment take precedence over the file.
if (existsSync('.env')) process.loadEnvFile('.env');

/** Reads a required variable; a missing one stops the service at startup. */
export function readEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is required`);
  }
  return value;
}
