import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename } from 'node:path';
import { createInterface } from 'node:readline';
import { finished } from 'node:stream/promises';

const keyPatterns = [
  /\b(?:sk-(?:proj-|svcacct-|ant-api\d+-)?[a-z0-9_-]{20,}|gh[pousr]_[a-z0-9]{20,}|github_pat_[a-z0-9_]{20,}|AIza[a-z0-9_-]{35}|(?:AKIA|ASIA)[A-Z0-9]{16}|(?:sk|rk)_(?:live|test)_[a-z0-9]{12,}|xox[baprs]-[a-z0-9-]{10,})(?![a-z0-9_-])/gi,
  /(?<![\w-])((?:["']?(?:[\w-]*[_-])?(?:api[_-]?key|access[_-]?key(?:[_-]?id)?|secret[_-]?access[_-]?key|client[_-]?secret)["']?)[\t ]*[:=][\t ]*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}\]#]+)/gi,
  /\b(authorization["']?[\t ]*[:=][\t ]*["']?bearer[\t ]+)[a-z0-9._~+\/=-]+/gi,
];

export function blocksRead(path) {
  const name = basename(path).toLowerCase();
  // Flattening adds numeric suffixes when more than one .env has the same name.
  return /^\.env(?: \(\d+\))?$/.test(name) || /\.(?:key|pem)$/.test(name);
}

export async function inspectFile(path, includePreview = false, signal) {
  signal?.throwIfAborted();
  if (blocksRead(path)) return { confidential: true, blocked: true };
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  const stream = handle.createReadStream({ encoding: 'utf8', signal });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  const closed = finished(stream, { cleanup: true }).catch(error => error);
  let confidential = false;
  let binary = false;
  let preview = '';
  try {
    for await (const line of lines) {
      binary ||= line.includes('\0') || line.includes('\uFFFD');
      let sanitized = line;
      for (const index of [1, 2, 0]) {
        const pattern = keyPatterns[index];
        sanitized = sanitized.replace(pattern, (_match, prefix) => {
          confidential = true;
          return (index === 0 ? '' : prefix) + '[REDACTED]';
        });
      }
      if (includePreview && preview.length < 4096) {
        preview += (sanitized + '\n').slice(0, 4096 - preview.length);
      }
    }
  } finally {
    stream.destroy();
    const streamError = await closed;
    if (streamError) throw streamError;
  }
  signal?.throwIfAborted();
  if (!includePreview) return { confidential };
  return binary ? { confidential, binary } : { confidential, preview: preview.replace(/\n$/, '') };
}
