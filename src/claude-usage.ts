/**
 * claude-usage: Claude account limits against an even weekly plan, with local
 * token-based estimates. Also the Claude Code hook that feeds the token log.
 */

import { Argument, Command, InvalidArgumentError, Option } from 'commander';
import { HISTORY_DEFAULT_DAYS, runHistory, type HistoryOptions } from './claude-usage/commands/history.ts';
import { runHook } from './claude-usage/commands/hook.ts';
import { runGraph } from './claude-usage/commands/graph.ts';
import { runIngest } from './claude-usage/commands/ingest.ts';
import { runOverlay } from './claude-usage/commands/overlay.ts';
import { runPlan, type PlanOptions } from './claude-usage/commands/plan.ts';
import { runRefresh } from './claude-usage/commands/refresh.ts';
import { main } from './claude-usage/commands/show.ts';
import { TIERS, type Tier } from './claude-usage/graphics.ts';
import { options } from './claude-usage/options.ts';
import { STRATEGIES, type Strategy } from './claude-usage/plan.ts';

function positiveInt(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new InvalidArgumentError('expected a positive whole number');
  return n;
}

function cli(): Command {
  const program = new Command('claude-usage')
    .description('Claude account limits against an even weekly plan, with local token-based estimates.')
    .option('-v, --verbose', 'print the requests and raw responses')
    .option('--legacy', 'read the limits from a one-token message probe instead of the usage endpoint')
    .hook('preAction', (_root, cmd) => {
      const opts = cmd.optsWithGlobals();
      options.verbose = Boolean(opts.verbose);
      options.legacy = Boolean(opts.legacy);
    })
    .action(() => main());

  program
    .command('overlay')
    .description('the table as a panel over the screen piped in on stdin (kitty --stdin-source=@screen)')
    .action(() => runOverlay());

  program
    .command('graph')
    .description('chart of this week against the expected pace')
    .addOption(new Option('--render <tier>', 'how to draw it (default: what the terminal supports)').choices(TIERS))
    .action((opts: { render?: Tier }) => runGraph(opts));

  program
    .command('plan')
    .description('what each way of spending the held limit resets would do; name one to save it')
    .addArgument(new Argument('[strategy]', 'the plan to save').choices(STRATEGIES))
    .option('--note <text>', 'a note to keep with the plan')
    .option('--clear', 'forget the saved plan')
    .action((strategy: Strategy | undefined, opts: PlanOptions) => runPlan(strategy, opts));

  program
    .command('hook')
    .description('Claude Code hook: log the tokens of the session named on stdin; prints nothing')
    .action(() => runHook());

  program.command('refresh', { hidden: true }).action(() => runRefresh());

  program
    .command('ingest')
    .description('backfill the log from every transcript and session archive on disk')
    .action(() => runIngest());

  program
    .command('history')
    .description('logged spend at API prices')
    .addOption(new Option('--by <group>', 'how to group').choices(['day', 'week', 'model', 'project']).default('day'))
    .option('--days <n>', 'how far back to look', positiveInt, HISTORY_DEFAULT_DAYS)
    .option('--all', 'everything in the log')
    .action((opts: HistoryOptions) => runHistory(opts));

  return program;
}

if (import.meta.main) {
  cli().parseAsync().catch(error => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
