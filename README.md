# qmd-apple-notes-plugin

Apple Notes ingestion plugin for QMD.

## Install

```sh
bun install -g https://github.com/zats/qmd-apple-notes-plugin
```

## Usage

```sh
qmd-plugin-apple-notes export --source ~/Library/Group\ Containers/group.com.apple.notes/NoteStore.sqlite \
  --out /tmp/qmd-notes \
  --manifest /tmp/qmd-notes/manifest.jsonl

qmd-plugin-apple-notes resolve --source ~/Library/Group\ Containers/group.com.apple.notes/NoteStore.sqlite \
  --ref applenotes://note/<identifier>
```

## QMD Collection

```sh
qmd collection add ~/Library/Group\ Containers/group.com.apple.notes/NoteStore.sqlite \
  --name apple-notes \
  --plugin apple-notes
```
