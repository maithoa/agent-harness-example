import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export const questions = {
  grouping: {
    prompt: 'When files could be grouped by topic or file type, which should come first?',
    options: [
      { value: 'topic', label: 'Topic or project first', instruction: 'Keep files about a clear shared topic or project together across file types.' },
      { value: 'type', label: 'File type first', instruction: 'Group similar file types together across topics.' },
    ],
  },
  mixed: {
    prompt: 'What should happen to a file that fits several folders equally well?',
    options: [
      { value: 'best', label: 'Pick the closest existing folder', instruction: 'Choose the closest existing folder when several categories fit.' },
      { value: 'review', label: 'Put it in Needs Review', instruction: 'Put genuinely ambiguous files in Needs Review.' },
    ],
  },
};

export async function loadPreferences(file) {
  let saved;
  try {
    saved = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
  return Object.fromEntries(Object.entries(questions).flatMap(([key, { options }]) =>
    options.some(option => option.value === saved?.[key]) ? [[key, saved[key]]] : []));
}

export async function savePreferences(file, preferences) {
  const pending = join(dirname(file), `preferences-${randomUUID()}.tmp`);
  try {
    await writeFile(pending, JSON.stringify(preferences) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(pending, file);
  } finally {
    await rm(pending, { force: true });
  }
}

export function preferenceInstructions(preferences) {
  return Object.entries(questions).map(([key, { options }]) =>
    (options.find(option => option.value === preferences[key]) ?? options[0]).instruction).join(' ');
}
