/** Identity constants. Rename the product here (one edit per component). */
export const PRODUCT = 'Deskpulse';
export const UUID = 'deskpulse@ali-kenjo.github.io';
export const SCHEMA_ID = 'org.gnome.shell.extensions.deskpulse';
export const BUS_NAME = 'io.github.ali_kenjo.Deskpulse1';
export const OBJECT_PATH = '/io/github/ali_kenjo/Deskpulse1';
export const INTERFACE_NAME = 'io.github.ali_kenjo.Deskpulse1';
export const DIR_NAME = 'deskpulse';
export const DING_APP_ID = 'com.rastersoft.ding';
export const GETTEXT_DOMAIN = 'deskpulse';

export const WIDGET_TYPES = ['cpu', 'ram', 'gpu', 'clock', 'visualizer', 'network'] as const;
export type WidgetType = typeof WIDGET_TYPES[number];

export const GRID_DEFAULT = 8;
