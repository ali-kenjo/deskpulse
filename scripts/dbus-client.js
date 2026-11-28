#!/usr/bin/gjs -m
// Dev tool: subscribe to the daemon and print what arrives.
//   gjs -m scripts/dbus-client.js [seconds] [topics,comma,separated] [audio]
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const [secs = '4', topicArg = 'cpu,ram,gpu,net', audio = ''] = ARGV;
const NAME = 'io.github.ali_kenjo.Deskpulse1';
const PATH = '/io/github/ali_kenjo/Deskpulse1';
const conn = Gio.DBus.session;
const loop = new GLib.MainLoop(null, false);
const counts = {};

conn.signal_subscribe(NAME, NAME, null, PATH, null, Gio.DBusSignalFlags.NONE, (c, s, p, i, name, params) => {
    counts[name] = (counts[name] ?? 0) + 1;
    if (counts[name] > 2 && name !== 'Snapshot') return;
    if (counts[name] > 2) return;
    const text = params.print(false);
    print(`${name}: ${text.length > 700 ? `${text.slice(0, 700)}…` : text}`);
});

const call = (method, args, sig) => conn.call_sync(NAME, PATH, NAME, method, args, sig ? new GLib.VariantType(sig) : null, Gio.DBusCallFlags.NONE, 5000, null);
const opts = {
    topics: new GLib.Variant('as', topicArg.split(',').filter(Boolean)),
    expanded: new GLib.Variant('as', GLib.getenv('EXPANDED') === '0' ? [] : ['cpu', 'ram', 'gpu', 'net']),
    interval_ms: new GLib.Variant('u', 1000),
};
if (audio) {
    opts.audio_source = new GLib.Variant('s', audio === 'on' ? 'default' : audio);
    opts.audio_bands = new GLib.Variant('u', Number(GLib.getenv('BANDS') ?? 24));
    opts.audio_stereo = new GLib.Variant('b', GLib.getenv('STEREO') !== '0');
    opts.audio_fps = new GLib.Variant('u', Number(GLib.getenv('FPS') ?? 60));
}
const id = call('Subscribe', new GLib.Variant('(a{sv})', [opts]), '(s)').deepUnpack()[0];
print(`subscribed as ${id}`);
print(`capabilities: ${Object.keys(call('GetCapabilities', null, '(a{sv})').deepUnpack()[0]).length} entries`);
GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, Number(secs), () => {
    const h = call('GetHistory', new GLib.Variant('(su)', ['cpu.usage', 60]), '(a(xd))').deepUnpack()[0];
    print(`history cpu.usage: ${h.length} points`);
    print(`signal counts: ${JSON.stringify(counts)}`);
    call('Unsubscribe', new GLib.Variant('(s)', [id]), null);
    loop.quit();
    return GLib.SOURCE_REMOVE;
});
loop.run();
