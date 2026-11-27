/*---------------------------------------------------------------------------------------------
 *  Copyright (c) z1. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/z2qChatHistory.css';

import * as DOM from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { getDefaultHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { IRadioOptionItem, Radio } from '../../../../../base/browser/ui/radio/radio.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { isWindows } from '../../../../../base/common/platform.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IZ2qEngineInfo, IZ2qEngineProject, IZ2qEngineService, IZ2qEngineSession } from '../../../../../platform/z2q/common/z2qEngine.js';
import { CompositeDragAndDropObserver, toggleDropEffect } from '../../../../browser/dnd.js';
import { ViewPane } from '../../../../browser/parts/views/viewPane.js';
import { IViewletViewOptions } from '../../../../browser/parts/views/viewsViewlet.js';
import { IViewDescriptorService } from '../../../../common/views.js';

const $ = DOM.$;

/** Which folders the list covers: everything the engine knows, or the window folder only. */
export type Z2qChatHistoryMode = 'work' | 'code';

/**
 * Opens a chat. First argument is the engine session id, second its title.
 * The pane records the selection; there is no chat view to show yet.
 */
export const Z2Q_CHAT_HISTORY_OPEN_CHAT_COMMAND = 'z2q.chatHistory.openChat';

/** Persisted choice of the Work/Code switch. */
const MODE_STORAGE_KEY = 'z2q.chatHistory.mode';

/** The engine is a local process; polling it is cheap, but not free. */
const REFRESH_INTERVAL = 15000;

/** Chats rendered per folder before the `+N more` row. */
const CHATS_PER_PAGE = 20;

/** One folder of the list, with the chats bound to its directory. */
interface IChatHistoryFolder {
	/** Normalized directory: the identity of the folder. */
	readonly key: string;
	/** Directory as the engine reported it, used when creating a chat. */
	readonly directory: string;
	readonly name: string;
	readonly isGit: boolean;
	/** `project.active`, for the recent-first order. */
	readonly active: number;
	/** Newest activity first. */
	readonly sessions: readonly IZ2qEngineSession[];
}

/** The chat the `openChat` command recorded in this pane. */
interface IChatHistorySelection {
	readonly id: string;
	readonly title: string;
}

/**
 * Cursor-like chat history for the secondary side bar: a folder list with the
 * engine's chats nested underneath.
 *
 * All data comes from `IZ2qEngineService`, which is proxied to the shared
 * process: only plain JSON crosses, and the service can be away at any time
 * (every call may resolve to an empty list, `createSession` may throw). The
 * pane therefore renders only two empty states and never a raw error.
 */
export class Z2qChatHistoryViewPane extends ViewPane {

	static readonly ID = 'workbench.view.z2q.chatHistory';

	private mode: Z2qChatHistoryMode;
	/** The mode the radio widget currently shows; differs from `mode` mid-update. */
	private radioMode: Z2qChatHistoryMode | undefined;

	/** Engine answered `running` on the last probe. */
	private engineRunning = false;
	private sessions: readonly IZ2qEngineSession[] = [];
	private projects: readonly IZ2qEngineProject[] = [];
	private folders: readonly IChatHistoryFolder[] = [];

	private selectedDirectory: string | undefined;
	private readonly collapsedDirectories = new Set<string>();
	private readonly chatLimits = new Map<string, number>();
	private selection: IChatHistorySelection | undefined;

	/** Bumped per refresh; a response older than the newest request is dropped. */
	private refreshGeneration = 0;
	private creating = false;

	private modeRadio: Radio | undefined;
	private newChatButton: Button | undefined;
	private stripContainer: HTMLElement | undefined;
	private stripLabel: HTMLElement | undefined;
	private listContainer: HTMLElement | undefined;
	private emptyContainer: HTMLElement | undefined;

	/** Listeners of the last list render; cleared on every render. */
	private readonly renderDisposables = this._register(new DisposableStore());

	constructor(
		options: IViewletViewOptions,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IViewDescriptorService viewDescriptorService: IViewDescriptorService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IOpenerService openerService: IOpenerService,
		@IThemeService themeService: IThemeService,
		@IHoverService hoverService: IHoverService,
		@IZ2qEngineService private readonly engineService: IZ2qEngineService,
		@IStorageService private readonly storageService: IStorageService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@ICommandService private readonly commandService: ICommandService,
		@INotificationService private readonly notificationService: INotificationService,
		@ILogService private readonly logService: ILogService,
	) {
		super(
			options,
			keybindingService,
			contextMenuService,
			configurationService,
			contextKeyService,
			viewDescriptorService,
			instantiationService,
			openerService,
			themeService,
			hoverService,
		);

		// The switch survives reloads: it decides the scope of the whole list.
		const stored = this.storageService.get(MODE_STORAGE_KEY, StorageScope.PROFILE);
		this.mode = stored === 'code' ? 'code' : 'work';

		this._register(this.workspaceContextService.onDidChangeWorkspaceFolders(() => {
			// The window folder leads the list and drives the Code scope.
			this.ensureSelection();
			void this.refresh();
		}));
	}

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);

		container.classList.add('z2q-chat-history');

		// 1. The Work/Code switch.
		const header = DOM.append(container, $('.z2q-chat-history-header'));
		this.radioMode = this.mode;
		this.modeRadio = this._register(new Radio({
			items: this.createModeItems(),
			className: 'segmented',
			ariaLabel: localize('z2q.chatHistory.modeAriaLabel', "Chat scope"),
			arrowKeyBehavior: 'focus',
		}));
		header.appendChild(this.modeRadio.domNode);
		this._register(this.modeRadio.onDidSelect(index => {
			// The widget reports the selected segment; mirror it before setMode() so
			// that the segments are not rebuilt under the click that selected them.
			this.radioMode = index === 1 ? 'code' : 'work';
			this.setMode(this.radioMode);
		}));

		// 2. Toolbar. Back and forward stay disabled: chat navigation is not wired.
		const toolbar = DOM.append(container, $('.z2q-chat-history-toolbar'));
		this.createHistoryButton(toolbar, Codicon.arrowLeft, localize('z2q.chatHistory.back', "Back"));
		this.createHistoryButton(toolbar, Codicon.arrowRight, localize('z2q.chatHistory.forward', "Forward"));
		DOM.append(toolbar, $('.z2q-chat-history-toolbar-spacer'));
		this.newChatButton = this._register(new Button(toolbar, {
			secondary: true,
			supportIcons: true,
			title: false,
			ariaLabel: localize('z2q.chatHistory.newChat', "New chat"),
			disabled: true,
		}));
		this.newChatButton.label = `$(${Codicon.add.id}) ${localize('z2q.chatHistory.newChat', "New chat")}`;
		this.newChatButton.element.classList.add('z2q-chat-history-new-chat');
		this._register(this.newChatButton.onDidClick(() => void this.newChat()));

		// 3. Strip echoing the chat the openChat command recorded.
		this.stripContainer = DOM.append(container, $('.z2q-chat-history-strip'));
		this.stripContainer.style.display = 'none';
		DOM.append(this.stripContainer, $(`.codicon.codicon-${Codicon.commentDiscussion.id}.z2q-chat-history-strip-icon`));
		this.stripLabel = DOM.append(this.stripContainer, $('.z2q-chat-history-strip-title'));
		this._register(this.hoverService.setupManagedHover(
			getDefaultHoverDelegate('mouse'),
			this.stripContainer,
			localize('z2q.chatHistory.stripTooltip', "There is no chat view yet: opening a chat only records the selection in this pane."),
		));

		// 4. List, scrolled; empty state, shown instead of it.
		this.listContainer = DOM.append(container, $('.z2q-chat-history-list'));
		this.listContainer.setAttribute('role', 'tree');
		this.listContainer.setAttribute('aria-label', localize('z2q.chatHistory.listAriaLabel', "Chats"));
		this.emptyContainer = DOM.append(container, $('.z2q-chat-history-empty'));

		// 5. This pane accepts no drops. The shared observer preventDefaults every
		// dragover, so a target on the pane root that stops propagation is the
		// shield: the workbench drop targets above never see the drag. The observer
		// only listens to drag events, so clicks and text selection are untouched.
		const paneRoot = this.element;
		this._register(CompositeDragAndDropObserver.INSTANCE.registerTarget(paneRoot, {
			onDragOver: e => {
				e.eventData.preventDefault();
				e.eventData.stopPropagation();
				if (e.eventData.dataTransfer) {
					e.eventData.dataTransfer.dropEffect = 'none';
				}
				toggleDropEffect(e.eventData.dataTransfer, 'none', false);
			},
			onDrop: e => {
				e.eventData.preventDefault();
				e.eventData.stopPropagation();
			},
		}));

		// The observer above only reacts to view and composite drags. Stop every
		// other drag (files from the OS, text, uris) at the same root, so nothing at
		// all can be dropped on this pane. Same node, same phase: the observer's own
		// callbacks still run; only the targets above this pane are cut off.
		for (const type of [DOM.EventType.DRAG_OVER, DOM.EventType.DROP]) {
			this._register(DOM.addDisposableListener(paneRoot, type, (e: DragEvent) => {
				e.preventDefault();
				e.stopPropagation();
				if (e.dataTransfer) {
					e.dataTransfer.dropEffect = 'none';
				}
			}));
		}

		this._register(this.onDidChangeBodyVisibility(visible => {
			if (visible) {
				void this.refresh();
			}
		}));

		void this.refresh();

		const interval = setInterval(() => {
			// A hidden pane does not need a poll; becoming visible refreshes it.
			if (this.isBodyVisible()) {
				void this.refresh();
			}
		}, REFRESH_INTERVAL);
		this._register(toDisposable(() => clearInterval(interval)));
	}

	protected override layoutBody(height: number, width: number): void {
		super.layoutBody(height, width);
		// Switch, toolbar and strip are fixed height; the list takes what is left
		// through flexbox, so there is nothing to measure here.
	}

	/** Re-reads the engine. Also the target of the pane's refresh action. */
	async refresh(): Promise<void> {
		const generation = ++this.refreshGeneration;

		const info = await this.probe();
		if (generation !== this.refreshGeneration) {
			return; // a newer request started after this one
		}

		this.engineRunning = info.state === 'running';
		if (!this.engineRunning) {
			this.sessions = [];
			this.projects = [];
			this.renderContent();
			return;
		}

		// One request per collection, in parallel; either one may fail on its own.
		const [sessionsResult, projectsResult] = await Promise.allSettled([
			this.engineService.listSessions({ archived: false }),
			this.engineService.listProjects(),
		]);
		if (generation !== this.refreshGeneration) {
			return;
		}

		this.sessions = sessionsResult.status === 'fulfilled' ? sessionsResult.value : [];
		this.projects = projectsResult.status === 'fulfilled' ? projectsResult.value : [];
		if (sessionsResult.status === 'rejected') {
			this.logService.warn('[z2qChatHistory] listSessions failed', sessionsResult.reason);
		}
		if (projectsResult.status === 'rejected') {
			this.logService.warn('[z2qChatHistory] listProjects failed', projectsResult.reason);
		}

		this.ensureSelection();
		this.renderContent();
	}

	/** Creates a chat in the selected folder and reveals it in the list. */
	async newChat(): Promise<void> {
		const directory = this.selectedDirectory ?? this.workspaceDirectory();
		if (!directory || !this.engineRunning || this.creating) {
			return;
		}

		this.creating = true;
		this.updateNewChatButton();
		try {
			const session = await this.engineService.createSession({ directory });
			if (session.directory) {
				this.selectedDirectory = session.directory;
				this.collapsedDirectories.delete(directoryKey(session.directory));
			}
			await this.refresh();
			this.revealChat(session.id, session.title);
		} catch (error) {
			this.logService.warn('[z2qChatHistory] createSession failed', error);
			this.notificationService.error(toErrorMessage(error));
		} finally {
			this.creating = false;
			this.updateNewChatButton();
		}
	}

	/** Switches the scope of the list and remembers the choice. */
	setMode(mode: Z2qChatHistoryMode): void {
		if (this.mode === mode) {
			return;
		}

		this.mode = mode;
		this.storageService.store(MODE_STORAGE_KEY, mode, StorageScope.PROFILE, StorageTarget.USER);

		if (mode === 'code') {
			// Code is the window's own folder, so that is the folder in scope.
			this.selectedDirectory = this.workspaceDirectory() ?? this.selectedDirectory;
		}

		this.syncModeRadio();
		this.renderContent();
	}

	/**
	 * Records the chat the `openChat` command was invoked with and echoes it in
	 * the strip. There is no chat view yet, so this is all that happens.
	 */
	revealChat(sessionId: string, title?: string): void {
		this.selection = {
			id: sessionId,
			title: title?.trim() || localize('z2q.chatHistory.untitledChat', "New chat"),
		};
		this.renderContent();
	}

	// --- Engine ---

	private async probe(): Promise<IZ2qEngineInfo> {
		try {
			return await this.engineService.getInfo();
		} catch (error) {
			this.logService.warn('[z2qChatHistory] engine probe failed', error);
			return { state: 'unreachable', checkedAt: Date.now() };
		}
	}

	private workspaceDirectory(): string | undefined {
		return this.workspaceContextService.getWorkspace().folders[0]?.uri.fsPath;
	}

	// --- List model ---

	/**
	 * Folder list = projects plus the directories that appear in sessions, split
	 * by the mode, sorted with the window folder first, then by `project.active`
	 * and finally by chat activity.
	 */
	private buildFolders(): IChatHistoryFolder[] {
		const workspaceDirectory = this.workspaceDirectory();
		const workspaceKey = workspaceDirectory ? directoryKey(workspaceDirectory) : undefined;

		const projectByKey = new Map<string, IZ2qEngineProject>();
		for (const project of this.projects) {
			const key = directoryKey(project.directory);
			if (!projectByKey.has(key)) {
				projectByKey.set(key, project);
			}
		}

		const directoryByKey = new Map<string, string>();
		const sessionsByKey = new Map<string, IZ2qEngineSession[]>();
		for (const session of this.sessions) {
			const key = directoryKey(session.directory);
			directoryByKey.set(key, session.directory);
			const list = sessionsByKey.get(key);
			if (list) {
				list.push(session);
			} else {
				sessionsByKey.set(key, [session]);
			}
		}
		for (const [key, project] of projectByKey) {
			if (!directoryByKey.has(key)) {
				directoryByKey.set(key, project.directory);
			}
		}
		if (workspaceKey && workspaceDirectory && !directoryByKey.has(workspaceKey)) {
			directoryByKey.set(workspaceKey, workspaceDirectory);
		}

		const folders: IChatHistoryFolder[] = [];
		for (const [key, directory] of directoryByKey) {
			const project = projectByKey.get(key);
			const sessions = (sessionsByKey.get(key) ?? []).slice().sort((a, b) => b.updated - a.updated);
			folders.push({
				key,
				directory,
				name: project?.name?.trim() || directoryName(directory),
				isGit: project?.vcs === 'git',
				active: project?.active ?? 0,
				sessions,
			});
		}

		// Code covers the window's own folder only; Work covers every folder.
		const scoped = this.mode === 'code'
			? folders.filter(folder => workspaceKey !== undefined && folder.key === workspaceKey)
			: folders;

		return scoped.sort((a, b) => {
			const aWorkspace = a.key === workspaceKey ? 0 : 1;
			const bWorkspace = b.key === workspaceKey ? 0 : 1;
			if (aWorkspace !== bWorkspace) {
				return aWorkspace - bWorkspace;
			}
			if (a.active !== b.active) {
				return b.active - a.active;
			}
			const aChats = a.sessions[0]?.updated ?? 0;
			const bChats = b.sessions[0]?.updated ?? 0;
			if (aChats !== bChats) {
				return bChats - aChats;
			}
			return a.name.localeCompare(b.name);
		});
	}

	/** Selects the window folder when nothing is selected: it is what New chat uses. */
	private ensureSelection(): void {
		const workspaceDirectory = this.workspaceDirectory();
		if (!this.selectedDirectory) {
			this.selectedDirectory = workspaceDirectory;
		}
	}

	private pruneSelection(): void {
		const selectedKey = this.selectedDirectory ? directoryKey(this.selectedDirectory) : undefined;
		if (selectedKey && this.folders.some(folder => folder.key === selectedKey)) {
			return;
		}
		this.selectedDirectory = this.folders[0]?.directory;
	}

	// --- Rendering ---

	private renderContent(): void {
		if (!this.listContainer || !this.emptyContainer) {
			return;
		}

		this.renderDisposables.clear();
		DOM.clearNode(this.listContainer);
		DOM.clearNode(this.emptyContainer);

		this.folders = this.buildFolders();
		this.pruneSelection();
		this.updateNewChatButton();
		this.updateStrip();

		if (!this.engineRunning) {
			this.showEmpty(
				localize('z2q.chatHistory.engineStoppedTitle', "The z2q agent engine is not running"),
				localize('z2q.chatHistory.engineStoppedDetail', "Start it with \"opencode2 service start\", then refresh."),
				false,
			);
			return;
		}

		if (!this.folders.some(folder => folder.sessions.length > 0)) {
			this.showEmpty(
				localize('z2q.chatHistory.noChatsTitle', "No chats yet"),
				this.selectedDirectory
					? localize('z2q.chatHistory.noChatsDetail', "Start one in {0}.", directoryName(this.selectedDirectory))
					: localize('z2q.chatHistory.noFolderDetail', "Open a folder to start a chat."),
				true,
			);
			return;
		}

		this.showList();
		for (const folder of this.folders) {
			this.renderFolder(folder);
		}
	}

	private renderFolder(folder: IChatHistoryFolder): void {
		if (!this.listContainer) {
			return;
		}

		const expanded = !this.collapsedDirectories.has(folder.key);
		const row = DOM.append(this.listContainer, $('.z2q-chat-history-folder'));
		row.tabIndex = 0;
		row.setAttribute('role', 'treeitem');
		row.setAttribute('aria-expanded', String(expanded));
		if (this.selectedDirectory && directoryKey(this.selectedDirectory) === folder.key) {
			row.classList.add('selected');
		}

		const twisty = DOM.append(row, $(`.codicon.codicon-${(expanded ? Codicon.chevronDown : Codicon.chevronRight).id}.z2q-chat-history-twisty`));
		DOM.append(row, $(`.codicon.codicon-${Codicon.folder.id}.z2q-chat-history-folder-icon`));
		const name = DOM.append(row, $('.z2q-chat-history-folder-name'));
		name.textContent = folder.name;
		this.renderDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('mouse'), name, folder.directory));
		if (folder.isGit) {
			const vcs = DOM.append(row, $(`.codicon.codicon-${Codicon.gitBranch.id}.z2q-chat-history-vcs`));
			this.renderDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('mouse'), vcs, localize('z2q.chatHistory.gitRepository', "Git repository")));
		}
		if (folder.sessions.length > 0) {
			const count = DOM.append(row, $('.z2q-chat-history-folder-count'));
			count.textContent = String(folder.sessions.length);
		}

		this.renderDisposables.add(DOM.addDisposableListener(twisty, DOM.EventType.CLICK, e => {
			DOM.EventHelper.stop(e, true);
			this.toggleFolder(folder);
		}));
		this.renderDisposables.add(DOM.addDisposableListener(row, DOM.EventType.CLICK, () => this.selectFolder(folder)));
		this.renderDisposables.add(DOM.addDisposableListener(row, DOM.EventType.KEY_DOWN, (e: KeyboardEvent) => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				this.selectFolder(folder);
			} else if (e.key === 'ArrowLeft' && expanded) {
				e.preventDefault();
				this.toggleFolder(folder);
			} else if (e.key === 'ArrowRight' && !expanded) {
				e.preventDefault();
				this.toggleFolder(folder);
			}
		}));

		if (!expanded) {
			return;
		}

		const limit = this.chatLimits.get(folder.key) ?? CHATS_PER_PAGE;
		const shown = folder.sessions.slice(0, limit);
		for (const session of shown) {
			this.renderChat(session);
		}
		const hidden = folder.sessions.length - shown.length;
		if (hidden > 0) {
			const more = DOM.append(this.listContainer, $('.z2q-chat-history-more'));
			more.tabIndex = 0;
			more.textContent = localize('z2q.chatHistory.moreChats', "+{0} more", hidden);
			this.renderDisposables.add(DOM.addDisposableListener(more, DOM.EventType.CLICK, () => {
				this.chatLimits.set(folder.key, limit + CHATS_PER_PAGE);
				this.renderContent();
			}));
		}
	}

	private renderChat(session: IZ2qEngineSession): void {
		if (!this.listContainer) {
			return;
		}

		const row = DOM.append(this.listContainer, $('.z2q-chat-history-chat'));
		row.tabIndex = 0;
		row.setAttribute('role', 'treeitem');
		if (this.selection?.id === session.id) {
			row.classList.add('active');
		}

		const title = DOM.append(row, $('.z2q-chat-history-chat-title'));
		title.textContent = session.title?.trim() || localize('z2q.chatHistory.untitledChat', "New chat");
		if (session.subpath) {
			const subpath = DOM.append(row, $('.z2q-chat-history-chat-subpath'));
			subpath.textContent = session.subpath;
		}
		const time = DOM.append(row, $('.z2q-chat-history-chat-time'));
		time.textContent = formatRelativeTime(session.updated);
		this.renderDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('mouse'), time, new Date(session.updated).toLocaleString()));

		const open = () => void this.commandService.executeCommand(Z2Q_CHAT_HISTORY_OPEN_CHAT_COMMAND, session.id, session.title);
		this.renderDisposables.add(DOM.addDisposableListener(row, DOM.EventType.CLICK, open));
		this.renderDisposables.add(DOM.addDisposableListener(row, DOM.EventType.KEY_DOWN, (e: KeyboardEvent) => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				open();
			}
		}));
	}

	private showList(): void {
		if (!this.listContainer || !this.emptyContainer) {
			return;
		}
		this.listContainer.style.display = '';
		this.emptyContainer.style.display = 'none';
	}

	private showEmpty(title: string, detail: string | undefined, withNewChat: boolean): void {
		if (!this.listContainer || !this.emptyContainer) {
			return;
		}

		this.listContainer.style.display = 'none';
		this.emptyContainer.style.display = '';

		const titleElement = DOM.append(this.emptyContainer, $('.z2q-chat-history-empty-title'));
		titleElement.textContent = title;
		if (detail) {
			const detailElement = DOM.append(this.emptyContainer, $('.z2q-chat-history-empty-detail'));
			detailElement.textContent = detail;
		}

		if (withNewChat) {
			// The only affordance that leads anywhere: create a chat right here.
			const button = this.renderDisposables.add(new Button(this.emptyContainer, {
				secondary: true,
				supportIcons: true,
				title: false,
				ariaLabel: localize('z2q.chatHistory.newChat', "New chat"),
				disabled: !this.selectedDirectory,
			}));
			button.label = `$(${Codicon.add.id}) ${localize('z2q.chatHistory.newChat', "New chat")}`;
			this.renderDisposables.add(button.onDidClick(() => void this.newChat()));
		}
	}

	private updateStrip(): void {
		if (!this.stripContainer || !this.stripLabel) {
			return;
		}

		this.stripContainer.style.display = this.selection ? '' : 'none';
		this.stripLabel.textContent = this.selection?.title ?? '';
	}

	private createModeItems(): IRadioOptionItem[] {
		return [
			{ text: localize('z2q.chatHistory.modeWork', "Work"), isActive: this.mode === 'work' },
			{ text: localize('z2q.chatHistory.modeCode', "Code"), isActive: this.mode === 'code' },
		];
	}

	/** Rebuilds the switch only when the mode was changed from outside the widget. */
	private syncModeRadio(): void {
		if (!this.modeRadio || this.radioMode === this.mode) {
			return;
		}
		this.radioMode = this.mode;
		this.modeRadio.setItems(this.createModeItems());
	}

	private createHistoryButton(parent: HTMLElement, icon: ThemeIcon, label: string): Button {
		const button = this._register(new Button(parent, {
			secondary: true,
			supportIcons: true,
			title: false,
			ariaLabel: label,
			disabled: true,
		}));
		button.label = `$(${icon.id})`;
		button.element.classList.add('z2q-chat-history-history-button');
		this._register(this.hoverService.setupManagedHover(
			getDefaultHoverDelegate('mouse'),
			button.element,
			localize('z2q.chatHistory.historyNotWired', "Chat navigation is not wired yet"),
		));
		return button;
	}

	private selectFolder(folder: IChatHistoryFolder): void {
		this.selectedDirectory = folder.directory;
		this.collapsedDirectories.delete(folder.key);
		this.renderContent();
	}

	private toggleFolder(folder: IChatHistoryFolder): void {
		if (this.collapsedDirectories.has(folder.key)) {
			this.collapsedDirectories.delete(folder.key);
		} else {
			this.collapsedDirectories.add(folder.key);
		}
		this.renderContent();
	}

	private updateNewChatButton(): void {
		if (this.newChatButton) {
			this.newChatButton.enabled = this.engineRunning && !this.creating && !!this.selectedDirectory;
		}
	}
}

// --- Helpers ---

/** Identity of a directory: separators unified, case folded where the platform does. */
function directoryKey(directory: string): string {
	const normalized = directory.replace(/\\/g, '/').replace(/\/+$/, '');
	return isWindows ? normalized.toLowerCase() : normalized;
}

/** Last path segment of a directory, whatever separator the engine used. */
function directoryName(directory: string): string {
	const trimmed = directory.replace(/[\\/]+$/, '');
	const index = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
	const name = index >= 0 ? trimmed.slice(index + 1) : trimmed;
	return name || trimmed || directory;
}

/** `3m` / `2h` / `4d` for a timestamp, from the local clock only. */
function formatRelativeTime(updated: number, now = Date.now()): string {
	const elapsed = Math.max(0, now - updated);
	const minute = 60 * 1000;
	const hour = 60 * minute;
	const day = 24 * hour;

	if (elapsed < minute) {
		return localize('z2q.chatHistory.timeNow', "now");
	}
	if (elapsed < hour) {
		return `${Math.floor(elapsed / minute)}m`;
	}
	if (elapsed < day) {
		return `${Math.floor(elapsed / hour)}h`;
	}
	if (elapsed < 30 * day) {
		return `${Math.floor(elapsed / day)}d`;
	}
	if (elapsed < 365 * day) {
		return `${Math.floor(elapsed / (30 * day))}mo`;
	}
	return `${Math.floor(elapsed / (365 * day))}y`;
}
