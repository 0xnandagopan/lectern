/**
 * Which reading speeds each voice can actually play. The menu disables the
 * rest, and a saved speed a voice can't play is read at the nearest one it
 * can. The saved choice itself stays, so it comes back with a voice that
 * supports it.
 */
import { SPEEDS, formatSpeed, type Speed } from '../settings/settings';

/** What reads: the voice choice's kind, or the silent timer driver. */
export type SpeedSource = 'timer' | 'webspeech' | 'elevenlabs' | 'local';

/**
 * - `elevenlabs`: played through `HTMLAudioElement.playbackRate` with
 *   `preservesPitch`, not the API's own `speed`, which only covers 0.7–1.2.
 *   Chrome stopped muting extreme rates in Chrome 64 (WSOLA time-stretch).
 *   Firefox mutes only below 1/t or above t, where t is the
 *   `media.audio.playbackrate.muting_threshold` pref (4), so 0.25 still
 *   plays. The `rates` e2e probe checks pitch and level at every speed
 *   (tests/e2e/speed.e2e.test.ts).
 * - `webspeech`: engines clamp `utterance.rate`. Chrome on Linux clamps to
 *   0.334–3 before speech-dispatcher (content/browser/speech/tts_linux.cc).
 *   Firefox on Linux clamps to 0.5–2.5 (SpeechDispatcherService.cpp, bug
 *   1254738). 0.25x would quietly play at 0.33x or 0.5x, so it is left out.
 *   2x is inside both ranges.
 * - `local`: the built-in voice plays WAV through the same audio element
 *   path as ElevenLabs. Measured with real Supertonic speech
 *   (references/local-voice.md): both browsers' media clocks ran within 1%
 *   of every rate, and Whisper still heard every word at every rate in
 *   Chromium's recorded output. Supertonic's own pace setting garbled the
 *   words at 0.25x, 0.5x and 2x, and would mean making the audio again on
 *   each change, so it isn't used.
 * - `timer`: the silent test driver paces any rate.
 */
export const SUPPORTED_SPEEDS: Record<SpeedSource, readonly Speed[]> = {
  timer: SPEEDS,
  webspeech: [0.5, 1, 1.25, 1.5, 2],
  elevenlabs: SPEEDS,
  local: SPEEDS,
};

const VOICE_NAMES: Record<SpeedSource, string> = {
  timer: 'this player',
  webspeech: 'the browser voice',
  elevenlabs: 'ElevenLabs',
  local: 'the built-in voice',
};

/** The supported speed closest to `speed`; on a tie, the slower one. */
export function nearestSpeed(speed: Speed, supported: readonly Speed[]): Speed {
  if (supported.includes(speed) || supported.length === 0) return speed;
  return supported.reduce((best, s) => {
    const d = Math.abs(s - speed);
    const bestD = Math.abs(best - speed);
    return d < bestD || (d === bestD && s < best) ? s : best;
  });
}

/** Why a speed is disabled in the menu. */
export function unsupportedReason(speed: Speed, source: SpeedSource): string {
  return `${formatSpeed(speed)} isn't available with ${VOICE_NAMES[source]}.`;
}
