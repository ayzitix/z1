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

/**
 * A chat (engine session). Chats belong to a directory: the engine groups them
 * by `location.directory`, which is the only reliable key — `projectID` merges
 * unrelated git checkouts and `subpath` is relative to a project root.
 */
export interface IZ2qEngineSession {
	readonly id: string;
	readonly title?: string;
	/** Absolute directory the chat is bound to, as the engine reports it. */
	readonly directory: string;
	/** Path relative to the project root; present inside a git repository. */
	readonly subpath?: string;
	readonly projectId: string;
	readonly created: number;
	readonly updated: number;
	readonly archived: boolean;
}

/** A directory the engine has seen. `time.active` drives the recent order. */
export interface IZ2qEngineProject {
	readonly id: string;
	readonly directory: string;
	readonly name?: string;
	readonly vcs?: string;
	readonly active: number;
}

export interface IZ2qEngineSessionsOptions {
	/** Only chats bound to this exact directory. Omit for every directory. */
	readonly directory?: string;
	/** Include archived chats. Defaults to `false`. */
	readonly archived?: boolean;
}

export interface IZ2qEngineService {
	readonly _serviceBrand: undefined;

	/** Cheap health check: one request, no collections. */
	getInfo(): Promise<IZ2qEngineInfo>;

	/** Health plus the lists the UI needs for its first screen. */
	getOverview(): Promise<IZ2qEngineOverview>;

	/**
	 * Chats, newest activity first. One engine request per page: the pane groups
	 * by `directory` locally rather than calling the engine per folder.
	 */
	listSessions(options?: IZ2qEngineSessionsOptions): Promise<readonly IZ2qEngineSession[]>;

	/** Directories the engine has seen, most recently active first. */
	listProjects(): Promise<readonly IZ2qEngineProject[]>;

	/** Creates a chat bound to `directory`. The engine has no default title. */
	createSession(input: { readonly directory: string; readonly title?: string }): Promise<IZ2qEngineSession>;
}
