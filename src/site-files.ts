import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ARTICLES_DIR, TOOLS_DIR, type SiteFile } from './site-text.ts';

/** Tool files and articles from a local copy of the website repository. */
export async function localSiteFiles(dir: string): Promise<SiteFile[]> {
  const files: SiteFile[] = [];
  for (const sub of [TOOLS_DIR, ARTICLES_DIR]) {
    for (const name of await readdir(join(dir, sub))) {
      files.push({ path: `${sub}/${name}`, content: (await readFile(join(dir, sub, name), 'utf8')).replace(/\r\n/g, '\n') });
    }
  }
  return files;
}
