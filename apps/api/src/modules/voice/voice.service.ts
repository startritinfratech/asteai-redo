import { Injectable } from '@nestjs/common';
import { AiService } from '../ai/ai.service';

/** Unicode blocks of the scripts the platform's languages are written in. */
const SCRIPTS: { lang: string; from: number; to: number }[] = [
  { lang: 'hi', from: 0x0900, to: 0x097f }, // Devanagari (Hindi, Marathi)
  { lang: 'bn', from: 0x0980, to: 0x09ff },
  { lang: 'pa', from: 0x0a00, to: 0x0a7f }, // Gurmukhi
  { lang: 'gu', from: 0x0a80, to: 0x0aff },
  { lang: 'or', from: 0x0b00, to: 0x0b7f },
  { lang: 'ta', from: 0x0b80, to: 0x0bff },
  { lang: 'te', from: 0x0c00, to: 0x0c7f },
  { lang: 'kn', from: 0x0c80, to: 0x0cff },
  { lang: 'ml', from: 0x0d00, to: 0x0d7f },
  { lang: 'ar', from: 0x0600, to: 0x06ff }, // Arabic script (Urdu, Arabic)
];

/**
 * The language of `text` from its script: the commonest script among its letters, Latin
 * counting as English. Deterministic and offline; it cannot tell apart languages that
 * share a script (Hindi and Marathi both come back as 'hi').
 */
export function detectByScript(text: string): { lang: string; confidence: number } {
  const counts = new Map<string, number>();
  let letters = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (/\p{L}/u.test(ch)) {
      letters += 1;
      const script = SCRIPTS.find((s) => cp >= s.from && cp <= s.to);
      const lang = script?.lang ?? (/[A-Za-zÀ-ɏ]/.test(ch) ? 'en' : 'other');
      counts.set(lang, (counts.get(lang) ?? 0) + 1);
    }
  }
  if (!letters) return { lang: 'und', confidence: 0 };
  const [lang, n] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  return { lang: lang === 'other' ? 'und' : lang, confidence: Math.round((n / letters) * 100) / 100 };
}

/** Translation through deeptech_ai (POST /api/translate, AWS Translate behind it). */
@Injectable()
export class VoiceService {
  constructor(private readonly ai: AiService) {}

  async translate(text: string, from: string, to: string): Promise<{ translated: string }> {
    const res = await this.ai.post<{ translations?: Record<string, string> }>(
      '/api/translate', { texts: [text], source_language: from, target_language: to },
    );
    return { translated: res?.translations?.[text] ?? text };
  }

  detect(text: string): { lang: string; confidence: number } {
    return detectByScript(text);
  }
}
