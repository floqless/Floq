export const MINIMUM_TERMINAL_COLS = 2;
export const MINIMUM_TERMINAL_ROWS = 1;
export const DEFAULT_TERMINAL_SCROLLBAR_WIDTH = 14;

export interface TerminalFitInput {
    containerWidth: number;
    containerHeight: number;
    paddingTop?: number;
    paddingRight?: number;
    paddingBottom?: number;
    paddingLeft?: number;
    cellWidth: number;
    cellHeight: number;
    scrollbarWidth?: number;
    devicePixelRatio?: number;
}

export interface TerminalDimensions {
    cols: number;
    rows: number;
}

/**
 * Computes terminal cols/rows that fit strictly inside the visible container area,
 * accounting for padding, scrollbar gutter, and xterm DomRenderer DPR rounding.
 */
export function proposeTerminalDimensions(input: TerminalFitInput): TerminalDimensions | undefined {
    const {
        containerWidth,
        containerHeight,
        paddingTop = 0,
        paddingRight = 0,
        paddingBottom = 0,
        paddingLeft = 0,
        cellWidth,
        cellHeight,
        scrollbarWidth = DEFAULT_TERMINAL_SCROLLBAR_WIDTH,
        devicePixelRatio = 1,
    } = input;

    if (
        !Number.isFinite(containerWidth) ||
        !Number.isFinite(containerHeight) ||
        !Number.isFinite(cellWidth) ||
        !Number.isFinite(cellHeight) ||
        containerWidth <= 0 ||
        containerHeight <= 0 ||
        cellWidth <= 0 ||
        cellHeight <= 0
    ) {
        return undefined;
    }

    const padHor = Math.max(0, Math.floor(paddingLeft)) + Math.max(0, Math.floor(paddingRight));
    const padVer = Math.max(0, Math.floor(paddingTop)) + Math.max(0, Math.floor(paddingBottom));
    const gutter = Number.isFinite(scrollbarWidth) ? Math.max(0, Math.ceil(scrollbarWidth)) : DEFAULT_TERMINAL_SCROLLBAR_WIDTH;
    const availableWidth = Math.max(0, Math.floor(containerWidth) - padHor - gutter);
    const availableHeight = Math.max(0, Math.floor(containerHeight) - padVer);
    const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;

    let cols = Math.max(MINIMUM_TERMINAL_COLS, Math.floor(availableWidth / cellWidth));
    let rows = Math.max(MINIMUM_TERMINAL_ROWS, Math.floor(availableHeight / cellHeight));

    // xterm's DomRenderer rounds css.canvas size via Math.round(cell * dpr * count) / dpr.
    while (cols > MINIMUM_TERMINAL_COLS && Math.round(cellWidth * dpr * cols) / dpr > availableWidth) {
        cols -= 1;
    }
    while (rows > MINIMUM_TERMINAL_ROWS && Math.round(cellHeight * dpr * rows) / dpr > availableHeight) {
        rows -= 1;
    }

    return { cols, rows };
}

export function shouldSendTerminalResize(
    sent: { ws: unknown; cols: number; rows: number } | null,
    ws: unknown,
    cols: number,
    rows: number,
): boolean {
    return !sent || sent.ws !== ws || sent.cols !== cols || sent.rows !== rows;
}
