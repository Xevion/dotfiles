import { realpathSync } from 'fs';
import { basename } from 'path';

/**
 * The version of the Claude Code installed here. Its launcher is a link to a file named
 * after the version, so the answer follows every update with no process to run.
 */
export function claudeCodeVersion(launcher: string | null = Bun.which('claude')): string | null {
  if (!launcher) return null;
  try {
    const name = basename(realpathSync(launcher));
    return /^\d+\.\d+\.\d+$/.test(name) ? name : null;
  } catch {
    return null;
  }
}

/**
 * Identifies requests the way the installed Claude Code does when run from a terminal,
 * since they use its token against its own endpoints. Empty when no install is found,
 * which leaves the runtime's default in place.
 */
export function clientHeaders(version: string | null = claudeCodeVersion()): Record<string, string> {
  return version ? { 'User-Agent': `claude-cli/${version} (external, cli)` } : {};
}
