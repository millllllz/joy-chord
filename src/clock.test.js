import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { audio } from './audio.js';
import { clock, handleClockMessage, resetClock } from './clock.js';
import { arpeggiator, setArpEnabled, setArpSync, updateArpChord } from './arpeggiator.js';
import { effects, init as initEffects, setTremoloRate, setTremoloSync } from './effects.js';

const CHORD = new Map([['1:0', 261.63], ['1:4', 329.63], ['1:7', 392]]);
const send = (status, source = 'a', ...data) => handleClockMessage([status, ...data], performance.now(), source);

// Advances fake time (and the audio clock) along with the ticks.
function ticks(n, bpm = 120, source = 'a') {
  const ms = 60000 / bpm / 24;
  for (let i = 0; i < n; i++) {
    vi.advanceTimersByTime(ms);
    if (audio.ctx) audio.ctx.currentTime += ms / 1000;
    send(0xf8, source);
  }
}

describe('MIDI clock', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
    setArpEnabled(false);
    updateArpChord(new Map());
    resetClock();
    audio.ctx = null;
    audio.voices = new Map();
    effects.tremoloLFO = null;
    setArpSync('1/16');
    setTremoloSync('1/8');
  });
  afterEach(() => vi.useRealTimers());

  it('measures tempo, and follows a change', () => {
    ticks(48, 120);
    expect(clock.bpm).toBeCloseTo(120, 0);
    ticks(48, 90);
    expect(clock.bpm).toBeCloseTo(90, 0);
  });

  it('ignores notes', () => {
    expect(send(0x90, 'a', 60, 100)).toBe(false);
    expect(clock.active).toBe(false);
  });

  it('follows only one source until it goes quiet', () => {
    ticks(1);
    send(0xf8, 'b');
    send(0xfa, 'b');
    expect(clock.position).toBe(0);
    vi.advanceTimersByTime(600);
    expect(clock.active).toBe(false);
    send(0xf8, 'b');
    expect(clock.source).toBe('b');
  });

  it('Start puts the next tick on the downbeat', () => {
    ticks(10);
    send(0xfa);
    ticks(1);
    expect(clock.position).toBe(0);
  });

  it('Continue resumes from where Stop left off, or from a song position', () => {
    send(0xfa);
    ticks(10);
    send(0xfc);
    ticks(5);
    send(0xfb);
    ticks(1);
    expect(clock.position).toBe(10);
    send(0xfc);
    send(0xf2, 'a', 4, 0);
    ticks(3);
    send(0xfb);
    ticks(1);
    expect(clock.position).toBe(24);
  });

  it('steps the arp on the grid, starting on the downbeat', () => {
    ticks(3);
    setArpEnabled(true);
    updateArpChord(CHORD);
    expect(arpeggiator.soundingId).toBe(null);
    send(0xfa);
    const seen = [];
    for (let i = 0; i < 4; i++) {
      ticks(1);
      seen.push(arpeggiator.soundingId);
      ticks(5);
      expect(arpeggiator.soundingId).toBe(seen[i]);
    }
    expect(seen).toEqual(['1:0', '1:4', '1:7', '1:0']);
  });

  it('hands a held arp to the clock and back to the free rate', () => {
    setArpEnabled(true);
    updateArpChord(CHORD);
    expect(arpeggiator.timerId).not.toBe(null);
    ticks(1);
    expect(arpeggiator.timerId).toBe(null);
    vi.advanceTimersByTime(600);
    expect(arpeggiator.timerId).not.toBe(null);
  });

  it('leaves the arp free-running when sync is off', () => {
    setArpSync('off');
    setArpEnabled(true);
    updateArpChord(CHORD);
    ticks(1);
    expect(arpeggiator.timerId).not.toBe(null);
  });

  it('runs the tremolo at the clock rate, peaking on the beat', () => {
    initEffects();
    send(0xfa);
    // Integrate the oscillator's real phase independently of effects.js.
    let phase = 0;
    let lfo = effects.tremoloLFO;
    for (let i = 0; i < 24 * 16 + 1; i++) {
      phase += lfo.frequency.value * (60 / 120 / 24);
      ticks(1, 120);
      if (effects.tremoloLFO !== lfo) {
        lfo = effects.tremoloLFO;
        phase = -0.05 * lfo.frequency.value; // it starts 50ms from now
      }
    }
    expect(lfo.frequency.value).toBeCloseTo(4, 1);
    expect(Math.sin(2 * Math.PI * phase)).toBeGreaterThan(0.98);
  });

  it('returns the tremolo to its own rate when the clock goes', () => {
    initEffects();
    ticks(48);
    setTremoloRate(7);
    expect(effects.tremoloLFO.frequency.value).toBeCloseTo(4, 0);
    vi.advanceTimersByTime(600);
    expect(effects.tremoloLFO.frequency.value).toBe(7);
  });
});
