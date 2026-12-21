import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { claudeCodeVersion, clientHeaders } from '../src/claude-usage/client.ts';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'claude-usage-client-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test('the version is the name of the file the launcher links to', () => {
  mkdirSync(join(dir, 'versions'));
  writeFileSync(join(dir, 'versions', '2.1.353'), '');
  symlinkSync(join(dir, 'versions', '2.1.353'), join(dir, 'claude'));
  expect(claudeCodeVersion(join(dir, 'claude'))).toBe('2.1.353');
});

test('no version when the launcher is missing or is not such a link', () => {
  writeFileSync(join(dir, 'claude'), '');
  expect(claudeCodeVersion(join(dir, 'claude'))).toBeNull();
  expect(claudeCodeVersion(join(dir, 'absent'))).toBeNull();
  expect(claudeCodeVersion(null)).toBeNull();
});

test('the header names the installed version, and is left out when it is unknown', () => {
  expect(clientHeaders('2.1.353')).toEqual({ 'User-Agent': 'claude-cli/2.1.353 (external, cli)' });
  expect(clientHeaders(null)).toEqual({});
});
