import '@fontsource-variable/instrument-sans';
import { browser } from 'wxt/browser';
import { SentenceEngine, type LoadOptions } from '@/shared/player/engine';
import { acceptConnection } from '@/shared/player/frame-client';
import { verifyFrame } from '@/shared/player/frame-trust';
import { GroupSpeaker, providerSynthesizer } from '@/shared/player/group-speaker';
import { idbRead, idbWrite, probeAudio, probeFetch, probeRates, probeSpeech } from '@/shared/player/probes';
import {
  MAX_FRAME_SIZE,
  PLAYER_SIZE,
  PROTOCOL_VERSION,
  parsePageToFrame,
  type FrameToPage,
  type PageToFrame,
  type PlayerState,
  type ProbeName,
} from '@/shared/player/protocol';
import { PieceSpeaker, splitSentences } from '@/shared/player/sentence-pieces';
import { TimerSpeaker, WebSpeechSpeaker, type SentenceSpeaker, type SpeakerErrorCode } from '@/shared/player/speakers';
import { SpeedMenu } from '@/shared/player/speed-menu';
import { SUPPORTED_SPEEDS, nearestSpeed, unsupportedReason, type SpeedSource } from '@/shared/player/speeds';
import { MAX_GROUP_CHARS } from '@/shared/player/synthesis-groups';
import { NO_KEY_NOTICE, SwitchableSpeaker, chooseVoice, voiceLabel, type VoiceChoice } from '@/shared/player/voice-choice';
import { createExtensionElevenLabsProvider } from '@/shared/providers/elevenlabs/extension-provider';
import type { LocalVoiceClient } from '@/shared/providers/local/client';
import { createExtensionLocalClient, localArea } from '@/shared/providers/local/extension-local';
import { getInstallRecord } from '@/shared/providers/local/model-store';
import { createLocalProvider } from '@/shared/providers/local/provider';
import { openOptions } from '@/shared/settings/open-options';
import { DEFAULT_SETTINGS, formatSpeed, redactSecret, type Settings, type Speed } from '@/shared/settings/settings';
import { getApiKey, hasApiKey, loadSettings, saveSettings, watchSettings } from '@/shared/settings/store';

/** Q3 target. Answers 4xx without a key, which still proves reachability. */
const PROVIDER_PROBE_URL = 'https://api.elevenlabs.io/v1/models';
const DEFAULT_TIMER_MS_PER_CHAR = 60;
/** The gear's tap animation (Figma "QUICK", 0.74 s) plays before the options page opens. */
const GEAR_TAP_MS = 740;

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const player = $('#player');
const bar = $('#bar');
const playButton = $<HTMLButtonElement>('#play');
const speedButton = $<HTMLButtonElement>('#speed');
const settingsButton = $<HTMLButtonElement>('#settings');
const fallbackButton = $<HTMLButtonElement>('#fallback');
const status = $('#status');
const providerLabel = $('#provider');
const bubble = $('#bubble');
const messageText = $('#message');
const menu = $('#menu');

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
/** The built-in voice's model is downloaded. */
let localInstalled = false;
let settingsChanged = false;
/** A key was saved or removed since the speaker was built. */
let keysChanged = false;
/** The last key the provider read, so error text can be scrubbed of it. */
let lastKey: string | null = null;

async function refreshSettings(): Promise<void> {
  settingsChanged = false;
  [settings, hasKey, localInstalled] = await Promise.all([
    loadSettings(),
    hasApiKey('elevenlabs'),
    getInstallRecord(localArea()).then((record) => record !== null),
  ]);
}
const settingsReady = refreshSettings().catch((error: unknown) => {
  console.warn('Lectern: could not read settings, using defaults', error);
});
/** Set once connected: reacts to settings saved while reading. */
let onSettingsChanged: (() => void) | null = null;
watchSettings((change) => {
  settingsChanged = true;
  if (change.keys) keysChanged = true;
  onSettingsChanged?.();
});

// Read before acceptConnection drops it from the URL.
const frameNonce = location.hash.slice(1);
/** True once the background confirms Lectern's content script created this frame. */
let trustedFrame = false;

const elevenLabs = createExtensionElevenLabsProvider(async () => (lastKey = await getApiKey('elevenlabs')));

/** e2e builds only: the newest provider audio elements, for the `playback` probe. */
const recentAudios: HTMLAudioElement[] = [];

/**
 * The built-in voice's worker, started when a speaker needs it. It holds the
 * model in memory (about 0.7 GB), so it stops when the frame stops using
 * the built-in voice.
 */
let localClient: LocalVoiceClient | null = null;
/** The worker is still loading the model; Play waits for it. */
let localLoading = false;
function useLocalClient(): LocalVoiceClient {
  if (!localClient) {
    const client = createExtensionLocalClient();
    localClient = client;
    localLoading = true;
    // Load the model now, so the first Play doesn't wait for it. A failure
    // shows up again, with its message, on the first sentence.
    client
      .warmUp()
      .catch(() => {})
      .finally(() => {
        if (localClient === client) localLoading = false;
      });
  }
  return localClient;
}
function stopLocalClient(): void {
  localClient?.dispose();
  localClient = null;
  localLoading = false;
}

function setStatus(text: string): void {
  status.textContent = text;
}

/**
 * Shows `text` in the bubble above the bar, and in the status line that
 * screen readers announce. Null hides the bubble. `offerFallback` adds the
 * Browser voice button.
 */
function showMessage(text: string | null, offerFallback = false): void {
  bubble.hidden = text === null;
  fallbackButton.hidden = !offerFallback;
  if (text !== null) {
    messageText.textContent = text;
    setStatus(text);
  }
  syncFrame();
}

// --- Speed ---------------------------------------------------------------

/** Which voice reads now, for the speeds it supports. */
let speedSource: SpeedSource = 'timer';
/** Speed saves run one after another, so the last choice is the one stored. */
let speedSaves: Promise<unknown> = Promise.resolve();
/** Set once connected: gives the current speaker a new rate. */
let applyRate: (rate: Speed) => void = () => {};

/** The saved speed, or the nearest one `source` can play. */
function speedFor(source: SpeedSource): Speed {
  return nearestSpeed(settings.speed, SUPPORTED_SPEEDS[source]);
}

/** Shows the speed in use and the speeds the current voice can play, and applies it. */
function updateSpeed(): void {
  const source = speedSource;
  const speed = speedFor(source);
  speedMenu.setSupported(SUPPORTED_SPEEDS[source], (s) => unsupportedReason(s, source));
  speedMenu.speed = speed;
  speedMenu.note =
    speed === settings.speed
      ? 'Reading speed'
      : `Reading speed. ${unsupportedReason(settings.speed, source)} Reading at ${formatSpeed(speed)}.`;
  applyRate(speed);
}

function chooseSpeed(speed: Speed): void {
  settings = { ...settings, speed };
  updateSpeed();
  // Saved for every tab and later sessions. The player saves only the speed,
  // so it never overwrites what the options page saved.
  speedSaves = speedSaves
    .then(() => saveSettings({ speed }))
    .catch((error: unknown) => console.warn('Lectern: could not save the speed', error));
}

const speedMenu = new SpeedMenu({
  button: speedButton,
  menu,
  speed: DEFAULT_SETTINGS.speed,
  onChoose: chooseSpeed,
  onOpenChange: () => syncFrame(),
});

// --- Frame size and the expanded bar -------------------------------------

let hovering = false;
let keyboardFocus = false;
let lastResize = '';
/** Set once connected. */
let sendToPage: ((message: FrameToPage) => void) | null = null;

/**
 * The bar expands, showing speed and settings, while the pointer is over the
 * player, while a control has keyboard focus, and while the menu is open.
 * The iframe grows to fit the menu or a message, and shrinks back after.
 */
function syncFrame(): void {
  const expanded = hovering || keyboardFocus || speedMenu.open;
  player.toggleAttribute('data-expanded', expanded);
  let width: number = PLAYER_SIZE.width;
  let height: number = PLAYER_SIZE.height;
  for (const overlay of [menu, bubble]) {
    if (overlay.hidden) continue;
    // Overlays are placed from the bottom right, like the iframe itself.
    const r = overlay.getBoundingClientRect();
    width = Math.max(width, Math.ceil(innerWidth - r.left));
    height = Math.max(height, Math.ceil(innerHeight - r.top));
  }
  width = Math.min(width, MAX_FRAME_SIZE.width);
  height = Math.min(height, MAX_FRAME_SIZE.height);
  const key = `${width}x${height}:${expanded}`;
  if (!sendToPage || key === lastResize) return;
  lastResize = key;
  sendToPage({ type: 'resize', width, height, expanded });
}

player.addEventListener('pointerenter', () => {
  hovering = true;
  syncFrame();
});
player.addEventListener('pointerleave', () => {
  hovering = false;
  syncFrame();
});
// Keyboard focus only: a mouse click on Play shouldn't keep the bar open
// after the pointer leaves. Focus has moved by the time the timeout runs.
const onFocusChange = () =>
  setTimeout(() => {
    keyboardFocus = document.hasFocus() && player.querySelector(':focus-visible') !== null;
    syncFrame();
  }, 0);
player.addEventListener('focusin', onFocusChange);
player.addEventListener('focusout', onFocusChange);
// Font loading changes the bubble's height.
new ResizeObserver(() => syncFrame()).observe(bubble);

// --- Voice ---------------------------------------------------------------

/** The voice for the next speaker. The browser voice when the user chose it in an alert. */
let useBrowserVoice = false;

/** The voice settings the current speaker was built from. */
let builtVoice = '';

/** Audio for provider speech. Speed comes from `playbackRate`, keeping the pitch. */
function createAudio(): HTMLAudioElement {
  const audio = new Audio();
  audio.preservesPitch = true;
  if (import.meta.env.MODE === 'e2e') {
    recentAudios.push(audio);
    if (recentAudios.length > 8) recentAudios.shift();
  }
  return audio;
}

function innerSpeaker(options: LoadOptions): { speaker: SentenceSpeaker | null; choice: VoiceChoice | null } {
  builtVoice = voiceSignature();
  if (options.driver === 'timer') {
    return {
      speaker: new TimerSpeaker({
        msPerChar: options.msPerChar ?? DEFAULT_TIMER_MS_PER_CHAR,
        lang: options.lang,
        rate: speedFor('timer'),
      }),
      choice: null,
    };
  }
  const choice: VoiceChoice = useBrowserVoice
    ? { kind: 'webspeech', voiceURI: settings.webspeech.voiceURI }
    : chooseVoice(settings, hasKey, trustedFrame, { installed: localInstalled, lang: options.lang });
  if (choice.kind !== 'local') stopLocalClient();
  if (choice.kind === 'local') {
    const provider = createLocalProvider({ client: useLocalClient(), lang: options.lang });
    const maxChars = provider.capabilities.maxCharsPerRequest;
    const pieces = splitSentences(options.sentences, maxChars);
    const groups = new GroupSpeaker({
      sentences: pieces.map((piece) => piece.text),
      synthesize: providerSynthesizer(provider, choice),
      createAudio,
      // One sentence per request: the model gives no timings, so each
      // sentence's audio is its own, and the highlight moves exactly.
      maxChars: 0,
      rate: speedFor('local'),
      lookahead: 2,
    });
    return { speaker: new PieceSpeaker(pieces, groups), choice };
  }
  if (choice.kind === 'elevenlabs') {
    const maxChars = Math.min(MAX_GROUP_CHARS, elevenLabs.capabilities.maxCharsPerRequest);
    // A sentence longer than one request is read in pieces.
    const pieces = splitSentences(options.sentences, maxChars);
    const groups = new GroupSpeaker({
      sentences: pieces.map((piece) => piece.text),
      synthesize: providerSynthesizer(elevenLabs, choice),
      createAudio,
      maxChars,
      rate: speedFor('elevenlabs'),
    });
    return { speaker: new PieceSpeaker(pieces, groups), choice };
  }
  if (!('speechSynthesis' in window)) return { speaker: null, choice };
  return {
    speaker: new WebSpeechSpeaker(speechSynthesis, SpeechSynthesisUtterance, {
      lang: options.lang,
      voiceURI: choice.voiceURI,
      rate: speedFor('webspeech'),
    }),
    choice,
  };
}

/** What the voice choice changes depend on. A speed change alone keeps the speaker. */
function voiceSignature(): string {
  const { provider, elevenlabs, webspeech, local } = settings;
  return JSON.stringify([provider, elevenlabs, webspeech, local, hasKey, localInstalled]);
}

/** Play/Pause label, with the voice in its tooltip. */
function showPlayState(state: PlayerState): void {
  player.dataset.state = state;
  const label = state === 'playing' ? 'Pause' : 'Play';
  playButton.setAttribute('aria-label', label);
  playButton.title = providerLabel.textContent ? `${label} · ${providerLabel.textContent}` : label;
}

/** Shows which voice reads, and why when it isn't the one the settings ask for. */
function showChoice(choice: VoiceChoice | null): string | null {
  const notice = choice?.kind === 'webspeech' ? (choice.notice ?? null) : null;
  providerLabel.textContent = choice ? `${voiceLabel(choice)}${notice === NO_KEY_NOTICE ? ' (no key)' : ''}` : '';
  providerLabel.dataset.provider = choice?.kind ?? 'timer';
  showPlayState((player.dataset.state as PlayerState | undefined) ?? 'idle');
  speedSource = choice?.kind ?? 'timer';
  updateSpeed();
  return notice;
}

function rect(el: Element): number[] {
  const r = el.getBoundingClientRect();
  return [r.x, r.y, r.width, r.height].map((n) => Math.round(n));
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
      const [x = 0, y = 0] = rect(bar);
      return {
        frame: [innerWidth, innerHeight],
        play: rect(playButton),
        speed: rect(speedButton),
        settings: rect(settingsButton),
        fallback: bubble.hidden || fallbackButton.hidden ? null : rect(fallbackButton),
        menu: menu.hidden ? null : rect(menu),
        bubble: bubble.hidden ? null : rect(bubble),
        // A spot in the bar with no control: a click there gives the frame a
        // user gesture without starting playback.
        blank: [x + 2, y + 2, 8, 8],
        expanded: player.hasAttribute('data-expanded'),
        state: player.dataset.state ?? null,
        speedLabel: speedButton.textContent,
        speedTitle: speedButton.title,
        menuItems: [...menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].map((item) => ({
          speed: Number(item.dataset.speed),
          checked: item.getAttribute('aria-checked') === 'true',
          disabled: item.getAttribute('aria-disabled') === 'true',
          title: item.title,
          rect: rect(item),
        })),
        message: bubble.hidden ? null : messageText.textContent,
        status: status.textContent,
        provider: providerLabel.dataset.provider ?? null,
        providerLabel: providerLabel.textContent,
      };
    }
    case 'playback':
      return recentAudios.map((audio) => ({
        // The speaker removes `src` from audio it has let go.
        hasSource: audio.hasAttribute('src'),
        paused: audio.paused,
        playbackRate: audio.playbackRate,
        defaultPlaybackRate: audio.defaultPlaybackRate,
        preservesPitch: audio.preservesPitch,
        currentTime: audio.currentTime,
      }));
    case 'rates': {
      const { rates, preservesPitch } = JSON.parse(arg ?? '{}') as { rates?: number[]; preservesPitch?: boolean };
      return probeRates(document, rates ?? [], preservesPitch !== false);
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
    const provider = providerLabel.dataset.provider;
    showMessage(text, code !== 'audio-blocked' && (provider === 'elevenlabs' || provider === 'local'));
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
  applyRate = (rate) => speaker?.setRate(rate);

  const engine = new SentenceEngine((message) => {
    send(message);
    if (message.type === 'state') {
      // The error event just before this state change set a more useful text.
      if (message.state !== 'error') setStatus(STATUS_TEXT[message.state]);
      // The bar shows Pause while the first sentence is made; say why it is quiet.
      if (message.state === 'playing' && localLoading && providerLabel.dataset.provider === 'local') {
        setStatus('Loading the built-in voice…');
      }
      showPlayState(message.state);
      if (message.state === 'playing') showMessage(null);
    }
    if (message.type === 'sentence-start') setStatus(`Sentence ${message.index + 1}`);
    if (message.type === 'error') {
      // Chrome refuses speech until the frame itself has had a click. A seek
      // from the page can't give it one, so the first Play has to.
      showMessage(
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
    await Promise.all([settingsReady, trustReady, speedSaves]);
    if (!settingsChanged) return;
    await refreshSettings();
    updateSpeed();
    // Compare with the speaker's own settings: the watcher may have read the
    // new settings already.
    const voiceChanged = keysChanged || voiceSignature() !== builtVoice;
    keysChanged = false;
    // A new speed alone keeps the speaker, its fetched audio and a fallback
    // the user picked. New voice settings replace that fallback.
    if (!voiceChanged) return;
    useBrowserVoice = false;
    rebuildSpeaker();
  };

  const play = async () => {
    if (engine.state !== 'playing') await applySettingsChanges();
    engine.play();
  };

  const toggle = async () => {
    if (engine.state === 'playing') engine.pause();
    else await play();
  };

  const handle = async (message: PageToFrame) => {
    switch (message.type) {
      case 'load':
        await Promise.all([settingsReady, trustReady, speedSaves]);
        if (settingsChanged) await refreshSettings();
        keysChanged = false;
        engine.load(message);
        playButton.disabled = !engine.loaded;
        if (!engine.loaded) showMessage('No article text found');
        else if (notice) showMessage(notice);
        else if (engine.state !== 'error') {
          showMessage(null);
          setStatus(STATUS_TEXT[engine.state]);
        }
        break;
      case 'play':
        await play();
        break;
      case 'seek':
        // The engine cancels the speaker before it moves. For ElevenLabs
        // that aborts in-flight and prefetched requests, and the next speak
        // starts a new group at the target sentence.
        await applySettingsChanges();
        engine.seek(message.index, message.play);
        if (!message.play && engine.state === 'paused' && engine.index === message.index) {
          setStatus(`Ready at sentence ${message.index + 1}`);
        }
        break;
      case 'pause':
        engine.pause();
        break;
      case 'pointer-away':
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
    if (message.type === 'pointer-away') {
      // Only the bar's look depends on it, so it doesn't wait in the queue.
      hovering = false;
      syncFrame();
      return;
    }
    enqueue(() => handle(message));
  };

  // Turning ElevenLabs or the built-in voice off (or removing the key, its
  // permission or the downloaded model) stops it at once. Other changes
  // wait for the next Play.
  onSettingsChanged = () =>
    enqueue(async () => {
      const current = providerLabel.dataset.provider;
      if (current !== 'elevenlabs' && current !== 'local') return;
      await refreshSettings();
      const lang = lastLoad?.lang ?? '';
      if (chooseVoice(settings, hasKey, trustedFrame, { installed: localInstalled, lang }).kind === current) {
        settingsChanged = true;
        return;
      }
      const wasPlaying = engine.state === 'playing';
      if (wasPlaying) engine.pause();
      rebuildSpeaker();
      const name = current === 'elevenlabs' ? 'ElevenLabs' : 'The built-in voice';
      if (wasPlaying) showMessage(`${name} is off now. Press Play to go on with the browser voice.`);
    });

  playButton.addEventListener('click', () => enqueue(toggle));
  fallbackButton.addEventListener('click', () => {
    useBrowserVoice = true;
    rebuildSpeaker();
    showMessage(null);
    enqueue(play);
  });
  settingsButton.addEventListener('click', () => {
    if (settingsButton.hasAttribute('data-tapped')) return;
    settingsButton.setAttribute('data-tapped', '');
    const wait = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : GEAR_TAP_MS;
    setTimeout(() => {
      openOptions()
        .catch((error: unknown) => {
          console.warn('Lectern: could not open settings', error);
          showMessage('Could not open settings');
        })
        .finally(() => settingsButton.removeAttribute('data-tapped'));
    }, wait);
  });
  sendToPage = send;
  setStatus('Connected');
  send({ type: 'ready', protocol: PROTOCOL_VERSION });
  syncFrame();
});
