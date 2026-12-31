import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export async function resolve(specifier, context, next) {
  if (specifier === 'sdk') {
    return { url: pathToFileURL(path.join(here, 'mock-sdk.mjs')).href, shortCircuit: true };
  }
  if (specifier === 'sdk/db') {
    return { url: pathToFileURL(path.join(here, 'mock-db.mjs')).href, shortCircuit: true };
  }
  return next(specifier, context);
}
