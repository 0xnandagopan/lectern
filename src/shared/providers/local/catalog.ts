/**
 * The built-in voice's model: Supertonic 2 by Supertone Inc., run in the
 * browser with ONNX Runtime Web. See references/local-voice.md for why this
 * model, the licences and the measurements.
 *
 * Lectern never bundles the weights. The options page downloads them from
 * Hugging Face after the user agrees, checks every file against the size and
 * SHA-256 below, and stores them in IndexedDB. The URLs pin a commit, so the
 * files can't change under the hashes.
 */

export interface ModelFile {
  /** Name in the store; the engine looks files up by it. */
  name: string;
  url: string;
  bytes: number;
  sha256: string;
}

export type ModelVariantId = 'compact' | 'full';

export interface ModelVariant {
  id: ModelVariantId;
  name: string;
  description: string;
  files: ModelFile[];
}

/** The official weights, now kept in Supertone's archive namespace. */
const OFFICIAL_REPO = 'https://huggingface.co/supertone-oss-archive/supertonic-2';
const OFFICIAL_REVISION = '7edbcd0bba8cd579100a353a9e0b2b49cad7c875';
const OFFICIAL = `${OFFICIAL_REPO}/resolve/${OFFICIAL_REVISION}`;

/**
 * The same weights stored as int8 (Conv/MatMul/Gemm weights only, one scale
 * per channel), published by 2D TI under the same licence. The engine turns
 * them back into fp32 when it loads them. references/local-voice.md records
 * the check that every other node and weight is byte-identical.
 */
const COMPACT_REPO = 'https://huggingface.co/2DTi/supertonic2-int8-onnx';
const COMPACT_REVISION = 'e64b7b4f0017c85e732eb77d7758d974e3cef502';
const COMPACT = `${COMPACT_REPO}/resolve/${COMPACT_REVISION}`;

export const MODEL_SOURCE = {
  name: 'Supertonic 2 by Supertone Inc.',
  host: 'huggingface.co',
  officialRepo: OFFICIAL_REPO,
  compactRepo: COMPACT_REPO,
  licenseName: 'BigScience OpenRAIL-M',
  licenseUrl: `${OFFICIAL_REPO}/blob/${OFFICIAL_REVISION}/LICENSE`,
} as const;

export type VoiceGender = 'female' | 'male';

export interface LocalVoiceInfo {
  /** The model's own voice name, also the style file name. */
  id: string;
  gender: VoiceGender;
}

export const LOCAL_VOICES: readonly LocalVoiceInfo[] = [
  { id: 'F1', gender: 'female' },
  { id: 'F2', gender: 'female' },
  { id: 'F3', gender: 'female' },
  { id: 'F4', gender: 'female' },
  { id: 'F5', gender: 'female' },
  { id: 'M1', gender: 'male' },
  { id: 'M2', gender: 'male' },
  { id: 'M3', gender: 'male' },
  { id: 'M4', gender: 'male' },
  { id: 'M5', gender: 'male' },
];

export const DEFAULT_LOCAL_VOICE_ID = 'F1';

/** Languages Supertonic 2 reads (its model card). */
export const LOCAL_LANGUAGES = ['en', 'ko', 'es', 'pt', 'fr'] as const;
export type LocalLanguage = (typeof LOCAL_LANGUAGES)[number];

/** The model's language for a BCP-47 tag, or null when it can't read that language. */
export function localLanguageFor(lang: string): LocalLanguage | null {
  const base = lang.toLowerCase().split(/[-_]/)[0] ?? '';
  return (LOCAL_LANGUAGES as readonly string[]).includes(base) ? (base as LocalLanguage) : null;
}

const SHARED_FILES: ModelFile[] = [
  {
    name: 'tts.json',
    url: `${OFFICIAL}/onnx/tts.json`,
    bytes: 8_699,
    sha256: 'ee531d9af9b80438a2ed703e22155ee6c83b12595ab22fd3bb6de94c7502fe96',
  },
  {
    name: 'unicode_indexer.json',
    url: `${OFFICIAL}/onnx/unicode_indexer.json`,
    bytes: 262_196,
    sha256: 'b7662a73a0703f43b97c0f2e089f8e8325e26f5d841aca393b5a54c509c92df1',
  },
  ...(
    [
      ['F1', 420_050, '6106950ebeb8a5da29ea22075f605db659cd07dbc288a68292543d9129aa250f'],
      ['F2', 420_293, '8b97feb16d79ac0447136796708feac5f83dbabe92a5be1168212653c38729ae'],
      ['F3', 419_887, '7eda5bccb4e6eb7f228fa182462d5fcf982d77628234603599027f0734d70c29'],
      ['F4', 419_642, 'e056fc2bee393edc8bff761eb28f33fb461e8dad828c3b05348a010ac1b7bb79'],
      ['F5', 419_709, 'ce7645ad7e3c13cca04e0d62bf890ef9ac401988005ba8f5e9c9b59257bc6931'],
      ['M1', 420_510, 'a04c823cbda6dd1c7de131ec68fea83bbb70d7f29d61623304eb871e3b83b5a1'],
      ['M2', 420_285, '7ddd07bf873a3fd67d09ef4e8293b486beb658158b47e371166198e4c6926072'],
      ['M3', 420_005, 'e8e77a56459e4dc8cdfeb88e6f778dc9a0adf22e1184414f4b0e82a5d1edbe72'],
      ['M4', 419_957, '95322725e4d25d9ed4e7dcccbf0f3726b0e9a2471d876b7942373218dbd30174'],
      ['M5', 419_619, 'be52f82327da63ff18481ce2dd8060c7df432e0168d748745ef3e21b92d706a5'],
    ] as const
  ).map(([id, bytes, sha256]) => ({
    name: `voice_styles/${id}.json`,
    url: `${OFFICIAL}/voice_styles/${id}.json`,
    bytes,
    sha256,
  })),
];

export const MODEL_VARIANTS: Record<ModelVariantId, ModelVariant> = {
  compact: {
    id: 'compact',
    name: 'Compact',
    description: 'Weights stored as 8-bit numbers. Same speed, nearly the same sound.',
    files: [
      {
        name: 'duration_predictor.onnx',
        url: `${COMPACT}/onnx/duration_predictor.onnx`,
        bytes: 580_299,
        sha256: '3f9e78314228ba29acb08addb4c55bd8c930ad423a2dc18432371c6d1597ed77',
      },
      {
        name: 'text_encoder.onnx',
        url: `${COMPACT}/onnx/text_encoder.onnx`,
        bytes: 7_413_242,
        sha256: '4ffb274f51b4ab0f6b6cef19ab964c77bbb8358579d41fc4872c99eaebed7444',
      },
      {
        name: 'vector_estimator.onnx',
        url: `${COMPACT}/onnx/vector_estimator.onnx`,
        bytes: 34_338_593,
        sha256: '1e4ff0b8941bd6166371c095031074d310d264ca8f8ff61d33577b8d830c0c8c',
      },
      {
        name: 'vocoder.onnx',
        url: `${COMPACT}/onnx/vocoder.onnx`,
        bytes: 25_801_013,
        sha256: '29d7372fea8c0efe5df25061e94151bd7fdb289354b83cd6016d02064e8ee444',
      },
      ...SHARED_FILES,
    ],
  },
  full: {
    id: 'full',
    name: 'Full',
    description: "Supertone's original weights, unchanged.",
    files: [
      {
        name: 'duration_predictor.onnx',
        url: `${OFFICIAL}/onnx/duration_predictor.onnx`,
        bytes: 1_521_526,
        sha256: '6d556b3691165c364be91dc0bd894656b5949f5acd2750d8ec2f954010845011',
      },
      {
        name: 'text_encoder.onnx',
        url: `${OFFICIAL}/onnx/text_encoder.onnx`,
        bytes: 27_431_318,
        sha256: 'dd5f535ed629f7df86071043e15f541ce1b2ab7f1bdbce4c7892b307bca79fa3',
      },
      {
        name: 'vector_estimator.onnx',
        url: `${OFFICIAL}/onnx/vector_estimator.onnx`,
        bytes: 132_471_364,
        sha256: '105e9d66fd8756876b210a6b4aa03fc393b1eaca3a8dadcc8d9a3bc785c86a35',
      },
      {
        name: 'vocoder.onnx',
        url: `${OFFICIAL}/onnx/vocoder.onnx`,
        bytes: 101_405_066,
        sha256: '19bd51f47a186069c752403518a40f7ea4c647455056d2511f7249691ecddf7c',
      },
      ...SHARED_FILES,
    ],
  },
};

export const DEFAULT_MODEL_VARIANT: ModelVariantId = 'compact';

export function isModelVariantId(value: unknown): value is ModelVariantId {
  return value === 'compact' || value === 'full';
}

export function variantBytes(variant: ModelVariant): number {
  return variant.files.reduce((sum, file) => sum + file.bytes, 0);
}

/** "73 MB", or "512 kB" under a megabyte: decimal units, as download sizes are usually shown. */
export function formatSize(bytes: number): string {
  if (bytes < 999_500) return `${Math.round(bytes / 1_000)} kB`;
  return `${Math.round(bytes / 1_000_000)} MB`;
}
