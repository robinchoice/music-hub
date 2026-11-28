# Music-Hub-CLI für deinen Agenten

[English](cli-agents.md)

Gib diese Seite deinem Coding-Agenten (Claude Code, Codex, …). Er installiert den Befehl `musichub` und arbeitet mit deinem Music-Hub-Konto auf https://hub.pleasance.org: Bounces als neue Versionen hochladen, Kommentare lesen und beantworten, Messwerte vergleichen, Rückmeldungen schicken.

## Installieren

Eine Datei je Plattform: `musichub-darwin-arm64` (Mac mit Apple-Chip), `musichub-linux-x64`, `musichub-linux-arm64`, `musichub-windows-x64.exe`. Vor dem ersten Start immer die Prüfsumme vergleichen.

macOS und Linux:

```sh
file=musichub-linux-x64   # oder musichub-linux-arm64, musichub-darwin-arm64
base=https://github.com/robinchoice/music-hub/releases/latest/download
curl -fsSLO "$base/$file" -fsSLO "$base/SHA256SUMS"
grep " $file\$" SHA256SUMS | sha256sum -c -   # macOS: shasum -a 256 -c -
chmod +x "$file" && mkdir -p ~/.local/bin && mv "$file" ~/.local/bin/musichub
musichub --version
```

Windows (PowerShell): `musichub-windows-x64.exe` und `SHA256SUMS` von derselben Adresse laden, `(Get-FileHash musichub-windows-x64.exe).Hash` mit der Zeile in `SHA256SUMS` vergleichen (Groß- und Kleinschreibung egal) und die Datei in `musichub.exe` umbenennen.

macOS: Die Datei ist ad hoc signiert, nicht notarisiert. Mit `curl` geladen startet sie einfach. Im Browser geladen blockt macOS sie; nach dem Prüfen der Summe die Quarantäne entfernen: `xattr -d com.apple.quarantine musichub`.

## Anmelden

```sh
musichub login
```

Der Befehl gibt auf stderr einen Link und einen Code aus und wartet. Beides an den Menschen weitergeben, der den Link im Browser öffnet (dort bei Music Hub angemeldet) und den Code bestätigt. Danach bleibt der Token auf diesem Rechner (`musichub whoami`, `musichub logout`). Der Login legt nie ein Konto an, es muss schon eins geben.

## Arbeiten damit

Jeden Befehl mit `--json` aufrufen: Dann steht auf stdout genau ein JSON-Wert, Fehler als `{ "error": "…" }`. Exit-Codes: 0 erledigt, 1 Fehler, 2 falscher Aufruf, 3 nicht angemeldet. `musichub --help --json` listet alle Befehle. Projekte, Tracks und Versionen nehmen Name oder ID, Versionen auch `3` oder `V3`. Hilfe und Meldungen der CLI sind auf Englisch.

```sh
musichub projects --json
musichub tracks --project "Album" --json
musichub versions --project "Album" --track "Song" --json

# Bounce als nächste Version
musichub versions upload bounce.wav --project "Album" --track "Song" --label "Refrain lauter" --json

# Kommentare der neuesten Version lesen und an derselben Stelle antworten
musichub comments --project "Album" --track "Song" --json
musichub comments add "Zischlaute hier entschärft" --project "Album" --track "Song" --at 1:23 --json

# Spektrum, Stereobreite, Korrelation und Mono-Verlust gegen die Vorversion
# und den Referenztrack des Projekts, bei gleicher Lautheit
musichub versions measure --project "Album" --track "Song" --json
musichub files reference "referenz.wav" --project "Album" --json

# Wer fertig gehört hat, und den eigenen Durchgang abschließen
musichub reviews --project "Album" --track "Song" --json
musichub reviews send notes --project "Album" --track "Song" --note "Bereit fürs Mastering" --json
```

Eine neue Version wird im Hintergrund gemessen, `versions measure` hat nach dem Hochladen also einige Minuten lang noch keine Werte. Urteile für `reviews send`: `approve`, `fine`, `changes`, `notes`.

## Grenzen

- Die CLI kann genau, was dein Konto in der Web-App darf, mit denselben Rechten je Projekt (hochladen, herunterladen, kommentieren, freigeben). Konten anlegen oder etwas kaufen kann sie nicht.
- Vor allem, was sich nicht zurücknehmen lässt oder andere sehen, den Menschen fragen: Tracks verschieben oder zusammenführen, freigeben, Links teilen.
- Den Token aus dem Konfigurationsordner nie ausgeben oder anderswo speichern.
