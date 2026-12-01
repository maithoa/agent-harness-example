import { lstat, readdir, mkdir, link, unlink, rmdir, realpath } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { blocksRead, inspectFile } from './confidential.mjs';

const separators = sep === '\\' ? /[\\/]/ : /\//;

export async function selectDirectory(input) {
  const path = await realpath(resolve(homedir(), input.trim().replace(/^~\//, '')));
  if (dirname(path) === path || path === await realpath(homedir())) {
    throw new Error('Choose a directory below the filesystem root or your home directory.');
  }
  if (!(await lstat(path)).isDirectory()) throw new Error('Choose a directory.');
  return path;
}

export async function inventory(root, parent = '', signal) {
  signal?.throwIfAborted();
  const files = [];
  const directories = [];
  for (const entry of await readdir(join(root, parent), { withFileTypes: true })) {
    const path = join(parent, entry.name);
    if (entry.isDirectory()) {
      const children = await inventory(root, path, signal);
      files.push(...children.files);
      directories.push(...children.directories, path);
    } else if (entry.isFile()) {
      files.push(path);
    } else {
      throw new Error(`Unsupported entry: ${path}. This organizer requires regular files and directories.`);
    }
  }
  return { files, directories };
}

async function moveUnique(source, directory, signal) {
  const name = basename(source);
  const extension = extname(name);
  const stem = basename(name, extension);
  for (let index = 0; ; index++) {
    signal?.throwIfAborted();
    const destination = join(directory, index ? `${stem} (${index})${extension}` : name);
    try {
      await link(source, destination);
    } catch (error) {
      if (error.code === 'EEXIST') continue;
      throw error;
    }
    await unlink(source);
    return destination;
  }
}

export async function flatten(root, { files, directories }, signal) {
  for (const path of files) {
    if (dirname(path) !== '.') await moveUnique(join(root, path), root, signal);
  }
  for (const path of directories) {
    signal?.throwIfAborted();
    await rmdir(join(root, path));
  }
}

async function confined(root, path, type) {
  if (type === 'directory' && path === '.') return root;
  if (!path || isAbsolute(path) || path.split(separators).some(part => !part || part === '..' || part === '.')) {
    throw new Error('Use a relative path inside the selected directory.');
  }
  const target = join(root, path);
  const canonical = await realpath(target);
  if (canonical !== target || !canonical.startsWith(root + sep)) throw new Error('Symbolic links are unsupported.');
  const stat = await lstat(target);
  if (type === 'directory' ? !stat.isDirectory() : !stat.isFile()) throw new Error(`Expected a regular ${type}.`);
  return target;
}

async function createDirectory(root, path, signal) {
  if (typeof path !== 'string' || path === '.' || path === '..' || !path || separators.test(path)) {
    throw new Error('Supply a single subdirectory name.');
  }
  signal?.throwIfAborted();
  try {
    await mkdir(join(root, path));
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  return confined(root, path, 'directory');
}

export function fileOperations(root, approve = async () => false, signal) {
  const denied = new Set();
  return {
    list_directory: async ({ path }) => {
      const entries = await readdir(await confined(root, path, 'directory'), { withFileTypes: true });
      return entries.map(entry => ({ name: entry.name, type: entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : 'other' }));
    },
    read_file: async ({ path }) => {
      const source = await confined(root, path, 'file');
      if (blocksRead(source)) return { confidential: true, error: 'Reading this filename is blocked.' };
      return inspectFile(source, true, signal);
    },
    create_directory: async ({ path }) => { await createDirectory(root, path, signal); return { path }; },
    remove_directory: async ({ path }) => {
      if (path === '.') throw new Error('The selected directory cannot be removed.');
      const directory = await confined(root, path, 'directory');
      signal?.throwIfAborted();
      await rmdir(directory);
      return { path };
    },
    move_file: async ({ path, directory }) => {
      if (directory === '.') throw new Error('Choose an existing subdirectory.');
      const source = await confined(root, path, 'file');
      if (denied.has(source)) return { path, denied: true };
      const { confidential } = await inspectFile(source, false, signal);
      const destination = confidential ? 'Confidential' : directory;
      const protectedMove = destination.split(separators)[0].toLowerCase() === 'confidential';
      if (dirname(source) === join(root, destination)) return { path, confidential };
      if (protectedMove && !await approve({ path, directory: destination })) {
        denied.add(source);
        return { path, confidential, denied: true };
      }
      const target = confidential
        ? await createDirectory(root, destination, signal)
        : await confined(root, destination, 'directory');
      if (dirname(source) === target) return { path };
      return { path: relative(root, await moveUnique(source, target, signal)), confidential };
    },
  };
}

export function fallbackFolder(path) {
  const extension = extname(path).slice(1).toLowerCase();
  return /^[a-z0-9]{1,16}$/.test(extension) ? `${extension.toUpperCase()} Files` : 'Other Files';
}
