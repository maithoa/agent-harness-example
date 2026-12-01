import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { inventory } from '../files.mjs';

test('web run remembers preference answers across restarts and still gates confidential moves', { timeout: 30000 }, async t => {
  const fixture = await mkdtemp(join(tmpdir(), 'organizer-e2e-'));
  t.after(() => rm(fixture, { force: true, recursive: true }));
  const root = join(fixture, 'files');
  await mkdir(join(root, 'old/deep'), { recursive: true });
  await writeFile(join(root, 'old/deep/note.txt'), 'Meeting notes');
  await writeFile(join(root, 'image.png'), Buffer.from([0]));
  const apiKey = 'ghp_' + 'a'.repeat(36);
  await writeFile(join(root, 'secret.txt'), `Key: ${apiKey}`);
  await writeFile(join(root, '.env'), 'BLOCKED_PRIVATE_CONTENT');
  await writeFile(join(root, 'private.key'), 'BLOCKED_KEY_CONTENT');
  await writeFile(join(root, 'certificate.pem'), 'BLOCKED_PEM_CONTENT');

  const steps = [
    ['list_directory', { path: '.' }],
    ['read_file', { path: 'note.txt' }],
    ['ask_preference', { question: 'grouping' }],
    ['ask_preference', { question: 'mixed' }],
    ['create_directory', { path: 'Notes' }],
    ['move_file', { path: 'note.txt', directory: 'Notes' }],
    ['read_file', { path: 'secret.txt' }],
    ['read_file', { path: '.env' }],
    ['read_file', { path: 'certificate.pem' }],
    ['move_file', { path: 'secret.txt', directory: 'Notes' }],
  ];
  let turn = 0;
  let flattened;
  const requests = [];
  const model = createServer(async (req, res) => {
    try {
      let payload = '';
      for await (const chunk of req) payload += chunk;
      requests.push(payload);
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
  async function startApp() {
    const app = spawn(process.execPath, ['server.mjs'], {
      env: {
        ...process.env,
        PORT: '0',
        MODEL_ID: 'fixture',
        MODEL_BASE_URL: `http://127.0.0.1:${model.address().port}/v1`,
        ORGANIZER_STATE_DIR: join(fixture, 'state'),
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const stop = async () => {
      if (app.exitCode === null && app.signalCode === null) {
        app.kill();
        await once(app, 'exit');
      }
    };
    t.after(stop);
    const [address] = await once(app.stdout, 'data');
    return { base: address.toString().trim(), stop };
  }
  const { base, stop } = await startApp();
  const html = await (await fetch(base)).text();
  assert.match(html, /value="Downloads\/"/);
  assert.match(html, /<button>Organise<\/button>/);
  assert.match(html, /Approve move/);
  const post = (path, body) => fetch(base + path, {
    method: 'POST',
    headers: { Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const response = await post('/organise', { directory: root });
  assert.equal(response.status, 200);
  const events = [];
  let buffer = '';
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      const event = JSON.parse(line);
      events.push(event);
      if (event.type === 'preference') {
        const answer = event.choices.find(choice => ['type', 'review'].includes(choice.value));
        assert.equal((await post('/preference', { id: event.id, answer: 'invalid' })).status, 400);
        assert.equal((await post('/preference', { id: event.id, answer: answer.value })).status, 204);
      }
      if (event.type === 'approval') {
        assert.equal(event.args.directory, 'Confidential');
        assert.ok((await inventory(root)).files.includes(event.args.path));
        const reply = await post('/approval', { id: event.id, allowed: event.args.path !== '.env' });
        assert.equal(reply.status, 204);
      }
    }
  }
  assert.deepEqual(flattened, { files: ['.env', 'certificate.pem', 'image.png', 'note.txt', 'private.key', 'secret.txt'], directories: [] });
  assert.deepEqual(events.filter(event => event.type === 'approval').map(event => event.args.path), ['secret.txt', '.env', 'certificate.pem', 'private.key']);
  assert.deepEqual(events.filter(event => event.type === 'tool').map(event => event.name), [
    ...steps.map(([name]) => `files__${name}`), 'move_file', 'move_file', 'create_directory', 'move_file', 'move_file',
  ], JSON.stringify(events));
  assert.match(events.at(-1).message, /Organised 5 files.*completed.*Left 1 file/);
  assert.match(requests.join('\n'), /REDACTED/);
  assert.match(requests.join('\n'), /Reading this filename is blocked/);
  assert.ok(!requests.some(request => [apiKey, 'BLOCKED_PRIVATE_CONTENT', 'BLOCKED_KEY_CONTENT', 'BLOCKED_PEM_CONTENT'].some(secret => request.includes(secret))));
  assert.deepEqual(await inventory(root), {
    files: ['.env', 'Confidential/certificate.pem', 'Confidential/private.key', 'Confidential/secret.txt', 'Notes/note.txt', 'PNG Files/image.png'],
    directories: ['Confidential', 'Notes', 'PNG Files'],
  });
  assert.equal(await readFile(join(root, 'Confidential/secret.txt'), 'utf8'), `Key: ${apiKey}`);
  assert.deepEqual(events.filter(event => event.type === 'preference_resolved').map(event => event.answer), ['type', 'review']);
  await stop();

  const nextRoot = join(fixture, 'next');
  await mkdir(nextRoot);
  await writeFile(join(nextRoot, 'misc'), 'Unclassified document');
  const nextRunStart = requests.length;
  const restarted = await startApp();
  const nextResponse = await fetch(restarted.base + '/organise', {
    method: 'POST',
    headers: { Origin: restarted.base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ directory: nextRoot }),
  });
  const nextEvents = (await nextResponse.text()).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(nextEvents.at(-1).type, 'done');
  assert.ok(!nextEvents.some(event => event.type === 'preference'));
  const subsequentRequest = requests[nextRunStart];
  assert.match(subsequentRequest, /Group similar file types together/);
  assert.match(subsequentRequest, /Put genuinely ambiguous files in Needs Review/);
  assert.doesNotMatch(subsequentRequest, /files__ask_preference/);
  assert.deepEqual((await inventory(nextRoot)).files, ['Needs Review/misc']);
});

test('disconnect cancels questions and stalled model requests so a new tab can restart', { timeout: 15000 }, async t => {
  const fixture = await mkdtemp(join(tmpdir(), 'organizer-disconnect-'));
  const root = join(fixture, 'files');
  await mkdir(root);
  await writeFile(join(root, 'note.txt'), 'Fixture');
  const stalled = Promise.withResolvers();
  const upstreamClosed = Promise.withResolvers();
  let turn = 0;
  const model = createServer(async (req, res) => {
    for await (const _chunk of req) { /* Read the request before responding. */ }
    turn++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (turn === 2) {
      res.flushHeaders();
      res.once('close', upstreamClosed.resolve);
      stalled.resolve();
      return;
    }
    const question = turn === 1;
    const delta = question ? { tool_calls: [{
      index: 0, id: 'call_preference', type: 'function',
      function: { name: 'files__ask_preference', arguments: '{"question":"grouping"}' },
    }] } : { content: 'Finished.' };
    for (const [part, finish] of [[{ role: 'assistant', ...delta }, null], [{}, question ? 'tool_calls' : 'stop']]) {
      res.write('data: ' + JSON.stringify({
        id: `disconnect-${turn}`, object: 'chat.completion.chunk', created: 1, model: 'fixture',
        choices: [{ index: 0, delta: part, finish_reason: finish }],
      }) + '\n\n');
    }
    res.end('data: [DONE]\n\n');
  });
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  const app = spawn(process.execPath, ['server.mjs'], {
    env: {
      ...process.env,
      PORT: '0',
      MODEL_ID: 'fixture',
      MODEL_BASE_URL: `http://127.0.0.1:${model.address().port}/v1`,
      ORGANIZER_STATE_DIR: join(fixture, 'state'),
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(async () => {
    model.closeAllConnections();
    model.close();
    if (app.exitCode === null && app.signalCode === null) {
      app.kill();
      await once(app, 'exit');
    }
    await rm(fixture, { force: true, recursive: true });
  });
  const [address] = await once(app.stdout, 'data');
  const base = address.toString().trim();
  const post = (path, body, signal) => fetch(base + path, {
    method: 'POST',
    headers: { Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  const first = new AbortController();
  const response = await post('/organise', { directory: root }, first.signal);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let partial = '';
  let question;
  while (!question) {
    const { value, done } = await reader.read();
    assert.ok(!done, 'Expected a preference question before the stream ended');
    const lines = (partial + value).split('\n');
    partial = lines.pop();
    question = lines.map(line => JSON.parse(line)).find(event => event.type === 'preference');
  }
  const busy = await post('/organise', { directory: root });
  assert.equal(busy.status, 409);
  await busy.text();
  first.abort();
  for (let attempt = 0; ; attempt++) {
    const probe = await post('/preference', { id: question.id, answer: 'invalid' });
    if (probe.status === 404) break;
    assert.equal(probe.status, 400);
    assert.ok(attempt < 30, 'The question must be dropped on disconnect');
    await delay(25);
  }
  assert.deepEqual((await inventory(root)).files, ['note.txt']);

  const second = new AbortController();
  const restarted = await post('/organise', { directory: root }, second.signal);
  assert.equal(restarted.status, 200);
  await stalled.promise;
  second.abort();
  await upstreamClosed.promise;
  assert.deepEqual((await inventory(root)).files, ['note.txt']);
  const finalResponse = await post('/organise', { directory: root });
  assert.equal(finalResponse.status, 200);
  const events = (await finalResponse.text()).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(events.at(-1).type, 'done');
  assert.deepEqual((await inventory(root)).files, ['TXT Files/note.txt']);
  assert.equal(turn, 3);
});
