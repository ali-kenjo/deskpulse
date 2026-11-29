// Developer-only: screenshots and a tiny control bus for the nested test session.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import Meta from 'gi://Meta';
import St from 'gi://St';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const XML = `<node>
  <interface name="local.deskpulse.Devtools">
    <method name="Screenshot"><arg type="s" direction="in" name="path"/><arg type="b" direction="out" name="ok"/></method>
    <method name="Tree"><arg type="s" direction="out" name="text"/></method>
    <method name="Click"><arg type="d" direction="in" name="x"/><arg type="d" direction="in" name="y"/></method>
    <method name="Move"><arg type="d" direction="in" name="x"/><arg type="d" direction="in" name="y"/></method>
    <method name="Press"><arg type="d" direction="in" name="x"/><arg type="d" direction="in" name="y"/></method>
    <method name="Release"><arg type="d" direction="in" name="x"/><arg type="d" direction="in" name="y"/></method>
    <method name="Eval"><arg type="s" direction="in" name="code"/><arg type="s" direction="out" name="result"/></method>
  </interface>
</node>`;

export default class Devtools extends Extension {
    enable() {
        this._impl = Gio.DBusExportedObject.wrapJSObject(XML, this);
        this._impl.export(Gio.DBus.session, '/local/deskpulse/Devtools');
        this._own = Gio.bus_own_name_on_connection(Gio.DBus.session, 'local.deskpulse.Devtools', Gio.BusNameOwnerFlags.NONE, null, null);
    }

    disable() {
        this._impl?.unexport();
        Gio.bus_unown_name(this._own);
    }

    Screenshot(path) {
        const shot = new Shell.Screenshot();
        const file = Gio.File.new_for_path(path);
        const stream = file.replace(null, false, Gio.FileCreateFlags.NONE, null);
        shot.screenshot(false, stream, () => {
            stream.close(null);
        });
        return true;
    }

    Tree() {
        const lines = [];
        const walk = (a, d) => {
            if (d > 8) return;
            lines.push(`${'  '.repeat(d)}${a.constructor.name} ${a.name ?? ''} ${Math.round(a.x)},${Math.round(a.y)} ${Math.round(a.width)}x${Math.round(a.height)} vis=${a.visible}`);
            for (const c of a.get_children()) walk(c, d + 1);
        };
        walk(global.window_group, 0);
        return lines.join('\n');
    }

    // Real pointer input through a virtual device, so hit-testing, grabs and signal order behave as for a user.
    _device() {
        this._vd ??= global.stage.context.get_backend().get_default_seat().create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        return this._vd;
    }

    Move(x, y) {
        this._device().notify_absolute_motion(GLib.get_monotonic_time(), x, y);
    }

    Press(x, y) {
        const d = this._device();
        d.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        d.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
    }

    Release(x, y) {
        const d = this._device();
        d.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        d.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    }

    Click(x, y) {
        this.Press(x, y);
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 80, () => {
            this.Release(x, y);
            return GLib.SOURCE_REMOVE;
        });
    }

    Eval(code) {
        try {
            // eslint-disable-next-line no-new-func
            const r = new Function('Main', 'global', 'GLib', 'Meta', 'Clutter', 'St', `return (${code});`)(Main, global, GLib, Meta, Clutter, St);
            return typeof r === 'object' && r !== null ? JSON.stringify(r) : String(r);
        } catch (e) {
            return `error: ${e}`;
        }
    }
}
