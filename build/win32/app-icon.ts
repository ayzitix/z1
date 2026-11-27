/*---------------------------------------------------------------------------------------------
 *  Copyright (c) z2q. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Generates the Windows application icons from the brand assets in `branding/`.
 *
 * The packaging tasks hard-code `resources/win32/code.ico`,
 * `resources/win32/code_150x150.png` and `resources/win32/code_70x70.png`
 * (`build/lib/electron.ts` stamps the first one into the downloaded electron
 * executable, `build/gulpfile.vscode.win32.ts` uses it for the installer, and
 * `resources/win32/VisualElementsManifest.xml` names the store logos), so the
 * file names stay while the content follows the brand.
 *
 * Usage: `node --experimental-strip-types build/win32/app-icon.ts`
 *
 * No image library: the sources are 8-bit non-interlaced PNGs, so a minimal
 * decoder, a box filter and the two container encoders are enough. Sizes that
 * Windows asks for and the brand does not ship (20, 24, 40, 96) are produced
 * here instead of being left to the shell's scaler.
 *
 * The mark itself is white on transparency, which disappears on a light
 * taskbar, so every frame is the mark on the theme's near-black rounded plate.
 * Pass `--plain` to keep the transparent mark instead.
 */

import fs from 'fs';
import path from 'path';
import zlib from 'zlib';

interface Image {
	readonly width: number;
	readonly height: number;
	/** RGBA, row major, 4 bytes per pixel. */
	readonly data: Buffer;
}

interface IcoFrame {
	readonly size: number;
	readonly data: Buffer;
}

const root = path.dirname(path.dirname(import.meta.dirname));
const brandDir = path.join(root, 'branding');
const outDir = path.join(root, 'resources', 'win32');

/** Windows picks a frame per DPI; 20/24/40/96 are the ones the shell asks for. */
const ICON_SIZES = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];
/** Sizes written as a PNG frame instead of a BMP frame, like every other .ico. */
const PNG_FRAME_FROM = 256;
const STORE_LOGOS: [string, number][] = [['code_150x150.png', 150], ['code_70x70.png', 70]];

/** `editor.background` / `activityBar.background` of the z1 Default theme. */
const PLATE = { r: 0x14, g: 0x14, b: 0x14 };
const PLATE_RADIUS = 0.22;
const PLATE_GLYPH = 0.84;
const plate = !process.argv.includes('--plain');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function decodePng(buf: Buffer): Image {
	if (!buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
		throw new Error('not a PNG');
	}

	let offset = 8;
	let width = 0;
	let height = 0;
	const idat: Buffer[] = [];

	while (offset < buf.length) {
		const length = buf.readUInt32BE(offset);
		const type = buf.toString('ascii', offset + 4, offset + 8);
		const chunk = buf.subarray(offset + 8, offset + 8 + length);
		offset += 12 + length;

		if (type === 'IHDR') {
			width = chunk.readUInt32BE(0);
			height = chunk.readUInt32BE(4);
			const bitDepth = chunk[8];
			const colorType = chunk[9];
			const interlace = chunk[12];
			if (bitDepth !== 8 || colorType !== 6 || interlace !== 0) {
				throw new Error(`unsupported PNG: depth ${bitDepth}, color type ${colorType}, interlace ${interlace}`);
			}
		} else if (type === 'IDAT') {
			idat.push(chunk);
		} else if (type === 'IEND') {
			break;
		}
	}

	const raw = zlib.inflateSync(Buffer.concat(idat));
	const bpp = 4;
	const stride = width * bpp;
	const data = Buffer.alloc(height * stride);

	for (let y = 0; y < height; y++) {
		const filter = raw[y * (stride + 1)];
		const row = y * (stride + 1) + 1;
		const out = y * stride;
		for (let x = 0; x < stride; x++) {
			const value = raw[row + x];
			const left = x >= bpp ? data[out + x - bpp] : 0;
			const up = y > 0 ? data[out - stride + x] : 0;
			const upLeft = y > 0 && x >= bpp ? data[out - stride + x - bpp] : 0;
			let result: number;
			switch (filter) {
				case 0: result = value; break;
				case 1: result = value + left; break;
				case 2: result = value + up; break;
				case 3: result = value + ((left + up) >> 1); break;
				case 4: {
					const p = left + up - upLeft;
					const pa = Math.abs(p - left);
					const pb = Math.abs(p - up);
					const pc = Math.abs(p - upLeft);
					result = value + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft);
					break;
				}
				default: throw new Error(`unknown PNG filter ${filter}`);
			}
			data[out + x] = result & 0xff;
		}
	}

	return { width, height, data };
}

function crc32(buf: Buffer): number {
	let c = 0xffffffff;
	for (let i = 0; i < buf.length; i++) {
		c ^= buf[i];
		for (let k = 0; k < 8; k++) {
			c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
		}
	}
	return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, body: Buffer): Buffer {
	const head = Buffer.alloc(8);
	head.writeUInt32BE(body.length, 0);
	head.write(type, 4, 'ascii');
	const crc = Buffer.alloc(4);
	crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
	return Buffer.concat([head, body, crc]);
}

function encodePng(image: Image): Buffer {
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(image.width, 0);
	ihdr.writeUInt32BE(image.height, 4);
	ihdr[8] = 8;
	ihdr[9] = 6;

	const stride = image.width * 4;
	const raw = Buffer.alloc(image.height * (stride + 1));
	for (let y = 0; y < image.height; y++) {
		raw[y * (stride + 1)] = 0;
		image.data.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
	}

	return Buffer.concat([
		PNG_SIGNATURE,
		pngChunk('IHDR', ihdr),
		pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
		pngChunk('IEND', Buffer.alloc(0))
	]);
}

/** Area-average downscale with premultiplied alpha, so edges do not darken. */
function resize(source: Image, size: number): Image {
	const data = Buffer.alloc(size * size * 4);
	const scale = source.width / size;

	for (let y = 0; y < size; y++) {
		const y0 = Math.floor(y * scale);
		const y1 = Math.max(y0 + 1, Math.floor((y + 1) * scale));
		for (let x = 0; x < size; x++) {
			const x0 = Math.floor(x * scale);
			const x1 = Math.max(x0 + 1, Math.floor((x + 1) * scale));

			let r = 0, g = 0, b = 0, a = 0, counted = 0;
			for (let sy = y0; sy < y1; sy++) {
				for (let sx = x0; sx < x1; sx++) {
					const o = (sy * source.width + sx) * 4;
					const alpha = source.data[o + 3];
					r += source.data[o] * alpha;
					g += source.data[o + 1] * alpha;
					b += source.data[o + 2] * alpha;
					a += alpha;
					counted++;
				}
			}

			const o = (y * size + x) * 4;
			if (a === 0) {
				data[o] = data[o + 1] = data[o + 2] = data[o + 3] = 0;
			} else {
				data[o] = Math.round(r / a);
				data[o + 1] = Math.round(g / a);
				data[o + 2] = Math.round(b / a);
				data[o + 3] = Math.round(a / counted);
			}
		}
	}

	return { width: size, height: size, data };
}

/**
 * `BITMAPINFOHEADER` (32bpp BGRA, bottom-up) plus the 1bpp AND mask every
 * icon frame carries for pre-alpha renderers.
 */
function encodeBmpFrame(image: Image): Buffer {
	const { width, height, data } = image;
	const header = Buffer.alloc(40);
	header.writeUInt32LE(40, 0);
	header.writeInt32LE(width, 4);
	header.writeInt32LE(height * 2, 8);
	header.writeUInt16LE(1, 12);
	header.writeUInt16LE(32, 14);
	header.writeUInt32LE(0, 16);
	header.writeUInt32LE(width * height * 4, 20);

	const pixels = Buffer.alloc(width * height * 4);
	for (let y = 0; y < height; y++) {
		const srcRow = (height - 1 - y) * width * 4;
		const dstRow = y * width * 4;
		for (let x = 0; x < width; x++) {
			const s = srcRow + x * 4;
			const d = dstRow + x * 4;
			pixels[d] = data[s + 2];
			pixels[d + 1] = data[s + 1];
			pixels[d + 2] = data[s];
			pixels[d + 3] = data[s + 3];
		}
	}

	return Buffer.concat([header, pixels, Buffer.alloc((((width + 31) >> 5) << 2) * height)]);
}

function encodeIco(frames: IcoFrame[]): Buffer {
	const directory = Buffer.alloc(6 + frames.length * 16);
	directory.writeUInt16LE(0, 0);
	directory.writeUInt16LE(1, 2);
	directory.writeUInt16LE(frames.length, 4);

	let offset = directory.length;
	frames.forEach((frame, index) => {
		const entry = 6 + index * 16;
		directory[entry] = frame.size >= 256 ? 0 : frame.size;
		directory[entry + 1] = frame.size >= 256 ? 0 : frame.size;
		directory[entry + 2] = 0;
		directory[entry + 3] = 0;
		directory.writeUInt16LE(1, entry + 4);
		directory.writeUInt16LE(32, entry + 6);
		directory.writeUInt32LE(frame.data.length, entry + 8);
		directory.writeUInt32LE(offset, entry + 12);
		offset += frame.data.length;
	});

	return Buffer.concat([directory, ...frames.map(frame => frame.data)]);
}

/**
 * Places the mark on an opaque rounded plate. The mark is white on purpose, so
 * a bare frame is unreadable on the light shell; the plate keeps the artwork
 * recognisable in the taskbar and in Explorer.
 */
function renderIcon(mark: Image, size: number): Image {
	if (!plate) {
		return resize(mark, size);
	}

	const glyphSize = Math.max(1, Math.round(size * PLATE_GLYPH));
	const glyph = resize(mark, glyphSize);
	const offset = Math.floor((size - glyphSize) / 2);
	const radius = size * PLATE_RADIUS;
	const half = size / 2;
	const data = Buffer.alloc(size * size * 4);

	for (let y = 0; y < size; y++) {
		for (let x = 0; x < size; x++) {
			const px = x + 0.5 - half;
			const py = y + 0.5 - half;
			const qx = Math.abs(px) - (half - radius);
			const qy = Math.abs(py) - (half - radius);
			const distance = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
			const cover = Math.min(Math.max(0.5 - distance, 0), 1);
			if (cover === 0) {
				continue;
			}

			let r = PLATE.r, g = PLATE.g, b = PLATE.b;
			const gx = x - offset;
			const gy = y - offset;
			if (gx >= 0 && gy >= 0 && gx < glyphSize && gy < glyphSize) {
				const o = (gy * glyphSize + gx) * 4;
				const alpha = glyph.data[o + 3] / 255;
				r = Math.round(glyph.data[o] * alpha + r * (1 - alpha));
				g = Math.round(glyph.data[o + 1] * alpha + g * (1 - alpha));
				b = Math.round(glyph.data[o + 2] * alpha + b * (1 - alpha));
			}

			const out = (y * size + x) * 4;
			data[out] = r;
			data[out + 1] = g;
			data[out + 2] = b;
			data[out + 3] = Math.round(cover * 255);
		}
	}

	return { width: size, height: size, data };
}

function main(): void {
	const source = decodePng(fs.readFileSync(path.join(brandDir, 'z1-512.png')));

	const frames: IcoFrame[] = ICON_SIZES.map(size => {
		const image = renderIcon(source, size);
		return { size, data: size >= PNG_FRAME_FROM ? encodePng(image) : encodeBmpFrame(image) };
	});

	const icoPath = path.join(outDir, 'code.ico');
	fs.writeFileSync(icoPath, encodeIco(frames));
	console.log(`${path.relative(root, icoPath)}: ${ICON_SIZES.join(', ')} (${fs.statSync(icoPath).size} bytes)`);

	for (const [name, size] of STORE_LOGOS) {
		const logoPath = path.join(outDir, name);
		fs.writeFileSync(logoPath, encodePng(renderIcon(source, size)));
		console.log(`${path.relative(root, logoPath)}: ${size}x${size} (${fs.statSync(logoPath).size} bytes)`);
	}
}

main();
