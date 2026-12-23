import { existsSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { debug, tokenPreview } from './debug.ts';
import { asNumber, asObject, asString, type Json } from './json.ts';

export interface TokenResult {
  token: string;
  source: 'claude-code' | 'opencode';
}

interface CredentialFile {
  source: TokenResult['source'];
  name: string;
  path: string;
  read(file: Json): { token: string | null; expiresAt: number | null };
}

/** In the order they are tried: OpenCode's token is the likelier one to be current. */
const CREDENTIAL_FILES: readonly CredentialFile[] = [
  {
    source: 'opencode',
    name: 'OpenCode',
    path: join(homedir(), '.local', 'share', 'opencode', 'auth.json'),
    read: file => {
      const login = asObject(file.anthropic);
      return { token: asString(login?.access), expiresAt: asNumber(login?.expires) };
    },
  },
  {
    source: 'claude-code',
    name: 'Claude Code',
    path: join(homedir(), '.claude', '.credentials.json'),
    read: file => ({ token: asString(asObject(file.claudeAiOauth)?.accessToken), expiresAt: null }),
  },
];

/** The first usable OAuth token among the credential files. */
export async function readToken(): Promise<TokenResult> {
  const problems: string[] = [];
  for (const { source, name, path, read } of CREDENTIAL_FILES) {
    if (!existsSync(path)) {
      problems.push(`${name}: no file at ${path}`);
      continue;
    }
    try {
      const { token, expiresAt } = read(asObject(await Bun.file(path).json()) ?? {});
      if (!token) problems.push(`${name}: no access token in ${path}`);
      else if (expiresAt && expiresAt < Date.now()) problems.push(`${name}: token expired at ${new Date(expiresAt).toLocaleString()}`);
      else {
        const expires = expiresAt ? new Date(expiresAt).toLocaleString() : 'not stated';
        debug('Authentication', () => ({ Source: source, File: path, Token: tokenPreview(token), Expires: expires }));
        return { token, source };
      }
    } catch (error) {
      problems.push(`${name}: could not read ${path}: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
  }
  throw new Error(['No valid OAuth token found.', ...problems.map(p => `  ${p}`)].join('\n'));
}
