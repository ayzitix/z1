/*---------------------------------------------------------------------------------------------
 *  Copyright (c) z1. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import type { Project, SessionInfo } from '@opencode/client';
import { toErrorMessage } from '../../../base/common/errorMessage.js';
import { IZ2qEngineAgent, IZ2qEngineInfo, IZ2qEngineOverview, IZ2qEngineProject, IZ2qEngineService, IZ2qEngineSession, IZ2qEngineSessionsOptions } from '../common/z2qEngine.js';

type OpenCodeModule = typeof import('@opencode/client');
type OpenCodeClient = ReturnType<OpenCodeModule['OpenCode']['make']>;

/**
 * Where the engine writes the address and the password of its background
 * service. The state file carries both; the config file carries the password
 * only, and is merged in case the state file is stale.
 */
const SERVICE_STATE_FILE = join(homedir(), '.local', 'state', 'opencode', 'service.json');
const SERVICE_CONFIG_FILE = join(homedir(), '.config', 'opencode', 'service.json');

/** A health check must never hang the status bar. */
const REQUEST_TIMEOUT = 4000;

/** The engine authenticates with HTTP basic; only the password is meaningful. */
const BASIC_USER = 'opencode';

/** Chats per request. The engine pages at 50 unless asked for more. */
const SESSION_PAGE_SIZE = 100;

/** A busy engine must not stream its whole history into the pane. */
const SESSION_MAX = 200;

/**
 * Hard stop for cursor walking. `cursor.next` stays set while a page comes back
 * full, so the engine needs one more request to say "that was the end"; five
 * pages cover the cap even if the engine clamps the page size back to 50.
 */
const SESSION_MAX_PAGES = 5;

interface IServiceFile {
	readonly url?: string;
	readonly password?: string;
}

interface IEndpoint {
	readonly url: string;
	readonly password: string;
}

async function readServiceFile(path: string): Promise<IServiceFile | undefined> {
	try {
		const parsed: unknown = JSON.parse(await fs.readFile(path, 'utf-8'));
		return parsed && typeof parsed === 'object' ? parsed as IServiceFile : undefined;
	} catch {
		return undefined; // missing or half-written file: not an error, just no engine
	}
}

/**
 * Resolves the engine endpoint. An explicit `Z2Q_ENGINE_URL` /
 * `Z2Q_ENGINE_PASSWORD` pair wins, so a caller can point the IDE at an engine
 * that does not use the default profile.
 */
export async function resolveEngineEndpoint(): Promise<IEndpoint | undefined> {
	const envUrl = process.env['Z2Q_ENGINE_URL'];
	const envPassword = process.env['Z2Q_ENGINE_PASSWORD'];
	if (envUrl && envPassword) {
		return { url: envUrl, password: envPassword };
	}

	const state = await readServiceFile(SERVICE_STATE_FILE);
	const config = await readServiceFile(SERVICE_CONFIG_FILE);
	const url = envUrl ?? state?.url;
	const password = envPassword ?? state?.password ?? config?.password;

	return url && password ? { url, password } : undefined;
}

/**
 * The engine compares directories byte for byte: a trailing separator matches
 * nothing and a relative path is a 500. Both `listSessions` and `createSession`
 * hand it what a file dialog gave us, so trim and drop one trailing separator.
 * A root keeps its separator — without it the path turns relative.
 */
function normalizeDirectory(directory: string): string {
	const trimmed = directory.trim();
	const absolute = trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[a-zA-Z]:[\\/]/.test(trimmed);
	if (!absolute) {
		return trimmed;
	}

	const last = trimmed.charAt(trimmed.length - 1);
	if (last !== '/' && last !== '\\') {
		return trimmed;
	}

	const stripped = trimmed.slice(0, -1);
	return stripped.length === 0 || stripped.endsWith(':') ? trimmed : stripped;
}

export class Z2qEngineService implements IZ2qEngineService {

	declare readonly _serviceBrand: undefined;

	private client: OpenCodeClient | undefined;
	private clientKey: string | undefined;
	private endpoint: IEndpoint | undefined;
	private clientLoad: Promise<OpenCodeClient | undefined> | undefined;

	async getInfo(): Promise<IZ2qEngineInfo> {
		return (await this.probe()).info;
	}

	async getOverview(): Promise<IZ2qEngineOverview> {
		const { info, client } = await this.probe();
		if (!client || info.state !== 'running') {
			return { info, agents: [], modelCount: 0, providerCount: 0 };
		}

		const [agents, modelCount, providerCount] = await Promise.all([
			this.collectAgents(client),
			client.model.list({}).then(result => countOf(result), () => 0),
			client.provider.list({}).then(result => countOf(result), () => 0)
		]);

		return { info, agents, modelCount, providerCount };
	}

	async listSessions(options?: IZ2qEngineSessionsOptions): Promise<readonly IZ2qEngineSession[]> {
		try {
			const client = await this.connect();
			if (!client) {
				return [];
			}

			const directory = options?.directory ? normalizeDirectory(options.directory) : undefined;
			const sessions: IZ2qEngineSession[] = [];
			let cursor: string | undefined;

			for (let page = 0; page < SESSION_MAX_PAGES; page++) {
				const result = await client.session.list({
					...(directory ? { directory } : {}),
					...(cursor ? { cursor } : {}),
					archived: options?.archived ?? false,
					limit: SESSION_PAGE_SIZE
				});

				for (const session of result.data) {
					sessions.push(toEngineSession(session));
				}

				cursor = result.cursor?.next ?? undefined;
				if (!cursor || sessions.length >= SESSION_MAX) {
					break;
				}
			}

			return sessions.sort((a, b) => b.updated - a.updated);
		} catch {
			return []; // an unreachable or unhappy engine means "no chats", and this class has no logger
		}
	}

	async listProjects(): Promise<readonly IZ2qEngineProject[]> {
		try {
			const client = await this.connect();
			if (!client) {
				return [];
			}

			const projects = await client.project.list();
			return projects.map(toEngineProject).sort((a, b) => b.active - a.active);
		} catch {
			return [];
		}
	}

	async createSession(input: { readonly directory: string; readonly title?: string }): Promise<IZ2qEngineSession> {
		try {
			const client = await this.connect();
			if (!client) {
				throw new Error('no engine endpoint is configured');
			}

			const session = await client.session.create({
				location: { directory: normalizeDirectory(input.directory) },
				...(input.title ? { title: input.title } : {})
			});
			return toEngineSession(session);
		} catch (error) {
			// The pane reports this to the user, so it has to carry a readable reason.
			throw new Error(`The z2q engine could not create a chat: ${toErrorMessage(error)}`);
		}
	}

	private async collectAgents(client: OpenCodeClient): Promise<IZ2qEngineAgent[]> {
		try {
			const result = await client.agent.list();
			const data = (result as { data?: unknown }).data;
			if (!Array.isArray(data)) {
				return [];
			}

			return data.map(agent => ({
				id: String(agent.id ?? ''),
				name: String(agent.name ?? agent.id ?? ''),
				description: typeof agent.description === 'string' ? agent.description : undefined,
				mode: typeof agent.mode === 'string' ? agent.mode : undefined
			})).filter(agent => agent.id.length > 0);
		} catch {
			return [];
		}
	}

	private async probe(): Promise<{ info: IZ2qEngineInfo; client?: OpenCodeClient }> {
		const client = await this.connect();
		if (!client) {
			return { info: { state: 'stopped', checkedAt: Date.now() } };
		}

		try {
			const info = await client.server.info();
			return {
				client,
				info: {
					state: 'running',
					url: this.endpoint?.url,
					version: info.version,
					pid: info.pid,
					hostname: info.hostname,
					checkedAt: Date.now()
				}
			};
		} catch (error) {
			return {
				info: {
					state: 'unreachable',
					url: this.endpoint?.url,
					message: toErrorMessage(error),
					checkedAt: Date.now()
				}
			};
		}
	}

	/**
	 * Builds (and caches) the typed v2 client for the resolved endpoint. The
	 * engine sends no CORS headers, which is why this runs in the shared process
	 * and never in the renderer.
	 */
	private async connect(): Promise<OpenCodeClient | undefined> {
		const endpoint = await resolveEngineEndpoint();
		this.endpoint = endpoint;
		if (!endpoint) {
			this.client = undefined;
			this.clientKey = undefined;
			return undefined;
		}

		const key = `${endpoint.url}\n${endpoint.password}`;
		if (this.client && this.clientKey === key) {
			return this.client;
		}

		this.clientLoad ??= this.createClient(endpoint, key);
		const client = await this.clientLoad;
		this.clientLoad = undefined;
		return client;
	}

	private async createClient(endpoint: IEndpoint, key: string): Promise<OpenCodeClient | undefined> {
		try {
			const { OpenCode } = await import('@opencode/client');
			const authorization = `Basic ${Buffer.from(`${BASIC_USER}:${endpoint.password}`, 'utf-8').toString('base64')}`;
			const client = OpenCode.make({
				baseUrl: endpoint.url,
				headers: { Authorization: authorization },
				fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT) })
			});
			this.client = client;
			this.clientKey = key;
			return client;
		} catch {
			this.client = undefined;
			this.clientKey = undefined;
			return undefined; // the client is a runtime dependency: a missing install is "no engine", not a crash
		}
	}
}

function countOf(result: unknown): number {
	const data = (result as { data?: unknown }).data;
	return Array.isArray(data) ? data.length : 0;
}

/** Plain JSON only: the pane receives these through an IPC proxy. */
function toEngineSession(session: SessionInfo): IZ2qEngineSession {
	return {
		id: session.id,
		...(typeof session.title === 'string' ? { title: session.title } : {}),
		directory: session.location.directory,
		...(typeof session.subpath === 'string' ? { subpath: session.subpath } : {}),
		projectId: session.projectID,
		created: session.time.created,
		updated: session.time.updated,
		archived: !!session.time.archived
	};
}

function toEngineProject(project: Project): IZ2qEngineProject {
	return {
		id: project.id,
		directory: project.canonical,
		...(typeof project.name === 'string' ? { name: project.name } : {}),
		...(typeof project.vcs === 'string' ? { vcs: project.vcs } : {}),
		active: project.time.active
	};
}
