/**
 * Turns ElevenLabs catalog responses into the adapter contract's shapes, and
 * loads the bundled audio-tag catalog (roadmap M0 question 6).
 */
import type { StyleCatalog, TTSModel, Voice } from '../types.ts';
import type { ApiModel, ApiVoiceV2 } from './api.ts';
import tagCatalog from '../../../config/style-catalogs/elevenlabs.json' with { type: 'json' };

/** Models that read audio tags instead of speaking them. */
export const TAG_MODELS: readonly string[] = tagCatalog.appliesToModels;

/**
 * Longest tag prefix `tagPrefix` returns, brackets and trailing space
 * included. Models that read tags advertise their request limit minus this,
 * so a chunk sized to the advertised limit still fits with a tag in front.
 */
export const MAX_TAG_PREFIX_CHARS = 100;

/** Eleven v4 has no speed (or style) setting; the player uses playbackRate instead. */
export function modelSupportsSpeed(modelId: string): boolean {
  return !modelId.startsWith('eleven_v4');
}

export function modelSupportsTags(modelId: string): boolean {
  return TAG_MODELS.includes(modelId);
}

/** Label keys `GET /v2/voices` returned in the spike; shown as filters. */
export const VOICE_LABEL_KEYS = ['accent', 'age', 'descriptive', 'gender', 'language', 'use_case'] as const;

export function toVoice(v: ApiVoiceV2): Voice {
  const labels: Record<string, string> = {};
  for (const [k, val] of Object.entries(v.labels ?? {})) {
    if (typeof val === 'string' && val) labels[k] = val;
  }
  const lang = labels.language;
  const locale = v.verified_languages?.find((l) => l.language === lang && l.locale)?.locale;
  const voice: Voice = {
    id: v.voice_id,
    name: v.name,
    language: locale ?? lang ?? 'und',
  };
  if (v.description) voice.description = v.description;
  if (Object.keys(labels).length > 0) voice.labels = labels;
  if (v.preview_url) voice.previewUrl = v.preview_url;
  return voice;
}

export function toModel(m: ApiModel): TTSModel {
  const model: TTSModel = {
    id: m.model_id,
    name: m.name,
    maxCharsPerRequest: m.maximum_text_length_per_request - (modelSupportsTags(m.model_id) ? MAX_TAG_PREFIX_CHARS : 0),
    supportsStyles: modelSupportsTags(m.model_id),
    supportsSpeed: modelSupportsSpeed(m.model_id),
    languages: m.languages.map((l) => l.language_id),
  };
  if (m.description) model.description = m.description;
  if (m.model_rates) model.costMultiplier = m.model_rates.character_cost_multiplier * m.model_rates.cost_discount_multiplier;
  return model;
}

/** TTS models only, in the order the API lists them (newest first). */
export function toModels(models: ApiModel[]): TTSModel[] {
  return models.filter((m) => m.can_do_text_to_speech).map(toModel);
}

export function bundledTagCatalog(now: number = Date.now()): StyleCatalog {
  return {
    source: 'bundled',
    options: tagCatalog.options.map((o) => ({ ...o })),
    fetchedAt: now,
    docsUrl: tagCatalog.docsUrl,
    appliesToModels: [...tagCatalog.appliesToModels],
  };
}

/**
 * The text sent ahead of the chunk for a style selection, e.g. "[whispers] ".
 * Empty when the model would speak the tag aloud or nothing is selected.
 * Tags are open-ended, so free text becomes a tag too. Throws a RangeError
 * when the tag would be longer than MAX_TAG_PREFIX_CHARS.
 */
export function tagPrefix(modelId: string, style: { optionId?: string; freeform?: string }): string {
  if (!modelSupportsTags(modelId)) return '';
  const raw = (style.optionId ?? style.freeform ?? '').trim();
  if (!raw) return '';
  const tag = raw.startsWith('[') && raw.endsWith(']') ? raw : `[${raw.replace(/[[\]]/g, '')}]`;
  const prefix = `${tag} `;
  if (prefix.length > MAX_TAG_PREFIX_CHARS) {
    throw new RangeError(`ElevenLabs style tag is ${prefix.length - 1} chars; the limit is ${MAX_TAG_PREFIX_CHARS - 1}`);
  }
  return prefix;
}
