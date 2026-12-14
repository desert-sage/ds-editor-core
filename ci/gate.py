#!/usr/bin/python3
# SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
# SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
"""CI: the release graph in the release image, and the tests on each Node.

    python3 ci/gate.py --wheels DIR --npm DIR --apt-proxy URL [--node IMAGE ...]

Run on a host with docker, from a clone. `--wheels` and `--npm` are the host's
directories holding the wheels ci/requirements.txt pins and the tarballs
package-lock.json installs; `--apt-proxy` is the apt proxy the image's apt goes
through. Nothing here fetches a package: the image takes the wheels as its
`wheels` build context, and every install is ci/npm-ci-offline.mjs's, from the
npm store mounted read-only.

1. The release image, from ci/Dockerfile.
2. release.build, whole, in it: the unit tests, the bundles, the browser
   tests, the package packed twice and compared, and the manifest.
3. For each `--node` image, which must be on the host already: the offline
   install and `npm test` in it, with DS's `dsc` on PATH as an installed
   ds-lang puts it there: the `dsc` and standard library of the ds-lang wheel
   ci/requirements.txt pins for this machine, held to its digest, at
   /opt/ds/bin/dsc and /opt/ds/share/ds/stdlib.

Each container gets the clone by `docker cp`, since this may run inside a
container whose paths the host's docker cannot see; the store directories are
the host's, which it can. Every step runs, and it exits 1 naming each that
failed. The image and the containers are removed at the end.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import platform
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STORE = "/ds-cache/npm"
DS_PREFIX = "/opt/ds"
# The ds-lang wheel's platform tag for each machine this runs on.
WHEEL_MACHINE = {"x86_64": "x86_64", "aarch64": "aarch64", "arm64": "aarch64"}


def sh(*argv: str, **kw) -> int:
    print("+ " + " ".join(argv), flush=True)
    return subprocess.run(argv, cwd=ROOT, **kw).returncode


def base_image() -> str:
    with open(os.path.join(ROOT, "ci", "Dockerfile"), encoding="utf-8") as f:
        m = re.search(r"^FROM (\S+@sha256:[0-9a-f]{64})$", f.read(), re.M)
    if not m:
        raise SystemExit("gate: ci/Dockerfile's FROM is not pinned by digest")
    return m[1]


def copy_wheels(src: str, dest: str, image: str) -> None:
    """The host's wheel directory, into `dest`, read through a container."""
    os.makedirs(dest)
    print(f"+ docker run --rm -v {src}:/w:ro {image} tar -C /w -cf - . | tar -x -C {dest}", flush=True)
    out = subprocess.run(["docker", "run", "--rm", "-v", f"{src}:/w:ro", image, "tar", "-C", "/w", "-cf", "-", "."],
                         stdout=subprocess.PIPE, check=True).stdout
    subprocess.run(["tar", "-x", "-C", dest], input=out, check=True)


def pinned_hashes(name: str) -> set[str]:
    """The sha256 digests ci/requirements.txt pins for the distribution `name`."""
    with open(os.path.join(ROOT, "ci", "requirements.txt"), encoding="utf-8") as f:
        text = f.read()
    m = re.search(rf"^{re.escape(name)}==\S+((?:\s*\\\s*--hash=sha256:[0-9a-f]{{64}})+)", text, re.M)
    if not m:
        raise SystemExit(f"gate: ci/requirements.txt pins no {name}")
    return set(re.findall(r"sha256:([0-9a-f]{64})", m[1]))


def ds_install(wheels: str, dest: str) -> None:
    """`dest` as an installed ds-lang lays out DS's compiler: bin/dsc and
    share/ds/stdlib, from the ds-lang wheel for this machine in `wheels`,
    held to a digest ci/requirements.txt pins for it."""
    machine = WHEEL_MACHINE.get(platform.machine())
    if machine is None:
        raise SystemExit(f"gate: no ds-lang wheel is known for {platform.machine()}")
    pinned = pinned_hashes("ds-lang")
    found = []
    for name in sorted(os.listdir(wheels)):
        if not re.fullmatch(rf"ds_lang-[^-]+-[^-]+-[^-]+-manylinux_\d+_\d+_{machine}\.whl", name):
            continue
        with open(os.path.join(wheels, name), "rb") as f:
            if hashlib.sha256(f.read()).hexdigest() in pinned:
                found.append(name)
    if len(found) != 1:
        raise SystemExit(f"gate: {len(found)} ds-lang wheels for {machine} in {wheels} are ones "
                         f"ci/requirements.txt pins, not one: {found}")
    path = os.path.join(wheels, found[0])
    with zipfile.ZipFile(path) as z:
        members = [n for n in z.namelist()
                   if n == "pyds/bin/dsc" or (n.startswith("pyds/share/ds/stdlib/") and not n.endswith("/"))]
        if "pyds/bin/dsc" not in members:
            raise SystemExit(f"gate: {found[0]} carries no pyds/bin/dsc")
        for n in members:
            out = os.path.join(dest, n.removeprefix("pyds/"))
            os.makedirs(os.path.dirname(out), exist_ok=True)
            with z.open(n) as src, open(out, "wb") as dst:
                shutil.copyfileobj(src, dst)
    dsc = os.path.join(dest, "bin", "dsc")
    os.chmod(dsc, os.stat(dsc).st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


def run_in(name: str, image: str, npm: str, argv: list[str], extra: tuple[str, ...] = (),
           ds: str | None = None) -> int:
    """`argv` in a container of `image` holding the clone at /ds, and `ds`, a
    directory laid out by ds_install, at DS_PREFIX where it is given."""
    if sh("docker", "create", "--name", name, *extra, "-v", f"{npm}:{STORE}:ro",
          "-w", "/ds", image, *argv, stdout=subprocess.DEVNULL):
        return 1
    try:
        if sh("docker", "cp", f"{ROOT}/.", f"{name}:/ds"):
            return 1
        if ds is not None and sh("docker", "cp", ds, f"{name}:{DS_PREFIX}"):
            return 1
        return sh("docker", "start", "-a", name)
    finally:
        subprocess.run(["docker", "rm", "-f", name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="CI: the release graph, and the tests on each Node")
    ap.add_argument("--wheels", required=True)
    ap.add_argument("--npm", required=True)
    ap.add_argument("--apt-proxy", required=True)
    ap.add_argument("--node", action="append", default=[])
    args = ap.parse_args(argv)

    sha = subprocess.run(["git", "rev-parse", "HEAD"], cwd=ROOT, check=True,
                         capture_output=True, text=True).stdout.strip()
    with open(os.path.join(ROOT, "package.json"), encoding="utf-8") as f:
        version = json.load(f)["version"]
    who = f"{sha[:12]}-{os.environ.get('GITHUB_RUN_ID', 'local')}-{os.getpid()}"
    tag = f"ds-editor-ci:{who}"
    scratch = tempfile.mkdtemp(prefix="ds-editor-ci-", dir=os.path.dirname(ROOT))
    failed = []
    try:
        copy_wheels(args.wheels, os.path.join(scratch, "wheels"), base_image())
        if sh("docker", "build", "-f", "ci/Dockerfile", "--build-context", f"wheels={scratch}/wheels",
              "--build-arg", f"DS_APT_PROXY={args.apt_proxy}", "-t", tag, "."):
            raise SystemExit("gate: the release image did not build")
        graph = ["build", "release.build", "-D", f"version={version}", "-D", f"commit={sha}",
                 "-D", "source_date_epoch=1", "-D", f"npm_store={STORE}"]
        if run_in(f"ds-editor-ci-graph-{who}", tag, args.npm, graph, ("--ipc=host", "-e", "CI=1")):
            failed.append("release.build")
        ds = os.path.join(scratch, "ds")
        ds_install(os.path.join(scratch, "wheels"), ds)
        for node in args.node:
            name = re.sub(r"[^a-zA-Z0-9_.-]", "-", node.split("@")[0])
            tests = ["sh", "-c", f"export PATH={DS_PREFIX}/bin:$PATH && dsc --version && "
                                 f"node ci/npm-ci-offline.mjs {STORE} .release/npm-cache && npm test"]
            if run_in(f"ds-editor-ci-{name}-{who}", node, args.npm, tests, ("--pull", "never"), ds=ds):
                failed.append(node)
    finally:
        subprocess.run(["docker", "rmi", tag], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        shutil.rmtree(scratch, ignore_errors=True)
    if failed:
        print(f"gate: failed: {', '.join(failed)}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
