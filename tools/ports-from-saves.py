"""Mesure la position des connecteurs dans des sauvegardes Satisfactory (lecture seule).

Usage : python tools/ports-from-saves.py DOSSIER_OU_FICHIER...
Une ligne raccordée à un bâtiment s'y termine exactement au connecteur : sa position, ramenée au
repère du bâtiment, donne celle du connecteur. Seule cette géométrie est affichée.
"""
import collections, json, pathlib, re, struct, sys, zlib

MAGIC = b"\xc1\x83\x2a\x9e"


def body(path):
    raw = path.read_bytes()
    p, out = raw.find(MAGIC), []
    while 0 <= p < len(raw) and raw[p:p + 4] == MAGIC:
        algo_at = p + 16
        size = struct.unpack_from("<q", raw, algo_at + 1)[0]
        start = algo_at + 1 + 32
        out.append(zlib.decompress(raw[start:start + size]))
        p = start + size
    return b"".join(out)


class Reader:
    def __init__(self, b, p): self.b, self.p = b, p
    def get(self, f):
        v = struct.unpack_from("<" + f, self.b, self.p); self.p += struct.calcsize("<" + f)
        return v if len(v) > 1 else v[0]
    def s(self):
        n = self.get("i")
        if n == 0: return ""
        if not -2000 < n < 2000: raise ValueError("chaîne")
        raw = self.b[self.p:self.p + (n if n > 0 else -2 * n)]; self.p += len(raw)
        return raw[:-1].decode("latin1") if n > 0 else raw[:-2].decode("utf-16le")


def headers(b, p, count, end, flags):
    r, out = Reader(b, p), []
    for _ in range(count):
        kind = r.get("i"); cls = r.s(); r.s(); name = r.s()
        if flags: r.get("I")
        if kind == 1:
            r.get("i"); t = r.get("10f"); r.get("i"); out.append((cls, name, t))
        elif kind == 0:
            r.s(); out.append((cls, name, None))
        else: raise ValueError("type")
    if r.p > end: raise ValueError("dépassement")
    return out


def objects(b):
    """Blocs (en-têtes, données) repérés par leur structure plutôt que par la version du format."""
    done = 0
    for m in re.finditer(rb"[\x00\x01]\x00\x00\x00..\x00\x00/(?:Game|Script)/", b, re.S):
        p = m.start() - 12
        if p < done: continue
        size, count = struct.unpack_from("<qi", b, p)
        end = p + 8 + size
        if not (0 < count < 5_000_000 and 0 < size and end + 12 < len(b)): continue
        for flags in (True, False):
            try: hs = headers(b, p + 12, count, end, flags)
            except (ValueError, struct.error, UnicodeDecodeError): continue
            size2, count2 = struct.unpack_from("<qi", b, end)
            if count2 != count: continue
            r = Reader(b, end + 12)
            for h in hs:
                r.get("ii"); n = r.get("i"); yield h, b[r.p:r.p + n]; r.p += n + 4
            done = r.p
            break


def ref(data, prop):
    """Chemin d'une ObjectProperty."""
    i = data.find(prop + b"\0")
    if i < 0: return None
    m = re.compile(rb"Persistent_Level:PersistentLevel\.([\w.]+)\0").search(data, i, i + 400)
    return m and m.group(1).decode()


def spline(data):
    """Positions locales des points d'une spline (propriétés Location, vecteurs en double)."""
    i = data.find(b"mSplineData\0")
    if i < 0: return []
    pts, tag, core = [], b"\x09\0\0\0Location\0", b"/Script/CoreUObject\0"
    while (i := data.find(tag, i)) >= 0:
        i += len(tag)
        j = data.find(core, i, i + 120)
        # Après le nom du module : entier nul, taille (24), octet d'indicateurs, puis trois doubles.
        if j < 0 or struct.unpack_from("<i", data, j + len(core) + 4)[0] != 24: return []
        pts.append(struct.unpack_from("<3d", data, j + len(core) + 9))
    return pts


def turn(q, v, inv=False):
    x, y, z, w = q
    if inv: x, y, z = -x, -y, -z
    tx, ty, tz = 2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])
    return (v[0] + w * tx + y * tz - z * ty, v[1] + w * ty + z * tx - x * tz, v[2] + w * tz + x * ty - y * tx)


def main(args):
    files = [f for a in map(pathlib.Path, args) for f in ([a] if a.is_file() else a.rglob("*.sav"))]
    found = collections.defaultdict(collections.Counter)
    for f in files:
        try: b = body(f)
        except (zlib.error, struct.error) as e: print("illisible", type(e).__name__, file=sys.stderr); continue
        actors, links, lines, n = {}, [], {}, 0
        for (cls, name, t), data in objects(b):
            n += 1
            short = name.split("PersistentLevel.", 1)[-1]
            if t:
                actors[short] = (cls.rsplit(".", 1)[-1], t)
                if re.search(r"Build_(ConveyorBelt|Pipeline)Mk|Build_Pipeline(MK2|_NoIndicator|MK2_NoIndicator)?_C", cls): lines[short] = spline(data)
            else:
                to = ref(data, b"mConnectedComponent")
                if to: links.append((short, to))
        used = 0
        for a, c in links:
            line, _, end = a.rpartition("."); other, _, port = c.rpartition(".")
            if line not in lines or other in lines or other not in actors or len(lines[line]) < 2: continue
            q, o = actors[line][1][:4], actors[line][1][4:7]
            p = turn(q, lines[line][0 if end.endswith("0") else -1])
            cls, t = actors[other]
            d = turn(t[:4], [p[i] + o[i] - t[4 + i] for i in range(3)], True)
            found[cls, port][tuple(round(v) for v in d)] += 1; used += 1
        print(f"{n} objets, {len(lines)} lignes, {used} raccords", file=sys.stderr)
    out = {}
    for (cls, port), c in sorted(found.items()):
        (pos, k), total = c.most_common(1)[0], sum(c.values())
        out.setdefault(cls, {})[port] = {"cm": pos, "vu": k, "sur": total}
    print(json.dumps(out, ensure_ascii=False).replace('}}, "', '}},\n"'))


main(sys.argv[1:])
