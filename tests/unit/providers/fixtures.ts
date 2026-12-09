import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ApiModel, ApiVoiceV2, CharAlignment } from '@/shared/providers/elevenlabs/api';

/** Live recordings from `npm run spike:elevenlabs -- --fixtures`: text and timing arrays only. */
export interface AlignmentFixture {
  id: string;
  note: string;
  text: string;
  model: string;
  voiceId: string;
  endpoint: string;
  normalization: string;
  recordedAt: string;
  alignment: CharAlignment;
  normalized_alignment: CharAlignment;
}

const DIR = fileURLToPath(new URL('../../fixtures/elevenlabs/', import.meta.url));

function read<T>(file: string): T {
  return JSON.parse(readFileSync(DIR + file, 'utf8')) as T;
}

export function alignmentFixture(id: string): AlignmentFixture {
  return read<AlignmentFixture>(`alignment/${id}.json`);
}

export function allAlignmentFixtures(): AlignmentFixture[] {
  return readdirSync(DIR + 'alignment')
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => read<AlignmentFixture>(`alignment/${f}`));
}

export function voicesFixture(): ApiVoiceV2[] {
  return read<{ voices: ApiVoiceV2[] }>('voices-v2.json').voices;
}

export function modelsFixture(): ApiModel[] {
  return read<{ models: ApiModel[] }>('models.json').models;
}

export function paragraphTimings(): {
  text: string;
  marks: Array<{ start: number; end: number; t0: number; t1: number }>;
} {
  return read('paragraph-word-timings.json');
}
