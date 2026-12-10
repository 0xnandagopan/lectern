import { browser } from 'wxt/browser';
import { SentenceEngine, type LoadOptions } from '@/shared/player/engine';
import { acceptConnection } from '@/shared/player/frame-client';
import { verifyFrame } from '@/shared/player/frame-trust';
import { GroupSpeaker, providerSynthesizer } from '@/shared/player/group-speaker';
import { idbRead, idbWrite, probeAudio, probeFetch, probeSpeech } from '@/shared/player/probes';
import {
  PROTOCOL_VERSION,
  parsePageToFrame,
  type FrameToPage,
  type PageToFrame,
  type PlayerState,
  type ProbeName,
} from '@/shared/player/protocol';
import { PieceSpeaker, splitSentences } from '@/shared/player/sentence-pieces';
import { TimerSpeaker, WebSpeechSpeaker, type SentenceSpeaker, type SpeakerErrorCode } from '@/shared/player/speakers';
import { MAX_GROUP_CHARS } from '@/shared/player/synthesis-groups';
import { NO_KEY_NOTICE, SwitchableSpeaker, chooseVoice, voiceLabel, type VoiceChoice } from '@/shared/player/voice-choice';
import { createExtensionElevenLabsProvider } from '@/shared/providers/elevenlabs/extension-provider';
import { openOptions } from '@/shared/settings/open-options';
import { DEFAULT_SETTINGS, redactSecret, type Settings } from '@/shared/settings/settings';
import { getApiKey, hasApiKey, loadSettings, watchSettings } from '@/shared/settings/store';

/** Q3 target. Answers 4xx without a key, which still proves reachability. */
const PROVIDER_PROBE_URL = 'https://api.elevenlabs.io/v1/models';
const DEFAULT_TIMER_MS_PER_CHAR = 60;

const playButton = document.querySelector<HTMLButtonElement>('#play')!;
const stopButton = document.querySelector<HTMLButtonElement>('#stop')!;
const fallbackButton = document.querySelector<HTMLButtonElement>('#fallback')!;
const settingsButton = document.querySelector<HTMLButtonElement>('#settings')!;
const status = document.querySelector<HTMLElement>('#status')!;
const providerLabel = document.querySelector<HTMLElement>('#provider')!;

const STATUS_TEXT: Record<PlayerState, string> = {
  idle: 'Ready',
  playing: 'Reading',
  paused: 'Paused',
  ended: 'Finished',
  error: 'Error',
};

// Settings, read here in the extension origin. The key itself is read only
// when a request needs it, and only to send it to ElevenLabs.
let settings: Settings = DEFAULT_SETTINGS;
let hasKey = false;
let settingsChanged = false;
/** The last key the provider read, so error text can be scrubbed of it. */
let lastKey: string | null = null;

async function refreshSettings(): Promise<void> {
  settingsChanged = false;
  [settings, hasKey] = await Promise.all([loadSettings(), hasApiKey('elevenlabs')]);
}
const settingsReady = refreshSettings().catch((error: unknown) => {
  console.warn('Lectern: could not read settings, using defaults', error);
});
/** Set once connected: reacts to settings saved while reading. */
let onSettingsChanged: (() => void) | null = null;
watchSettings(() => {
  settingsChanged = true;
  onSettingsChanged?.();
});

// Read before acceptConnection drops it from the URL.
const frameNonce = location.hash.slice(1);
/** True once the background confirms Lectern's content script created this frame. */
let trustedFrame = false;

const elevenLabs = createExtensionElevenLabsProvider(async () => (lastKey = await getApiKey('elevenlabs')));

function setStatus(text: string): void {
  status.textContent = text;
  status.title = text;
}

function showAlert(text: string | null, offerFallback = false): void {
  // The alert takes the brand line's room so the whole message fits.
  document.querySelector('#player')!.toggleAttribute('data-alert', offerFallback);
  fallbackButton.hidden = !offerFallback;
  stopButton.hidden = offerFallback;
  if (text !== null) setStatus(text);
}

/** The voice for the next speaker. The browser voice when the user chose it in an alert. */
let useBrowserVoice = false;

function innerSpeaker(options: LoadOptions): { speaker: SentenceSpeaker | null; choice: VoiceChoice | null } {
  if (options.driver === 'timer') {
    return {
      speaker: new TimerSpeaker({ msPerChar: options.msPerChar ?? DEFAULT_TIMER_MS_PER_CHAR, lang: options.lang }),
      choice: null,
    };
  }
  const choice: VoiceChoice = useBrowserVoice
    ? { kind: 'webspeech', voiceURI: settings.webspeech.voiceURI }
    : chooseVoice(settings, hasKey, trustedFrame);
  if (choice.kind === 'elevenlabs') {
    const maxChars = Math.min(MAX_GROUP_CHARS, elevenLabs.capabilities.maxCharsPerRequest);
    // A sentence longer than one request is read in pieces.
    const pieces = splitSentences(options.sentences, maxChars);
    const groups = new GroupSpeaker({
      sentences: pieces.map((piece) => piece.text),
      synthesize: providerSynthesizer(elevenLabs, choice),
      createAudio: () => {
        const audio = new Audio();
        audio.preservesPitch = true;
        return audio;
      },
      maxChars,
    });
    return { speaker: new PieceSpeaker(pieces, groups), choice };
  }
  if (!('speechSynthesis' in window)) return { speaker: null, choice };
  return {
    speaker: new WebSpeechSpeaker(speechSynthesis, SpeechSynthesisUtterance, {
      lang: options.lang,
      voiceURI: choice.voiceURI,
    }),
    choice,
  };
}

/** Shows which voice reads, and why when it isn't the one the settings ask for. */
function showChoice(choice: VoiceChoice | null): string | null {
  const notice = choice?.kind === 'webspeech' ? (choice.notice ?? null) : null;
  providerLabel.textContent = choice ? `${voiceLabel(choice)}${notice === NO_KEY_NOTICE ? ' (no key)' : ''}` : '';
  providerLabel.title = notice ?? '';
  providerLabel.dataset.provider = choice?.kind ?? 'timer';
  return notice;
}

async function runProbe(name: ProbeName, arg: string | undefined): Promise<unknown> {
  switch (name) {
    case 'audio':
      return probeAudio(document);
    case 'speech':
      return probeSpeech(window);
    case 'fetch': {
      // Firefox leaves `permissions` out of extension frames inside web pages.
      const granted = browser.permissions
        ? await browser.permissions.contains({ origins: ['https://api.elevenlabs.io/*'] })
        : 'permissions API unavailable';
      return {
        ...(await probeFetch(PROVIDER_PROBE_URL)),
        hostPermissionGranted: granted,
        extensionApis: Object.keys(browser).sort(),
      };
    }
    case 'idb-write':
      return idbWrite(arg ?? '');
    case 'idb-read':
      return idbRead();
    case 'layout': {
      const rect = (el: Element) => {
        const r = el.getBoundingClientRect();
        return [r.x, r.y, r.width, r.height].map((n) => Math.round(n));
      };
      return {
        play: rect(playButton),
        stop: rect(stopButton),
        settings: rect(settingsButton),
        fallback: fallbackButton.hidden ? null : rect(fallbackButton),
        label: rect(status),
        status: status.textContent,
        provider: providerLabel.dataset.provider ?? null,
        providerLabel: providerLabel.textContent,
      };
    }
  }
}

acceptConnection(window, (port) => {
  const send = (message: FrameToPage) => port.postMessage(message);
  const trustReady = verifyFrame(frameNonce).then((ok) => {
    trustedFrame = ok;
  });
  let speaker: SwitchableSpeaker | null = null;
  let lastLoad: LoadOptions | null = null;
  let notice: string | null = null;

  const onRecoverableError = (code: SpeakerErrorCode, message: string) => {
    const text = redactSecret(message, lastKey);
    send({ type: 'error', code, message: text });
    engine.pause();
    // A blocked autoplay only needs the Play click; the voice is fine.
    showAlert(text, code !== 'audio-blocked' && providerLabel.dataset.provider === 'elevenlabs');
  };

  const createSpeaker = (options: LoadOptions): SentenceSpeaker | null => {
    lastLoad = options;
    useBrowserVoice = false;
    speaker?.dispose();
    const { speaker: inner, choice } = innerSpeaker(options);
    notice = showChoice(choice);
    speaker = inner ? new SwitchableSpeaker(inner, onRecoverableError) : null;
    return speaker;
  };

  const engine = new SentenceEngine((message) => {
    send(message);
    if (message.type === 'state') {
      // The error event just before this state change set a more useful text.
      if (message.state !== 'error') setStatus(STATUS_TEXT[message.state]);
      playButton.textContent = message.state === 'playing' ? 'Pause' : 'Play';
      if (message.state === 'playing') showAlert(null);
    }
    if (message.type === 'sentence-start') setStatus(`Sentence ${message.index + 1}`);
    if (message.type === 'error') {
      // Chrome refuses speech until the frame itself has had a click. A seek
      // from the page can't give it one, so the first Play has to.
      setStatus(
        message.code === 'speech-error' && message.message === 'not-allowed'
          ? 'Press Play to start'
          : `Error: ${message.code}`,
      );
    }
  }, createSpeaker);

  /** Swaps in a speaker for the current settings, keeping the position. */
  const rebuildSpeaker = () => {
    if (!speaker || !lastLoad) return;
    const { speaker: inner, choice } = innerSpeaker(lastLoad);
    if (!inner) return;
    speaker.replace(inner);
    notice = showChoice(choice);
  };

  /** Settings saved since the last load, play or seek apply from here. */
  const applySettingsChanges = async () => {
    await Promise.all([settingsReady, trustReady]);
    if (!settingsChanged) return;
    await refreshSettings();
    // New settings replace a fallback the user picked after an error.
    useBrowserVoice = false;
    rebuildSpeaker();
  };

  /**
   * Bumped by Stop, which runs at once rather than in the queue. A Play or
   * seek queued before the Stop click (`at`) sees the change and does nothing.
   */
  let stops = 0;
  const stop = () => {
    stops++;
    engine.stop();
  };

  const play = async (at: number) => {
    if (stops !== at) return;
    if (engine.state !== 'playing') await applySettingsChanges();
    if (stops === at) engine.play();
  };

  const toggle = async (at: number) => {
    if (engine.state === 'playing') engine.pause();
    else await play(at);
  };

  const handle = async (message: PageToFrame, at: number) => {
    switch (message.type) {
      case 'load':
        await Promise.all([settingsReady, trustReady]);
        if (settingsChanged) await refreshSettings();
        engine.load(message);
        playButton.disabled = stopButton.disabled = !engine.loaded;
        showAlert(null);
        setStatus(engine.loaded ? (notice ?? STATUS_TEXT[engine.state]) : 'No article text found');
        break;
      case 'play':
        await play(at);
        break;
      case 'seek':
        // The engine cancels the speaker before it moves. For ElevenLabs
        // that aborts in-flight and prefetched requests, and the next speak
        // starts a new group at the target sentence.
        if (stops !== at) break;
        await applySettingsChanges();
        if (stops !== at) break;
        engine.seek(message.index, message.play);
        if (!message.play && engine.state === 'paused' && engine.index === message.index) {
          setStatus(`Ready at sentence ${message.index + 1}`);
        }
        break;
      case 'pause':
        engine.pause();
        break;
      case 'stop':
        stop();
        break;
      case 'probe':
        // Spike probes exist in e2e builds only.
        if (import.meta.env.MODE === 'e2e') {
          const result = await runProbe(message.name, message.arg).catch((error: unknown) => ({
            probeError: String(error),
          }));
          send({ type: 'probe-result', name: message.name, result: JSON.stringify(result) });
        }
        break;
    }
  };

  // Handle one message at a time, in order: some wait for settings.
  let queue = Promise.resolve();
  const enqueue = (task: () => Promise<void>) => {
    queue = queue.then(task).catch((error: unknown) => console.warn('Lectern: player command failed', error));
  };

  port.onmessage = (event: MessageEvent) => {
    const message = parsePageToFrame(event.data);
    if (!message) return;
    const at = stops;
    enqueue(() => handle(message, at));
  };

  // Turning ElevenLabs off (or removing the key or its permission) stops
  // requests at once. Other changes wait for the next Play.
  onSettingsChanged = () =>
    enqueue(async () => {
      if (providerLabel.dataset.provider !== 'elevenlabs') return;
      await refreshSettings();
      if (chooseVoice(settings, hasKey, trustedFrame).kind === 'elevenlabs') {
        settingsChanged = true;
        return;
      }
      const wasPlaying = engine.state === 'playing';
      if (wasPlaying) engine.pause();
      rebuildSpeaker();
      if (wasPlaying) showAlert('ElevenLabs is off now. Press Play to go on with the browser voice.');
    });

  playButton.addEventListener('click', () => {
    const at = stops;
    enqueue(() => toggle(at));
  });
  // Not queued: Stop acts at once, and a Play still waiting on settings drops out.
  stopButton.addEventListener('click', stop);
  fallbackButton.addEventListener('click', () => {
    useBrowserVoice = true;
    rebuildSpeaker();
    showAlert(null);
    const at = stops;
    enqueue(() => play(at));
  });
  settingsButton.addEventListener('click', () => {
    openOptions().catch((error: unknown) => {
      console.warn('Lectern: could not open settings', error);
      setStatus('Could not open settings');
    });
  });
  setStatus('Connected');
  send({ type: 'ready', protocol: PROTOCOL_VERSION });
});
