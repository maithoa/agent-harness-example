import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inventory } from '../files.mjs';

test('web request flattens first, streams native agent calls and sorts leftovers', { timeout: 30000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'organizer-e2e-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  await mkdir(join(root, 'old/deep'), { recursive: true });
  await writeFile(join(root, 'old/deep/note.txt'), 'Meeting notes');
  await writeFile(join(root, 'image.png'), Buffer.from([0]));

  const steps = [
    ['list_directory', { path: '.' }],
    ['read_file', { path: 'note.txt' }],
    ['create_directory', { path: 'Notes' }],
    ['move_file', { path: 'note.txt', directory: 'Notes' }],
  ];
  let turn = 0;
  let flattened;
  const model = createServer(async (req, res) => {
    try {
      for await (const _chunk of req) { /* Consume request before replying. */ }
      if (turn === 0) flattened = await inventory(root);
      const step = steps[turn++];
      const delta = step ? { tool_calls: [{
        index: 0, id: `call_${turn}`, type: 'function',
        function: { name: `files__${step[0]}`, arguments: JSON.stringify(step[1]) },
      }] } : { content: 'Moved the notes.' };
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const [part, finish] of [[{ role: 'assistant', ...delta }, null], [{}, step ? 'tool_calls' : 'stop']]) {
        res.write('data: ' + JSON.stringify({
          id: `fixture-${turn}`, object: 'chat.completion.chunk', created: 1, model: 'fixture',
          choices: [{ index: 0, delta: part, finish_reason: finish }],
        }) + '\n\n');
      }
      res.end('data: [DONE]\n\n');
    } catch (error) {
      res.writeHead(500).end(error.message);
    }
  });
  model.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => model.close(resolve)));
  await once(model, 'listening');
  const app = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, PORT: '0', MODEL_ID: 'fixture', MODEL_BASE_URL: `http://127.0.0.1:${model.address().port}/v1` },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(async () => {
    if (app.exitCode === null && app.signalCode === null) {
      app.kill();
      await once(app, 'exit');
    }
  });
  const [address] = await once(app.stdout, 'data');
  const base = address.toString().trim();
  const html = await (await fetch(base)).text();
  assert.match(html, /value="Downloads\/"/);
  assert.match(html, /<button>Organise<\/button>/);
  const response = await fetch(base + '/organise', {
    method: 'POST',
    headers: { Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ directory: root }),
  });
  assert.equal(response.status, 200);
  const events = (await response.text()).trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(flattened, { files: ['image.png', 'note.txt'], directories: [] });
  assert.deepEqual(events.filter(event => event.type === 'tool').map(event => event.name), [
    ...steps.map(([name]) => `files__${name}`), 'create_directory', 'move_file',
  ], JSON.stringify(events));
  assert.match(events.at(-1).message, /Organised 2 files.*completed/);
  assert.deepEqual(await inventory(root), {
    files: ['Notes/note.txt', 'PNG Files/image.png'], directories: ['Notes', 'PNG Files'],
  });
});
