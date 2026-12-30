"""Décodage minimal des paquets Unreal « zen » : en-tête, imports, exports et propriétés étiquetées."""
import struct


class Reader:
    def __init__(self, d, p=0): self.d, self.p = d, p
    def un(self, fmt):
        v = struct.unpack_from('<' + fmt, self.d, self.p); self.p += struct.calcsize('<' + fmt); return v
    def u8(self): return self.un('B')[0]
    def i32(self): return self.un('i')[0]
    def u32(self): return self.un('I')[0]
    def i64(self): return self.un('q')[0]
    def raw(self, n): self.p += n; return self.d[self.p - n:self.p]
    def string(self):
        n = self.i32()
        return self.raw(n).decode('latin1').rstrip('\0') if n >= 0 else self.raw(-2 * n).decode('utf-16-le').rstrip('\0')


NUMBERS = {'IntProperty': 'i', 'FloatProperty': 'f', 'DoubleProperty': 'd', 'UInt32Property': 'I', 'Int64Property': 'q', 'UInt64Property': 'Q',
           'Int16Property': 'h', 'UInt16Property': 'H', 'Int8Property': 'b'}
# Structures écrites en binaire brut.
RAW = {'Vector': '3d', 'Rotator': '3d', 'Quat': '4d', 'LinearColor': '4f', 'Color': '4B', 'Guid': '4I', 'IntPoint': '2i', 'Vector2D': '2d', 'Vector4': '4d', 'Box': '6dB'}


class Package:
    def __init__(self, data):
        self.d = data
        f = struct.unpack_from('<15I', data, 0)
        self.header, _, imports, exports, bundles, names = f[1], f[6], f[7], f[8], f[9], f[12]
        r = Reader(data, 60)
        self.names = self._names(r)
        r.raw(r.i64())  # bourrage
        size = r.i64()
        self.bulk = [struct.unpack_from('<qqqI', data, r.p + i * 32) for i in range(size // 32)]
        r = Reader(data, names)
        self.packages = self._names(r)
        self.packages = [n + (f'_{k - 1}' if k else '') for n, k in zip(self.packages, [r.i32() for _ in self.packages])]
        self.imports = [struct.unpack_from('<Q', data, p)[0] for p in range(imports, exports, 8)]
        self.exports = []
        for p in range(exports, f[13] - 71, 72):
            off, size, ni, nn, outer, cls, _, tpl = struct.unpack_from('<QQIIQQQQ', data, p)
            self.exports.append(dict(off=self.header + off, size=size, name=self._name(ni, nn), cls=cls, outer=outer, tpl=tpl))

    def _name(self, i, n): return self.names[i & 0x3fffffff] + (f'_{n - 1}' if n else '')

    @staticmethod
    def _names(r):
        n = r.u32()
        if not n: return []
        r.raw(12 + 8 * n)
        out = []
        for a, b in [r.raw(2) for _ in range(n)]:
            ln = (a & 0x7f) << 8 | b
            out.append(r.raw(2 * ln).decode('utf-16-le') if a & 0x80 else r.raw(ln).decode('latin1'))
        return out

    def package_of(self, v):
        """Chemin du paquet visé par une valeur d'import, ou None (moteur, export local)."""
        return self.packages[(v & 0x3fffffffffffffff) >> 32] if v >> 62 == 2 else None

    def ref(self, i):
        if i == 0: return None
        return i - 1 if i > 0 else self.package_of(self.imports[-i - 1])

    def fname(self, r): return self._name(*r.un('II'))

    def _type(self, r):
        n = self.fname(r)
        return (n, *[self._type(r) for _ in range(r.i32())])

    def props(self, r, top=False):
        if top: r.u8()
        out = {}
        while (name := self.fname(r)) != 'None':
            t, size, flags = self._type(r), r.i32(), r.u8()
            index = r.i32() if flags & 1 else 0
            if flags & 2: r.raw(16)
            if flags & 4: r.raw(2 if r.u8() & 2 else 0)
            end = r.p + size
            if t[0] == 'BoolProperty': v = bool(flags & 8)
            else:
                try: v = self._value(r, t, flags & 16, size)
                except (struct.error, IndexError, KeyError): v = None
            r.p = end
            out[f'{name}[{index}]' if index else name] = v
        return out

    def _value(self, r, t, native, size):
        k = t[0]
        if k in NUMBERS: return r.un(NUMBERS[k])[0]
        if k == 'ByteProperty': return self.fname(r) if len(t) > 1 and size != 1 else r.u8()
        if k in ('NameProperty', 'EnumProperty'): return self.fname(r)
        if k == 'ObjectProperty': return self.ref(r.i32())
        if k == 'StrProperty': return r.string()
        if k == 'BoolProperty': return bool(r.u8())
        if k == 'StructProperty':
            kind = t[1][0]
            if kind in RAW: return r.un(RAW[kind])
            return None if native else self.props(r)
        if k == 'ArrayProperty': return [self._value(r, t[1], native, 8) for _ in range(r.i32())]
        return None

    def main(self, name=None):
        """Export principal (celui qui porte le nom du paquet) : propriétés et lecteur placé juste après."""
        e = next((e for e in self.exports if e['name'].lower() == name.lower()), None) if name else self.exports[0]
        r = Reader(self.d, e['off'])
        return self.props(r, True), r, e
