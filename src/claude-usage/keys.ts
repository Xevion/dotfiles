/** What the overlay does with a key press, kept free of the terminal and the store. */

/** `view` shows the usage and takes no action; the plans are a menu opened from it. */
export type Mode = 'view' | 'plans' | 'note';

export interface Controls {
  mode: Mode;
  /** Index of the highlighted plan. */
  selected: number;
  /** The note being typed. */
  draft: string;
}

export type Effect = 'close' | 'save' | 'clear' | 'open';

export interface Menu {
  plans: number;
  /** Index of the saved plan, or -1. */
  saved: number;
  note: string;
}

/** Splits what one read returned into keys, so a held arrow or a paste is not one key. */
export function splitKeys(chunk: string): string[] {
  return chunk.match(/\x1B(?:\[[0-9;]*[A-Za-z~]|O[A-Za-z])|[\s\S]/gu) ?? [];
}

const UP = ['\x1B[A', '\x1BOA', 'k'];
const DOWN = ['\x1B[B', '\x1BOB', 'j'];
const ENTER = ['\r', '\n'];
const ESCAPE = '\x1B';
const CTRL_C = '\x03';

export function press(state: Controls, key: string, { plans, saved, note }: Menu): { state: Controls; effect?: Effect } {
  if (key === CTRL_C) return { state, effect: 'close' };

  if (state.mode === 'view') {
    if (key === 'q' || key === ESCAPE) return { state, effect: 'close' };
    if (key === 'p' && plans > 0) return { state: { ...state, mode: 'plans' } };
    return { state };
  }

  if (state.mode === 'note') {
    if (key === ESCAPE) return { state: { ...state, mode: 'plans' } };
    if (ENTER.includes(key)) return { state: { ...state, mode: 'view' }, effect: 'save' };
    if (key === '\x7F' || key === '\b') return { state: { ...state, draft: [...state.draft].slice(0, -1).join('') } };
    if (/^[\x00-\x1F\x7F-\x9F]/.test(key)) return { state };
    return { state: { ...state, draft: state.draft + key } };
  }

  if (key === ESCAPE || key === 'q' || key === 'p') return { state: { ...state, mode: 'view' } };
  if (UP.includes(key)) return { state: { ...state, selected: (state.selected + plans - 1) % plans } };
  if (DOWN.includes(key)) return { state: { ...state, selected: (state.selected + 1) % plans } };
  if (ENTER.includes(key)) return { state: { ...state, mode: 'view', draft: note }, effect: 'save' };
  if (key === 'n') return { state: { ...state, mode: 'note', draft: note } };
  if (key === 'x' && saved >= 0) return { state, effect: 'clear' };
  if (key === 'o') return { state, effect: 'open' };
  return { state };
}

/**
 * The keys of one read. Outside of typing a note, a read of several plain characters is
 * a paste or typing meant for the window below, so only arrows may come in bunches.
 */
export function accepted(chunk: string, mode: Mode): string[] {
  const keys = splitKeys(chunk);
  if (mode === 'note' || keys.length <= 1) return keys;
  return keys.every(k => k.length > 1) ? keys : [];
}
