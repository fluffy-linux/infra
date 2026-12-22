#!/usr/bin/env bash
# Provisions a GitHub-hosted runner as a Fluffy CI agent (run as root by
# the fluffy repository's ci/gha-agent.sh), at the versions in versions.
set -euxo pipefail
export DEBIAN_FRONTEND=noninteractive
# shellcheck source=versions
source "$(dirname "$0")/versions"

apt-get update

# Host tools.  LFS's host requirements (bash, binutils, bison, coreutils,
# diffutils, findutils, gawk, gcc, grep, gzip, m4, make, patch, perl,
# python3, sed, tar, texinfo, xz), and what Fluffy's host-build recipes
# and swctl use besides: the autotools (host-build regenerates with them),
# git (swctl fetches sources), flex (binutils-pass1 and -pass2, built from
# git, generate ld's and binutils' lexers), gettext and autopoint (the
# pass1 builds of packages from git run autopoint in autoreconf, before
# Fluffy's own gettext is built), gperf (they generate gnulib's iconv_open
# tables, which release tarballs ship ready-made), help2man (bison-pass1,
# from git, writes its man page with it), cmake (ccache-pass1, the cross
# build's compile cache, is built with it), ccache (the compile cache of
# the builds on the host's own tools, the toolchain's first passes:
# swbuild takes the host's), curl, libzstd-dev (erofs-utils,
# below), signify-openbsd (ci/fluffyci/world.py and ci/gc.py check world
# manifests' signatures), libmount-dev, libssl-dev and
# libcurl4-openssl-dev (the checkout's libfluffy and swctl, compiled by
# common.sh and the tests against the host's libmount, libcrypto and
# libcurl), and ctypes.sh's build dependencies.
apt-get -y install --no-install-recommends \
    autoconf automake autopoint bison build-essential bzip2 ca-certificates ccache cmake curl \
    flex gawk gettext git gnupg gperf gzip help2man libdw-dev libelf-dev libffi-dev libcurl4-openssl-dev libltdl-dev libmount-dev libssl-dev libtool m4 patch \
    libzstd-dev perl pkg-config python3 signify-openbsd texinfo xz-utils zlib1g-dev

# QEMU, for the steps that boot a Fluffy disk image (the fluffy
# repository's boot-test.sh), and what makes the disk: sgdisk (gdisk) and
# mkfs.btrfs (btrfs-progs).  x86_64 boots by BIOS (QEMU's SeaBIOS);
# aarch64 by UEFI, with EDK II's firmware for QEMU's virt machine
# (qemu-efi-aarch64) and an EFI system partition (dosfstools' mkfs.vfat).
case "$(uname -m)" in
x86_64)
    apt-get -y install --no-install-recommends qemu-system-x86 gdisk btrfs-progs
    ;;
aarch64)
    apt-get -y install --no-install-recommends qemu-system-arm qemu-efi-aarch64 gdisk btrfs-progs dosfstools
    ;;
*)
    echo "provision: no QEMU for $(uname -m)" >&2
    exit 1
    ;;
esac

# ctypes.sh, which swctl loads (enable -f ctypes.so), from Fluffy's fork:
# its branch's last commit is the generated files a release tarball has,
# so it builds from ./configure.  Every file at the commit's time, as in
# GitHub's tarball of it (swbuild's sources): a checkout's own times would
# have make take configure for older than configure.ac, and regenerate it.
same_time() {
    git -C "$1" ls-files -z | (cd "$1" && xargs -0 touch -h -d "@$(git log -1 --format=%ct)")
}
git init -q /tmp/ctypes.sh
git -C /tmp/ctypes.sh fetch -q --depth 1 \
    https://github.com/fluffy-linux/ctypes.sh.git "$CTYPES_SH_COMMIT"
git -C /tmp/ctypes.sh checkout -q FETCH_HEAD
same_time /tmp/ctypes.sh
(cd /tmp/ctypes.sh && ./configure && make && make install)
ldconfig
rm -rf /tmp/ctypes.sh

# erofs-utils from Fluffy's fork, the commit the fluffy repository's
# sw/erofs-utils builds: host-build packages are packaged with the host's
# mkfs.erofs, as swbuild's make_images makes every image (Ubuntu's 1.7 is
# too old, and not the commit every runner must share for the images to
# be reproducible), and CI reads an image with fsck.erofs --extract.
# zstd only, as the recipe, against the host's libzstd, and with
# multithreading, as the recipe: mkfs.erofs compresses on every core, the
# image byte for byte the one a thread makes.  From ./configure: the
# branch's last commit is the generated files.  In /usr/bin: host-build
# phases' PATH is /usr/bin and /bin.
git init -q /tmp/erofs-utils
git -C /tmp/erofs-utils fetch -q --depth 1 \
    https://github.com/fluffy-linux/erofs-utils.git "$EROFS_UTILS_COMMIT"
git -C /tmp/erofs-utils checkout -q FETCH_HEAD
same_time /tmp/erofs-utils
(cd /tmp/erofs-utils && ./configure --prefix=/usr \
    --with-libzstd --enable-multithreading --disable-lz4 --disable-lzma --without-zlib --without-libdeflate \
    --without-uuid --without-selinux --disable-fuse --without-xxhash --without-libcurl \
    --without-openssl --without-libxml2 --without-json_c \
    && make -j"$(nproc)" && make install)
rm -rf /tmp/erofs-utils
mkfs.erofs --version

# ORAS, which swctl publishes the binary cache's images with (pinned
# release, the machine's architecture's build, checked against its
# published checksum; mirrored as fluffy-linux/oras).
arch="$(dpkg --print-architecture)"
oras_sha256="ORAS_SHA256_$arch"
curl -fsSL -o /tmp/oras.tar.gz \
    "https://github.com/oras-project/oras/releases/download/v$ORAS_VERSION/oras_${ORAS_VERSION}_linux_$arch.tar.gz"
echo "${!oras_sha256:?no ORAS sha256 for $arch}  /tmp/oras.tar.gz" | sha256sum -c -
tar -xzf /tmp/oras.tar.gz -C /usr/local/bin oras
rm -f /tmp/oras.tar.gz
oras version


# The Buildkite agent, from Buildkite's apt repository (its Ubuntu install
# instructions).  ci/gha-agent.sh starts it itself, with its own config.
curl -fsSL https://keys.openpgp.org/vks/v1/by-fingerprint/32A37959C2FA5C3C99EFBC32A79206696452D198 \
    | gpg --dearmor -o /usr/share/keyrings/buildkite-agent-archive-keyring.gpg
echo "deb [signed-by=/usr/share/keyrings/buildkite-agent-archive-keyring.gpg] https://apt.buildkite.com/buildkite-agent stable main" \
    > /etc/apt/sources.list.d/buildkite-agent.list
apt-get update
apt-get -y install buildkite-agent

apt-get clean
rm -rf /var/lib/apt/lists/*
