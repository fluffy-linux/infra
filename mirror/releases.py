#!/usr/bin/env python3
"""A project that publishes only release tarballs, as a git repository.

  releases.py REPO GITDIR [CACHE]

GITDIR is a bare repository with the fork's commits, tags and branches.
Each release that upstream's page (releases.REPO.url in mirror/remotes)
or mirror/releases/REPO names, and the fork has no tag for, becomes a
commit whose tree is the tarball's, and a tag, its version.  Printed: the
refs that are new or moved, for mirror/mirror to push.  A run is
deterministic: the same tarballs give the same commits.

A release's parent is the highest lower version there is when it comes
out, so an older line's release branches off where it belongs; the branch
is at the highest version.  Its author is its parent's, unless the file
says otherwise; its date is its newest file's.  The committer is the
mirror's App.  git sorts the versions (versionsort.suffix in the
project's file: 2.1pre7 before 2.1).

It stops, and changes nothing, for what somebody has to look at: a
version that isn't numbers and dots, unless the file covers it; a page
that lists none of the releases we have; an author whom the project's own
files don't name; a tarball that isn't the one the file says.

mirror/releases/REPO, in git's config format, all of it optional but the
first release's author:

  [releases]  name    the tarballs' name, if it isn't the fork's
              branch  the branch (default: main)
              file    where a release is, VERSION for its version, if the
                      page lists only NAME-VERSION, not its tarball
              done    true: upstream makes no more; the page isn't read
  [release "V"]
              author  NAME <EMAIL>, of it and of those after it
              url     where it is, if upstream's page has it no more,
              sha256  then with its hash,
              also    and who else has the same contents
              base    the version it follows, if not the highest lower one
  [missing "V"]
              date    when upstream says it released it: nobody has a
              why     copy.  An empty commit, untagged, says so.
"""
import hashlib, html, os, re, shutil, subprocess, sys, tarfile, tempfile
from datetime import datetime, timezone
from urllib.parse import urljoin

HERE = os.path.dirname(os.path.abspath(__file__))
BOT = "fluffy-linux-mirror[bot] <362846658+fluffy-linux-mirror[bot]@users.noreply.github.com>"
KEYS = {"releases": {"name", "branch", "file", "done"}, "release": {"author", "url", "sha256", "also", "base"},
        "missing": {"date", "why"}, "versionsort": {"suffix"}}
# The smallest first: a release's tarballs differ only in how they are packed.
PACKED = ("lz", "xz", "bz2", "gz")
NAMES_ITS_AUTHOR = re.compile(r"(AUTHORS|README|ChangeLog|CHANGES|NEWS|COPYING|LICENSE|MAINTAINERS)[^/]*", re.I)


def stop(*what):
    sys.exit(f"{repo}: " + "\n  ".join(what))


def run(*cmd, **kw):
    return subprocess.run(cmd, check=True, stdout=subprocess.PIPE, **kw).stdout


def git(*args, **kw):
    return run("git", "-C", gitdir, *args, **kw).decode("utf-8", "surrogateescape")


def curl(url, file):
    run("curl", "-fsSL", "--retry", "5", "--max-time", "600", "-o", file + ".part", url)
    os.rename(file + ".part", file)


def config(file):
    """The file's sections: {section: {name: {key: [value, ...]}}}, in its order."""
    out = {}
    if os.path.exists(file):
        for item in run("git", "config", "-f", file, "-z", "--list").decode().split("\0")[:-1]:
            name, _, value = item.partition("\n")
            section, _, rest = name.partition(".")
            sub, _, key = rest.rpartition(".")
            out.setdefault(section, {}).setdefault(sub, {}).setdefault(key, []).append(value)
    return out


def versions():
    """What the repository has, lowest first: git's order."""
    return git("for-each-ref", "--sort=v:refname", "--format=%(refname:lstrip=2)", "refs/versions").split()


def read(tarball):
    """A tarball's files, {path: (mode, bytes)}, its one top directory left out, and its newest file's date."""
    plain = os.path.join(work, "plain.tar")
    with open(plain, "wb") as f:
        subprocess.run(["bsdcat", tarball], check=True, stdout=f)
    files, tops, newest = {}, set(), 0
    with tarfile.open(plain) as tar:
        for m in tar:
            parts = [p for p in m.name.split("/") if p != "."]
            if m.name.startswith("/") or ".." in parts or re.search(r"[\x00-\x1f\x7f]", m.name):
                stop(f"{tarball}: a member named {m.name!r}")
            tops.add(parts[0] if parts else ".")
            path = "/".join(parts[1:])
            if m.isdir():
                continue
            if not path:
                stop(f"{tarball}: {m.name} is beside its top directory")
            if m.issym():
                files[path] = "120000", os.fsencode(m.linkname)
            elif m.isfile() or m.islnk():
                src = tar.getmember(m.linkname) if m.islnk() else m
                files[path] = "100755" if src.mode & 0o100 else "100644", tar.extractfile(src).read()
            else:
                stop(f"{tarball}: {m.name} is neither a file nor a link")
            newest = max(newest, int(m.mtime))
    if len(tops) != 1 or not files:
        stop(f"{tarball}: not one directory with files: {sorted(tops)}")
    return files, newest


def check(version, tarball):
    """The commit's tree against the tarball, unpacked and hashed by others than read()."""
    out = tempfile.mkdtemp(dir=work)
    run("bsdtar", "-xf", tarball, "-C", out)
    top, = os.listdir(out)
    top, want = os.path.join(out, top), {}
    for d, dirs, names in os.walk(top):
        for n in names + [x for x in dirs if os.path.islink(os.path.join(d, x))]:
            p = os.path.join(d, n)
            data = os.fsencode(os.readlink(p)) if os.path.islink(p) else open(p, "rb").read()
            mode = "120000" if os.path.islink(p) else "100755" if os.stat(p).st_mode & 0o100 else "100644"
            want[os.path.relpath(p, top)] = mode, hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()
    have = {}
    for line in git("ls-tree", "-r", "-z", f"refs/versions/{version}").split("\0")[:-1]:
        meta, path = line.split("\t", 1)
        have[path] = meta.split()[0], meta.split()[2]
    if have != want:
        stop(f"{version}: the commit isn't its tarball: " + ", ".join(sorted(set(have.items()) ^ set(want.items()))[0][:1]))
    shutil.rmtree(out)


def quoted(path):
    return b'"' + os.fsencode(path).replace(b"\\", b"\\\\").replace(b'"', b'\\"') + b'"'


def commit(version, base, author, date, message, files=None):
    """The commit refs/versions/VERSION on BASE, and with FILES (else BASE's) the tag VERSION."""
    message = message.encode()
    s = [b"commit refs/versions/%s\nmark :1\n" % version.encode(),
         b"author %s %d +0000\ncommitter %s %d +0000\n" % (author.encode(), date, BOT.encode(), date),
         b"data %d\n%s\n" % (len(message), message)]
    if base:
        s.append(b"from refs/versions/%s^0\n" % base.encode())
    if files is not None:
        s.append(b"deleteall\n")
        for path, (mode, data) in sorted(files.items()):
            s.append(b"M %s inline %s\ndata %d\n" % (mode.encode(), quoted(path), len(data)))
            s += data, b"\n"
        title = message.split(b"\n")[0]
        s.append(b"tag %s\nfrom :1\ntagger %s %d +0000\ndata %d\n%s\n"
                 % (version.encode(), BOT.encode(), date, len(title), title))
    git("fast-import", "--quiet", "--date-format=raw", input=b"".join(s))


repo, gitdir = sys.argv[1:3]
work = tempfile.mkdtemp(dir=gitdir)
cache = sys.argv[3] if len(sys.argv) > 3 else work
file = os.path.join(HERE, "releases", repo)
page = config(os.path.join(HERE, "remotes"))["releases"][repo]["url"][0]
cfg = config(file)
unread = [f"{s}.{n}.{k}" for s, names in cfg.items() for n, keys in names.items() for k in keys if k not in KEYS.get(s, ())]
if unread:
    stop(f"mirror/releases/{repo} has keys that nothing reads: " + ", ".join(unread))
this = {k: v[0] for k, v in cfg.get("releases", {}).get("", {}).items()}
said = {v: {k: x[0] for k, x in keys.items()} for v, keys in cfg.get("release", {}).items()}
missing = {v: {k: x[0] for k, x in keys.items()} for v, keys in cfg.get("missing", {}).items()}
suffixes = cfg.get("versionsort", {}).get("", {}).get("suffix", [])
name, branch = this.get("name", repo), this.get("branch", "main")
if os.path.exists(file):
    git("config", "include.path", file)

# What the repository has: a tag for a release, a commit that says so for a missing one.
for line in git("for-each-ref", "--format=%(refname:lstrip=2) %(objectname) %(*objectname)", "refs/tags").splitlines():
    v, *sha = line.split()
    git("update-ref", f"refs/versions/{v}", sha[-1])
NO_COPY = "released, but no copy found"
for line in git("log", "--all", "--format=%H %s").splitlines():
    m = re.fullmatch(rf"(\w+) {re.escape(repo)} (\S+): {NO_COPY}", line)
    if m:
        git("update-ref", f"refs/versions/{m[2]}", m[1])
had = set(versions())

# What there is: upstream's page, and what the file adds.
# (NAME-doc-1.0 is something else: a version begins with a digit.)
found = {}
if this.get("done") != "true":
    listing = os.path.join(work, "page")
    curl(page, listing)
    for href in re.findall(r'href="([^"]+)"', open(listing, encoding="utf-8", errors="replace").read(), re.I):
        url = urljoin(page, html.unescape(href))
        last = url.rstrip("/").rsplit("/", 1)[-1]
        if "file" in this:
            m = re.fullmatch(rf"{re.escape(name)}-(\d.*)", last)
            if m:
                found[m[1]] = this["file"].replace("VERSION", m[1])
            continue
        m = re.fullmatch(rf"{re.escape(name)}-(\d.*)\.tar\.({'|'.join(PACKED)})", last)
        if m and (m[1] not in found or PACKED.index(m[2]) < PACKED.index(found[m[1]].rsplit(".", 1)[-1])):
            found[m[1]] = url
    if not found or had and not had & set(found):
        stop(f"{page} lists none of the releases we have")
found.update({v: s["url"] for v, s in said.items() if "url" in s})
plain = re.compile(r"\d+(\.\d+)*((%s)\d*)?" % "|".join(map(re.escape, suffixes)) if suffixes else r"\d+(\.\d+)*")
odd = [v for v in found if not plain.fullmatch(v) and "base" not in said.get(v, ())]
if odd:
    stop(f"versions that aren't numbers and dots, for mirror/releases/{repo} to cover: " + " ".join(sorted(odd)))
gone = [v for v in said if v not in found]
if gone:
    stop("named in the file, and nowhere to be had: " + " ".join(gone))

new = []
for v, url in found.items():
    if v in had:
        continue
    tarball = os.path.join(cache, url.rsplit("/", 1)[-1])
    if not os.path.exists(tarball):
        curl(url, tarball)
    sha = hashlib.sha256(open(tarball, "rb").read()).hexdigest()
    if "url" in said.get(v, ()) and said[v].get("sha256") != sha:
        stop(f"{v}: {url} has the SHA-256 {sha}, not the file's {said[v].get('sha256')}")
    new.append((read(tarball)[1], v, url, tarball, sha))
for v, s in missing.items():
    if v not in had:
        if v in found:
            stop(f"{v} is said to be missing, and is at {found[v]}")
        new.append((int(datetime.strptime(s["date"], "%Y-%m-%d").replace(tzinfo=timezone.utc).timestamp()), v, None, None, None))

# Oldest first; of one date, the lower version.
order = {}
if new:
    git("update-ref", "--stdin", input="".join(f"create refs/order/{n[1]} {git('hash-object', '-w', '--stdin', input=b'').strip()}\n" for n in new).encode())
    order = {v: i for i, v in enumerate(git("for-each-ref", "--sort=v:refname", "--format=%(refname:lstrip=2)", "refs/order").split())}
for date, v, url, tarball, sha in sorted(new, key=lambda n: (n[0], order[n[1]])):
    s = said.get(v, {})
    base = s.get("base")
    if not base:
        # git puts it in its place among those there are: the one before it.
        git("update-ref", f"refs/versions/{v}", git("rev-parse", f"refs/order/{v}").strip())
        there = versions()
        base = there[there.index(v) - 1] if there.index(v) else None
        git("update-ref", "-d", f"refs/versions/{v}")
    if url is None:
        why = missing[v].get("why", "")
        commit(v, base, BOT, date, f"{repo} {v}: {NO_COPY}\n\n{why}\n")
        continue
    files = read(tarball)[0]
    author = s.get("author") or said.get(v, {}).get("author")
    b = base
    while not author and b:
        author = git("log", "-1", "--format=%an <%ae>", f"refs/versions/{b}").strip()
        if author == BOT:
            author, b = None, git("log", "-1", "--format=%P", f"refs/versions/{b}").strip()
            b = next((x for x in versions() if git("rev-parse", f"refs/versions/{x}").strip() == b), None)
    if not author:
        stop(f"{v} is the first release: mirror/releases/{repo} has to name its author")
    who = author.split(" <")[0]
    if not any(who.encode() in data or who.encode("latin-1", "replace") in data
               for path, (_, data) in files.items() if "/" not in path and NAMES_ITS_AUTHOR.fullmatch(path)):
        stop(f"{v}: its author would be {who}, whom none of its own files names")
    text = f"{repo} {v}\n\nSource: {url}\nSHA-256: {sha}\n"
    if "also" in s:
        text += f"Also at {s['also']}, with the same contents.\n"
    commit(v, base, author, date, text, files)
    check(v, tarball)
    print(f"mirror: {repo}: {v}, of {datetime.fromtimestamp(date, timezone.utc):%Y-%m-%d}, on {base or 'nothing'}, by {who}", file=sys.stderr)
    print(f"refs/tags/{v}")
if new:
    tip = git("rev-parse", f"refs/versions/{versions()[-1]}").strip()
    if git("for-each-ref", "--format=%(objectname)", f"refs/heads/{branch}").strip() != tip:
        git("update-ref", f"refs/heads/{branch}", tip)
        print(f"refs/heads/{branch}")
shutil.rmtree(work)
