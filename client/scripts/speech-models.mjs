/**
 * Puts the on-device speech models in `public/assets/speech`, from where the app serves them, so
 * browsers fetch them from us and never from Hugging Face or GitHub. Files are pinned and checked,
 * and kept in the home folder's cache: a fresh checkout on the same machine downloads nothing.
 */
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

const client = path.resolve(import.meta.dirname, '..');
const { version, files } = JSON.parse(
  await readFile(path.join(client, 'src/speech/models.json'), 'utf8'),
);
const target = path.join(client, 'public/assets/speech', version);
const cache = path.join(
  process.env.SPEECH_MODELS_CACHE || path.join(homedir(), '.cache/synapse-speech'),
  version,
);

const isIntact = async (file, sha256) => {
  const bytes = await readFile(file).catch(() => null);
  return bytes != null && createHash('sha256').update(bytes).digest('hex') === sha256;
};

async function place({ name, url, sha256 }) {
  const placed = path.join(target, name);
  if (await isIntact(placed, sha256)) {
    return;
  }
  const cached = path.join(cache, name);
  if (!(await isIntact(cached, sha256))) {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`${url} answered ${response.status}`);
    }
    const partial = `${cached}.${process.pid}`;
    await writeFile(partial, Buffer.from(await response.arrayBuffer()));
    if (!(await isIntact(partial, sha256))) {
      throw new Error(`${name} does not match its checksum`);
    }
    await rename(partial, cached);
  }
  await copyFile(cached, placed);
}

await Promise.all([mkdir(target, { recursive: true }), mkdir(cache, { recursive: true })]);
await Promise.all(Object.values(files).map(place));
console.log(`[speech] on-device models ready in ${path.relative(client, target)}`);
