import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { reapplyAllowedAt } from '../applications/applications.service';
import { plainTurns } from '../application-interviews/report-pdf';
import { detectByScript } from '../voice/voice.service';
import { currencyForCountry } from './currency-matches.service';
import { toUsdCents } from './paypal.service';
import { nextCheckinDay } from './rewards.service';

describe('nextCheckinDay', () => {
  it('starts at day 1, continues a streak and wraps after day 7', () => {
    assert.deepEqual(nextCheckinDay(null, '2026-12-01'), { day: 1, already: false, streakBroken: false });
    assert.equal(nextCheckinDay({ date: '2026-11-30', day: 3 }, '2026-12-01').day, 4);
    assert.equal(nextCheckinDay({ date: '2026-11-30', day: 7 }, '2026-12-01').day, 1);
  });
  it('knows today is done, and restarts a broken streak', () => {
    assert.equal(nextCheckinDay({ date: '2026-12-01', day: 2 }, '2026-12-01').already, true);
    assert.deepEqual(nextCheckinDay({ date: '2026-11-28', day: 5 }, '2026-12-01'), { day: 1, already: false, streakBroken: true });
  });
});

describe('toUsdCents', () => {
  it('converts INR paise to US cents, rounding up', () => {
    assert.equal(toUsdCents(9900, 84), 118); // ₹99 → $1.18
    assert.equal(toUsdCents(1, 84), 1);
    assert.throws(() => toUsdCents(100, 0));
  });
});

describe('currencyForCountry', () => {
  it('maps common countries and defaults to INR', () => {
    assert.equal(currencyForCountry('United States'), 'USD');
    assert.equal(currencyForCountry(' UAE '), 'AED');
    assert.equal(currencyForCountry(null), 'INR');
    assert.equal(currencyForCountry('Narnia'), 'INR');
  });
});

describe('detectByScript', () => {
  it('reads the script of Indian languages and English', () => {
    assert.equal(detectByScript('नमस्ते, आप कैसे हैं?').lang, 'hi');
    assert.equal(detectByScript('வணக்கம்').lang, 'ta');
    assert.equal(detectByScript('Hello there').lang, 'en');
    assert.deepEqual(detectByScript('1234 !!'), { lang: 'und', confidence: 0 });
  });
});

describe('reapplyAllowedAt', () => {
  it('counts the cooling period from the rejection', () => {
    const t = Date.parse('2026-06-01T00:00:00Z');
    const at = reapplyAllowedAt({ history: [{ t: 1, stage: 'Applied', by: 'x' }, { t, stage: 'Rejected', by: 'x' }], created_at: '2026-01-01' }, 90);
    assert.equal(at.toISOString(), '2026-08-30T00:00:00.000Z');
  });
});

describe('plainTurns', () => {
  it('flattens deeptech_ai conversation turns', () => {
    const turns = plainTurns([
      { role: 'assistant', content: [{ text: 'Tell me about' }, { text: 'yourself.' }] },
      { role: 'user', content: [{ text: '' }] },
      'junk',
    ]);
    assert.deepEqual(turns, [{ role: 'assistant', text: 'Tell me about yourself.' }]);
  });
});
