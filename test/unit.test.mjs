import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileOperations, flatten, inventory } from '../files.mjs';
import { loadPreferences, preferenceInstructions, savePreferences } from '../preferences.mjs';

test('preference memory persists recognized choices and supplies defaults for missing answers', async t => {
  const root = await mkdtemp(join(tmpdir(), 'organizer-unit-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'preferences.json');
  assert.deepEqual(await loadPreferences(file), {});
  await savePreferences(file, { grouping: 'type', mixed: 'invalid' });
  const preferences = await loadPreferences(file);
  assert.deepEqual(preferences, { grouping: 'type' });
  assert.match(preferenceInstructions(preferences), /file types together/);
  assert.match(preferenceInstructions(preferences), /closest existing folder/);
});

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
  assert.deepEqual(await tools.read_file({ path: 'note.txt' }), { confidential: false, preview: 'sample' });
  await tools.move_file({ path: 'note.txt', directory: 'Notes' });
  await assert.rejects(tools.remove_directory({ path: 'Notes' }), { code: 'ENOTEMPTY' });
  await symlink('Notes', join(root, 'alias'), 'dir');
  await assert.rejects(tools.list_directory({ path: 'alias' }));
  await assert.rejects(inventory(root), /Unsupported entry/);
});

test('protected names are blocked, matching keys are redacted, and scans cover the entire file', async t => {
  const root = await mkdtemp(join(tmpdir(), 'organizer-unit-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const tools = fileOperations(root);
  for (const path of ['.env', '.env (1)', 'private.KEY', 'private.PEM', 'private (1).pem']) {
    await writeFile(join(root, path), 'private content');
    assert.deepEqual(await tools.read_file({ path }), { confidential: true, error: 'Reading this filename is blocked.' });
  }
  const token = 'ghp_' + 'a'.repeat(36);
  await writeFile(join(root, 'config.txt'), `api_key="fixture-value"\n${token}\nAuthorization: Bearer abc.xyz`);
  assert.deepEqual(await tools.read_file({ path: 'config.txt' }), {
    confidential: true,
    preview: 'api_key=[REDACTED]\n[REDACTED]\nAuthorization: Bearer [REDACTED]',
  });
  await writeFile(join(root, 'late.txt'), 'a'.repeat(5000) + '\n' + token);
  const result = await tools.read_file({ path: 'late.txt' });
  assert.equal(result.confidential, true);
  assert.equal(result.preview.length, 4096);
  assert.ok(!result.preview.includes(token));
});

test('cancellation before a confidential move leaves the source in place', async t => {
  const root = await mkdtemp(join(tmpdir(), 'organizer-unit-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'private.pem'), 'fixture');
  const controller = new AbortController();
  const tools = fileOperations(root, async () => {
    controller.abort();
    return true;
  }, controller.signal);
  await assert.rejects(tools.move_file({ path: 'private.pem', directory: 'Confidential' }), { name: 'AbortError' });
  assert.deepEqual(await inventory(root), { files: ['private.pem'], directories: [] });
});
