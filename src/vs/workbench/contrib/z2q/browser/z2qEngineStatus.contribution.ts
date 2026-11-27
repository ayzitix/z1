/*---------------------------------------------------------------------------------------------
 *  Copyright (c) z1. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { IZ2qEngineInfo, IZ2qEngineService } from '../../../../platform/z2q/common/z2qEngine.js';
import { IStatusbarEntry, IStatusbarEntryAccessor, IStatusbarService, StatusbarAlignment } from '../../../services/statusbar/browser/statusbar.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';

const ENGINE_ENTRY = 'status.z2q.engine';
const ENGINE_SHOW_COMMAND = 'z2q.engine.show';
const ENGINE_REFRESH_COMMAND = 'z2q.engine.reconnect';

/** The engine is a local process; polling it is cheap, but not free. */
const REFRESH_INTERVAL = 15000;

export const Z2Q_ENGINE_STATUS_CONTRIBUTION_ID = 'workbench.contrib.z2qEngineStatus';

function statusbarEntryFor(info: IZ2qEngineInfo): IStatusbarEntry {
	switch (info.state) {
		case 'running':
			return {
				name: localize('z2q.engine.name', "z2q Engine"),
				text: info.version ? `$(pulse) z2q ${info.version}` : '$(pulse) z2q',
				ariaLabel: localize('z2q.engine.runningAria', "z2q engine connected"),
				tooltip: info.url
					? localize('z2q.engine.runningTooltip', "z2q agent engine is running at {0}. Click for details.", info.url)
					: localize('z2q.engine.runningTooltipNoUrl', "z2q agent engine is running. Click for details."),
				command: ENGINE_SHOW_COMMAND
			};
		case 'unreachable':
			return {
				name: localize('z2q.engine.name', "z2q Engine"),
				text: localize('z2q.engine.unreachableText', "$(debug-disconnect) z2q not responding"),
				ariaLabel: localize('z2q.engine.unreachableAria', "z2q engine is not responding"),
				tooltip: info.message
					? localize('z2q.engine.unreachableTooltip', "z2q engine did not answer: {0}", info.message)
					: localize('z2q.engine.unreachableTooltipNoMessage', "z2q engine did not answer."),
				command: ENGINE_SHOW_COMMAND
			};
		default:
			return {
				name: localize('z2q.engine.name', "z2q Engine"),
				text: localize('z2q.engine.stoppedText', "$(circle-slash) z2q offline"),
				ariaLabel: localize('z2q.engine.stoppedAria', "z2q engine is not running"),
				tooltip: localize('z2q.engine.stoppedTooltip', "The z2q agent engine is not running. Click for details."),
				command: ENGINE_SHOW_COMMAND
			};
	}
}

class Z2qEngineStatusContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = Z2Q_ENGINE_STATUS_CONTRIBUTION_ID;

	private readonly entry = this._register(new MutableDisposable<IStatusbarEntryAccessor>());

	constructor(
		@IZ2qEngineService private readonly engineService: IZ2qEngineService,
		@IStatusbarService private readonly statusbarService: IStatusbarService,
		@ILogService private readonly logService: ILogService
	) {
		super();

		void this.refresh();

		const interval = setInterval(() => void this.refresh(), REFRESH_INTERVAL);
		this._register(toDisposable(() => clearInterval(interval)));
	}

	private async refresh(): Promise<void> {
		let info: IZ2qEngineInfo;
		try {
			info = await this.engineService.getInfo();
		} catch (error) {
			this.logService.warn('[z2q] engine probe failed', error);
			info = { state: 'unreachable', message: String(error), checkedAt: Date.now() };
		}

		const entry = statusbarEntryFor(info);
		if (this.entry.value) {
			this.entry.value.update(entry);
		} else {
			this.entry.value = this.statusbarService.addEntry(entry, ENGINE_ENTRY, StatusbarAlignment.RIGHT, 100);
		}
	}
}

registerWorkbenchContribution2(Z2qEngineStatusContribution.ID, Z2qEngineStatusContribution, WorkbenchPhase.AfterRestored);

class ShowZ2qEngineAction extends Action2 {

	constructor() {
		super({
			id: ENGINE_SHOW_COMMAND,
			title: localize2('z2q.engine.showTitle', "z2q Engine: Show Status"),
			category: localize2('z2q.category', "z2q"),
			f1: true
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const engineService = accessor.get(IZ2qEngineService);
		const quickInputService = accessor.get(IQuickInputService);

		const overview = await engineService.getOverview();
		const { info } = overview;

		const state = info.state === 'running'
			? localize('z2q.engine.pickRunning', "Connected")
			: info.state === 'unreachable'
				? localize('z2q.engine.pickUnreachable', "Not responding")
				: localize('z2q.engine.pickStopped', "Not running");

		const items: IQuickPickItem[] = [
			{ label: `$(pulse) ${state}`, description: info.url },
			{ label: `$(versions) ${info.version ?? '—'}`, description: localize('z2q.engine.versionLabel', "engine version") },
			{ label: `$(library) ${overview.modelCount}`, description: localize('z2q.engine.modelsLabel', "models") },
			{ label: `$(plug) ${overview.providerCount}`, description: localize('z2q.engine.providersLabel', "providers") }
		];

		if (info.message) {
			items.push({ label: `$(warning) ${info.message}` });
		}

		for (const agent of overview.agents) {
			items.push({ label: `$(person) ${agent.name}`, description: agent.mode ?? agent.description });
		}

		await quickInputService.pick(items, {
			placeHolder: localize('z2q.engine.pickPlaceholder', "z2q agent engine"),
			canPickMany: false
		});
	}
}

registerAction2(ShowZ2qEngineAction);

class ReconnectZ2qEngineAction extends Action2 {

	constructor() {
		super({
			id: ENGINE_REFRESH_COMMAND,
			title: localize2('z2q.engine.reconnectTitle', "z2q Engine: Reconnect"),
			category: localize2('z2q.category', "z2q"),
			f1: true
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const notificationService = accessor.get(INotificationService);
		const info = await accessor.get(IZ2qEngineService).getInfo();

		if (info.state === 'running') {
			notificationService.info(localize('z2q.engine.reconnected', "Connected to the z2q agent engine {0}.", info.version ?? ''));
		} else if (info.state === 'unreachable') {
			notificationService.warn(localize('z2q.engine.reconnectUnreachable', "The z2q agent engine did not answer: {0}", info.message ?? ''));
		} else {
			notificationService.info(localize('z2q.engine.reconnectStopped', "The z2q agent engine is not running. Start it with \"opencode2 service start\", then reconnect."));
		}
	}
}

registerAction2(ReconnectZ2qEngineAction);
