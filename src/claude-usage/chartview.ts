import { Resvg, initWasm } from '@resvg/resvg-wasm';
// @ts-ignore: the path of a file embedded in the binary, which has no type
import wasmPath from '../../node_modules/@resvg/resvg-wasm/index_bg.wasm' with { type: 'file' };
import { FOOT_LINES, GUTTER, framed, plotCells, plotSvg, type Trace } from './chart.ts';
import { imageEscape, type Tier } from './graphics.ts';

export const PLOT_ROWS = 9;
export const CHART_IMAGE_ID = 7421;
// Pixels drawn per cell; the terminal scales the image to the cells it covers.
const CELL_PX = { width: 20, height: 40 };

let ready: Promise<void> | null = null;

async function rasterize(svg: string): Promise<Uint8Array> {
  ready ??= Bun.file(wasmPath as string).arrayBuffer().then(wasm => initWasm(wasm));
  await ready;
  return new Resvg(svg).render().asPng();
}

export interface ChartBlock {
  lines: string[];
  /** For the pixel tier: what to write with the cursor at `row`, `col` of the block. */
  image: { escape: string; row: number; col: number } | null;
}

export const CHART_LINES = PLOT_ROWS + FOOT_LINES;

/** The chart `cols` wide in all. A failed image falls back to octants. */
export async function chartBlock(trace: Trace, cols: number, tier: Tier): Promise<ChartBlock> {
  const plotCols = Math.max(10, cols - GUTTER);
  if (tier === 'pixels') {
    try {
      const png = await rasterize(plotSvg(trace, plotCols * CELL_PX.width, PLOT_ROWS * CELL_PX.height));
      const blank = Array<string>(PLOT_ROWS).fill(' '.repeat(plotCols));
      return {
        lines: framed(trace, blank, plotCols),
        image: { escape: imageEscape(png, { id: CHART_IMAGE_ID, cols: plotCols, rows: PLOT_ROWS }), row: 0, col: GUTTER },
      };
    } catch {
      tier = 'octant';
    }
  }
  return { lines: framed(trace, plotCells(trace, plotCols, PLOT_ROWS, tier), plotCols), image: null };
}
