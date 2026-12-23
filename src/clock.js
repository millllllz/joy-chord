// External MIDI clock: turns the raw realtime bytes midi.js receives into a
// beat position and tempo that the arpeggiator and tremolo follow.

export const TICKS_PER_BEAT = 24; // fixed by the MIDI spec

// Note length -> MIDI clock ticks. 'off' ignores the clock entirely.
export const DIVISIONS = {
  off: 0, '1/1': 96, '1/2': 48, '1/4': 24, '1/4T': 16, '1/8': 12, '1/8T': 8, '1/16': 6, '1/16T': 4, '1/32': 3,
};
export const DIVISION_NAMES = Object.keys(DIVISIONS);

// No tick for this long means the clock has gone (host stopped, cable out).
// 5 BPM is still only 500ms between ticks, so no real tempo trips it.
const TIMEOUT_MS = 500;
// Fewer intervals than this is too jittery to call a tempo.
const MIN_INTERVALS = 6;
const MAX_BPM = 400;

export const clock = {
  active: false, // ticks are currently arriving
  bpm: null, // null until enough ticks have been timed
  position: -1, // tick count since Start; -1 = the next tick is the downbeat
  // The input being followed. A controller and its host can both send clock,
  // and counting both would double the tempo, so the first one wins until it
  // goes quiet.
  source: null,
};

let times = []; // timestamps of the last beat's worth of ticks
let timeoutId = null;
let resumeAt = null; // where Continue picks up; null = transport not stopped

const listeners = { tick: [], start: [], status: [] };

// 'tick' (position, timeStamp); 'start' (); 'status' () on clock found/lost
// and on each tempo update.
export function onClock(type, fn) {
  listeners[type].push(fn);
}

function emit(type, ...args) {
  listeners[type].forEach(fn => fn(...args));
}

export function resetClock() {
  clearTimeout(timeoutId);
  timeoutId = null;
  times = [];
  resumeAt = null;
  const wasActive = clock.active;
  Object.assign(clock, { active: false, bpm: null, position: -1, source: null });
  if (wasActive) emit('status');
}

function lose() {
  timeoutId = null;
  times = [];
  Object.assign(clock, { active: false, bpm: null, source: null });
  emit('status');
}

function tick(source, timeStamp) {
  clearTimeout(timeoutId);
  timeoutId = setTimeout(lose, TIMEOUT_MS);

  clock.position++;
  times.push(timeStamp);
  if (times.length > TICKS_PER_BEAT + 1) times.shift();
  const intervals = times.length - 1;
  const elapsed = times[intervals] - times[0];
  if (intervals >= MIN_INTERVALS && elapsed > 0) {
    // Capped so ticks delivered in one burst can't read as an absurd tempo.
    clock.bpm = Math.min(60000 / (elapsed / intervals * TICKS_PER_BEAT), MAX_BPM);
  }

  const found = !clock.active;
  clock.active = true;
  clock.source = source;
  if (found || clock.position % (TICKS_PER_BEAT / 2) === 0) emit('status');
  emit('tick', clock.position, timeStamp);
}

// Returns true if the message was a clock/transport one (used or not).
export function handleClockMessage([status, data1, data2], timeStamp, source) {
  if (![0xf2, 0xf8, 0xfa, 0xfb, 0xfc].includes(status)) return false;
  if (clock.active && source !== clock.source) return true;

  switch (status) {
    case 0xf8: tick(source, timeStamp); break;
    case 0xfa: // Start: the next tick is beat 1
      clock.position = -1;
      resumeAt = null;
      emit('start');
      break;
    case 0xfc: // Stop: many devices keep ticking, so remember the place
      resumeAt = clock.position;
      break;
    case 0xfb: // Continue
      if (resumeAt !== null) clock.position = resumeAt;
      resumeAt = null;
      break;
    case 0xf2: { // Song position, in 16ths: the next tick lands there
      const position = ((data2 << 7) | data1) * 6 - 1;
      if (resumeAt !== null) resumeAt = position;
      else clock.position = position;
      break;
    }
  }
  return true;
}
