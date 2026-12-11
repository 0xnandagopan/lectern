/**
 * M0 spike probes (roadmap.md M0, questions 1, 3 and 5). They run in the
 * player frame, and the speech probe also in the content script, only in the
 * e2e build. Each returns plain data that the tests record.
 */

const SAMPLE_RATE = 8_000;

/** A mono 16-bit PCM WAV with a sine tone. No network needed. */
export function makeToneWav(seconds: number, frequency = 440, sampleRate = SAMPLE_RATE): Uint8Array {
  const samples = Math.round(seconds * sampleRate);
  const buffer = new ArrayBuffer(44 + samples * 2);
  const view = new DataView(buffer);
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + samples * 2, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  ascii(36, 'data');
  view.setUint32(40, samples * 2, true);
  for (let i = 0; i < samples; i++) {
    const value = Math.sin((2 * Math.PI * frequency * i) / sampleRate) * 0.3;
    view.setInt16(44 + i * 2, Math.round(value * 0x7fff), true);
  }
  return new Uint8Array(buffer);
}

function activation(): { hasBeenActive: boolean | null; isActive: boolean | null } {
  const ua = (navigator as Navigator & { userActivation?: UserActivation }).userActivation;
  return { hasBeenActive: ua?.hasBeenActive ?? null, isActive: ua?.isActive ?? null };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function errorText(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

export interface AudioProbe {
  activation: ReturnType<typeof activation>;
  play: 'resolved' | `rejected: ${string}` | 'timeout';
  duration: number;
  maxCurrentTime: number;
  ended: boolean;
  /** `MediaError` code and message, if the element reported one. */
  mediaError: string | null;
  events: string[];
  elapsedMs: number;
}

/** Q1: does an HTMLAudioElement play here, and does it reach `ended`? */
export async function probeAudio(doc: Document, toneSeconds = 0.6): Promise<AudioProbe> {
  const started = performance.now();
  const url = URL.createObjectURL(new Blob([makeToneWav(toneSeconds) as BlobPart], { type: 'audio/wav' }));
  const audio = doc.createElement('audio');
  const events: string[] = [];
  for (const type of ['loadedmetadata', 'canplay', 'play', 'playing', 'pause', 'ended', 'error']) {
    audio.addEventListener(type, () =>
      events.push(`${type}@${Math.round(performance.now() - started)}ms`),
    );
  }
  const ended = new Promise<boolean>((resolve) =>
    audio.addEventListener('ended', () => resolve(true), { once: true }),
  );
  audio.src = url;
  const before = activation();

  let play: AudioProbe['play'];
  try {
    play = await Promise.race([
      audio.play().then(() => 'resolved' as const),
      sleep(4_000).then(() => 'timeout' as const),
    ]);
  } catch (error) {
    play = `rejected: ${errorText(error)}`;
  }

  let maxCurrentTime = audio.currentTime;
  let didEnd = false;
  if (play === 'resolved') {
    const deadline = performance.now() + toneSeconds * 1000 + 3_000;
    while (!didEnd && performance.now() < deadline) {
      didEnd = await Promise.race([ended, sleep(100).then(() => false)]);
      maxCurrentTime = Math.max(maxCurrentTime, audio.currentTime);
    }
  }
  audio.pause();
  URL.revokeObjectURL(url);
  return {
    activation: before,
    play,
    duration: Number.isFinite(audio.duration) ? audio.duration : -1,
    maxCurrentTime,
    ended: didEnd,
    mediaError: audio.error ? `${audio.error.code}: ${audio.error.message}` : null,
    events,
    elapsedMs: Math.round(performance.now() - started),
  };
}

export interface SpeechProbe {
  supported: boolean;
  activation: ReturnType<typeof activation>;
  voicesAtStart: number;
  voicesAfterWait: number;
  voicesChangedFired: boolean;
  sampleVoices: string[];
  events: string[];
  speakingAfterWait: boolean | null;
  pendingAfterWait: boolean | null;
}

const SPEECH_SAMPLE = 'One two three. Four five six.';

/** Q5: voices, and which utterance events fire for a short sample. */
export async function probeSpeech(
  win: Window & { SpeechSynthesisUtterance?: typeof SpeechSynthesisUtterance },
  waitMs = 5_000,
): Promise<SpeechProbe> {
  const synth = win.speechSynthesis;
  const result: SpeechProbe = {
    supported: synth != null && typeof win.SpeechSynthesisUtterance === 'function',
    activation: activation(),
    voicesAtStart: 0,
    voicesAfterWait: 0,
    voicesChangedFired: false,
    sampleVoices: [],
    events: [],
    speakingAfterWait: null,
    pendingAfterWait: null,
  };
  if (!result.supported) return result;

  result.voicesAtStart = synth.getVoices().length;
  result.voicesChangedFired = await Promise.race([
    new Promise<boolean>((resolve) =>
      synth.addEventListener('voiceschanged', () => resolve(true), { once: true }),
    ),
    sleep(1_500).then(() => false),
  ]);
  const voices = synth.getVoices();
  result.voicesAfterWait = voices.length;
  result.sampleVoices = voices
    .slice(0, 5)
    .map((v) => `${v.name} (${v.lang})${v.default ? ' default' : ''}${v.localService ? '' : ' remote'}`);

  const started = performance.now();
  const at = () => `${Math.round(performance.now() - started)}ms`;
  const utterance = new win.SpeechSynthesisUtterance!(SPEECH_SAMPLE);
  utterance.lang = 'en-US';
  const done = new Promise<void>((resolve) => {
    utterance.addEventListener('start', () => void result.events.push(`start@${at()}`));
    utterance.addEventListener('boundary', (e: SpeechSynthesisEvent) =>
      result.events.push(`boundary(${e.name},${e.charIndex},${e.charLength})@${at()}`),
    );
    utterance.addEventListener('end', () => {
      result.events.push(`end@${at()}`);
      resolve();
    });
    utterance.addEventListener('error', (e: SpeechSynthesisErrorEvent) => {
      result.events.push(`error(${e.error})@${at()}`);
      resolve();
    });
  });
  synth.speak(utterance);
  await Promise.race([done, sleep(waitMs)]);
  result.speakingAfterWait = synth.speaking;
  result.pendingAfterWait = synth.pending;
  synth.cancel();
  return result;
}

export interface FetchProbe {
  url: string;
  status?: number;
  responseType?: string;
  corsHeader?: string | null;
  bodyStart?: string;
  error?: string;
  elapsedMs: number;
}

/** Q3: can this context reach a cross-origin HTTPS API? Sends no key. */
export async function probeFetch(url: string): Promise<FetchProbe> {
  const started = performance.now();
  try {
    const response = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(10_000) });
    const body = await response.text();
    return {
      url,
      status: response.status,
      responseType: response.type,
      corsHeader: response.headers.get('access-control-allow-origin'),
      bodyStart: body.slice(0, 80),
      elapsedMs: Math.round(performance.now() - started),
    };
  } catch (error) {
    return { url, error: errorText(error), elapsedMs: Math.round(performance.now() - started) };
  }
}

const IDB_NAME = 'lectern-spike';
const IDB_STORE = 'kv';
const IDB_KEY = 'partition-probe';

function openSpikeDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(IDB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(IDB_STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function settle<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export interface IdbProbe {
  value: string | null;
  hasStorageAccess: boolean | null;
  error?: string;
}

async function storageAccess(): Promise<boolean | null> {
  try {
    return typeof document.hasStorageAccess === 'function' ? await document.hasStorageAccess() : null;
  } catch {
    return null;
  }
}

/** Q3: writes `value`, then reads it back in the same context. */
export async function idbWrite(value: string): Promise<IdbProbe> {
  try {
    const db = await openSpikeDb();
    await settle(db.transaction(IDB_STORE, 'readwrite').objectStore(IDB_STORE).put(value, IDB_KEY));
    const read = await settle(db.transaction(IDB_STORE).objectStore(IDB_STORE).get(IDB_KEY));
    db.close();
    return { value: (read as string | undefined) ?? null, hasStorageAccess: await storageAccess() };
  } catch (error) {
    return { value: null, hasStorageAccess: await storageAccess(), error: errorText(error) };
  }
}

export interface RateResult {
  rate: number;
  preservesPitch: boolean;
  /** What the element reports back after the assignment. */
  playbackRate: number;
  /** Median loudest frequency over the frames with signal, in Hz. */
  dominantHz: number | null;
  /** Mean RMS level of the frames after the first 150 ms. */
  rms: number;
  /** Frames after the first 150 ms with no signal: muting or dropouts. */
  silentFrames: number;
  frames: number;
  /** Media seconds played per wall-clock second. */
  speed: number | null;
  error?: string;
}

export interface RatesProbe {
  toneHz: number;
  sampleRate: number | null;
  results: RateResult[];
  error?: string;
}

/**
 * Speed check for the ElevenLabs path: plays a steady tone through an
 * `HTMLAudioElement` at each rate and measures what the element actually
 * outputs, through Web Audio. With pitch preserved the tone stays at
 * `toneHz`. A muted rate shows up as silent frames. Chrome needs a user
 * gesture in the frame first, for the AudioContext.
 */
export async function probeRates(
  doc: Document,
  rates: readonly number[],
  preservesPitch: boolean,
  listenMs = 900,
): Promise<RatesProbe> {
  const toneHz = 440;
  let ctx: AudioContext;
  try {
    ctx = new AudioContext();
    await Promise.race([ctx.resume(), sleep(2_000)]);
  } catch (error) {
    return { toneHz, sampleRate: null, results: [], error: errorText(error) };
  }
  const results: RateResult[] = [];
  for (const rate of rates) {
    // Long enough to keep playing through the whole listen at 2x.
    const seconds = (listenMs / 1000) * rate + 1;
    const url = URL.createObjectURL(new Blob([makeToneWav(seconds, toneHz, 16_000) as BlobPart], { type: 'audio/wav' }));
    const audio = doc.createElement('audio');
    audio.src = url;
    audio.preservesPitch = preservesPitch;
    audio.defaultPlaybackRate = rate;
    audio.playbackRate = rate;
    const result: RateResult = {
      rate,
      preservesPitch,
      playbackRate: audio.playbackRate,
      dominantHz: null,
      rms: 0,
      silentFrames: 0,
      frames: 0,
      speed: null,
    };
    try {
      const source = ctx.createMediaElementSource(audio);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 8192;
      source.connect(analyser).connect(ctx.destination);
      await Promise.race([audio.play(), sleep(3_000).then(() => Promise.reject(new Error('play timeout')))]);
      const startWall = performance.now();
      const startMedia = audio.currentTime;
      const wave = new Float32Array(analyser.fftSize);
      const spectrum = new Float32Array(analyser.frequencyBinCount);
      const peaks: number[] = [];
      let total = 0;
      while (performance.now() - startWall < listenMs) {
        await sleep(50);
        if (performance.now() - startWall < 150) continue;
        analyser.getFloatTimeDomainData(wave);
        const rms = Math.sqrt(wave.reduce((sum, v) => sum + v * v, 0) / wave.length);
        result.frames++;
        total += rms;
        if (rms < 0.01) {
          result.silentFrames++;
          continue;
        }
        analyser.getFloatFrequencyData(spectrum);
        let peak = 0;
        for (let i = 1; i < spectrum.length; i++) if (spectrum[i]! > spectrum[peak]!) peak = i;
        peaks.push((peak * ctx.sampleRate) / analyser.fftSize);
      }
      result.speed = (audio.currentTime - startMedia) / ((performance.now() - startWall) / 1000);
      result.rms = result.frames ? total / result.frames : 0;
      peaks.sort((a, b) => a - b);
      result.dominantHz = peaks.length ? peaks[Math.floor(peaks.length / 2)]! : null;
      result.playbackRate = audio.playbackRate;
      source.disconnect();
    } catch (error) {
      result.error = errorText(error);
    }
    audio.pause();
    URL.revokeObjectURL(url);
    results.push(result);
  }
  const sampleRate = ctx.sampleRate;
  await ctx.close().catch(() => {});
  return { toneHz, sampleRate, results };
}

/** Q3: reads what `idbWrite` stored, if this context shares its storage. */
export async function idbRead(): Promise<IdbProbe> {
  try {
    const db = await openSpikeDb();
    const read = await settle(db.transaction(IDB_STORE).objectStore(IDB_STORE).get(IDB_KEY));
    db.close();
    return { value: (read as string | undefined) ?? null, hasStorageAccess: await storageAccess() };
  } catch (error) {
    return { value: null, hasStorageAccess: await storageAccess(), error: errorText(error) };
  }
}
