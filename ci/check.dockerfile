# The image of the `check` step in .woodpecker.yml: Deno plus the binaries the tests run, so the
# step installs nothing at run time and a slow Debian mirror cannot stall it (#214). The
# `ci-image-*` steps of .woodpecker.yml build and publish it on a `ci-image-<n>` tag; how to
# publish one is at the top of that file. Deno 2.9.7 must equal the version the other repos' CI
# uses; bump it here, publish, then pin the new digest in `check`.
FROM denoland/deno:2.9.7@sha256:fa335acdf6b72106eda2cb6a8cb5f4187e7630e357467489db4b2e7352d5e432

# git and ps (procps): the env-key-copy, ship, work-backup and sweep-orphans tests, and the step's
# deno.lock diff. restic: the secrets-backup and work-backup tests. ffmpeg and fc-match
# (fontconfig): the demo-video encoder and record tests. jq: the record test.
RUN apt-get update -qq \
  && apt-get install -y -qq --no-install-recommends git procps restic ffmpeg fontconfig jq \
  && find /var/lib/apt/lists -mindepth 1 -delete
