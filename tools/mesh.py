"""Lecture des niveaux de détail d'un StaticMesh cuit (Unreal 5.6)."""
import numpy as np


def _bulk(r, dtype, width):
    size, count = r.un('2i')
    return np.frombuffer(r.raw(size * count), dtype).reshape(-1, width) if size * count else np.zeros((0, width), dtype)


def _indices(r):
    wide = r.u32()
    out = _bulk(r, np.uint32 if wide else np.uint16, 1).ravel()
    r.u32()
    return out


def lods(package, name):
    """[(matériaux), [{pos, uv: [...], normal, color, index, sections}]] ; positions en centimètres, repère du jeu."""
    v, r, _ = package.main(name)
    if r.i32(): r.raw(16)
    r.raw(2 + 12 + 16)
    r.raw(4 * r.i32())
    out = []
    for _ in range(r.i32()):
        strip = r.raw(2)[1]
        sections = [r.un('10i')[:3] for _ in range(r.i32())]
        r.raw(4 + 56)
        cooked_out, inline, _ = r.un('3I')
        if cooked_out: continue
        if not inline: raise ValueError('niveau de détail hors du paquet')
        strip = r.raw(2)[1]
        r.un('2i'); pos = _bulk(r, np.float32, 3)
        r.raw(2)
        channels, count, full, precise = r.un('4I')
        tangents = _bulk(r, np.int16 if precise else np.int8, 8)
        uv = _bulk(r, np.float32 if full else np.float16, 2 * channels) if channels else np.zeros((count, 0))
        if len(uv) != count: uv = uv.reshape(count, -1)
        r.raw(2)
        _, colors = r.un('2i')
        color = _bulk(r, np.uint8, 4) if colors else None
        index = _indices(r)
        if not strip & 4: _indices(r)
        _indices(r)
        if not strip & 4: _indices(r)
        if not strip & 8: _bulk(r, np.uint8, 1)
        for _ in range(len(sections) + 1): r.raw(4 * r.i32()); r.raw(4 * r.i32()); r.raw(4)
        r.un('3I')
        z = tangents[:, 4:7].astype(np.float32)
        out.append(dict(pos=pos, uv=[uv[:, 2 * i:2 * i + 2].astype(np.float32) for i in range(channels)],
                        normal=z / np.maximum(np.linalg.norm(z, axis=1, keepdims=True), 1e-6), color=color, index=index, sections=sections))
    return [m['MaterialInterface'] for m in v.get('StaticMaterials', [])], out
