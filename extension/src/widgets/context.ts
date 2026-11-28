/** Services every widget gets. */
import type {DaemonClient, Json} from '../daemonClient.js';
import type {Prefs, WidgetRecord} from '../settings.js';
import type {MonitorInfo} from '../shellCompat.js';
import type {BlurService} from '../theme/blur.js';
import type {ThemeManager} from '../theme/theme.js';

export interface WidgetContext {
    prefs: Prefs;
    theme: ThemeManager;
    client: DaemonClient;
    blur: BlurService;
    /** Translate a string with the extension's gettext domain. */
    _: (s: string) => string;
    /** Static hardware info from the daemon (refreshed when capabilities change). */
    statics(): Json;
    capabilities(): Record<string, Json>;
    monitorFor(rec: WidgetRecord): MonitorInfo | null;
    /** Persist the layout after a widget changed (debounced by the layout manager). */
    saveLayout(): void;
    /** Raise this widget above its siblings. */
    raise(actor: import('gi://Clutter').default.Actor): void;
    /** Keep an expanded widget fully inside its monitor. */
    clampExpanded(rec: WidgetRecord, w: number, h: number): {x: number; y: number};
}
