import { expect, test } from 'bun:test';
import { stripVTControlCharacters } from 'util';
import { compose, dimmed, panelLines } from '../src/claude-usage/panel.ts';

/** Replays the cursor moves and text of a composed frame onto a grid of characters. */
function paint(frame: string, cols: number, rows: number): string[] {
  const grid = Array.from({ length: rows }, () => Array<string>(cols).fill(' '));
  let row = 0;
  let col = 0;
  for (const part of frame.split(/(\x1B\[[0-9;?]*[A-Za-z])/)) {
    const move = /^\x1B\[(\d+);(\d+)H$/.exec(part);
    if (move) {
      row = Number(move[1]) - 1;
      col = Number(move[2]) - 1;
    } else if (!part.startsWith('\x1B')) {
      for (const ch of part) {
        if (row < rows && col < cols) grid[row][col] = ch;
        col++;
      }
    }
  }
  return grid.map(r => r.join('').trimEnd());
}

test('the panel is centered over the visible rows of the capture', () => {
  const background = ['scrolled away', 'aaaaaaaaaa', 'bbbbbbbbbb', 'cccccccccc', 'dddddddddd', 'eeeeeeeeee'];
  const frame = compose(background, ['\x1B[31m[xx]\x1B[39m', '[yy]'], 10, 5);
  expect(paint(frame, 10, 5)).toEqual(['aaaaaaaaaa', 'bbb[xx]bbb', 'ccc[yy]ccc', 'dddddddddd', 'eeeeeeeeee']);
});

test('a panel larger than the window starts at the corner and is cut to the rows there are', () => {
  const frame = compose(['ab'], ['[one]', '[two]', '[three]'], 4, 2);
  expect(paint(frame, 4, 2)).toEqual(['[one', '[two']);
});

test('panel lines carry the title, the content and the footer inside one box', () => {
  const lines = panelLines(['row one', 'row two'], 'Title', 'footer').map(stripVTControlCharacters);
  expect(lines[0]).toContain('Title');
  expect(lines.slice(1, -1).map(l => l.slice(1, -1).trim())).toEqual(['row one', 'row two', '', 'footer']);
  expect(new Set(lines.map(l => l.length)).size).toBe(1);
});

test('the backdrop stays faint across the styles it sets itself', () => {
  expect(dimmed('a\x1B[31mb\x1B[0mc\x1B[38:2:1:2:3md')).toBe('\x1B[2ma\x1B[31m\x1B[2mb\x1B[0m\x1B[2mc\x1B[38:2:1:2:3m\x1B[2md');
});
