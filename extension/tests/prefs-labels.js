// Builds the real settings window (extension/build/prefs.js) with one widget of every kind and fails when a
// label that has text renders empty, or a row has no title at all. Adwaita reads titles as Pango markup, so a bare
// “&” or “<” silently blanks a label; this caught "Time & Date" and eight other rows.
//   gjs -m extension/tests/prefs-labels.js            (run by scripts/check-prefs-labels.sh, needs a display)
// The shell's prefs.js resource is replaced by a small stub, so this runs outside gnome-shell.
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import System from 'system';

const here = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
const extDir = GLib.path_get_dirname(here);
const metadata = JSON.parse(new TextDecoder().decode(GLib.file_get_contents(`${extDir}/metadata.json`)[1]));

// Copy the compiled extension so the stub can stand in for resource:///…/extensions/prefs.js.
const tmp = GLib.dir_make_tmp('deskpulse-prefs-XXXXXX');
const copy = Gio.Subprocess.new(['cp', '-r', `${extDir}/build/.`, tmp], Gio.SubprocessFlags.NONE);
copy.wait_check(null);
const prefsPath = `${tmp}/prefs.js`;
const src = new TextDecoder().decode(GLib.file_get_contents(prefsPath)[1]);
const shellImport = 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
if (!src.includes(shellImport)) throw new Error(`${prefsPath} no longer imports ${shellImport}`);
GLib.file_set_contents(prefsPath, src.replace(shellImport, './__shell_prefs_stub.js'));
GLib.file_set_contents(`${tmp}/__shell_prefs_stub.js`, `
import Gio from 'gi://Gio';
import Gettext from 'gettext';
const domain = ${JSON.stringify(metadata['gettext-domain'])};
Gettext.bindtextdomain(domain, ${JSON.stringify(`${extDir}/locale`)});
export const gettext = s => Gettext.dgettext(domain, s);
export class ExtensionPreferences {
    constructor(metadata) { this.metadata = metadata; }
    getSettings() { return new Gio.Settings({schema_id: this.metadata['settings-schema']}); }
}
`);

Adw.init();
const settings = new Gio.Settings({schema_id: metadata['settings-schema']});
const types = ['cpu', 'ram', 'gpu', 'clock', 'visualizer', 'network'];
const records = types.map((type, i) => ({id: `${type}-test`, type, monitor: 'TEST-1', x: 20 + i * 10, y: 20, w: 328, h: 220, size: 'M', opts: {}}));
settings.set_string('layout-json', JSON.stringify({version: 1, setups: {test: records}, last: 'test'}));

const {default: Prefs} = await import(`file://${prefsPath}`);
const window = new Adw.PreferencesWindow();
await new Prefs({...metadata, path: extDir, dir: Gio.File.new_for_path(extDir)}).fillPreferencesWindow(window);

// Let the replies of the (absent) daemon arrive: they add rows of their own.
const loop = new GLib.MainLoop(null, false);
GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
    loop.quit();
    return GLib.SOURCE_REMOVE;
});
loop.run();

const problems = [];
let labels = 0;
let rows = 0;
const walk = (w, page) => {
    if (w instanceof Adw.PreferencesPage) page = w.name;
    if (w instanceof Adw.PreferencesRow) {
        rows++;
        if (!w.title) problems.push(`${page}: a ${w.constructor.name} has no title`);
    }
    if (w instanceof Gtk.Label && w.label) {
        labels++;
        if (!w.get_text()) problems.push(`${page}: label '${w.label}' renders empty (markup)`);
    }
    for (let c = w.get_first_child(); c; c = c.get_next_sibling()) walk(c, page);
};
walk(window, '');

const lang = GLib.getenv('LANGUAGE') || GLib.getenv('LC_ALL') || 'C';
GLib.spawn_command_line_sync(`rm -rf ${GLib.shell_quote(tmp)}`);
if (problems.length) {
    printerr(`prefs labels [${lang}]: ${problems.length} problem(s) in ${rows} rows / ${labels} labels`);
    for (const p of problems) printerr(`  FAIL ${p}`);
    System.exit(1);
}
print(`prefs labels [${lang}]: ok, ${rows} rows and ${labels} labels have visible text`);
