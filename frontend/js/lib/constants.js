// Shared configuration, independent from UI and browser storage.
export const BACKUP_SCHEMA_VERSION = 3;
export const APP_VERSION = '1.0.0';
export const ACQUISITIONS = {
  MANUAL_BUY: '自行買進', RECURRING_INVESTMENT: '定期定額',
  DIVIDEND_REINVESTMENT: '股息再投入', STOCK_DIVIDEND: '配股',
};
export const TREND_EVENT_MARKER_SETTINGS = [
  { id: 'showNewStockMarker', label: '新買股票' },
  { id: 'showManualBuyMarker', label: '自行買進', type: 'MANUAL_BUY' },
  { id: 'showRecurringInvestmentMarker', label: '定期定額', type: 'RECURRING_INVESTMENT' },
  { id: 'showDividendReinvestmentMarker', label: '股息再投入', type: 'DIVIDEND_REINVESTMENT' },
  { id: 'showStockDividendMarker', label: '配股', type: 'STOCK_DIVIDEND' },
];
export const TAIPEI_TIME_ZONE = 'Asia/Taipei';
export const MARKET_DATA_READY_MINUTES = 17 * 60 + 30;
export const MARKET_RETRY_BASE_MINUTES = 5;
