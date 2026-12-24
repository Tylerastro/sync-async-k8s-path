// Test entry for `node --test play/`.
// Node >= 22 no longer walks a directory argument: it runs play/ as a module, which resolves to this file.
// It registers every *.test.js below play/. The website never loads it (browsers get index.html).
import { readdirSync } from 'node:fs';

const files = readdirSync(new URL('.', import.meta.url), { recursive: true })
  .map(String)
  .filter((file) => file.endsWith('.test.js'))
  .sort();
for (const file of files) await import(new URL(file.replaceAll('\\', '/'), import.meta.url).href);
