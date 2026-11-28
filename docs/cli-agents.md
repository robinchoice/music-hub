# Music Hub CLI for your agent

[Deutsch](cli-agents.de.md)

Give this page to your coding agent (Claude Code, Codex, …). It installs the `musichub` command and works with your Music Hub account at https://hub.pleasance.org: upload bounces as new versions, read and answer comments, compare measurements, send reviews.

## Install

One file per platform: `musichub-darwin-arm64` (Mac with Apple silicon), `musichub-linux-x64`, `musichub-linux-arm64`, `musichub-windows-x64.exe`. Always verify the checksum before running it.

macOS and Linux:

```sh
file=musichub-linux-x64   # or musichub-linux-arm64, musichub-darwin-arm64
base=https://github.com/robinchoice/music-hub/releases/latest/download
curl -fsSLO "$base/$file" -fsSLO "$base/SHA256SUMS"
grep " $file\$" SHA256SUMS | sha256sum -c -   # macOS: shasum -a 256 -c -
chmod +x "$file" && mkdir -p ~/.local/bin && mv "$file" ~/.local/bin/musichub
musichub --version
```

Windows (PowerShell): download `musichub-windows-x64.exe` and `SHA256SUMS` from the same address, compare `(Get-FileHash musichub-windows-x64.exe).Hash` with its line in `SHA256SUMS` (case doesn't matter) and rename the file to `musichub.exe`.

macOS: the binary is signed ad hoc, not notarized. Downloaded with `curl` it just runs. Downloaded in a browser, macOS blocks it; after checking the sum, remove the quarantine flag: `xattr -d com.apple.quarantine musichub`.

## Log in

```sh
musichub login
```

It prints a link and a code on stderr and waits. Give both to your human: they open the link, logged in to Music Hub in their browser, and confirm the code. The token then stays on this machine (`musichub whoami`, `musichub logout`). Login never creates an account; there has to be one already.

## Working with it

Add `--json` to every command: stdout then holds exactly one JSON value, errors as `{ "error": "…" }`. Exit codes: 0 done, 1 error, 2 wrong usage, 3 not logged in. `musichub --help --json` lists all commands. Projects, tracks and versions take a name or an ID, versions also `3` or `V3`.

```sh
musichub projects --json
musichub tracks --project "Album" --json
musichub versions --project "Album" --track "Song" --json

# Bounce as the next version
musichub versions upload bounce.wav --project "Album" --track "Song" --label "louder chorus" --json

# Read comments of the newest version, answer at the same spot
musichub comments --project "Album" --track "Song" --json
musichub comments add "Fixed the sibilance here" --project "Album" --track "Song" --at 1:23 --json

# Spectrum, stereo width, correlation and mono loss against the version before
# and the reference track of the project, at equal loudness
musichub versions measure --project "Album" --track "Song" --json
musichub files reference "reference.wav" --project "Album" --json

# Who finished listening, and finish your own pass
musichub reviews --project "Album" --track "Song" --json
musichub reviews send notes --project "Album" --track "Song" --note "Ready for mastering" --json
```

A new version is measured in the background, so `versions measure` may have no values for a few minutes after upload. Verdicts for `reviews send`: `approve`, `fine`, `changes`, `notes`.

## Limits

- The CLI does exactly what your account may do in the web app, with the same rights per project (upload, download, comment, approve). It can't create accounts or buy anything.
- Ask your human before anything that can't be undone or that others see: moving or merging tracks, approving, sharing links.
- Never print or store the token from the config folder anywhere else.
