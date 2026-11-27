/*---------------------------------------------------------------------------------------------
 *  Copyright (c) z1. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createDecorator } from '../../instantiation/common/instantiation.js';

/**
 * Connection to the z2q agent engine.
 *
 * The engine is the OpenCode v2 runtime (`opencode2 service`). It is a separate
 * process that owns sessions, tools, providers and permissions; the IDE is a
 * client of it. The connection lives in the shared process because the engine
 * refuses cross-origin requests (no CORS headers) and its connection details
 * are read from `~/.local/state/opencode/service.json`.
 */
export const IZ2qEngineService = createDecorator<IZ2qEngineService>('z2qEngineService');

export type Z2qEngineState =
	/** A service file exists and the engine answered. */
	| 'running'
	/** No service file: the engine was never started on this machine. */
	| 'stopped'
	/** A service file exists but the engine did not answer. */
	| 'unreachable';

export interface IZ2qEngineInfo {
	readonly state: Z2qEngineState;
	/** Base URL of the engine HTTP API, when known. */
	readonly url?: string;
	/** Engine version reported by `GET /server`. */
	readonly version?: string;
	readonly pid?: number;
	readonly hostname?: string;
	/** Why the engine is `unreachable`; absent otherwise. */
	readonly message?: string;
	/** Epoch milliseconds of the moment this snapshot was produced. */
	readonly checkedAt: number;
}

export interface IZ2qEngineAgent {
	readonly id: string;
	readonly name: string;
	readonly description?: string;
	readonly mode?: string;
}

export interface IZ2qEngineOverview {
	readonly info: IZ2qEngineInfo;
	readonly agents: readonly IZ2qEngineAgent[];
	readonly modelCount: number;
	readonly providerCount: number;
}

export interface IZ2qEngineService {
	readonly _serviceBrand: undefined;

	/** Cheap health check: one request, no collections. */
	getInfo(): Promise<IZ2qEngineInfo>;

	/** Health plus the lists the UI needs for its first screen. */
	getOverview(): Promise<IZ2qEngineOverview>;
}
