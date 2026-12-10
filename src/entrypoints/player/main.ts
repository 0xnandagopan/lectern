import { browser } from 'wxt/browser';
import { SentenceEngine, type LoadOptions } from '@/shared/player/engine';
import { acceptConnection } from '@/shared/player/frame-client';
import { idbRead, idbWrite, probeAudio, probeFetch, probeSpeech } from '@/shared/player/probes';
import {
  PROTOCOL_VERSION,
  parsePageToFrame,
  type FrameToPage,
  type PlayerState,
  type ProbeName,
} from '@/shared/player/protocol';
import { TimerSpeaker, WebSpeechSpeaker, type SentenceSpeaker } from '@/shared/player/speakers';

/** Q3 target. Answers 4xx without a key, which still proves reachability. */
const PROVIDER_PROBE_URL = 'https://api.elevenlabs.io/v1/models';
const DEFAULT_TIMER_MS_PER_CHAR = 60;

const playButton = document.querySelector<HTMLButtonElement>('#play')!;
const stopButton = document.querySelector<HTMLButtonElement>('#stop')!;
const status = document.querySelector<HTMLElement>('#status')!;

const STATUS_TEXT: Record<PlayerState, string> = {
  idle: 'Ready',
  playing: 'Reading',
  paused: 'Paused',
  ended: 'Finished',
  error: 'Error',
};

function createSpeaker(options: LoadOptions): SentenceSpeaker | null {
  if (options.driver === 'timer') {
    return new TimerSpeaker({
      msPerChar: options.msPerChar ?? DEFAULT_TIMER_MS_PER_CHAR,
      lang: options.lang,
    });
  }
  if (!('speechSynthesis' in window)) return null;
  return new WebSpeechSpeaker(speechSynthesis, SpeechSynthesisUtterance, { lang: options.lang });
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
        label: rect(status),
        status: status.textContent,
      };
    }
  }
}

acceptConnection(window, (port) => {
  const send = (message: FrameToPage) => port.postMessage(message);
  const engine = new SentenceEngine((message) => {
    send(message);
    if (message.type === 'state') {
      // The error event just before this state change set a more useful text.
      if (message.state !== 'error') status.textContent = STATUS_TEXT[message.state];
      playButton.textContent = message.state === 'playing' ? 'Pause' : 'Play';
    }
    if (message.type === 'sentence-start') status.textContent = `Sentence ${message.index + 1}`;
    if (message.type === 'error') {
      // Chrome refuses speech until the frame itself has had a click. A seek
      // from the page can't give it one, so the first Play has to.
      status.textContent =
        message.code === 'speech-error' && message.message === 'not-allowed'
          ? 'Press Play to start'
          : `Error: ${message.code}`;
    }
  }, createSpeaker);

  port.onmessage = (event: MessageEvent) => {
    const message = parsePageToFrame(event.data);
    if (!message) return;
    switch (message.type) {
      case 'load':
        engine.load(message);
        playButton.disabled = stopButton.disabled = !engine.loaded;
        status.textContent = engine.loaded ? STATUS_TEXT[engine.state] : 'No article text found';
        break;
      case 'play':
        engine.play();
        break;
      case 'seek':
        engine.seek(message.index, message.play);
        if (!message.play && engine.state === 'paused' && engine.index === message.index) {
          status.textContent = `Ready at sentence ${message.index + 1}`;
        }
        break;
      case 'pause':
        engine.pause();
        break;
      case 'stop':
        engine.stop();
        break;
      case 'probe':
        // Spike probes exist in e2e builds only.
        if (import.meta.env.MODE === 'e2e') {
          void runProbe(message.name, message.arg)
            .catch((error: unknown) => ({ probeError: String(error) }))
            .then((result) =>
              send({ type: 'probe-result', name: message.name, result: JSON.stringify(result) }),
            );
        }
        break;
    }
  };

  playButton.addEventListener('click', () => engine.toggle());
  stopButton.addEventListener('click', () => engine.stop());
  status.textContent = 'Connected';
  send({ type: 'ready', protocol: PROTOCOL_VERSION });
});
