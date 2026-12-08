export type JugShape = 'round' | 'slim';
export type ScrollStage = 'uncap' | 'pour' | 'seal' | 'system';

export type StationModuleId = 'pos' | 'dashboard' | 'calendar' | 'inventory';

export interface StationModuleItem {
  id: StationModuleId;
  name: string;
  summary: string;
}

export const WATER_STYLE = {
  waterHex: '#38BDF8',
  highlightHex: '#BAE6FD',
} as const;

export const STATION_MODULES: StationModuleItem[] = [
  {
    id: 'pos',
    name: 'Point of Sale',
    summary: 'Fast refills, packages & daily checkout.',
  },
  {
    id: 'dashboard',
    name: 'Dashboard',
    summary: 'Live sales & stock trends for the Owner.',
  },
  {
    id: 'calendar',
    name: 'Activity Calendar',
    summary: 'Scheduled tasks & station logs.',
  },
  {
    id: 'inventory',
    name: 'Inventory',
    summary: 'Real-time container & supply balances.',
  },
];

/**
 * Points back to the Hydrop Deepo Management System root on the same origin.
 */
export const STATION_INFO = {
  brandName: 'Hydrop Deepo',
  tagline: 'Pure Water, Refilled Right.',
  appUrl: '/',
  ctaLabel: 'Open Hydrop Deepo',
} as const;
