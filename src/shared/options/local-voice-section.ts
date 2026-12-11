/**
 * The options page's "Built-in voice (offline)" section: consent, download
 * with progress and cancel, delete, voice picker and Test voice.
 *
 * Nothing downloads until the user ticks the licence box and clicks
 * Download. The page names the files' host before that.
 */
import {
  DEFAULT_MODEL_VARIANT,
  LOCAL_VOICES,
  MODEL_SOURCE,
  MODEL_VARIANTS,
  formatSize,
  isModelVariantId,
  variantBytes,
  type ModelVariantId,
} from '../providers/local/catalog';
import type { LocalVoiceClient } from '../providers/local/client';
import { LocalVoiceError } from '../providers/local/errors';
import { DownloadError, type DownloadProgress, type InstallRecord } from '../providers/local/model-store';
import { voiceName } from '../providers/local/provider';
import { encodeWav } from '../providers/local/wav';

export interface LocalVoiceDeps {
  getInstallRecord(): Promise<InstallRecord | null>;
  download(
    variant: ModelVariantId,
    options: { signal: AbortSignal; onProgress(progress: DownloadProgress): void },
  ): Promise<InstallRecord>;
  deleteModel(): Promise<void>;
  createClient(): Pick<LocalVoiceClient, 'synthesize' | 'dispose'>;
  /** Calls `onChange` when any page installs or deletes the voice. */
  watchInstall(onChange: () => void): void;
}

export interface SampleAudio {
  createAudio(): { src: string; play(): Promise<void>; pause(): void };
  createObjectURL(blob: Blob): string;
  revokeObjectURL(url: string): void;
}

type Tone = 'info' | 'ok' | 'error';

export interface LocalVoiceSection {
  ready: Promise<void>;
  installed(): boolean;
  /** Re-reads the install record, for changes made in another tab. Resolves to `installed()`. */
  refresh(): Promise<boolean>;
  voiceId(): string;
  setVoiceId(id: string): void;
  stopSample(): void;
}

function el<T extends HTMLElement>(doc: Document, id: string): T {
  const found = doc.getElementById(id);
  if (!found) throw new Error(`options page is missing #${id}`);
  return found as T;
}

function variantLabel(id: ModelVariantId): string {
  const variant = MODEL_VARIANTS[id];
  const size = formatSize(variantBytes(variant));
  return id === DEFAULT_MODEL_VARIANT ? `${variant.name}, ${size} (recommended)` : `${variant.name}, ${size}`;
}

function sourceText(id: ModelVariantId): string {
  const repos =
    id === 'compact'
      ? `${MODEL_SOURCE.compactRepo} (the model) and ${MODEL_SOURCE.officialRepo} (voices and settings)`
      : MODEL_SOURCE.officialRepo;
  return `${MODEL_VARIANTS[id].description} Files come from ${repos}. Hugging Face sees your IP address, as with any download. Nothing else is sent.`;
}

export function mountLocalVoiceSection(
  doc: Document,
  deps: LocalVoiceDeps,
  audio: SampleAudio,
  hooks: {
    sampleText: string;
    stopOtherSamples(): void;
    /** Runs after a delete; returns a note for the status line, if any. */
    onDeleted(): Promise<string | null>;
  },
): LocalVoiceSection {
  const state = el<HTMLElement>(doc, 'local-state');
  const variantSelect = el<HTMLSelectElement>(doc, 'local-variant');
  const source = el<HTMLElement>(doc, 'local-source');
  const accept = el<HTMLInputElement>(doc, 'local-accept');
  const licence = el<HTMLAnchorElement>(doc, 'local-licence');
  const downloadButton = el<HTMLButtonElement>(doc, 'local-download');
  const cancelButton = el<HTMLButtonElement>(doc, 'local-cancel');
  const progress = el<HTMLProgressElement>(doc, 'local-progress');
  const voiceSelect = el<HTMLSelectElement>(doc, 'local-voice');
  const testButton = el<HTMLButtonElement>(doc, 'test-local');
  const deleteButton = el<HTMLButtonElement>(doc, 'local-delete');
  const status = el<HTMLElement>(doc, 'local-status');
  const recommended = el<HTMLElement>(doc, 'local-recommended');

  let record: InstallRecord | null = null;
  let downloading: AbortController | null = null;
  let client: Pick<LocalVoiceClient, 'synthesize' | 'dispose'> | null = null;
  let sample: { player: ReturnType<SampleAudio['createAudio']>; url: string } | null = null;
  let sampleRequest: AbortController | null = null;

  const say = (text: string, tone: Tone = 'info') => {
    status.textContent = text;
    status.dataset.tone = tone;
  };

  licence.href = MODEL_SOURCE.licenseUrl;
  variantSelect.replaceChildren(
    ...(Object.keys(MODEL_VARIANTS) as ModelVariantId[]).map((id) => {
      const option = doc.createElement('option');
      option.value = id;
      option.textContent = variantLabel(id);
      return option;
    }),
  );
  variantSelect.value = DEFAULT_MODEL_VARIANT;
  const chosenVariant = (): ModelVariantId =>
    isModelVariantId(variantSelect.value) ? variantSelect.value : DEFAULT_MODEL_VARIANT;

  const render = () => {
    const busy = downloading !== null;
    const id = chosenVariant();
    source.textContent = sourceText(id);
    state.textContent = record
      ? `Downloaded: ${MODEL_VARIANTS[record.variant].name}, ${formatSize(record.bytes)}, stored in this browser.`
      : 'Not downloaded.';
    downloadButton.textContent = record?.variant === id ? 'Download again' : `Download ${formatSize(variantBytes(MODEL_VARIANTS[id]))}`;
    downloadButton.disabled = busy || !accept.checked;
    cancelButton.hidden = !busy;
    progress.hidden = !busy;
    variantSelect.disabled = busy;
    accept.disabled = busy;
    deleteButton.disabled = busy || !record;
    testButton.disabled = busy || !record;
    recommended.hidden = !record;
  };

  voiceSelect.replaceChildren(
    ...LOCAL_VOICES.map((voice) => {
      const option = doc.createElement('option');
      option.value = voice.id;
      option.textContent = voiceName(voice);
      return option;
    }),
  );

  const stopSample = () => {
    sampleRequest?.abort();
    sampleRequest = null;
    if (!sample) return;
    sample.player.pause();
    audio.revokeObjectURL(sample.url);
    sample = null;
  };

  /** Stops the sample and lets the worker go, so the next test loads what is installed now. */
  const dropClient = () => {
    stopSample();
    client?.dispose();
    client = null;
  };

  const setRecord = (next: InstallRecord | null) => {
    if (next?.variant !== record?.variant || next?.installedAt !== record?.installedAt) dropClient();
    record = next;
  };

  const refresh = async () => {
    setRecord(await deps.getInstallRecord());
    render();
    return record !== null;
  };
  const ready = refresh().then(() => undefined);
  // Another options tab may download or delete the voice.
  deps.watchInstall(() => {
    if (!downloading) void refresh();
  });

  accept.addEventListener('change', render);
  variantSelect.addEventListener('change', render);

  downloadButton.addEventListener('click', async () => {
    if (!accept.checked || downloading) return;
    const id = chosenVariant();
    const controller = new AbortController();
    downloading = controller;
    progress.max = variantBytes(MODEL_VARIANTS[id]);
    progress.value = 0;
    render();
    say(`Downloading from ${MODEL_SOURCE.host}…`);
    try {
      const installed = await deps.download(id, {
        signal: controller.signal,
        onProgress: ({ loaded, total }) => {
          progress.max = total;
          progress.value = loaded;
          say(`Downloading from ${MODEL_SOURCE.host}: ${formatSize(loaded)} of ${formatSize(total)}.`);
        },
      });
      setRecord(installed);
      say('Downloaded and checked. Choose "Built-in voice" above and Save to read with it.', 'ok');
    } catch (error) {
      if (controller.signal.aborted) say('Download cancelled. Nothing was kept.');
      else if (error instanceof DownloadError) say(`${error.message} Nothing was kept.`, 'error');
      else say(`The download failed: ${error instanceof Error ? error.message : String(error)}`, 'error');
    } finally {
      downloading = null;
      render();
    }
  });

  cancelButton.addEventListener('click', () => downloading?.abort());

  deleteButton.addEventListener('click', async () => {
    dropClient();
    try {
      await deps.deleteModel();
      record = null;
      const note = await hooks.onDeleted();
      say(note ?? 'Deleted the downloaded voice.', 'ok');
    } catch (error) {
      say(`Could not delete: ${error instanceof Error ? error.message : String(error)}`, 'error');
    }
    render();
  });

  testButton.addEventListener('click', async () => {
    hooks.stopOtherSamples();
    stopSample();
    const request = new AbortController();
    sampleRequest = request;
    say('Making a short sample on this computer…');
    try {
      client ??= deps.createClient();
      const out = await client.synthesize(hooks.sampleText, { lang: 'en', voiceId: voiceSelect.value, signal: request.signal });
      if (request.signal.aborted) return;
      sampleRequest = null;
      const player = audio.createAudio();
      const url = audio.createObjectURL(encodeWav(out.samples, out.sampleRate));
      sample = { player, url };
      player.src = url;
      await player.play();
      say('Playing the sample.', 'ok');
    } catch (error) {
      if (request.signal.aborted) return;
      if (error instanceof LocalVoiceError) say(error.message, 'error');
      else say(`The sample could not play: ${String(error)}`, 'error');
    }
  });

  return {
    ready,
    installed: () => record !== null,
    refresh,
    voiceId: () => voiceSelect.value,
    setVoiceId: (id) => {
      voiceSelect.value = id;
    },
    stopSample,
  };
}
