/*---------------------------------------------------------------------------------------------
 *  Copyright (c) z1. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { toErrorMessage } from '../../../base/common/errorMessage.js';
import { IZ2qEngineAgent, IZ2qEngineInfo, IZ2qEngineOverview, IZ2qEngineService } from '../common/z2qEngine.js';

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
