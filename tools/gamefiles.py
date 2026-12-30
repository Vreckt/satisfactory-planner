"""Lecture seule des archives IoStore (.utoc/.ucas) du jeu installé. Rien n'est téléchargé : le décompresseur est celui du jeu."""
import ctypes, os, struct
from pathlib import Path


class Archive:
    def __init__(self, game):
        game = Path(game)
        paks = game / 'FactoryGame/Content/Paks'
        dlls = game / 'Engine/Binaries/Win64'
        os.add_dll_directory(str(dlls))
        core = ctypes.CDLL(str(dlls / 'FactoryGameSteam-Core-Win64-Shipping.dll'))
        self._oodle = getattr(core, '?Decompress@FOodleDataCompression@@YA_NPEAX_JPEBX1@Z')
        self._oodle.restype = ctypes.c_bool
        self._oodle.argtypes = [ctypes.c_char_p, ctypes.c_int64, ctypes.c_char_p, ctypes.c_int64]
        toc = (paks / 'FactoryGame-Windows.utoc').read_bytes()
        size, count, blocks, _, methods, mlen, self.block, _, _ = struct.unpack_from('<9I', toc, 20)
        flags, seeds, _, nohash = struct.unpack_from('<B3xIQI', toc, 80)
        o = size
        self.ids = {toc[o + i * 12:o + i * 12 + 12]: i for i in range(count)}
        o += count * 12
        self.spans = [(int.from_bytes(toc[p:p + 5], 'big'), int.from_bytes(toc[p + 5:p + 10], 'big')) for p in range(o, o + count * 10, 10)]
        o += count * 10 + (seeds + nohash) * 4
        self.blocks = [(int.from_bytes(toc[p:p + 5], 'little'), int.from_bytes(toc[p + 5:p + 8], 'little'),
                        int.from_bytes(toc[p + 8:p + 11], 'little'), toc[p + 11]) for p in range(o, o + blocks * 12, 12)]
        o += blocks * 12 + methods * mlen
        if flags & 4:  # signé
            n, = struct.unpack_from('<I', toc, o)
            o += 4 + 2 * n + blocks * 20
        self.files = {}
        self._index(toc, o)
        self._ucas = open(paks / 'FactoryGame-Windows.ucas', 'rb')

    def _index(self, d, o):
        def string():
            nonlocal o
            n, = struct.unpack_from('<i', d, o); o += 4
            raw = d[o:o + n] if n >= 0 else d[o:o - 2 * n]
            o += len(raw)
            return raw.decode('latin1' if n >= 0 else 'utf-16-le').rstrip('\0')
        def table(fmt):
            nonlocal o
            n, = struct.unpack_from('<I', d, o); o += 4
            s = struct.calcsize(fmt)
            out = [struct.unpack_from(fmt, d, o + i * s) for i in range(n)]
            o += n * s
            return out
        root = string().replace('../../../', '')
        dirs, files = table('<4I'), table('<3I')
        n, = struct.unpack_from('<I', d, o); o += 4
        names = [string() for _ in range(n)]
        NONE = 0xffffffff
        stack = [(0, root)]
        while stack:
            i, path = stack.pop()
            _, child, _, f = dirs[i]
            while f != NONE:
                name, nxt, data = files[f]
                self.files[path + names[name]] = data
                f = nxt
            while child != NONE:
                stack.append((child, path + names[dirs[child][0]] + '/'))
                child = dirs[child][2]

    def chunk(self, i):
        start, length = self.spans[i]
        first, last = start // self.block, (start + length - 1) // self.block
        out = []
        for off, comp, size, method in self.blocks[first:last + 1]:
            self._ucas.seek(off)
            raw = self._ucas.read(comp)
            if method:
                buf = ctypes.create_string_buffer(size + 64)
                if not self._oodle(buf, size, raw, comp):
                    raise ValueError('bloc illisible')
                raw = buf.raw[:size]
            out.append(raw[:size])
        skip = start % self.block
        return b''.join(out)[skip:skip + length]

    def read(self, path):
        return self.chunk(self.files[path])
