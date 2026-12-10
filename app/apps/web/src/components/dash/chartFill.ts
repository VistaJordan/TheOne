/* Whether the charts fill their card (Elise, 2026-12-10). A card whose height
   was dragged by hand gives its chart the room it has; otherwise each chart
   keeps its own height. Kept out of WidgetCharts.tsx so WidgetCard can provide
   it without pulling the chart library into the main chunk. */
import { createContext } from 'react';

export const ChartFill = createContext(false);
