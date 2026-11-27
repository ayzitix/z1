/*---------------------------------------------------------------------------------------------
 *  Copyright (c) z1. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { registerIcon } from '../../../../../platform/theme/common/iconRegistry.js';
import { ViewPaneContainer } from '../../../../browser/parts/views/viewPaneContainer.js';
import { AuxiliaryBarMaximizedContext } from '../../../../common/contextkeys.js';
import {
	Extensions as ViewContainerExtensions,
	IViewContainersRegistry,
	IViewDescriptor,
	IViewsRegistry,
	ViewContainer,
	ViewContainerLocation,
} from '../../../../common/views.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { Z2Q_CHAT_HISTORY_OPEN_CHAT_COMMAND, Z2qChatHistoryViewPane } from './z2qChatHistoryView.js';

const CHAT_HISTORY_CONTAINER_ID = 'z2q.chatHistoryContainer';

const chatHistoryIcon = registerIcon(
	'z2q-chat-history-view',
	Codicon.commentDiscussion,
	localize('z2q.chatHistory.viewIcon', "View icon of the Chat History view."),
);

// --- Container & View ---

const viewContainersRegistry = Registry.as<IViewContainersRegistry>(ViewContainerExtensions.ViewContainersRegistry);
const viewsRegistry = Registry.as<IViewsRegistry>(ViewContainerExtensions.ViewsRegistry);

const chatHistoryContainer: ViewContainer = viewContainersRegistry.registerViewContainer({
	id: CHAT_HISTORY_CONTAINER_ID,
	title: localize2('z2q.chatHistory.containerTitle', "Chat"),
	icon: chatHistoryIcon,
	ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [CHAT_HISTORY_CONTAINER_ID, { mergeViewWithContainerWhenSingleView: true }]),
	storageId: CHAT_HISTORY_CONTAINER_ID,
	hideIfEmpty: true,
	order: 0,
	rejectAddedViews: true,
	alwaysUseContainerInfo: true,
}, ViewContainerLocation.AuxiliaryBar, { isDefault: true, doNotRegisterOpenCommand: true });

const chatHistoryViewDescriptor: IViewDescriptor = {
	id: Z2qChatHistoryViewPane.ID,
	name: localize2('z2q.chatHistory.viewTitle', "Chat History"),
	containerIcon: chatHistoryContainer.icon,
	containerTitle: chatHistoryContainer.title.value,
	singleViewPaneContainerTitle: chatHistoryContainer.title.value,
	canToggleVisibility: false,
	canMoveView: false,
	ctorDescriptor: new SyncDescriptor(Z2qChatHistoryViewPane),
};

viewsRegistry.registerViews([chatHistoryViewDescriptor], chatHistoryContainer);

// --- View title actions ---

/** The pane, when it is the one the title actions were invoked from. */
function getChatHistoryPane(accessor: ServicesAccessor): Z2qChatHistoryViewPane | undefined {
	const viewsService = accessor.get(IViewsService);
	return viewsService.getActiveViewWithId<Z2qChatHistoryViewPane>(Z2qChatHistoryViewPane.ID)
		?? viewsService.getViewWithId<Z2qChatHistoryViewPane>(Z2qChatHistoryViewPane.ID)
		?? undefined;
}

const VIEW_TITLE_WHEN = ContextKeyExpr.equals('view', Z2qChatHistoryViewPane.ID);

class ToggleMaximizedChatHistoryAction extends Action2 {

	static readonly ID = 'z2q.chatHistory.toggleMaximized';

	constructor() {
		super({
			id: ToggleMaximizedChatHistoryAction.ID,
			title: localize2('z2q.chatHistory.maximize', "Maximize Chat History"),
			tooltip: localize('z2q.chatHistory.maximizeTooltip', "Maximize Secondary Side Bar"),
			icon: Codicon.screenFull,
			toggled: {
				condition: AuxiliaryBarMaximizedContext,
				tooltip: localize('z2q.chatHistory.maximizeTooltipRestore', "Restore Secondary Side Bar"),
			},
			menu: [{ id: MenuId.ViewTitle, when: VIEW_TITLE_WHEN, group: 'navigation', order: 1 }],
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		// The existing command owns the layout state; do not duplicate it here.
		await accessor.get(ICommandService).executeCommand('workbench.action.toggleMaximizedAuxiliaryBar');
	}
}

class RefreshChatHistoryAction extends Action2 {

	static readonly ID = 'z2q.chatHistory.refresh';

	constructor() {
		super({
			id: RefreshChatHistoryAction.ID,
			title: localize2('z2q.chatHistory.refreshTitle', "Refresh Chat History"),
			icon: Codicon.refresh,
			menu: [{ id: MenuId.ViewTitle, when: VIEW_TITLE_WHEN, group: 'navigation', order: 2 }],
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		await getChatHistoryPane(accessor)?.refresh();
	}
}

class OpenChatAction extends Action2 {

	static readonly ID = Z2Q_CHAT_HISTORY_OPEN_CHAT_COMMAND;

	constructor() {
		super({
			id: OpenChatAction.ID,
			title: localize2('z2q.chatHistory.openChatTitle', "Open Chat"),
			category: localize2('z2q.chatHistory.category', "z2q"),
			f1: false,
		});
	}

	async run(accessor: ServicesAccessor, sessionId?: unknown, title?: unknown): Promise<void> {
		if (typeof sessionId !== 'string' || !sessionId) {
			return;
		}
		// No chat view exists yet: the pane only records the selection and shows
		// the title in its strip.
		getChatHistoryPane(accessor)?.revealChat(sessionId, typeof title === 'string' ? title : undefined);
	}
}

registerAction2(ToggleMaximizedChatHistoryAction);
registerAction2(RefreshChatHistoryAction);
registerAction2(OpenChatAction);
