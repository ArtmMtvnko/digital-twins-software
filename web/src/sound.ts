/**
 * Звукові сигнали і голосові повідомлення (Web Audio API та Web Speech API).
 *
 * Звуки синтезуються в коді (осцилятор), тож аудіофайли не потрібні. Кожен рівень має
 * власний сигнал, щоб розрізняти їх на слух, не дивлячись на екран:
 * - попередження — два спокійні короткі тони;
 * - аварія — чергування високого й низького тону (сирена);
 * - повернення до норми — висхідний «дзвіночок».
 *
 * Браузер дозволяє відтворювати звук лише після дії користувача, тому звук вмикається кнопкою.
 */

interface Tone {
  frequency: number;
  durationS: number;
  type?: OscillatorType;
}

const PAUSE = 0; // частота 0 — пауза

const SIGNALS = {
  warning: [
    { frequency: 660, durationS: 0.15 },
    { frequency: PAUSE, durationS: 0.1 },
    { frequency: 660, durationS: 0.15 },
  ],
  alarm: [880, 660, 880, 660].map((frequency) => ({ frequency, durationS: 0.22, type: 'triangle' as const })),
  resolved: [
    { frequency: 523, durationS: 0.15 },
    { frequency: 784, durationS: 0.25 },
  ],
} satisfies Record<string, Tone[]>;

export type Signal = keyof typeof SIGNALS;

const VOLUME = 0.2;

export class Sound {
  private context: AudioContext | null = null;
  private voice: SpeechSynthesisVoice | null = null;

  get enabled(): boolean {
    return this.context !== null;
  }

  /** Увімкнути звук (викликати з обробника кліку) */
  enable(): void {
    this.context ??= new AudioContext();
    void this.context.resume();
    // Голос української мови, якщо він є в системі; інакше лише тональні сигнали.
    // Список голосів браузер може завантажити не одразу
    this.pickVoice();
    speechSynthesis.addEventListener('voiceschanged', () => this.pickVoice(), { once: true });
  }

  private pickVoice(): void {
    this.voice = speechSynthesis.getVoices().find((voice) => voice.lang.startsWith('uk')) ?? null;
  }

  disable(): void {
    void this.context?.close();
    this.context = null;
    speechSynthesis.cancel();
  }

  play(signal: Signal): void {
    if (!this.context) return;
    let start = this.context.currentTime;
    for (const tone of SIGNALS[signal]) {
      if (tone.frequency !== PAUSE) this.tone(tone, start);
      start += tone.durationS;
    }
  }

  /** Голосове повідомлення (якщо є український голос) */
  speak(text: string): void {
    if (!this.context || !this.voice) return;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.voice = this.voice;
    utterance.lang = this.voice.lang;
    speechSynthesis.speak(utterance);
  }

  private tone({ frequency, durationS, type = 'sine' }: Tone, start: number): void {
    const context = this.context!;
    const oscillator = new OscillatorNode(context, { frequency, type });
    const gain = new GainNode(context, { gain: 0 });
    // Плавне наростання й згасання, щоб не було клацань
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(VOLUME, start + 0.02);
    gain.gain.setValueAtTime(VOLUME, start + durationS - 0.03);
    gain.gain.linearRampToValueAtTime(0, start + durationS);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(start);
    oscillator.stop(start + durationS);
  }
}
