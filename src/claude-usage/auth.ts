import { existsSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';

export const CLAUDE_CODE_PATH = join(homedir(), '.claude', '.credentials.json');
export const OPENCODE_PATH = join(homedir(), '.local', 'share', 'opencode', 'auth.json');

export interface ClaudeCodeCredentials {
  claudeAiOauth?: {
    accessToken?: string;
  };
}

export interface OpenCodeAuth {
  anthropic?: {
    type: string;
    access?: string;
    refresh?: string;
    expires?: number;
  };
}

export interface TokenResult {
  token: string;
  source: 'claude-code' | 'opencode';
  expiresAt?: number;
}

/**
 * Read OAuth token from credentials files (checks both Claude Code and OpenCode)
 */
export async function readToken(): Promise<TokenResult> {
  const errors: string[] = [];
  
  // Try OpenCode first (likely to be more up-to-date)
  if (existsSync(OPENCODE_PATH)) {
    try {
      const fileContent = Bun.file(OPENCODE_PATH);
      const auth: OpenCodeAuth = await fileContent.json() as OpenCodeAuth;
      
      const token = auth.anthropic?.access;
      if (token) {
        const expiresAt = auth.anthropic?.expires;
        
        // Check if token is expired
        if (expiresAt && expiresAt < Date.now()) {
          errors.push(`OpenCode token found but expired (expired at ${new Date(expiresAt).toLocaleString()})`);
        } else {
          return {
            token,
            source: 'opencode',
            expiresAt
          };
        }
      } else {
        errors.push(`OpenCode auth file exists but no Anthropic access token found`);
      }
    } catch (error) {
      errors.push(`Failed to read OpenCode auth: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
  }
  
  // Try Claude Code
  if (existsSync(CLAUDE_CODE_PATH)) {
    try {
      const fileContent = Bun.file(CLAUDE_CODE_PATH);
      const credentials: ClaudeCodeCredentials = await fileContent.json() as ClaudeCodeCredentials;
      
      const token = credentials.claudeAiOauth?.accessToken;
      if (token) {
        return {
          token,
          source: 'claude-code'
        };
      } else {
        errors.push('Claude Code credentials file exists but no access token found');
      }
    } catch (error) {
      errors.push(`Failed to read Claude Code credentials: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
  }
  
  // No valid tokens found
  const errorMsg = [
    'No valid OAuth token found.',
    '',
    'Checked locations:',
    `  • OpenCode: ${OPENCODE_PATH}`,
    `  • Claude Code: ${CLAUDE_CODE_PATH}`,
  ];
  
  if (errors.length > 0) {
    errorMsg.push('', 'Details:');
    errors.forEach(err => errorMsg.push(`  • ${err}`));
  }
  
  throw new Error(errorMsg.join('\n'));
}
