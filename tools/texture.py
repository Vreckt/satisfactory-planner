"""Lecture d'une texture cuite : renvoie une image Pillow par couche."""
import io, struct
from PIL import Image

FOURCC = {'PF_DXT1': (b'DXT1', 8), 'PF_DXT5': (b'DXT5', 16), 'PF_BC4': (b'ATI1', 8), 'PF_BC5': (b'ATI2', 16)}
DXGI = {'PF_BC7': (98, 16), 'PF_BC6H': (95, 16)}


def _dds(fmt, w, h, data):
    extra = b''
    if fmt in FOURCC: four, block = FOURCC[fmt]
    else: (dxgi, block), four = DXGI[fmt], b'DX10'; extra = struct.pack('<5I', dxgi, 3, 0, 1, 0)
    size = max(1, (w + 3) // 4) * max(1, (h + 3) // 4) * block
    head = struct.pack('<4s7I44x', b'DDS ', 124, 0x81007, h, w, size, 0, 0) + struct.pack('<2I4s5I', 32, 4, four, 0, 0, 0, 0, 0) + struct.pack('<5I', 0x1000, 0, 0, 0, 0)
    return Image.open(io.BytesIO(head + extra + data[:size])).copy(), size


def read(archive, path, most=1024):
    """Première définition ne dépassant pas `most` pixels de côté."""
    from uasset import Package
    file = 'FactoryGame/Content/' + path[6:]
    k = Package(archive.read(file + '.uasset'))
    _, r, e = k.main(path.split('/')[-1])
    # Les données de plateforme commencent par largeur, hauteur, drapeaux, puis le nom du format.
    at = k.d.index(b'PF_', r.p) - 4
    w, h, packed = struct.unpack_from('<3I', k.d, at - 12)
    r.p = at
    fmt = r.string()
    if packed & (1 << 30): r.raw(8)
    layers = packed & 0x3fffffff
    r.i32()
    bulk = archive.read(file + '.ubulk') if file + '.ubulk' in archive.files else b''
    for _ in range(r.i32()):
        off, _, size, flags = k.bulk[r.i32()]
        data = r.raw(size) if flags & 0x40 else bulk[off:off + size]  # petites définitions : dans le paquet même
        mw, mh, md = r.un('3i')
        if max(mw, mh) > most: continue
        n = max(layers, md, 1)
        out = []
        for i in range(n):
            part = data[i * (len(data) // n):(i + 1) * (len(data) // n)]
            if fmt == 'PF_B8G8R8A8': out.append(Image.frombytes('RGBA', (mw, mh), part, 'raw', 'BGRA'))
            elif fmt == 'PF_G8': out.append(Image.frombytes('L', (mw, mh), part))
            else: out.append(_dds(fmt, mw, mh, part)[0])
        return fmt, (w, h), out
    raise ValueError('aucune définition')

