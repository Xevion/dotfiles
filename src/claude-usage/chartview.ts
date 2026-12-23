import { Resvg, initWasm } from '@resvg/resvg-wasm';
// @ts-ignore: the path of a file embedded in the binary, which has no type
import wasmPath from '../../node_modules/@resvg/resvg-wasm/index_bg.wasm' with { type: 'file' };
import { GUTTER, framed, plotCells, plotSvg } from './chart.ts';
import { imageEscape, straightAlpha, type Bitmap, type Tier } from './graphics.ts';
import type { Trace } from './trace.ts';

export const PLOT_ROWS = 9;
export const MIN_PLOT_ROWS = 4;
export const CHART_IMAGE_ID = 7421;
// Pixels drawn per cell; the terminal scales the image to the cells it covers.
const CELL_PX = { width: 20, height: 40 };

let ready: Promise<void> | null = null;

async function rasterize(svg: string): Promise<Bitmap> {
  ready ??= Bun.file(wasmPath as string).arrayBuffer().then(wasm => initWasm(wasm));
  await ready;
  // Both live in wasm memory, which nothing else reclaims while an overlay keeps redrawing.
  const renderer = new Resvg(svg);
  const image = renderer.render();
  try {
    return { width: image.width, height: image.height, rgba: straightAlpha(image.pixels) };
  } finally {
    image.free();
    renderer.free();
  }
}

export interface ChartBlock {
  lines: string[];
  /** For the pixel tier: what to write with the cursor at `row`, `col` of the block. */
  image: { escape: string; row: number; col: number } | null;
}

/** The chart `cols` wide in all. A failed image falls back to octants. */
export async function chartBlock(trace: Trace, cols: number, tier: Tier, rows: number = PLOT_ROWS): Promise<ChartBlock> {
  const plotCols = Math.max(10, cols - GUTTER);
  if (tier === 'pixels') {
    try {
      const image = await rasterize(plotSvg(trace, plotCols * CELL_PX.width, rows * CELL_PX.height));
      const blank = Array<string>(rows).fill(' '.repeat(plotCols));
      return {
        lines: framed(trace, blank, plotCols),
        image: { escape: imageEscape(image, { id: CHART_IMAGE_ID, cols: plotCols, rows }), row: 0, col: GUTTER },
      };
    } catch {
      tier = 'octant';
    }
  }
  return { lines: framed(trace, plotCells(trace, plotCols, rows, tier), plotCols), image: null };
}
