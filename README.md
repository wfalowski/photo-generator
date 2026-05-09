# photo-generator

Prosty CLI Node.js, który przetwarza zdjęcia z katalogu w styl animacji **Disney/Pixar** używając **Google Gemini 3 Pro Image** (alias *Nano Banana Pro*, model `gemini-3-pro-image-preview`). Cel: złożenie z wyników pamiątkowej książeczki-prezentu.

Prompt instruuje model żeby zachować wierność detalom (twarze, ubrania, pozy, tło) i zmienił wyłącznie styl renderingu.

## Wymagania

- Node.js ≥ 20
- klucz API Gemini z [aistudio.google.com/apikey](https://aistudio.google.com/apikey)

## Setup

```bash
cd /Users/wfalowski/workspace/tools/photo-generator
npm install
cp .env.example .env
# wklej swój GEMINI_API_KEY do .env
mkdir -p input
# wrzuć zdjęcia .jpg/.jpeg/.png/.webp do ./input/
```

## Użycie

```bash
# domyślnie: ./input → ./output, concurrency=3
npm start

# albo z flagami
node generate.js --input ./moje-zdjecia --output ./out --concurrency 2

# zobacz plan i koszt bez wywołań API
npm run dry-run

# wymuś przetworzenie ponownie istniejących plików w output
node generate.js --force

# własny prompt z pliku
node generate.js --prompt-file ./moj-prompt.txt
```

## Flagi

| flaga              | default            | opis                                      |
| ------------------ | ------------------ | ----------------------------------------- |
| `--input <dir>`    | `./input`          | katalog wejściowy                         |
| `--output <dir>`   | `./output`         | katalog wyjściowy (tworzony jeśli brak)   |
| `--concurrency <N>`| `3`                | liczba równoległych wywołań API (1..16)   |
| `--prompt-file`    | `./prompt.txt`     | ścieżka do pliku z promptem               |
| `--force`          | off                | re-przetwarza pliki które już są w output |
| `--dry-run`        | off                | pokaż plan + koszt, bez wywołań API       |
| `-h`, `--help`     |                    | pomoc                                     |

## Prompt

Domyślny prompt (po polsku) jest w `prompt.txt`. Edytuj go żeby dostroić styl. Skrypt automatycznie czyta `./prompt.txt`. Gdyby pliku nie było, użyje wbudowanego fallbacka (krótszej wersji w `generate.js`).

## Idempotency i koszty

- Plik wyjściowy `<basename>.png` raz utworzony → jest pomijany przy kolejnym uruchomieniu (chyba że `--force`).
- Szacowany koszt wyświetla się przed startem (~$0.134 / zdjęcie wg cennika 02/2026).
- Awaryjna jedna ponowa próba na transient errors (429/500/503).

## Struktura

```
generate.js     — cały CLI (single-file)
prompt.txt      — edytowalny prompt
.env            — klucz API (gitignored)
input/          — twoje zdjęcia (gitignored)
output/         — wynikowe PNG (gitignored)
```

## Możliwe rozszerzenia (out-of-scope teraz)

- skrypt łączący `output/*.png` w jeden PDF książeczki (np. przez `pdfkit`)
- per-zdjęcie nadpisywanie promptu (np. `photo-001.prompt.txt`)
- progress bar zamiast logów `[i/N]`
