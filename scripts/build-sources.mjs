import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const knowledge = await realpath(resolve(root, 'knowledge'));
const localConfig = resolve(root, 'config/sources.local.json');
const defaultConfig = resolve(root, 'config/sources.json');
const manifest = JSON.parse(await readFile(localConfig, 'utf8').catch(error => {
  if (error.code !== 'ENOENT') throw error;
  return readFile(defaultConfig, 'utf8');
}));

if (!Array.isArray(manifest?.sources)) throw new Error('Source configuration needs a sources array.');

function isUnderKnowledge(path) {
  const child = relative(knowledge, path);
  return child !== '' && child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child);
}

const documents = [];
for (const [index, entry] of manifest.sources.entries()) {
  const label = `Source ${index + 1}`;
  const { file, title, url } = entry ?? {};
  if (typeof file !== 'string' || isAbsolute(file) || !/\.(?:md|markdown)$/i.test(file)) {
    throw new Error(`${label} needs a Markdown file path relative to knowledge/.`);
  }
  if (typeof title !== 'string' || !title.trim() || title.length > 120 || /[<>|\r\n]/.test(title)) {
    throw new Error(`${label} needs a plain-text title of 1–120 characters.`);
  }

  let source;
  try {
    source = new URL(url);
  } catch {
    throw new Error(`${label} needs a valid HTTPS citation URL.`);
  }
  if (source.protocol !== 'https:' || source.username || source.password || /[<>|]/.test(source.href)) {
    throw new Error(`${label} needs a plain HTTPS citation URL without credentials.`);
  }

  const path = resolve(knowledge, file);
  if (!isUnderKnowledge(path)) throw new Error(`${label} must be inside knowledge/.`);
  const resolved = await realpath(path);
  if (!isUnderKnowledge(resolved)) throw new Error(`${label} points outside knowledge/.`);
  const text = (await readFile(resolved, 'utf8')).trim();
  if (!text) throw new Error(`${label} is empty.`);
  documents.push({ title: title.trim(), source: source.href, text });
}

const generated = resolve(root, 'src/generated');
await mkdir(generated, { recursive: true });
await writeFile(resolve(generated, 'sources.mjs'), `export default ${JSON.stringify(documents, null, 2)};\n`);
console.log(`Bundled ${documents.length} configured Markdown source(s).`);
