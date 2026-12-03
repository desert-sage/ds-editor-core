# SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
# SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
#
# The release image: Playwright's, the version package.json pins, with Node and
# its browsers, pinned by digest; and build-unit with DS's Python packages,
# which run release.build. Nothing is fetched from a public index: pip comes
# through the apt proxy DS_APT_PROXY names, and the wheels from the build
# context `wheels`, a directory holding each file ci/requirements.txt pins,
# installed with --no-index and held to its digest.
FROM mcr.microsoft.com/playwright:v1.65.1-noble@sha256:1507cbfc550a63a6b7396791ca4f00df17beb56342d2447b3f106c306f525579

ARG DS_APT_PROXY
ENV PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    TMPDIR=/release-tmp
RUN mkdir -p /release-tmp

RUN test -n "$DS_APT_PROXY" \
 && apt-get -qq -o Acquire::http::Proxy="$DS_APT_PROXY" update \
 && apt-get -qq -o Acquire::http::Proxy="$DS_APT_PROXY" install -y --no-install-recommends python3-pip \
 && rm -rf /var/lib/apt/lists/*

COPY ci/requirements.txt /release-ci/requirements.txt
RUN --mount=type=bind,from=wheels,target=/release-ci/wheels \
    python3 -m pip install --break-system-packages --no-index --find-links /release-ci/wheels \
        --require-hashes -r /release-ci/requirements.txt \
 && build --help > /dev/null
