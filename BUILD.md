# z1 build notes

## Versions

| item | value |
|---|---|
| VS Code source | 1.143.1 (`e6468682`) |
| source package version | 1.143.17502 |
| Node.js | 24.18.0 (`.nvmrc`) |
| Python | 3.11 |

## Dependencies (Linux)

```bash
sudo pacman -S --needed git jq nodejs npm python gcc make pkg-config \
  libx11 libxkbfile libsecret krb5 fakeroot
```

Node 24.18.0 can be installed from nodejs.org or with a version manager. If
`node` is not 24.18.0, the VS Code build scripts will warn or fail.

## Build

```bash
# from the repository root
npm ci
npm run gulp vscode-linux-x64-min-packing
```

Or use the wrapper, which also renames the output:

```bash
./z1-build.sh
```

Result:

```
z1-linux-x64/
  bin/z1
  z1
  resources/app/product.json
```

Run:

```bash
./z1-linux-x64/bin/z1
```

## Dependencies (Windows)

| item | value |
|---|---|
| Node.js | 24.18.0 (`.nvmrc`); `build/npm/preinstall.ts` refuses another major |
| Visual Studio Build Tools 2022 | MSVC x64 C++ workload (native modules) |
| Windows SDK | `signtool.exe` (the win32 packing step strips Authenticode) |
| Python | 3.12 |

```bash
fnm install 24.18.0     # or any 24.x, the wrapper finds it
```

`signtool.exe` ships with the Windows SDK but is not on `PATH` in a normal
shell, and the win32 packing step calls it before `rcedit` rewrites the PE
resources, so the wrapper adds
`C:\Program Files (x86)\Windows Kits\10\bin\<ver>\x64` itself.

## Build (Windows x64)

```bash
# from the repository root, in Git Bash
./z1-build-win.sh
```

The script picks an installed Node.js 24.x when `node` is something else, adds
the newest Windows SDK `bin` directory to `PATH` for `signtool.exe`, installs
the dependencies when `node_modules` has no install state, and runs the packing
task by hand:

```bash
npm install
npm run gulp -- vscode-win32-x64-min
```

Result:

```text
z2q-win32-x64/
  z2q.exe
  bin/z2q.cmd
  resources/app/product.json
```

Run:

```bash
./z2q-win32-x64/z2q.exe                    # window
./z2q-win32-x64/bin/z2q.cmd --version      # CLI: version and commit
```

The gulp task writes `VSCode-win32-x64` next to the source tree; the script
renames it to `z2q-win32-x64`. The minified bundle is produced straight from
`src/` by `build/next`, so a separate client compile is not part of packaging
(`npm run typecheck-client` is the type check, `npm run compile` fills `out/`
for the extension host and for launching from source).

## Branding and themes

- `product.json` defines the product as `z2q` (name, app name, data folder,
  icon name, URL protocol, Open VSX gallery) and points the issue, license and
  documentation URLs at the `ayzitix/z1` repository, which keeps its name.
- `resources/linux/code.png` / `code.svg` are the app/window icons.
- `src/vs/workbench/browser/media/code-icon.svg` is the title-bar/tab mark.
- `src/vs/workbench/browser/parts/editor/media/letterpress-*.svg` are the
  empty-editor watermarks.
- `extensions/theme-defaults/themes/z1-*.json` are the built-in themes;
  `z1 Default` is the default dark theme (`workbenchThemeService.ts`).
- `branding/` keeps the source assets and theme originals: `z1-{16..512}.png`
  and `z1.svg` are the mark, `z1-mark-white.svg` / `z1-mark-dark.svg` the two
  contrasts.
- `resources/win32/code.ico` is generated, not hand-drawn:
  `npm run update-win32-icons` renders the mark from `branding/z1-512.png` onto
  the theme's near-black rounded plate (the mark is white, so a bare frame
  vanishes on a light taskbar) and writes the `16, 20, 24, 32, 40, 48, 64, 96,
  128, 256` frames plus the two store logos. The packaging tasks and the
  electron download keep the `code.ico` file name; only the content follows the
  brand. Pass `--plain` for transparent frames.

## Known notes

- The optional Rust tunnel CLI is not built by the commands above.
- Telemetry has no endpoint: `product.json` sets no telemetry or update URL,
  the telemetry level defaults to `none`, and the crash reporter defaults to
  disabled. There is no host block and no scrub script — the removal is by
  configuration, so a third-party extension can still send its own telemetry.
- The source tree is based on Microsoft VS Code (MIT) and VSCodium (MIT);
  see `NOTICE.md`.
