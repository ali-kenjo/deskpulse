/** Asynchronous image decoding helpers (never block the shell on image files). */
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';

/** Decode an image file scaled to w×h off the main thread. Resolves null on any failure. */
export function decodeScaled(path: string, w: number, h: number, cancel: Gio.Cancellable | null = null): Promise<GdkPixbuf.Pixbuf | null> {
    return new Promise(resolve => {
        const file = Gio.File.new_for_path(path);
        file.read_async(GLib.PRIORITY_LOW, cancel, (_f, res) => {
            try {
                const stream = file.read_finish(res);
                GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(stream, w, h, false, cancel, (_o, r2) => {
                    try {
                        resolve(GdkPixbuf.Pixbuf.new_from_stream_finish(r2));
                    } catch {
                        resolve(null);
                    }
                    stream.close_async(GLib.PRIORITY_LOW, null, null);
                });
            } catch {
                resolve(null);
            }
        });
    });
}

/** RGB bytes (3 per pixel) of a pixbuf. */
export function rgbBytes(pb: GdkPixbuf.Pixbuf): Uint8Array {
    const w = pb.get_width();
    const h = pb.get_height();
    const nc = pb.get_n_channels();
    const rs = pb.get_rowstride();
    const px = pb.get_pixels();
    const out = new Uint8Array(w * h * 3);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const si = y * rs + x * nc;
            const di = (y * w + x) * 3;
            out[di] = px[si] ?? 0;
            out[di + 1] = px[si + 1] ?? 0;
            out[di + 2] = px[si + 2] ?? 0;
        }
    }
    return out;
}
