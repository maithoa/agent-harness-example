import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileOperations, flatten, inventory } from '../files.mjs';

test('flatten preserves duplicate files and removes empty directories bottom-up', async t => {
  const root = await mkdtemp(join(tmpdir(), 'organizer-unit-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'a/b'), { recursive: true });
  await writeFile(join(root, 'report.txt'), 'original');
  await writeFile(join(root, 'a/b/report.txt'), 'nested');
  await flatten(root, await inventory(root));
  assert.deepEqual(await inventory(root), { files: ['report (1).txt', 'report.txt'], directories: [] });
  assert.equal(await readFile(join(root, 'report (1).txt'), 'utf8'), 'nested');
  assert.equal(await readFile(join(root, 'report.txt'), 'utf8'), 'original');
});

test('tools enforce directory scope and preserve contents of nonempty directories', async t => {
  const root = await mkdtemp(join(tmpdir(), 'organizer-unit-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const tools = fileOperations(root);
  await writeFile(join(root, 'note.txt'), 'sample');
  await tools.create_directory({ path: 'Notes' });
  await assert.rejects(tools.move_file({ path: 'note.txt', directory: '.' }));
  await assert.rejects(tools.read_file({ path: '../note.txt' }));
  assert.deepEqual(await tools.read_file({ path: 'note.txt' }), { preview: 'sample' });
  await tools.move_file({ path: 'note.txt', directory: 'Notes' });
  await assert.rejects(tools.remove_directory({ path: 'Notes' }), { code: 'ENOTEMPTY' });
  await symlink('Notes', join(root, 'alias'), 'dir');
  await assert.rejects(tools.list_directory({ path: 'alias' }));
  await assert.rejects(inventory(root), /Unsupported entry/);
});
