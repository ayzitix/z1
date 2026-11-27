#!/usr/bin/env bash
# Build the z1 portable editor for Windows x64 from Git Bash.
#
# Produces ../z2q-win32-x64/z2q.exe (app) and ../z2q-win32-x64/bin/z2q.cmd (CLI).
# Requires: Node.js 24.x, Visual Studio Build Tools with the C++ workload, the
# Windows SDK (signtool.exe), Python 3 and about 7 GB of free disk space.
set -euo pipefail
cd "$(dirname "$0")"

export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=8192}"

required="$(tr -d '[:space:]' < .nvmrc)"
required_major="${required%%.*}"
node_major() { node -v 2>/dev/null | sed -E 's/^v([0-9]+).*/\1/'; }

# build/npm/preinstall.ts refuses a Node.js major other than the one in
# .nvmrc, and the newer majors are not tested with the build scripts. Prefer an
# installed 24.x over whatever `node` resolves to.
if [[ "$(node_major || true)" != "${required_major}" ]]; then
	candidate="$(ls -d \
		"${HOME}/AppData/Roaming/fnm/node-versions/v${required_major}."*/installation/node.exe \
		"${HOME}/.nvm/versions/node/v${required_major}."*/node.exe \
		"/c/Program Files/nodejs-${required_major}/node.exe" 2>/dev/null | sort -V | tail -1 || true)"
	if [[ -n "${candidate}" ]]; then
		export PATH="$(dirname "${candidate}"):${PATH}"
	fi
fi
if [[ "$(node_major || true)" != "${required_major}" ]]; then
	echo "node $(node -v 2>/dev/null || echo '<missing>') does not match .nvmrc (${required})" >&2
	echo "install Node.js ${required} (for example 'fnm install ${required}') and re-run" >&2
	exit 1
fi

# The win32 packing step shells out to signtool.exe to strip Authenticode
# signatures before rcedit rewrites the PE resources. It ships with the Windows
# SDK, which does not put it on PATH.
if ! command -v signtool.exe >/dev/null 2>&1; then
	while IFS= read -r sdk; do
		[[ -n "${sdk}" ]] || continue
		export PATH="$(dirname "${sdk}"):${PATH}"
	done < <(ls -d "/c/Program Files (x86)/Windows Kits"/*/bin/*/x64/signtool.exe 2>/dev/null | sort -V)
fi
if ! command -v signtool.exe >/dev/null 2>&1; then
	echo "signtool.exe not found: install the Windows SDK or add its bin directory to PATH" >&2
	exit 1
fi

# The postinstall step is idempotent and exits early while package.json,
# package-lock.json and .npmrc are unchanged, so this is cheap once installed.
if [[ ! -f node_modules/.postinstall-state || "${1:-}" == "--force-install" ]]; then
	npm install
fi

npm run gulp -- vscode-win32-x64-min

# The gulp tasks write the portable app next to the source tree.
src=""
for d in VSCode-win32-x64 ../VSCode-win32-x64; do
	if [[ -d "${d}" ]]; then src="${d}"; break; fi
done
if [[ -z "${src}" ]]; then
	echo "build output (VSCode-win32-x64) not found" >&2
	exit 1
fi

out="../z2q-win32-x64"
rm -rf "${out}"
mv "${src}" "${out}"
application_name="$(node -e "process.stdout.write(require('./product.json').applicationName)")"
printf 'built %s\n' "$(cd "${out}" && pwd)/${application_name}.exe"
