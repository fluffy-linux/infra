#!/usr/bin/env python3
"""Old releases that upstream's page has no more, looked for at Fedora and Debian.

  copies.py NAME VERSION...

Prints a [release] section for mirror/releases/NAME for each version
found: where it is, its SHA-256, and whether the other has the same
contents, whatever it is packed with.  Copies that differ, and versions
nobody has, are said on stderr.  Each copy is checked against the hash
its distribution recorded."""
import hashlib, io, json, re, subprocess, sys, tarfile

FEDORA = "https://src.fedoraproject.org/repo/pkgs"
DEBIAN = "https://snapshot.debian.org"


def get(url):
    r = subprocess.run(["curl", "-fsSL", "--retry", "3", "--max-time", "120", url], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    return r.stdout if r.returncode == 0 else None


def fedora(name, v):
    for kind in ("lz", "xz", "bz2", "gz"):
        file = f"{name}-{v}.tar.{kind}"
        page = (get(f"{FEDORA}/{name}/{file}/") or b"").decode()
        sums = [("md5", h, h) for h in re.findall(r'href="([0-9a-f]{32})/"', page)]
        if "sha512/" in page:
            sums = [("sha512", h, f"sha512/{h}") for h in re.findall(r'href="([0-9a-f]{128})/"', (get(f"{FEDORA}/{name}/{file}/sha512/") or b"").decode())] or sums
        for algorithm, h, path in sums:
            url = f"{FEDORA}/{name}/{file}/{path}/{file}"
            data = get(url)
            if data and hashlib.new(algorithm, data).hexdigest() == h:
                yield url, data


def debian(name, v):
    known = json.loads(get(f"{DEBIAN}/mr/package/{name}/") or b'{"result": []}')["result"]
    for full in sorted(r["version"] for r in known if re.sub(r"^\d+:", "", r["version"]).rsplit("-", 1)[0].replace("~", "") == v)[:1]:
        info = json.loads(get(f"{DEBIAN}/mr/package/{name}/{full}/srcfiles?fileinfo=1") or b"{}").get("fileinfo", {})
        for h, where in info.items():
            if ".orig.tar" in where[0]["name"]:
                data = get(f"{DEBIAN}/file/{h}")
                if data and hashlib.sha1(data).hexdigest() == h:
                    yield f"{DEBIAN}/file/{h}", data


def contents(data):
    """What is in a tarball: a hash of its files' names, modes and bytes."""
    plain = subprocess.run(["bsdcat"], input=data, check=True, stdout=subprocess.PIPE).stdout
    with tarfile.open(fileobj=io.BytesIO(plain)) as tar:
        files = sorted((m.name.split("/", 1)[1], m.mode & 0o100, m.linkname if m.issym() else tar.extractfile(m).read())
                       for m in tar if not m.isdir())
    return hashlib.sha256(repr(files).encode()).hexdigest()


name, *wanted = sys.argv[1:]
for v in wanted:
    copies = [(who, *c) for who, look in (("Fedora", fedora), ("Debian", debian)) for c in look(name, v)]
    if not copies:
        print(f"{v}: nobody has it", file=sys.stderr)
        continue
    if len({contents(data) for _, _, data in copies}) > 1:
        print(f"{v}: the copies differ: " + " ".join(url for _, url, _ in copies), file=sys.stderr)
        continue
    who, url, data = copies[0]
    others = sorted({w for w, *_ in copies} - {who})
    print(f'\n[release "{v}"]\n\turl = {url}\n\tsha256 = {hashlib.sha256(data).hexdigest()}' + (f"\n\talso = {', '.join(others)}" if others else ""))
